import calendar
import logging
from datetime import date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from app.api.auth import get_current_contractor
from app.api.invoices import _get_owned_invoice, next_invoice_number
from app.database import get_db
from app.models import Contractor, Customer, Invoice, LineItem, RecurringSchedule

router = APIRouter(prefix="/api/recurring-schedules", tags=["recurring-schedules"])
log = logging.getLogger(__name__)


def _add_months(d: date, n: int) -> date:
    y, m = divmod(d.month - 1 + n, 12)
    y += d.year
    return date(y, m + 1, min(d.day, calendar.monthrange(y, m + 1)[1]))


def next_period(prev_end: date, months: int) -> tuple[date, date]:
    start = prev_end + timedelta(days=1)
    return start, _add_months(start, months) - timedelta(days=1)


def _run_at(period_end: date) -> datetime:
    """A period is billed in arrears: its Draft is due the day after it ends."""
    return datetime.combine(period_end + timedelta(days=1), time())


class ScheduleCreate(BaseModel):
    invoice_id: int
    interval_months: int = Field(ge=1, le=12)


class ScheduleUpdate(BaseModel):
    is_active: bool


class ScheduleOut(BaseModel):
    id: int
    customer_name: str
    template_name: str
    interval_months: int
    next_run_at: datetime | None
    is_active: bool


def _out(s: RecurringSchedule) -> ScheduleOut:
    return ScheduleOut(
        id=s.id, customer_name=s.customer.name, template_name=s.template.name,
        interval_months=s.interval_months, next_run_at=s.next_run_at, is_active=s.is_active,
    )


async def _get_owned_schedule(schedule_id: int, contractor: Contractor, db: AsyncSession):
    s = await db.scalar(
        select(RecurringSchedule)
        .join(Customer, RecurringSchedule.customer_id == Customer.id)
        .options(selectinload(RecurringSchedule.customer), selectinload(RecurringSchedule.template))
        .where(RecurringSchedule.id == schedule_id, Customer.contractor_id == contractor.id)
        .execution_options(populate_existing=True)
    )
    if not s:
        raise HTTPException(404, "Recurring schedule not found")
    return s


@router.post("", response_model=ScheduleOut, status_code=201)
async def create_schedule(
    body: ScheduleCreate,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    invoice = await _get_owned_invoice(body.invoice_id, contractor, db, lock=True)
    if invoice.recurring_schedule_id is not None:
        raise HTTPException(409, "Invoice already belongs to a recurring schedule")
    if invoice.template_id is None:
        raise HTTPException(422, "Invoice has no template")
    if invoice.billing_period_start is None or invoice.billing_period_end is None:
        raise HTTPException(422, "Invoice has no billing period")

    _, end = next_period(invoice.billing_period_end, body.interval_months)
    schedule = RecurringSchedule(
        customer_id=invoice.customer_id, template_id=invoice.template_id,
        interval_months=body.interval_months, next_run_at=_run_at(end),
    )
    db.add(schedule)
    await db.flush()
    invoice.recurring_schedule_id = schedule.id
    await db.commit()
    return _out(await _get_owned_schedule(schedule.id, contractor, db))


@router.get("", response_model=list[ScheduleOut])
async def list_schedules(
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.scalars(
        select(RecurringSchedule)
        .join(Customer, RecurringSchedule.customer_id == Customer.id)
        .options(selectinload(RecurringSchedule.customer), selectinload(RecurringSchedule.template))
        .where(Customer.contractor_id == contractor.id)
        .order_by(RecurringSchedule.created_at.desc())
    )
    return [_out(s) for s in result]


@router.patch("/{schedule_id}", response_model=ScheduleOut)
async def update_schedule(
    schedule_id: int,
    body: ScheduleUpdate,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    schedule = await _get_owned_schedule(schedule_id, contractor, db)
    schedule.is_active = body.is_active
    await db.commit()
    return _out(await _get_owned_schedule(schedule_id, contractor, db))


async def _generate_one(db: AsyncSession, schedule: RecurringSchedule) -> Invoice | None:
    """Copy the schedule's latest Invoice into a Draft for the next Billing Period.
    None, and the schedule paused, when the Contractor deleted every Invoice it had."""
    prev = await db.scalar(
        select(Invoice)
        .options(selectinload(Invoice.line_items))
        .where(Invoice.recurring_schedule_id == schedule.id)
        .order_by(Invoice.billing_period_start.desc())
        .limit(1)
    )
    if prev is None:
        schedule.is_active = False
        log.warning("Recurring schedule paused, it has no invoices left: schedule_id=%s", schedule.id)
        return None
    start, end = next_period(prev.billing_period_end, schedule.interval_months)
    # A period whose Draft was generated and then deleted stays deleted: step past it.
    while _run_at(end) < schedule.next_run_at:
        start, end = next_period(end, schedule.interval_months)
    issue = end + timedelta(days=1)
    invoice = Invoice(
        contractor_id=prev.contractor_id,
        customer_id=prev.customer_id,
        template_id=schedule.template_id,
        recurring_schedule_id=schedule.id,
        invoice_number=await next_invoice_number(db, prev.contractor_id),
        billing_period_start=start,
        billing_period_end=end,
        issue_date=issue,
        due_date=issue + (prev.due_date - prev.issue_date),
        currency=prev.currency,
        notes=prev.notes,
        # The payment reference belongs to the previous Invoice, so the Draft starts without one.
        wire_details={k: v for k, v in (prev.wire_details or {}).items() if k != "payment_reference"} or None,
        total_amount=prev.total_amount,
        line_items=[
            LineItem(description=li.description, quantity=li.quantity,
                     unit_price=li.unit_price, line_total=li.line_total)
            for li in prev.line_items
        ],
    )
    db.add(invoice)
    schedule.next_run_at = _run_at(next_period(end, schedule.interval_months)[1])
    await db.flush()
    return invoice


async def generate_due(sessions: async_sessionmaker, now: datetime | None = None) -> int:
    """Create every Draft that is due. Safe to run twice: the unique index
    uq_invoices_schedule_period refuses a second Invoice for the same period."""
    now = now or datetime.utcnow()
    async with sessions() as db:
        ids = list(await db.scalars(
            select(RecurringSchedule.id)
            .where(RecurringSchedule.is_active, RecurringSchedule.next_run_at <= now)
        ))
    created = 0
    for schedule_id in ids:
        async with sessions() as db:
            schedule = await db.get(RecurringSchedule, schedule_id, with_for_update=True)
            # Catch up one period at a time, so a backend down for 2 periods creates 2 Drafts.
            while schedule.is_active and schedule.next_run_at <= now:
                try:
                    invoice = await _generate_one(db, schedule)
                    await db.commit()
                except IntegrityError:
                    await db.rollback()
                    log.exception("Recurring generation refused: schedule_id=%s", schedule_id)
                    break
                if invoice is None:
                    break
                created += 1
                log.info("Recurring draft created: schedule_id=%s invoice_id=%s period_start=%s",
                         schedule_id, invoice.id, invoice.billing_period_start)
                schedule = await db.get(RecurringSchedule, schedule_id, with_for_update=True)
    return created
