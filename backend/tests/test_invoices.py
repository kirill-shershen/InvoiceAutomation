import pytest
from datetime import date, datetime
from decimal import Decimal

from app.database import get_db
from app.main import app
from app.models import (
    Contractor, Customer, Invoice, InvoiceStatus, LineItem, Template,
)


class FakeSession:
    def __init__(self):
        self._contractor: Contractor | None = None
        self._customers: dict[int, Customer] = {}
        self._templates: dict[int, Template] = {}
        self._invoices: dict[int, Invoice] = {}
        self._line_items: list[LineItem] = []
        self._next_id = 100
        self._deleted = []

    async def scalar(self, stmt):
        compiled = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        if "count" in compiled.lower() and "invoices" in compiled:
            return sum(1 for inv in self._invoices.values()
                       if str(inv.contractor_id) in compiled)
        if "invoices" in compiled and "line_items" not in compiled:
            for inv in self._invoices.values():
                if str(inv.id) in compiled and str(inv.contractor_id) in compiled:
                    return inv
            return None
        if "templates" in compiled:
            for t in self._templates.values():
                if str(t.customer_id) in compiled:
                    return t
            return None
        if "customers" in compiled:
            for c in self._customers.values():
                if str(c.id) in compiled:
                    return c
            return None
        return None

    async def execute(self, stmt):
        compiled = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        self._last_compiled = compiled
        return self

    def scalars(self):
        compiled = getattr(self, "_last_compiled", "")
        if "invoices" in compiled:
            return list(self._invoices.values())
        if "customers" in compiled:
            return [c for c in self._customers.values()
                    if str(c.contractor_id) in compiled]
        if "templates" in compiled:
            return list(self._templates.values())
        return []

    def add(self, obj):
        obj.id = self._next_id
        if not hasattr(obj, "created_at") or obj.created_at is None:
            if hasattr(obj, "created_at"):
                obj.created_at = datetime.utcnow()
        self._next_id += 1
        if isinstance(obj, Invoice):
            self._invoices[obj.id] = obj
            obj.line_items = []
        elif isinstance(obj, LineItem):
            self._line_items.append(obj)
            inv = self._invoices.get(obj.invoice_id)
            if inv and hasattr(inv, "line_items"):
                inv.line_items.append(obj)
        elif isinstance(obj, Customer):
            self._customers[obj.id] = obj

    async def delete(self, obj):
        self._deleted.append(obj)
        if isinstance(obj, LineItem):
            inv = self._invoices.get(obj.invoice_id)
            if inv and obj in inv.line_items:
                inv.line_items.remove(obj)

    async def commit(self):
        pass

    async def flush(self):
        pass

    async def rollback(self):
        pass

    async def refresh(self, obj):
        if isinstance(obj, Invoice) and obj.customer_id:
            cust = self._customers.get(obj.customer_id)
            if cust:
                obj.customer = cust

    async def get(self, model, pk):
        if model is Contractor and self._contractor and self._contractor.id == pk:
            return self._contractor
        return None


@pytest.fixture(autouse=True)
def _override_db():
    session = FakeSession()

    async def override():
        yield session

    app.dependency_overrides[get_db] = override
    yield session
    app.dependency_overrides.clear()


def _auth_headers():
    from app.api.auth import _make_token
    return {"Authorization": f"Bearer {_make_token(1)}"}


def _setup(session):
    c = Contractor(id=1, email="a@b.com", name="Alice", password_hash="x")
    session._contractor = c
    cust = Customer(id=10, contractor_id=1, name="Acme Corp", email="acme@example.com", address="123 Main St")
    cust.created_at = datetime.utcnow()
    session._customers[10] = cust
    return c, cust


@pytest.mark.asyncio
async def test_list_customers(client, _override_db):
    _setup(_override_db)
    resp = await client.get("/api/customers", headers=_auth_headers())
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["name"] == "Acme Corp"


@pytest.mark.asyncio
async def test_list_templates(client, _override_db):
    _setup(_override_db)
    t = Template(id=20, customer_id=10, name="Monthly invoice", static_fields={"sender": "Me"})
    t.created_at = datetime.utcnow()
    _override_db._templates[20] = t
    resp = await client.get("/api/templates?customer_id=10", headers=_auth_headers())
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["name"] == "Monthly invoice"


@pytest.mark.asyncio
async def test_list_templates_customer_not_found(client, _override_db):
    _setup(_override_db)
    resp = await client.get("/api/templates?customer_id=999", headers=_auth_headers())
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_create_invoice_customer_not_found(client, _override_db):
    _setup(_override_db)
    resp = await client.post("/api/invoices", headers={**_auth_headers(), "Content-Type": "application/json"}, json={
        "customer_id": 999,
        "issue_date": "2026-12-17",
        "due_date": "2027-01-17",
        "line_items": [{"description": "Work", "quantity": 1, "unit_price": 100}],
    })
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_create_invoice_success(client, _override_db):
    _setup(_override_db)
    resp = await client.post("/api/invoices", headers={**_auth_headers(), "Content-Type": "application/json"}, json={
        "customer_id": 10,
        "issue_date": "2026-12-17",
        "due_date": "2027-01-17",
        "line_items": [
            {"description": "Consulting", "quantity": 10, "unit_price": 150},
            {"description": "Travel", "quantity": 1, "unit_price": 500},
        ],
    })
    assert resp.status_code == 201
    data = resp.json()
    assert data["invoice_number"] == "INV-0001"
    assert data["customer_name"] == "Acme Corp"
    assert data["status"] == "draft"
    assert data["total_amount"] == 2000.0
    assert len(data["line_items"]) == 2


@pytest.mark.asyncio
async def test_list_invoices(client, _override_db):
    _, cust = _setup(_override_db)
    inv = Invoice(
        id=50, contractor_id=1, customer_id=10, invoice_number="INV-0001",
        status=InvoiceStatus.DRAFT, issue_date=date(2026, 12, 17),
        due_date=date(2027, 1, 17), total_amount=Decimal("1500.00"),
        currency="USD", created_at=datetime.utcnow(),
    )
    inv.customer = cust
    inv.line_items = []
    _override_db._invoices[50] = inv
    resp = await client.get("/api/invoices", headers=_auth_headers())
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["invoice_number"] == "INV-0001"


@pytest.mark.asyncio
async def test_get_invoice_not_found(client, _override_db):
    _setup(_override_db)
    resp = await client.get("/api/invoices/999", headers=_auth_headers())
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_get_invoice(client, _override_db):
    _, cust = _setup(_override_db)
    inv = Invoice(
        id=50, contractor_id=1, customer_id=10, invoice_number="INV-0001",
        status=InvoiceStatus.DRAFT, issue_date=date(2026, 12, 17),
        due_date=date(2027, 1, 17), total_amount=Decimal("1500.00"),
        currency="USD", created_at=datetime.utcnow(),
    )
    inv.customer = cust
    li = LineItem(id=60, invoice_id=50, description="Work", quantity=Decimal("10"), unit_price=Decimal("150"), line_total=Decimal("1500"))
    inv.line_items = [li]
    _override_db._invoices[50] = inv
    resp = await client.get("/api/invoices/50", headers=_auth_headers())
    assert resp.status_code == 200
    data = resp.json()
    assert data["invoice_number"] == "INV-0001"
    assert len(data["line_items"]) == 1
    assert data["line_items"][0]["line_total"] == 1500.0


@pytest.mark.asyncio
async def test_update_non_draft_invoice(client, _override_db):
    _, cust = _setup(_override_db)
    inv = Invoice(
        id=50, contractor_id=1, customer_id=10, invoice_number="INV-0001",
        status=InvoiceStatus.APPROVED, issue_date=date(2026, 12, 17),
        due_date=date(2027, 1, 17), total_amount=Decimal("1500.00"),
        currency="USD", created_at=datetime.utcnow(),
    )
    inv.customer = cust
    inv.line_items = []
    _override_db._invoices[50] = inv
    resp = await client.put("/api/invoices/50", headers={**_auth_headers(), "Content-Type": "application/json"}, json={
        "notes": "Updated",
    })
    assert resp.status_code == 409


def _invoice(session, cust, status=InvoiceStatus.DRAFT, template=None):
    inv = Invoice(
        id=50, contractor_id=1, customer_id=10, invoice_number="INV-0001",
        status=status.value, issue_date=date(2026, 12, 17),
        due_date=date(2027, 1, 17), total_amount=Decimal("1500.00"),
        currency="USD", created_at=datetime.utcnow(),
    )
    inv.customer = cust
    inv.template = template
    inv.line_items = [LineItem(id=60, invoice_id=50, description="Consulting", quantity=Decimal("10"),
                               unit_price=Decimal("150"), line_total=Decimal("1500"))]
    session._invoices[50] = inv
    return inv


@pytest.fixture
def uploads(tmp_path, monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    return tmp_path


@pytest.fixture
def outbox(monkeypatch):
    from app.api import invoices
    sent = []
    monkeypatch.setattr(invoices, "_smtp_send", sent.append)
    return sent


@pytest.mark.asyncio
async def test_approve_renders_pdf(client, _override_db, uploads):
    _, cust = _setup(_override_db)
    t = Template(id=20, customer_id=10, name="T", static_fields={
        "sender": {"name": "Alice Freelance", "email": "alice@x.com",
                   "bank_details": {"iban": "DE001234"}},
        "payment_terms": "Net 30",
    })
    inv = _invoice(_override_db, cust, template=t)
    resp = await client.post("/api/invoices/50/approve", headers=_auth_headers())
    assert resp.status_code == 200
    assert resp.json()["status"] == "approved"
    assert inv.pdf_path == str(uploads / "invoices" / "50.pdf")

    import pdfplumber
    with pdfplumber.open(inv.pdf_path) as pdf:
        text = pdf.pages[0].extract_text()
    for expected in ("Invoice INV-0001", "Alice Freelance", "Acme Corp", "Consulting",
                     "Total: 1,500.00 USD", "Iban: DE001234", "Terms: Net 30"):
        assert expected in text


@pytest.mark.asyncio
async def test_approve_non_draft(client, _override_db, uploads):
    _, cust = _setup(_override_db)
    _invoice(_override_db, cust, status=InvoiceStatus.APPROVED)
    resp = await client.post("/api/invoices/50/approve", headers=_auth_headers())
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_pdf_of_draft(client, _override_db):
    _, cust = _setup(_override_db)
    _invoice(_override_db, cust)
    resp = await client.get("/api/invoices/50/pdf", headers=_auth_headers())
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_pdf_download(client, _override_db, uploads):
    _, cust = _setup(_override_db)
    _invoice(_override_db, cust)
    await client.post("/api/invoices/50/approve", headers=_auth_headers())
    resp = await client.get("/api/invoices/50/pdf", headers=_auth_headers())
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/pdf"
    assert resp.content.startswith(b"%PDF")


@pytest.mark.asyncio
async def test_send_draft(client, _override_db, outbox):
    _, cust = _setup(_override_db)
    _invoice(_override_db, cust)
    resp = await client.post("/api/invoices/50/send", headers=_auth_headers())
    assert resp.status_code == 409
    assert outbox == []


@pytest.mark.asyncio
async def test_send_approved(client, _override_db, uploads, outbox):
    _, cust = _setup(_override_db)
    _invoice(_override_db, cust)
    await client.post("/api/invoices/50/approve", headers=_auth_headers())
    resp = await client.post("/api/invoices/50/send", headers=_auth_headers())
    assert resp.status_code == 200
    assert resp.json()["status"] == "sent"
    assert resp.json()["sent_at"]
    [msg] = outbox
    assert msg["To"] == "acme@example.com"
    assert msg["Reply-To"] == "a@b.com"
    [att] = list(msg.iter_attachments())
    assert att.get_filename() == "INV-0001.pdf"
    assert att.get_content().startswith(b"%PDF")

    resp = await client.post("/api/invoices/50/send", headers=_auth_headers())
    assert resp.status_code == 409
    assert len(outbox) == 1


@pytest.mark.asyncio
async def test_send_smtp_failure(client, _override_db, uploads, monkeypatch, caplog):
    from app.api import invoices

    def fail(msg):
        raise ConnectionRefusedError("connection refused")

    monkeypatch.setattr(invoices, "_smtp_send", fail)
    _, cust = _setup(_override_db)
    inv = _invoice(_override_db, cust)
    await client.post("/api/invoices/50/approve", headers=_auth_headers())
    resp = await client.post("/api/invoices/50/send", headers=_auth_headers())
    assert resp.status_code == 502
    assert inv.status == "approved"
    assert inv.sent_at is None
    assert "invoice_id=50 to=acme@example.com" in caplog.text


@pytest.mark.asyncio
async def test_send_customer_without_email(client, _override_db, uploads, outbox):
    _, cust = _setup(_override_db)
    cust.email = ""
    _invoice(_override_db, cust)
    await client.post("/api/invoices/50/approve", headers=_auth_headers())
    resp = await client.post("/api/invoices/50/send", headers=_auth_headers())
    assert resp.status_code == 422
    assert outbox == []
