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
from app.models import Contractor, Document, Extraction, ExtractionStatus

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
- field_classification: { static: [...field names...], dynamic: [...field names...] }
  static = same across invoices for this customer (sender, customer, payment_terms, bank_details)
  dynamic = changes each billing period (line_items, service_description, dates)

Use null for fields not found in the document.

Document text:
"""


class ExtractionOut(BaseModel):
    id: int
    document_id: int
    status: str
    extracted_data: dict | None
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
        raise HTTPException(409, "Extraction already exists")

    file_path = Path(settings.upload_dir) / doc.storage_path
    try:
        text = _extract_text(file_path, doc.content_type)
    except Exception:
        raise HTTPException(500, "Failed to read document")

    try:
        client = anthropic.AsyncAnthropic(api_key=settings.llm_api_key)
        response = await client.messages.create(
            model="claude-sonnet-4-20250514",
            max_tokens=4096,
            messages=[{"role": "user", "content": EXTRACTION_PROMPT + text}],
        )
        data = _parse_json_response(response.content[0].text)
    except Exception:
        extraction = Extraction(
            document_id=document_id,
            status=ExtractionStatus.FAILED,
            extracted_data=None,
        )
        db.add(extraction)
        await db.commit()
        await db.refresh(extraction)
        raise HTTPException(502, "LLM extraction failed")

    extraction = Extraction(
        document_id=document_id,
        status=ExtractionStatus.PENDING,
        extracted_data=data,
    )
    db.add(extraction)
    await db.commit()
    await db.refresh(extraction)
    return ExtractionOut(
        id=extraction.id,
        document_id=extraction.document_id,
        status=extraction.status.value,
        extracted_data=extraction.extracted_data,
        created_at=extraction.created_at,
    )


@router.get("/{document_id}/extraction", response_model=ExtractionOut)
async def get_extraction(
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

    extraction = await db.scalar(
        select(Extraction).where(Extraction.document_id == document_id)
    )
    if not extraction:
        raise HTTPException(404, "Extraction not found")

    return ExtractionOut(
        id=extraction.id,
        document_id=extraction.document_id,
        status=extraction.status.value,
        extracted_data=extraction.extracted_data,
        created_at=extraction.created_at,
    )
