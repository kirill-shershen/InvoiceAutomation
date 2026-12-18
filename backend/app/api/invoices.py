from datetime import date, datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.auth import get_current_contractor
from app.database import get_db
from app.models import Contractor, Customer, Invoice, InvoiceStatus, LineItem, Template

router = APIRouter(prefix="/api/invoices", tags=["invoices"])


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


class InvoiceCreate(BaseModel):
    customer_id: int
    template_id: int | None = None
    billing_period_start: date | None = None
    billing_period_end: date | None = None
    issue_date: date
    due_date: date
    currency: str = "USD"
    notes: str | None = None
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
    line_items: list[LineItemIn] | None = None


class InvoiceOut(BaseModel):
    id: int
    invoice_number: str
    customer_id: int
    customer_name: str
    template_id: int | None
    status: str
    billing_period_start: date | None
    billing_period_end: date | None
    issue_date: date
    due_date: date
    currency: str
    notes: str | None
    total_amount: float
    line_items: list[LineItemOut]
    created_at: datetime


class InvoiceListOut(BaseModel):
    id: int
    invoice_number: str
    customer_name: str
    status: str
    total_amount: float
    issue_date: date
    due_date: date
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
    invoice_id: int, contractor: Contractor, db: AsyncSession
) -> Invoice:
    invoice = await db.scalar(
        select(Invoice)
        .options(selectinload(Invoice.line_items), selectinload(Invoice.customer))
        .where(Invoice.id == invoice_id, Invoice.contractor_id == contractor.id)
        .execution_options(populate_existing=True)
    )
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


def _invoice_out(inv: Invoice) -> InvoiceOut:
    return InvoiceOut(
        id=inv.id,
        invoice_number=inv.invoice_number,
        customer_id=inv.customer_id,
        customer_name=inv.customer.name,
        template_id=inv.template_id,
        status=inv.status.value if isinstance(inv.status, InvoiceStatus) else str(inv.status or "draft"),
        billing_period_start=inv.billing_period_start,
        billing_period_end=inv.billing_period_end,
        issue_date=inv.issue_date,
        due_date=inv.due_date,
        currency=inv.currency,
        notes=inv.notes,
        total_amount=float(inv.total_amount),
        line_items=[
            LineItemOut(
                id=li.id, description=li.description,
                quantity=float(li.quantity), unit_price=float(li.unit_price),
                line_total=float(li.line_total),
            )
            for li in inv.line_items
        ],
        created_at=inv.created_at,
    )


@router.post("", response_model=InvoiceOut, status_code=201)
async def create_invoice(
    body: InvoiceCreate,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    await _check_refs(body.customer_id, body.template_id, contractor, db)

    # ponytail: sequential counter, switch to a gapless sequence if concurrency matters
    count = await db.scalar(
        select(func.count()).select_from(Invoice).where(Invoice.contractor_id == contractor.id)
    )
    invoice_number = f"INV-{(count or 0) + 1:04d}"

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
        total_amount=total,
    )
    db.add(invoice)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Duplicate invoice number")

    for li in line_items:
        li.invoice_id = invoice.id
        db.add(li)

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
            status=inv.status.value if isinstance(inv.status, InvoiceStatus) else str(inv.status or "draft"),
            total_amount=float(inv.total_amount),
            issue_date=inv.issue_date,
            due_date=inv.due_date,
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
    invoice = await _get_owned_invoice(invoice_id, contractor, db)
    if invoice.status != InvoiceStatus.DRAFT:
        raise HTTPException(409, "Only draft invoices can be updated")

    if body.customer_id is not None or body.template_id is not None:
        await _check_refs(
            body.customer_id if body.customer_id is not None else invoice.customer_id,
            body.template_id if body.template_id is not None else invoice.template_id,
            contractor, db,
        )

    for field in ("customer_id", "template_id", "billing_period_start", "billing_period_end",
                  "issue_date", "due_date", "currency", "notes"):
        val = getattr(body, field)
        if val is not None:
            setattr(invoice, field, val)

    if body.line_items is not None:
        for li in invoice.line_items:
            await db.delete(li)
        await db.flush()
        new_items, total = _build_line_items(body.line_items, invoice.id)
        for li in new_items:
            db.add(li)
        invoice.total_amount = total

    await db.commit()
    invoice = await _get_owned_invoice(invoice_id, contractor, db)
    return _invoice_out(invoice)
