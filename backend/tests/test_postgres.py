"""Runs against a real Postgres. Set APP_TEST_DATABASE_URL to an empty, disposable database;
the module drops its public schema and runs `alembic upgrade head` from scratch."""
import os
import subprocess
import sys
import uuid
from datetime import date, datetime
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import func, pool, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import selectinload

from app.api.auth import _make_token
from app.api.recurring_schedules import generate_due
from app.database import get_db
from app.main import app
from app.models import (
    Contractor,
    Customer,
    Document,
    Extraction,
    ExtractionStatus,
    Invoice,
    Template,
)

URL = os.environ.get("APP_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="APP_TEST_DATABASE_URL not set")


@pytest.fixture(scope="module", autouse=True)
def _migrated():
    import asyncio

    async def reset():
        engine = create_async_engine(URL, poolclass=pool.NullPool)
        async with engine.begin() as conn:
            await conn.execute(text("DROP SCHEMA public CASCADE"))
            await conn.execute(text("CREATE SCHEMA public"))
        await engine.dispose()

    asyncio.run(reset())
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=Path(__file__).parent.parent,
        env={**os.environ, "APP_DATABASE_URL": URL},
        check=True,
    )


@pytest_asyncio.fixture
async def db():
    engine = create_async_engine(URL, poolclass=pool.NullPool)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override():
        async with sessions() as s:
            yield s

    app.dependency_overrides[get_db] = override
    async with sessions() as s:
        yield s
    app.dependency_overrides.clear()
    await engine.dispose()


async def _contractor(db):
    c = Contractor(email=f"{uuid.uuid4()}@x.com", name="C", password_hash="x")
    db.add(c)
    await db.commit()
    return c, {"Authorization": f"Bearer {_make_token(c.id)}"}


async def _customer(db, contractor, name="Cust"):
    c = Customer(contractor_id=contractor.id, name=name, email="c@x.com")
    db.add(c)
    await db.commit()
    return c


async def _template(db, customer):
    t = Template(customer_id=customer.id, name="T", static_fields={"bank_details": "secret"})
    db.add(t)
    await db.commit()
    return t


def _invoice_body(customer_id, template_id=None):
    return {
        "customer_id": customer_id, "template_id": template_id,
        "issue_date": "2026-12-01", "due_date": "2026-12-31",
        "line_items": [{"description": "Work", "quantity": 1, "unit_price": 100}],
    }


async def _draft(client, headers, customer_id):
    resp = await client.post("/api/invoices", json=_invoice_body(customer_id), headers=headers)
    assert resp.status_code == 201
    return resp.json()["id"]


async def test_migration_static_fields_default(db):
    assert (await db.scalar(text("SELECT version_num FROM alembic_version"))) == "0009"
    default = await db.scalar(text(
        "SELECT column_default FROM information_schema.columns "
        "WHERE table_name = 'templates' AND column_name = 'static_fields'"
    ))
    assert default == "'{}'::jsonb"


async def test_create_with_foreign_template(client, db):
    a, _ = await _contractor(db)
    t = await _template(db, await _customer(db, a))
    b, hb = await _contractor(db)
    cb = await _customer(db, b)
    resp = await client.post("/api/invoices", json=_invoice_body(cb.id, t.id), headers=hb)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Template not found"
    assert await db.scalar(select(Invoice).where(Invoice.contractor_id == b.id)) is None


async def test_create_with_missing_template(client, db):
    a, ha = await _contractor(db)
    ca = await _customer(db, a)
    resp = await client.post("/api/invoices", json=_invoice_body(ca.id, 999999), headers=ha)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Template not found"


async def test_update_to_foreign_customer(client, db):
    a, ha = await _contractor(db)
    ca = await _customer(db, a)
    inv_id = await _draft(client, ha, ca.id)
    b, _ = await _contractor(db)
    cb = await _customer(db, b)
    resp = await client.put(f"/api/invoices/{inv_id}", json={"customer_id": cb.id}, headers=ha)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Customer not found"
    assert (await db.scalar(select(Invoice.customer_id).where(Invoice.id == inv_id))) == ca.id


async def test_update_to_foreign_or_missing_template(client, db):
    a, ha = await _contractor(db)
    inv_id = await _draft(client, ha, (await _customer(db, a)).id)
    b, _ = await _contractor(db)
    tb = await _template(db, await _customer(db, b))
    for template_id in (tb.id, 999999):
        resp = await client.put(f"/api/invoices/{inv_id}", json={"template_id": template_id}, headers=ha)
        assert resp.status_code == 404
        assert resp.json()["detail"] == "Template not found"


async def test_update_template_of_other_own_customer(client, db):
    a, ha = await _contractor(db)
    x = await _customer(db, a, "X")
    ty = await _template(db, await _customer(db, a, "Y"))
    inv_id = await _draft(client, ha, x.id)
    resp = await client.put(f"/api/invoices/{inv_id}", json={"template_id": ty.id}, headers=ha)
    assert resp.status_code == 422
    assert resp.json()["detail"] == "Template does not belong to the customer"


async def test_update_customer_returns_new_name(client, db):
    a, ha = await _contractor(db)
    x = await _customer(db, a, "X")
    y = await _customer(db, a, "Y")
    inv_id = await _draft(client, ha, x.id)
    resp = await client.put(f"/api/invoices/{inv_id}", json={"customer_id": y.id}, headers=ha)
    assert resp.status_code == 200
    assert resp.json()["customer_name"] == "Y"


async def _pending(db, contractor, data):
    doc = Document(contractor_id=contractor.id, filename="f.pdf", content_type="application/pdf",
                   storage_path="/tmp/f.pdf")
    db.add(doc)
    await db.flush()
    db.add(Extraction(document_id=doc.id, status=ExtractionStatus.PENDING.value, extracted_data=data))
    await db.commit()
    return doc.id


async def test_approve_with_nulls(client, db):
    a, ha = await _contractor(db)
    doc_id = await _pending(db, a, {"customer": {"name": "Acme", "email": None},
                                    "service_description": None})
    resp = await client.post(f"/api/documents/{doc_id}/extraction/approve", headers=ha)
    assert resp.status_code == 200
    body = resp.json()
    assert (await db.scalar(select(Customer.email).where(Customer.id == body["customer_id"]))) == ""
    assert (await db.scalar(select(Template.name).where(Template.id == body["template_id"]))) == "Untitled"


@pytest.mark.parametrize("customer", ["Acme", {"name": "A" * 256}])
async def test_approve_bad_customer(client, db, customer):
    a, ha = await _contractor(db)
    doc_id = await _pending(db, a, {"customer": customer})
    resp = await client.post(f"/api/documents/{doc_id}/extraction/approve", headers=ha)
    assert resp.status_code == 422
    status = await db.scalar(select(Extraction.status).where(Extraction.document_id == doc_id))
    assert status == ExtractionStatus.PENDING.value


async def test_approve_pdf_send_of_foreign_invoice(client, db):
    a, ha = await _contractor(db)
    inv_id = await _draft(client, ha, (await _customer(db, a)).id)
    _, hb = await _contractor(db)
    for method, action in (("post", "approve"), ("get", "pdf"), ("post", "send")):
        resp = await getattr(client, method)(f"/api/invoices/{inv_id}/{action}", headers=hb)
        assert resp.status_code == 404


async def test_draft_approve_send(client, db, tmp_path, monkeypatch):
    from app.api import invoices
    from app.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    outbox = []
    monkeypatch.setattr(invoices, "_smtp_send", outbox.append)

    a, ha = await _contractor(db)
    c = await _customer(db, a)
    t = await _template(db, c)
    resp = await client.post("/api/invoices", json=_invoice_body(c.id, t.id), headers=ha)
    inv_id = resp.json()["id"]
    assert (await client.post(f"/api/invoices/{inv_id}/approve", headers=ha)).json()["status"] == "approved"
    assert (await client.get(f"/api/invoices/{inv_id}/pdf", headers=ha)).content.startswith(b"%PDF")
    resp = await client.post(f"/api/invoices/{inv_id}/send", headers=ha)
    assert resp.status_code == 200
    assert resp.json()["status"] == "sent"
    assert len(outbox) == 1
    row = await db.scalar(select(Invoice).where(Invoice.id == inv_id).execution_options(populate_existing=True))
    assert row.status == "sent" and row.sent_at is not None


async def _recurring_source(client, db, headers, contractor, **overrides):
    c = await _customer(db, contractor)
    t = await _template(db, c)
    body = {**_invoice_body(c.id, t.id), "billing_period_start": "2027-01-01",
            "billing_period_end": "2027-01-31", "issue_date": "2027-02-01", "due_date": "2027-02-15",
            "line_items": [{"description": "Retainer", "quantity": 2, "unit_price": 500}], **overrides}
    resp = await client.post("/api/invoices", json=body, headers=headers)
    assert resp.status_code == 201
    return resp.json()["id"]


async def test_create_recurring_schedule(client, db):
    a, ha = await _contractor(db)
    inv_id = await _recurring_source(client, db, ha, a)
    resp = await client.post("/api/recurring-schedules",
                             json={"invoice_id": inv_id, "interval_months": 1}, headers=ha)
    assert resp.status_code == 201
    s = resp.json()
    assert s["next_run_at"] == "2027-03-01T00:00:00" and s["is_active"] and s["template_name"] == "T"
    assert (await client.get(f"/api/invoices/{inv_id}", headers=ha)).json()["recurring_schedule_id"] == s["id"]
    assert [x["id"] for x in (await client.get("/api/recurring-schedules", headers=ha)).json()] == [s["id"]]

    again = await client.post("/api/recurring-schedules",
                              json={"invoice_id": inv_id, "interval_months": 1}, headers=ha)
    assert again.status_code == 409

    _, hb = await _contractor(db)
    assert (await client.get("/api/recurring-schedules", headers=hb)).json() == []
    assert (await client.patch(f"/api/recurring-schedules/{s['id']}", json={"is_active": False},
                               headers=hb)).status_code == 404
    assert (await client.post("/api/recurring-schedules", json={"invoice_id": inv_id, "interval_months": 1},
                              headers=hb)).status_code == 404


@pytest.mark.parametrize("overrides,interval,detail", [
    ({"template_id": None}, 1, "Invoice has no template"),
    ({"billing_period_start": None, "billing_period_end": None}, 1, "Invoice has no billing period"),
    ({}, 13, None),
])
async def test_create_recurring_schedule_refused(client, db, overrides, interval, detail):
    a, ha = await _contractor(db)
    inv_id = await _recurring_source(client, db, ha, a, **overrides)
    resp = await client.post("/api/recurring-schedules",
                             json={"invoice_id": inv_id, "interval_months": interval}, headers=ha)
    assert resp.status_code == 422
    if detail:
        assert resp.json()["detail"] == detail


async def _only_new_schedules_due(db):
    # The module shares one database, so earlier tests' schedules would be due too.
    await db.execute(text("UPDATE recurring_schedules SET is_active = false"))
    await db.commit()


async def test_generate_due_catches_up_once(client, db):
    await _only_new_schedules_due(db)
    a, ha = await _contractor(db)
    inv_id = await _recurring_source(client, db, ha, a)
    s = (await client.post("/api/recurring-schedules",
                           json={"invoice_id": inv_id, "interval_months": 1}, headers=ha)).json()

    engine = create_async_engine(URL, poolclass=pool.NullPool)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        assert await generate_due(sessions, datetime(2027, 2, 28)) == 0
        # Two periods (Feb, Mar) are due by 2027-04-02.
        assert await generate_due(sessions, datetime(2027, 4, 2)) == 2
        assert await generate_due(sessions, datetime(2027, 4, 2)) == 0
    finally:
        await engine.dispose()

    rows = list(await db.scalars(
        select(Invoice).options(selectinload(Invoice.line_items))
        .where(Invoice.recurring_schedule_id == s["id"]).order_by(Invoice.billing_period_start)
        .execution_options(populate_existing=True)
    ))
    assert [(r.billing_period_start, r.billing_period_end, r.issue_date, r.due_date) for r in rows[1:]] == [
        (date(2027, 2, 1), date(2027, 2, 28), date(2027, 3, 1), date(2027, 3, 15)),
        (date(2027, 3, 1), date(2027, 3, 31), date(2027, 4, 1), date(2027, 4, 15)),
    ]
    assert [r.invoice_number for r in rows] == ["INV-0001", "INV-0002", "INV-0003"]
    for r in rows[1:]:
        assert r.status == "draft" and float(r.total_amount) == 1000
        assert [(li.description, float(li.quantity), float(li.unit_price)) for li in r.line_items] == [
            ("Retainer", 2, 500)]
    resp = await client.get("/api/recurring-schedules", headers=ha)
    assert resp.json()[0]["next_run_at"] == "2027-05-01T00:00:00"


async def test_paused_schedule_generates_nothing(client, db):
    await _only_new_schedules_due(db)
    a, ha = await _contractor(db)
    inv_id = await _recurring_source(client, db, ha, a)
    s = (await client.post("/api/recurring-schedules",
                           json={"invoice_id": inv_id, "interval_months": 1}, headers=ha)).json()
    resp = await client.patch(f"/api/recurring-schedules/{s['id']}", json={"is_active": False}, headers=ha)
    assert resp.status_code == 200 and resp.json()["is_active"] is False

    engine = create_async_engine(URL, poolclass=pool.NullPool)
    try:
        assert await generate_due(async_sessionmaker(engine, expire_on_commit=False),
                                  datetime(2027, 4, 2)) == 0
    finally:
        await engine.dispose()


async def test_unique_invoice_per_schedule_period(client, db):

    a, ha = await _contractor(db)
    inv_id = await _recurring_source(client, db, ha, a)
    await client.post("/api/recurring-schedules", json={"invoice_id": inv_id, "interval_months": 1}, headers=ha)
    src = await db.scalar(select(Invoice).where(Invoice.id == inv_id).execution_options(populate_existing=True))
    db.add(Invoice(contractor_id=a.id, customer_id=src.customer_id, recurring_schedule_id=src.recurring_schedule_id,
                   invoice_number="DUP-1", billing_period_start=src.billing_period_start,
                   issue_date=src.issue_date, due_date=src.due_date))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_duplicate_customer_period_amount(client, db):
    c, h = await _contractor(db)
    cust = await _customer(db, c)
    body = {**_invoice_body(cust.id),
            "billing_period_start": "2026-11-01", "billing_period_end": "2026-11-30"}
    first = await client.post("/api/invoices", json=body, headers=h)
    assert first.status_code == 201
    number = first.json()["invoice_number"]

    dup = await client.post("/api/invoices", json=body, headers=h)
    assert dup.status_code == 409
    assert number in dup.json()["detail"]

    # Different amount saves; editing it back to the first one's amount is refused.
    other = {**body, "line_items": [{"description": "Work", "quantity": 1, "unit_price": 150}]}
    second = await client.post("/api/invoices", json=other, headers=h)
    assert second.status_code == 201
    sid = second.json()["id"]
    resp = await client.put(f"/api/invoices/{sid}", json={"line_items": body["line_items"]}, headers=h)
    assert resp.status_code == 409
    assert (await client.get(f"/api/invoices/{sid}", headers=h)).json()["total_amount"] == 150

    # Editing a Draft without changing it does not match itself.
    assert (await client.put(f"/api/invoices/{first.json()['id']}", json={"notes": "x"},
                             headers=h)).status_code == 200
    # No Billing Period: no check.
    assert (await client.post("/api/invoices", json=_invoice_body(cust.id), headers=h)).status_code == 201
    assert (await client.post("/api/invoices", json=_invoice_body(cust.id), headers=h)).status_code == 201
    # Another Contractor's identical Invoice is not a duplicate.
    c2, h2 = await _contractor(db)
    cust2 = await _customer(db, c2)
    assert (await client.post("/api/invoices", json={**body, "customer_id": cust2.id},
                              headers=h2)).status_code == 201


# CR-15: save an Invoice from an uploaded example as Approved.

def _upload_body(customer_id, doc_id, **over):
    return {**_invoice_body(customer_id), "document_id": doc_id, "currency": "EUR",
            "billing_period_start": "2026-11-01", "billing_period_end": "2026-11-30",
            "line_items": [{"description": "Dev", "quantity": 10, "unit_price": 50},
                           {"description": "Ops", "quantity": 1, "unit_price": 200}], **over}


async def test_create_from_document_approves(client, db, tmp_path, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    doc_id = await _pending(db, a, {"customer": {"name": "Cust"}, "bank_details": "IBAN1",
                                    "service_description": "Consulting", "currency": "USD"})
    resp = await client.post("/api/invoices", json=_upload_body(c.id, doc_id, template_id=999999), headers=ha)
    assert resp.status_code == 201, resp.text
    inv = resp.json()
    assert inv["status"] == "approved"
    assert (await client.get(f"/api/invoices/{inv['id']}/pdf", headers=ha)).content.startswith(b"%PDF")
    t = await db.scalar(select(Template).where(Template.id == inv["template_id"]))
    assert t.customer_id == c.id and t.name == "Consulting"
    assert t.static_fields["bank_details"] == "IBAN1" and t.static_fields["currency"] == "EUR"
    assert [li["description"] for li in t.static_fields["line_items"]] == ["Dev", "Ops"]
    ext = await db.scalar(select(Extraction).where(Extraction.document_id == doc_id)
                          .execution_options(populate_existing=True))
    assert ext.status == ExtractionStatus.APPROVED.value and ext.approved_at is not None
    # Same Document again: its Extraction is approved now.
    again = await client.post("/api/invoices", json=_upload_body(c.id, doc_id, currency="USD"), headers=ha)
    assert again.status_code == 409


async def test_create_from_document_duplicate_writes_nothing(client, db, tmp_path, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    body = _upload_body(c.id, None)
    del body["document_id"]
    assert (await client.post("/api/invoices", json=body, headers=ha)).status_code == 201
    doc_id = await _pending(db, a, {"customer": {"name": "Cust"}})
    templates = await db.scalar(select(func.count()).select_from(Template).where(Template.customer_id == c.id))

    resp = await client.post("/api/invoices", json=_upload_body(c.id, doc_id), headers=ha)
    assert resp.status_code == 409
    assert await db.scalar(select(func.count()).select_from(Invoice).where(Invoice.contractor_id == a.id)) == 1
    assert await db.scalar(select(func.count()).select_from(Template).where(Template.customer_id == c.id)) == templates
    status = await db.scalar(select(Extraction.status).where(Extraction.document_id == doc_id)
                             .execution_options(populate_existing=True))
    assert status == ExtractionStatus.PENDING.value


async def test_create_from_foreign_document(client, db):
    a, _ = await _contractor(db)
    doc_id = await _pending(db, a, {"customer": {"name": "Cust"}})
    b, hb = await _contractor(db)
    cb = await _customer(db, b)
    assert (await client.post("/api/invoices", json=_upload_body(cb.id, doc_id), headers=hb)).status_code == 404


async def test_create_without_document_is_draft(client, db):
    a, ha = await _contractor(db)
    inv_id = await _draft(client, ha, (await _customer(db, a)).id)
    assert (await client.get(f"/api/invoices/{inv_id}", headers=ha)).json()["status"] == "draft"


async def test_retry_failed_extraction(client, db, monkeypatch):
    from unittest.mock import AsyncMock, MagicMock

    from app.api import extraction
    a, ha = await _contractor(db)
    doc_id = await _pending(db, a, None)
    await db.execute(text(f"UPDATE extractions SET status = 'failed' WHERE document_id = {doc_id}"))
    await db.commit()

    monkeypatch.setattr(extraction, "_extract_text", lambda *_: "invoice text")
    model = MagicMock()
    model.AsyncAnthropic.return_value.messages.create = AsyncMock(
        return_value=MagicMock(content=[MagicMock(text='{"due_date": "2026-12-30"}')]))
    monkeypatch.setattr(extraction, "anthropic", model)

    resp = await client.post(f"/api/documents/{doc_id}/extract", headers=ha)
    assert resp.status_code == 201
    assert resp.json()["status"] == "pending"
    assert resp.json()["extracted_data"]["due_date"] == "2026-12-30"
    assert await db.scalar(select(func.count()).select_from(Extraction)
                           .where(Extraction.document_id == doc_id)) == 1
    prompt = model.AsyncAnthropic.return_value.messages.create.call_args.kwargs["messages"][0]["content"]
    for field in ("issue_date", "due_date", "billing_period_start", "billing_period_end", "notes"):
        assert field in prompt
    # A pending one is not re-run.
    assert (await client.post(f"/api/documents/{doc_id}/extract", headers=ha)).status_code == 409


async def test_add_customer(client, db):
    a, ha = await _contractor(db)
    await _customer(db, a, name="Acme Ltd")
    resp = await client.post("/api/customers", json={"name": "  Beta GmbH ", "email": "b@x.com",
                                                     "address": "Berlin"}, headers=ha)
    assert resp.status_code == 201
    assert resp.json()["name"] == "Beta GmbH" and resp.json()["address"] == "Berlin"
    assert (await client.post("/api/customers", json={"name": " acme ltd "}, headers=ha)).status_code == 409
    for bad in ("   ", "A" * 256):
        assert (await client.post("/api/customers", json={"name": bad}, headers=ha)).status_code == 422
    names = [c["name"] for c in (await client.get("/api/customers", headers=ha)).json()]
    assert names == ["Acme Ltd", "Beta GmbH"]
    # Another Contractor may have the same name.
    _, hb = await _contractor(db)
    assert (await client.post("/api/customers", json={"name": "Acme Ltd"}, headers=hb)).status_code == 201


# ---------- CR-17: edit Approved invoices, delete invoices, wire details ----------

WIRE = {"beneficiary_name": "Alice Freelance", "beneficiary_address": "1 Main St, Berlin",
        "bank_name": "Deutsche Bank", "bank_address": "Taunusanlage 12, Frankfurt",
        "account_number": "DE89370400440532013000", "swift_bic": "DEUTDEFF",
        "routing_number": "021000021", "payment_reference": "INV-0001"}


def _pdf_text(path):
    import pdfplumber
    with pdfplumber.open(path) as pdf:
        return "\n".join(p.extract_text() for p in pdf.pages)


@pytest.fixture
def uploads(tmp_path, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    return tmp_path


async def test_wire_details_round_trip(client, db):
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    resp = await client.post("/api/invoices", json={**_invoice_body(c.id), "wire_details": WIRE}, headers=ha)
    assert resp.status_code == 201 and resp.json()["wire_details"] == WIRE
    inv_id = resp.json()["id"]

    # Blank fields are dropped; all blank stores null.
    resp = await client.put(f"/api/invoices/{inv_id}", json={"wire_details": {"bank_name": " ", "swift_bic": "DEUTDEFF"}},
                            headers=ha)
    assert {k: v for k, v in resp.json()["wire_details"].items() if v} == {"swift_bic": "DEUTDEFF"}
    row = await db.scalar(select(Invoice).where(Invoice.id == inv_id).execution_options(populate_existing=True))
    assert row.wire_details == {"swift_bic": "DEUTDEFF"}
    resp = await client.put(f"/api/invoices/{inv_id}", json={"wire_details": {"bank_name": ""}}, headers=ha)
    assert resp.json()["wire_details"] is None

    resp = await client.put(f"/api/invoices/{inv_id}", json={"wire_details": {"swift_bic": "TOO-LONG-SWIFT"}}, headers=ha)
    assert resp.status_code == 422


async def test_update_clears_optional_fields(client, db):
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    body = {**_invoice_body(c.id), "notes": "Thanks", "billing_period_start": "2026-11-01",
            "billing_period_end": "2026-11-30", "wire_details": WIRE}
    inv_id = (await client.post("/api/invoices", json=body, headers=ha)).json()["id"]
    resp = await client.put(f"/api/invoices/{inv_id}", headers=ha, json={
        "notes": None, "billing_period_start": None, "billing_period_end": None, "wire_details": None})
    out = resp.json()
    assert (out["notes"], out["billing_period_start"], out["billing_period_end"], out["wire_details"]) == (
        None, None, None, None)
    # Fields left out of the body stay as they were.
    assert out["issue_date"] == "2026-12-01" and out["line_items"][0]["description"] == "Work"


async def test_edit_approved_rerenders_pdf(client, db, uploads):
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    inv_id = await _draft(client, ha, c.id)
    assert (await client.post(f"/api/invoices/{inv_id}/approve", headers=ha)).status_code == 200

    resp = await client.put(f"/api/invoices/{inv_id}", headers=ha, json={
        "wire_details": WIRE, "notes": "Edited after approval",
        "line_items": [{"description": "Design", "quantity": 3, "unit_price": 200}]})
    assert resp.status_code == 200
    out = resp.json()
    assert out["status"] == "approved" and out["total_amount"] == 600
    text_ = _pdf_text(uploads / "invoices" / f"{inv_id}.pdf")
    for expected in ("Design", "Total: 600.00 USD", "Edited after approval", "Wire details",
                     "Beneficiary: Alice Freelance", "SWIFT/BIC: DEUTDEFF", "Routing (ABA): 021000021",
                     "Account / IBAN: DE89370400440532013000", "Reference: INV-0001"):
        assert expected in text_


async def test_sent_invoice_cannot_be_edited_or_deleted(client, db, uploads, monkeypatch):
    from app.api import invoices
    monkeypatch.setattr(invoices, "_smtp_send", lambda msg: None)
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    inv_id = await _draft(client, ha, c.id)
    await client.post(f"/api/invoices/{inv_id}/approve", headers=ha)
    assert (await client.post(f"/api/invoices/{inv_id}/send", headers=ha)).status_code == 200

    resp = await client.put(f"/api/invoices/{inv_id}", json={"notes": "x"}, headers=ha)
    assert resp.status_code == 409 and resp.json()["detail"] == "Sent invoices can't be edited"
    resp = await client.delete(f"/api/invoices/{inv_id}", headers=ha)
    assert resp.status_code == 409 and resp.json()["detail"] == "Sent invoices can't be deleted"
    assert (await client.get(f"/api/invoices/{inv_id}", headers=ha)).status_code == 200


async def test_delete_draft_and_approved(client, db, uploads):
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    draft_id = await _draft(client, ha, c.id)
    approved_id = (await client.post("/api/invoices", json={**_invoice_body(c.id), "due_date": "2027-01-15"},
                                     headers=ha)).json()["id"]
    await client.post(f"/api/invoices/{approved_id}/approve", headers=ha)
    pdf = uploads / "invoices" / f"{approved_id}.pdf"
    assert pdf.exists()

    _, hb = await _contractor(db)
    assert (await client.delete(f"/api/invoices/{draft_id}", headers=hb)).status_code == 404

    for inv_id in (draft_id, approved_id):
        assert (await client.delete(f"/api/invoices/{inv_id}", headers=ha)).status_code == 204
        assert (await client.get(f"/api/invoices/{inv_id}", headers=ha)).status_code == 404
    assert not pdf.exists()
    assert (await db.scalar(text(f"SELECT count(*) FROM line_items WHERE invoice_id IN ({draft_id}, {approved_id})"))) == 0
    assert (await client.get("/api/invoices", headers=ha)).json() == []


async def test_deleted_number_is_not_reused(client, db):
    a, ha = await _contractor(db)
    c = await _customer(db, a)
    ids = []
    for day in ("10", "11", "12"):
        resp = await client.post("/api/invoices", json={**_invoice_body(c.id), "due_date": f"2027-01-{day}"}, headers=ha)
        ids.append(resp.json()["id"])
    await client.delete(f"/api/invoices/{ids[1]}", headers=ha)  # INV-0002
    await client.delete(f"/api/invoices/{ids[2]}", headers=ha)  # INV-0003, the highest
    resp = await client.post("/api/invoices", json=_invoice_body(c.id), headers=ha)
    assert resp.status_code == 201 and resp.json()["invoice_number"] == "INV-0004"


async def test_recurring_copies_wire_and_skips_deleted_period(client, db):
    await _only_new_schedules_due(db)
    a, ha = await _contractor(db)
    inv_id = await _recurring_source(client, db, ha, a, wire_details=WIRE)
    s = (await client.post("/api/recurring-schedules",
                           json={"invoice_id": inv_id, "interval_months": 1}, headers=ha)).json()
    engine = create_async_engine(URL, poolclass=pool.NullPool)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        assert await generate_due(sessions, datetime(2027, 3, 2)) == 1  # February
        feb = (await client.get("/api/invoices", headers=ha)).json()[0]
        assert (await client.get(f"/api/invoices/{feb['id']}", headers=ha)).json()["wire_details"] == {
            **WIRE, "payment_reference": None}
        assert (await client.delete(f"/api/invoices/{feb['id']}", headers=ha)).status_code == 204
        # March's run copies January and bills March, not the deleted February.
        assert await generate_due(sessions, datetime(2027, 4, 2)) == 1
    finally:
        await engine.dispose()
    periods = [r.billing_period_start for r in await db.scalars(
        select(Invoice).where(Invoice.recurring_schedule_id == s["id"]).order_by(Invoice.billing_period_start)
        .execution_options(populate_existing=True))]
    assert periods == [date(2027, 1, 1), date(2027, 3, 1)]


async def test_schedule_with_no_invoices_left_pauses(client, db):
    await _only_new_schedules_due(db)
    a, ha = await _contractor(db)
    inv_id = await _recurring_source(client, db, ha, a)
    s = (await client.post("/api/recurring-schedules",
                           json={"invoice_id": inv_id, "interval_months": 1}, headers=ha)).json()
    assert (await client.delete(f"/api/invoices/{inv_id}", headers=ha)).status_code == 204
    engine = create_async_engine(URL, poolclass=pool.NullPool)
    try:
        assert await generate_due(async_sessionmaker(engine, expire_on_commit=False), datetime(2027, 4, 2)) == 0
    finally:
        await engine.dispose()
    sched = (await client.get("/api/recurring-schedules", headers=ha)).json()
    assert [(x["id"], x["is_active"]) for x in sched] == [(s["id"], False)]
