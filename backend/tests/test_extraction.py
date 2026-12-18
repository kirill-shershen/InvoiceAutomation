import pytest
from unittest.mock import patch, AsyncMock, MagicMock
from datetime import datetime

from app.database import get_db
from app.main import app
from app.models import Contractor, Customer, Document, Extraction, ExtractionStatus, Template


class FakeSession:
    def __init__(self):
        self._docs: dict[int, Document] = {}
        self._extractions: dict[int, Extraction] = {}
        self._customers: dict[int, Customer] = {}
        self._templates: dict[int, Template] = {}
        self._contractor: Contractor | None = None
        self._next_id = 100
        self._last_added = None

    async def scalar(self, stmt):
        compiled = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        if "customers" in compiled:
            for c in self._customers.values():
                if str(c.contractor_id) in compiled:
                    return c
            return None
        if "extractions" in compiled:
            for e in self._extractions.values():
                if str(e.document_id) in compiled:
                    return e
            return None
        if "documents" in compiled:
            for d in self._docs.values():
                if str(d.id) in compiled and str(d.contractor_id) in compiled:
                    return d
            return None
        return None

    async def execute(self, stmt):
        return self

    def scalars(self):
        return list(self._docs.values())

    def add(self, obj):
        obj.id = self._next_id
        obj.created_at = datetime.utcnow()
        self._next_id += 1
        self._last_added = obj
        if isinstance(obj, Extraction):
            self._extractions[obj.id] = obj
        elif isinstance(obj, Customer):
            self._customers[obj.id] = obj
        elif isinstance(obj, Template):
            self._templates[obj.id] = obj

    async def commit(self):
        pass

    async def flush(self):
        pass

    async def refresh(self, obj):
        pass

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


def _add_contractor(session):
    c = Contractor(id=1, email="a@b.com", name="Alice", password_hash="x")
    session._contractor = c
    return c


@pytest.mark.asyncio
async def test_extract_document_not_found(client, _override_db):
    _add_contractor(_override_db)
    resp = await client.post("/api/documents/999/extract", headers=_auth_headers())
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_extract_already_exists(client, _override_db):
    _add_contractor(_override_db)
    doc = Document(id=1, contractor_id=1, filename="test.pdf",
                   content_type="application/pdf", storage_path="1/test.pdf")
    _override_db._docs[1] = doc
    _override_db._extractions[1] = Extraction(
        id=1, document_id=1, status=ExtractionStatus.PENDING, extracted_data={}
    )
    resp = await client.post("/api/documents/1/extract", headers=_auth_headers())
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_extract_success(client, _override_db):
    _add_contractor(_override_db)
    doc = Document(id=1, contractor_id=1, filename="test.docx",
                   content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                   storage_path="1/test.docx")
    _override_db._docs[1] = doc

    with patch("app.api.extraction._extract_text", return_value="invoice text"), \
         patch("app.api.extraction.anthropic") as mock_anthropic:
        mock_client = AsyncMock()
        mock_response = MagicMock()
        mock_response.content = [MagicMock(text='{"customer": {"name": "Acme"}, "line_items": []}')]
        mock_client.messages.create = AsyncMock(return_value=mock_response)
        mock_anthropic.AsyncAnthropic.return_value = mock_client

        resp = await client.post("/api/documents/1/extract", headers=_auth_headers())

    assert resp.status_code == 201
    data = resp.json()
    assert data["status"] == "pending"
    assert data["extracted_data"]["customer"]["name"] == "Acme"


@pytest.mark.asyncio
async def test_extract_llm_failure(client, _override_db):
    _add_contractor(_override_db)
    doc = Document(id=1, contractor_id=1, filename="test.pdf",
                   content_type="application/pdf", storage_path="1/test.pdf")
    _override_db._docs[1] = doc

    with patch("app.api.extraction._extract_text", return_value="text"), \
         patch("app.api.extraction.anthropic") as mock_anthropic:
        mock_anthropic.AsyncAnthropic.side_effect = Exception("API error")

        resp = await client.post("/api/documents/1/extract", headers=_auth_headers())

    assert resp.status_code == 502


@pytest.mark.asyncio
async def test_get_extraction_not_found(client, _override_db):
    _add_contractor(_override_db)
    doc = Document(id=1, contractor_id=1, filename="test.pdf",
                   content_type="application/pdf", storage_path="1/test.pdf")
    _override_db._docs[1] = doc

    resp = await client.get("/api/documents/1/extraction", headers=_auth_headers())
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_get_extraction_success(client, _override_db):
    _add_contractor(_override_db)
    doc = Document(id=1, contractor_id=1, filename="test.pdf",
                   content_type="application/pdf", storage_path="1/test.pdf")
    _override_db._docs[1] = doc
    _override_db._extractions[1] = Extraction(
        id=1, document_id=1, status=ExtractionStatus.PENDING,
        extracted_data={"customer": {"name": "Acme"}},
        created_at=datetime.utcnow(),
    )

    resp = await client.get("/api/documents/1/extraction", headers=_auth_headers())
    assert resp.status_code == 200
    assert resp.json()["extracted_data"]["customer"]["name"] == "Acme"
    assert resp.json()["approved_at"] is None


def _setup_pending_extraction(session):
    _add_contractor(session)
    doc = Document(id=1, contractor_id=1, filename="test.pdf",
                   content_type="application/pdf", storage_path="1/test.pdf")
    session._docs[1] = doc
    ext = Extraction(
        id=1, document_id=1, status=ExtractionStatus.PENDING,
        extracted_data={"customer": {"name": "Acme", "email": "a@b.com"}, "sender": {"name": "Me"}, "service_description": "Consulting"},
        created_at=datetime.utcnow(),
    )
    session._extractions[1] = ext
    return ext


@pytest.mark.asyncio
async def test_update_extraction_success(client, _override_db):
    _setup_pending_extraction(_override_db)
    resp = await client.put(
        "/api/documents/1/extraction",
        headers={**_auth_headers(), "Content-Type": "application/json"},
        json={"extracted_data": {"customer": {"name": "Updated"}}},
    )
    assert resp.status_code == 200
    assert resp.json()["extracted_data"]["customer"]["name"] == "Updated"


@pytest.mark.asyncio
async def test_update_extraction_already_approved(client, _override_db):
    _setup_pending_extraction(_override_db)
    _override_db._extractions[1].status = ExtractionStatus.APPROVED
    resp = await client.put(
        "/api/documents/1/extraction",
        headers={**_auth_headers(), "Content-Type": "application/json"},
        json={"extracted_data": {"customer": {"name": "Updated"}}},
    )
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_approve_extraction_success(client, _override_db):
    _setup_pending_extraction(_override_db)
    resp = await client.post("/api/documents/1/extraction/approve", headers=_auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body["extraction"]["status"] == "approved"
    assert body["extraction"]["approved_at"] is not None
    assert body["customer_id"] is not None
    assert body["template_id"] is not None


@pytest.mark.asyncio
async def test_approve_extraction_missing_customer_name(client, _override_db):
    _setup_pending_extraction(_override_db)
    _override_db._extractions[1].extracted_data = {"customer": {"name": None}}
    resp = await client.post("/api/documents/1/extraction/approve", headers=_auth_headers())
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_approve_extraction_not_pending(client, _override_db):
    _setup_pending_extraction(_override_db)
    _override_db._extractions[1].status = ExtractionStatus.APPROVED
    resp = await client.post("/api/documents/1/extraction/approve", headers=_auth_headers())
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_approve_extraction_reuses_existing_customer(client, _override_db):
    _setup_pending_extraction(_override_db)
    existing = Customer(id=50, contractor_id=1, name="Acme", email="old@acme.com")
    existing.created_at = datetime.utcnow()
    _override_db._customers[50] = existing
    resp = await client.post("/api/documents/1/extraction/approve", headers=_auth_headers())
    assert resp.status_code == 200
    assert resp.json()["customer_id"] == 50


@pytest.mark.asyncio
async def test_approve_extraction_saves_line_items_and_currency(client, _override_db):
    _setup_pending_extraction(_override_db)
    _override_db._extractions[1].extracted_data = {
        "customer": {"name": "Acme"},
        "currency": "eur",
        "line_items": [
            {"description": "Consulting", "quantity": "10", "unit_price": "1,500.50"},
            {"description": "Hosting", "quantity": None, "unit_price": "n/a"},
            {"description": "  ", "quantity": 1, "unit_price": 5},
            "junk",
        ],
    }
    resp = await client.post("/api/documents/1/extraction/approve", headers=_auth_headers())
    assert resp.status_code == 200
    template = _override_db._templates[resp.json()["template_id"]]
    assert template.static_fields["currency"] == "EUR"
    assert template.static_fields["line_items"] == [
        {"description": "Consulting", "quantity": 10.0, "unit_price": 1500.5},
        {"description": "Hosting", "quantity": 1.0, "unit_price": 0.0},
    ]
