import asyncio
import logging
import smtplib
from datetime import date, datetime
from email.message import EmailMessage
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.auth import get_current_contractor
from app.api.extraction import template_from_extraction
from app.config import settings
from app.database import get_db
from app.invoice_pdf import render_invoice_pdf
from app.models import (
    Contractor,
    Customer,
    Document,
    Extraction,
    ExtractionStatus,
    Invoice,
    InvoiceStatus,
    LineItem,
    Template,
)

router = APIRouter(prefix="/api/invoices", tags=["invoices"])
log = logging.getLogger(__name__)


class LineItemIn(BaseModel):
    description: str
    quantity: float
    unit_price: float


class LineItemOut(BaseModel):
    id: int
    description: str
    quantity: float
    unit_price: float
    line_total: float


class WireDetails(BaseModel):
    """Where the Customer wires the money. Every field is optional free text."""
    beneficiary_name: str | None = Field(None, max_length=255)
    beneficiary_address: str | None = Field(None, max_length=500)
    bank_name: str | None = Field(None, max_length=255)
    bank_address: str | None = Field(None, max_length=500)
    account_number: str | None = Field(None, max_length=64)  # account number or IBAN
    swift_bic: str | None = Field(None, max_length=11)
    routing_number: str | None = Field(None, max_length=9)  # ABA
    payment_reference: str | None = Field(None, max_length=255)


def _wire_json(w: WireDetails | None) -> dict | None:
    """Trimmed non-empty fields, or None when nothing is filled in."""
    if w is None:
        return None
    d = {k: v.strip() for k, v in w.model_dump().items() if v and v.strip()}
    return d or None


class InvoiceCreate(BaseModel):
    customer_id: int
    document_id: int | None = None
    template_id: int | None = None
    billing_period_start: date | None = None
    billing_period_end: date | None = None
    issue_date: date
    due_date: date
    currency: str = "USD"
    notes: str | None = None
    wire_details: WireDetails | None = None
    line_items: list[LineItemIn]


class InvoiceUpdate(BaseModel):
    customer_id: int | None = None
    template_id: int | None = None
    billing_period_start: date | None = None
    billing_period_end: date | None = None
    issue_date: date | None = None
    due_date: date | None = None
    currency: str | None = None
    notes: str | None = None
    wire_details: WireDetails | None = None
    line_items: list[LineItemIn] | None = None


class InvoiceOut(BaseModel):
    id: int
    invoice_number: str
    customer_id: int
    customer_name: str
    template_id: int | None
    recurring_schedule_id: int | None
    status: str
    billing_period_start: date | None
    billing_period_end: date | None
    issue_date: date
    due_date: date
    currency: str
    notes: str | None
    wire_details: WireDetails | None
    total_amount: float
    line_items: list[LineItemOut]
    sent_at: datetime | None
    created_at: datetime


class InvoiceListOut(BaseModel):
    id: int
    invoice_number: str
    customer_name: str
    template_id: int | None
    recurring_schedule_id: int | None
    billing_period_end: date | None
    status: str
    total_amount: float
    issue_date: date
    due_date: date
    sent_at: datetime | None
    created_at: datetime


def _build_line_items(items_in: list[LineItemIn], invoice_id: int = 0) -> tuple[list[LineItem], float]:
    line_items = []
    total = 0.0
    for item in items_in:
        line_total = round(item.quantity * item.unit_price, 2)
        total += line_total
        line_items.append(LineItem(
            invoice_id=invoice_id,
            description=item.description,
            quantity=item.quantity,
            unit_price=item.unit_price,
            line_total=line_total,
        ))
    return line_items, round(total, 2)


async def _get_owned_invoice(
    invoice_id: int, contractor: Contractor, db: AsyncSession, lock: bool = False
) -> Invoice:
    stmt = (
        select(Invoice)
        .options(selectinload(Invoice.line_items), selectinload(Invoice.customer),
                 selectinload(Invoice.template))
        .where(Invoice.id == invoice_id, Invoice.contractor_id == contractor.id)
        .execution_options(populate_existing=True)
    )
    invoice = await db.scalar(stmt.with_for_update(of=Invoice) if lock else stmt)
    if not invoice:
        raise HTTPException(404, "Invoice not found")
    return invoice


async def _check_refs(
    customer_id: int, template_id: int | None, contractor: Contractor, db: AsyncSession
) -> None:
    customer = await db.scalar(
        select(Customer).where(Customer.id == customer_id, Customer.contractor_id == contractor.id)
    )
    if not customer:
        raise HTTPException(404, "Customer not found")
    if template_id is None:
        return
    template = await db.scalar(
        select(Template)
        .join(Customer, Template.customer_id == Customer.id)
        .where(Template.id == template_id, Customer.contractor_id == contractor.id)
    )
    if not template:
        raise HTTPException(404, "Template not found")
    if template.customer_id != customer_id:
        raise HTTPException(422, "Template does not belong to the customer")


async def _check_duplicate(db: AsyncSession, inv: Invoice) -> None:
    """Refuse an Invoice matching another of the Contractor's on Customer, Billing Period and total."""
    if inv.billing_period_start is None or inv.billing_period_end is None:
        return
    # ponytail: app-level check, two concurrent saves can both pass; add a DB constraint if that bites
    stmt = select(Invoice.invoice_number).where(
        Invoice.contractor_id == inv.contractor_id,
        Invoice.customer_id == inv.customer_id,
        Invoice.billing_period_start == inv.billing_period_start,
        Invoice.billing_period_end == inv.billing_period_end,
        Invoice.total_amount == inv.total_amount,
    )
    if inv.id is not None:
        stmt = stmt.where(Invoice.id != inv.id)
    dup = await db.scalar(stmt.limit(1))
    if dup:
        raise HTTPException(409, f"Duplicate of invoice {dup} (same customer, billing period and amount)")


async def next_invoice_number(db: AsyncSession, contractor_id: int) -> str:
    """Bump the Contractor's counter. It never goes down, so a deleted Invoice's number is never reused,
    and the row lock the UPDATE takes keeps two concurrent saves from getting the same number."""
    seq = await db.scalar(
        update(Contractor).where(Contractor.id == contractor_id)
        .values(invoice_seq=Contractor.invoice_seq + 1).returning(Contractor.invoice_seq)
    )
    return f"INV-{seq:04d}"


def _invoice_out(inv: Invoice) -> InvoiceOut:
    return InvoiceOut(
        id=inv.id,
        invoice_number=inv.invoice_number,
        customer_id=inv.customer_id,
        customer_name=inv.customer.name,
        template_id=inv.template_id,
        recurring_schedule_id=inv.recurring_schedule_id,
        status=inv.status.value if isinstance(inv.status, InvoiceStatus) else str(inv.status or "draft"),
        billing_period_start=inv.billing_period_start,
        billing_period_end=inv.billing_period_end,
        issue_date=inv.issue_date,
        due_date=inv.due_date,
        currency=inv.currency,
        notes=inv.notes,
        wire_details=inv.wire_details,
        total_amount=float(inv.total_amount),
        line_items=[
            LineItemOut(
                id=li.id, description=li.description,
                quantity=float(li.quantity), unit_price=float(li.unit_price),
                line_total=float(li.line_total),
            )
            for li in inv.line_items
        ],
        sent_at=inv.sent_at,
        created_at=inv.created_at,
    )


@router.post("", response_model=InvoiceOut, status_code=201)
async def create_invoice(
    body: InvoiceCreate,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    extraction = None
    if body.document_id is not None:
        if not await db.scalar(select(Document.id).where(
            Document.id == body.document_id, Document.contractor_id == contractor.id)):
            raise HTTPException(404, "Document not found")
        # Row lock so two Saves of the same upload can't both approve it.
        extraction = await db.scalar(
            select(Extraction).where(Extraction.document_id == body.document_id).with_for_update())
        if not extraction or extraction.status != ExtractionStatus.PENDING.value:
            raise HTTPException(409, "The document's extraction is not pending")
        body.template_id = None

    await _check_refs(body.customer_id, body.template_id, contractor, db)

    invoice_number = await next_invoice_number(db, contractor.id)

    line_items, total = _build_line_items(body.line_items)

    invoice = Invoice(
        contractor_id=contractor.id,
        customer_id=body.customer_id,
        template_id=body.template_id,
        invoice_number=invoice_number,
        billing_period_start=body.billing_period_start,
        billing_period_end=body.billing_period_end,
        issue_date=body.issue_date,
        due_date=body.due_date,
        currency=body.currency,
        notes=body.notes,
        wire_details=_wire_json(body.wire_details),
        total_amount=total,
    )
    await _check_duplicate(db, invoice)  # before db.add, so autoflush doesn't match it to itself
    if extraction:
        template = template_from_extraction(
            extraction.extracted_data or {}, body.customer_id,
            line_items=[li.model_dump() for li in body.line_items], currency=body.currency)
        db.add(template)
        await db.flush()
        invoice.template_id = template.id
        extraction.status = ExtractionStatus.APPROVED.value
        extraction.approved_at = datetime.utcnow()
    db.add(invoice)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Duplicate invoice number")

    for li in line_items:
        li.invoice_id = invoice.id
        db.add(li)

    if extraction:
        await db.flush()
        invoice = await _get_owned_invoice(invoice.id, contractor, db)
        _render_pdf(invoice)
        invoice.status = InvoiceStatus.APPROVED.value

    await db.commit()
    await db.refresh(invoice)
    invoice = await _get_owned_invoice(invoice.id, contractor, db)
    return _invoice_out(invoice)


@router.get("", response_model=list[InvoiceListOut])
async def list_invoices(
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Invoice)
        .options(selectinload(Invoice.customer))
        .where(Invoice.contractor_id == contractor.id)
        .order_by(Invoice.created_at.desc())
    )
    return [
        InvoiceListOut(
            id=inv.id,
            invoice_number=inv.invoice_number,
            customer_name=inv.customer.name,
            template_id=inv.template_id,
            recurring_schedule_id=inv.recurring_schedule_id,
            billing_period_end=inv.billing_period_end,
            status=inv.status.value if isinstance(inv.status, InvoiceStatus) else str(inv.status or "draft"),
            total_amount=float(inv.total_amount),
            issue_date=inv.issue_date,
            due_date=inv.due_date,
            sent_at=inv.sent_at,
            created_at=inv.created_at,
        )
        for inv in result.scalars()
    ]


@router.get("/{invoice_id}", response_model=InvoiceOut)
async def get_invoice(
    invoice_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    invoice = await _get_owned_invoice(invoice_id, contractor, db)
    return _invoice_out(invoice)


@router.put("/{invoice_id}", response_model=InvoiceOut)
async def update_invoice(
    invoice_id: int,
    body: InvoiceUpdate,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    invoice = await _get_owned_invoice(invoice_id, contractor, db, lock=True)
    if invoice.status == InvoiceStatus.SENT:
        raise HTTPException(409, "Sent invoices can't be edited")

    sent = body.model_fields_set
    if body.customer_id is not None or "template_id" in sent:
        await _check_refs(
            body.customer_id if body.customer_id is not None else invoice.customer_id,
            body.template_id if "template_id" in sent else invoice.template_id,
            contractor, db,
        )

    # Required fields change only when given; optional ones also clear when sent as null.
    for field in ("customer_id", "issue_date", "due_date", "currency"):
        val = getattr(body, field)
        if val is not None:
            setattr(invoice, field, val)
    for field in ("template_id", "billing_period_start", "billing_period_end", "notes"):
        if field in sent:
            setattr(invoice, field, getattr(body, field))
    if "wire_details" in sent:
        invoice.wire_details = _wire_json(body.wire_details)

    if body.line_items is not None:
        for li in invoice.line_items:
            await db.delete(li)
        await db.flush()
        new_items, total = _build_line_items(body.line_items, invoice.id)
        for li in new_items:
            db.add(li)
        invoice.total_amount = total

    await _check_duplicate(db, invoice)
    if invoice.status == InvoiceStatus.APPROVED:
        # Keep the PDF in step with the edit; the Invoice stays Approved.
        await db.flush()
        invoice = await _get_owned_invoice(invoice_id, contractor, db)
        _render_pdf(invoice)
    await db.commit()
    invoice = await _get_owned_invoice(invoice_id, contractor, db)
    return _invoice_out(invoice)


@router.delete("/{invoice_id}", status_code=204)
async def delete_invoice(
    invoice_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    # Row lock so a concurrent Send either finishes first (then this refuses) or waits and 404s.
    invoice = await _get_owned_invoice(invoice_id, contractor, db, lock=True)
    if invoice.status == InvoiceStatus.SENT:
        raise HTTPException(409, "Sent invoices can't be deleted")
    pdf_path = invoice.pdf_path
    await db.delete(invoice)  # line items go with it (cascade)
    await db.commit()
    if pdf_path:
        Path(pdf_path).unlink(missing_ok=True)
    log.info("Invoice deleted: invoice_id=%s number=%s contractor_id=%s",
             invoice_id, invoice.invoice_number, contractor.id)
    return Response(status_code=204)


def _render_pdf(invoice: Invoice) -> None:
    path = Path(settings.upload_dir) / "invoices" / f"{invoice.id}.pdf"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(render_invoice_pdf(invoice))
    invoice.pdf_path = str(path)


@router.post("/{invoice_id}/approve", response_model=InvoiceOut)
async def approve_invoice(
    invoice_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    invoice = await _get_owned_invoice(invoice_id, contractor, db, lock=True)
    if invoice.status != InvoiceStatus.DRAFT:
        raise HTTPException(409, "Only draft invoices can be approved")

    _render_pdf(invoice)
    invoice.status = InvoiceStatus.APPROVED.value
    await db.commit()
    return _invoice_out(await _get_owned_invoice(invoice_id, contractor, db))


@router.get("/{invoice_id}/pdf")
async def get_invoice_pdf(
    invoice_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    invoice = await _get_owned_invoice(invoice_id, contractor, db)
    if invoice.status == InvoiceStatus.DRAFT or not invoice.pdf_path:
        raise HTTPException(409, "Invoice is not approved")
    return FileResponse(invoice.pdf_path, media_type="application/pdf",
                        filename=f"{invoice.invoice_number}.pdf")


def _smtp_send(msg: EmailMessage) -> None:
    # ponytail: STARTTLS or plain only; add smtplib.SMTP_SSL if a provider needs port 465
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=30) as smtp:
        if settings.smtp_user:
            smtp.starttls()
            smtp.login(settings.smtp_user, settings.smtp_password)
        smtp.send_message(msg)


@router.post("/{invoice_id}/send", response_model=InvoiceOut)
async def send_invoice(
    invoice_id: int,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    # Row lock held through the SMTP call, so a second request waits and then sees Sent.
    invoice = await _get_owned_invoice(invoice_id, contractor, db, lock=True)
    if invoice.status != InvoiceStatus.APPROVED:
        raise HTTPException(409, "Only approved invoices can be sent")
    customer = invoice.customer
    if not customer.email:
        raise HTTPException(422, "Customer has no email address")

    msg = EmailMessage()
    msg["Subject"] = f"Invoice {invoice.invoice_number} from {contractor.name}"
    msg["From"] = settings.from_email
    msg["To"] = customer.email
    msg["Reply-To"] = contractor.email
    msg.set_content(
        f"Hello {customer.name},\n\n"
        f"Please find attached invoice {invoice.invoice_number} for "
        f"{float(invoice.total_amount):,.2f} {invoice.currency}, due {invoice.due_date}.\n\n"
        f"{contractor.name}\n"
    )
    msg.add_attachment(Path(invoice.pdf_path).read_bytes(), maintype="application",
                       subtype="pdf", filename=f"{invoice.invoice_number}.pdf")
    try:
        await asyncio.to_thread(_smtp_send, msg)
    except OSError as e:  # smtplib.SMTPException is an OSError
        log.exception("Email delivery failed: invoice_id=%s to=%s smtp=%s:%s",
                      invoice.id, customer.email, settings.smtp_host, settings.smtp_port)
        raise HTTPException(502, f"Email delivery failed: {e}")

    invoice.status = InvoiceStatus.SENT.value
    invoice.sent_at = datetime.utcnow()
    await db.commit()
    return _invoice_out(await _get_owned_invoice(invoice_id, contractor, db))
