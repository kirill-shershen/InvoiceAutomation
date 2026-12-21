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
from sqlalchemy import pool, select, text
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
    assert (await db.scalar(text("SELECT version_num FROM alembic_version"))) == "0008"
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
