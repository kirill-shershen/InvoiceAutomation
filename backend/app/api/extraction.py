import json
import re
from pathlib import Path

import anthropic
import pdfplumber
from docx import Document as DocxDocument
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from datetime import datetime
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import get_current_contractor
from app.config import settings
from app.database import get_db
from app.models import Contractor, Customer, Document, Extraction, ExtractionStatus, Template

router = APIRouter(prefix="/api/documents", tags=["extraction"])

EXTRACTION_PROMPT = """Extract structured invoice data from the following document text.
Return ONLY a JSON object (no markdown, no explanation) with these fields:

- customer: { name, email, address } — the person or company being billed
- sender: { name, email, address, bank_details } — the invoice sender
- service_description: brief description of the services
- line_items: [ { description, quantity, unit_price } ] — each billable line
- payment_terms: the payment terms (e.g. "Net 30")
- contract_reference: any contract or SOW reference number
- currency: 3-letter currency code
- issue_date, due_date: the invoice's issue and due dates, as YYYY-MM-DD
- billing_period_start, billing_period_end: the period the invoice bills for, as YYYY-MM-DD
- notes: any free-text note printed on the invoice
- field_classification: { static: [...field names...], dynamic: [...field names...] }
  static = same across invoices for this customer (sender, customer, payment_terms, bank_details)
  dynamic = changes each billing period (line_items, service_description, dates)

Use null for fields not found in the document.

Document text:
"""


class ExtractionUpdate(BaseModel):
    extracted_data: dict


class ExtractionOut(BaseModel):
    id: int
    document_id: int
    status: str
    extracted_data: dict | None
    approved_at: datetime | None = None
    created_at: datetime


def _extract_text(file_path: Path, content_type: str) -> str:
    if "wordprocessingml" in content_type:
        doc = DocxDocument(str(file_path))
        parts = []
        for para in doc.paragraphs:
            if para.text.strip():
                parts.append(para.text)
        for table in doc.tables:
            for row in table.rows:
                cells = [c.text.strip() for c in row.cells if c.text.strip()]
                if cells:
                    parts.append(" | ".join(cells))
        return "\n".join(parts)
    with pdfplumber.open(str(file_path)) as pdf:
        return "\n".join(page.extract_text() or "" for page in pdf.pages)


def _parse_json_response(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"```(?:json)?\s*\n(.*?)\n```", text, re.DOTALL)
        if match:
            return json.loads(match.group(1))
        raise


@router.post("/{document_id}/extract", response_model=ExtractionOut, status_code=201)
async def extract_document(
    document_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    doc = await db.scalar(
        select(Document).where(
            Document.id == document_id,
            Document.contractor_id == contractor.id,
        )
    )
    if not doc:
        raise HTTPException(404, "Document not found")

    existing = await db.scalar(
        select(Extraction).where(Extraction.document_id == document_id)
    )
    if existing:
        if existing.status != ExtractionStatus.FAILED.value:
            raise HTTPException(409, "Extraction already exists")
        await db.delete(existing)  # retry: keeps one Extraction per Document
        await db.flush()

    file_path = Path(settings.upload_dir) / doc.storage_path
    try:
        text = _extract_text(file_path, doc.content_type)
    except Exception:
        raise HTTPException(500, "Failed to read document")

    try:
        client = anthropic.AsyncAnthropic(api_key=settings.llm_api_key)
        response = await client.messages.create(
            model="claude-sonnet-5-5",
            max_tokens=4096,
            messages=[{"role": "user", "content": EXTRACTION_PROMPT + text}],
        )
        data = _parse_json_response(response.content[0].text)
    except Exception as exc:
        import traceback
        traceback.print_exc()
        extraction = Extraction(
            document_id=document_id,
            status=ExtractionStatus.FAILED.value,
            extracted_data=None,
        )
        db.add(extraction)
        await db.commit()
        await db.refresh(extraction)
        raise HTTPException(502, f"LLM extraction failed: {exc}")

    extraction = Extraction(
        document_id=document_id,
        status=ExtractionStatus.PENDING.value,
        extracted_data=data,
    )
    db.add(extraction)
    await db.commit()
    await db.refresh(extraction)
    return _extraction_out(extraction)


def _extraction_out(extraction: Extraction) -> ExtractionOut:
    return ExtractionOut(
        id=extraction.id,
        document_id=extraction.document_id,
        status=extraction.status,
        extracted_data=extraction.extracted_data,
        approved_at=extraction.approved_at,
        created_at=extraction.created_at,
    )


async def _get_owned_extraction(
    document_id: int, contractor: Contractor, db: AsyncSession
) -> Extraction:
    doc = await db.scalar(
        select(Document).where(
            Document.id == document_id,
            Document.contractor_id == contractor.id,
        )
    )
    if not doc:
        raise HTTPException(404, "Document not found")
    extraction = await db.scalar(
        select(Extraction).where(Extraction.document_id == document_id)
    )
    if not extraction:
        raise HTTPException(404, "Extraction not found")
    return extraction



@router.get("/{document_id}/extraction", response_model=ExtractionOut)
async def get_extraction(
    document_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    extraction = await _get_owned_extraction(document_id, contractor, db)
    return _extraction_out(extraction)


@router.put("/{document_id}/extraction", response_model=ExtractionOut)
async def update_extraction(
    document_id: int,
    body: ExtractionUpdate,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    extraction = await _get_owned_extraction(document_id, contractor, db)
    if extraction.status != ExtractionStatus.PENDING.value:
        raise HTTPException(409, "Extraction already approved")
    extraction.extracted_data = body.extracted_data
    await db.commit()
    await db.refresh(extraction)
    return _extraction_out(extraction)


def _num(value, default: float) -> float:
    try:
        return float(str(value).replace(",", ""))
    except (TypeError, ValueError):
        return default


def _template_line_items(items) -> list[dict]:
    """Extracted line items as rows the invoice form can pre-fill."""
    if not isinstance(items, list):
        return []
    return [
        {
            "description": str(item["description"]).strip(),
            "quantity": _num(item.get("quantity"), 1),
            "unit_price": _num(item.get("unit_price"), 0),
        }
        for item in items
        if isinstance(item, dict) and str(item.get("description") or "").strip()
    ]


def template_from_extraction(data: dict, customer_id: int, line_items=None, currency=None) -> Template:
    """Template from an Extraction's static fields; line_items/currency override the extracted ones."""
    static_fields = {}
    for key in ("sender", "customer", "payment_terms", "bank_details", "contract_reference"):
        if key in data:
            static_fields[key] = data[key]
    static_fields["line_items"] = _template_line_items(
        data.get("line_items") if line_items is None else line_items)
    currency = data.get("currency") if currency is None else currency
    if isinstance(currency, str) and len(currency.strip()) == 3:
        static_fields["currency"] = currency.strip().upper()
    return Template(
        customer_id=customer_id,
        name=str(data.get("service_description") or "Untitled")[:255],
        static_fields=static_fields,
    )


class ApproveOut(BaseModel):
    extraction: ExtractionOut
    customer_id: int
    template_id: int


@router.post("/{document_id}/extraction/approve", response_model=ApproveOut)
async def approve_extraction(
    document_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    extraction = await _get_owned_extraction(document_id, contractor, db)
    if extraction.status != ExtractionStatus.PENDING.value:
        raise HTTPException(409, "Extraction is not pending")

    data = extraction.extracted_data or {}
    customer_data = data.get("customer")
    if not isinstance(customer_data, dict):
        customer_data = {}
    customer_name = customer_data.get("name")
    if not customer_name or not isinstance(customer_name, str):
        raise HTTPException(422, "Customer name is required")
    if len(customer_name) > 255:
        raise HTTPException(422, "Customer name is too long")

    existing_customer = await db.scalar(
        select(Customer).where(
            Customer.contractor_id == contractor.id,
            Customer.name == customer_name,
        )
    )
    if existing_customer:
        customer = existing_customer
    else:
        customer = Customer(
            contractor_id=contractor.id,
            name=customer_name,
            email=customer_data.get("email") or "",
            address=customer_data.get("address"),
        )
        db.add(customer)
        await db.flush()

    template = template_from_extraction(data, customer.id)
    db.add(template)

    extraction.status = ExtractionStatus.APPROVED.value
    extraction.approved_at = datetime.utcnow()

    await db.commit()
    await db.refresh(extraction)
    await db.refresh(template)

    return ApproveOut(
        extraction=_extraction_out(extraction),
        customer_id=customer.id,
        template_id=template.id,
    )
