import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from pydantic import BaseModel
from datetime import datetime
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import get_current_contractor
from app.config import settings
from app.database import get_db
from app.models import Contractor, Document, Extraction

router = APIRouter(prefix="/api/documents", tags=["documents"])

ALLOWED_TYPES = {
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}


class DocumentOut(BaseModel):
    id: int
    filename: str
    content_type: str
    uploaded_at: datetime
    extraction_status: str | None = None


@router.post("/upload", response_model=DocumentOut, status_code=201)
async def upload_document(
    file: UploadFile,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    if not file or not file.filename:
        raise HTTPException(422, "No file attached")
    if file.content_type not in ALLOWED_TYPES:
        raise HTTPException(422, "Unsupported file type")

    max_bytes = settings.upload_max_mb * 1024 * 1024
    contents = await file.read()
    if len(contents) > max_bytes:
        raise HTTPException(413, "File too large")

    dest_dir = Path(settings.upload_dir) / str(contractor.id)
    dest_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid.uuid4()}_{file.filename}"
    dest = dest_dir / stored_name
    dest.write_bytes(contents)

    storage_path = f"{contractor.id}/{stored_name}"
    doc = Document(
        contractor_id=contractor.id,
        filename=file.filename,
        content_type=file.content_type,
        storage_path=storage_path,
    )
    db.add(doc)
    await db.commit()
    await db.refresh(doc)
    return DocumentOut(
        id=doc.id,
        filename=doc.filename,
        content_type=doc.content_type,
        uploaded_at=doc.uploaded_at,
    )


@router.get("", response_model=list[DocumentOut])
async def list_documents(
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    from sqlalchemy.orm import selectinload

    result = await db.execute(
        select(Document)
        .options(selectinload(Document.extraction))
        .where(Document.contractor_id == contractor.id)
        .order_by(Document.uploaded_at.desc())
    )
    return [
        DocumentOut(
            id=d.id,
            filename=d.filename,
            content_type=d.content_type,
            uploaded_at=d.uploaded_at,
            extraction_status=d.extraction.status.value if d.extraction else None,
        )
        for d in result.scalars()
    ]
