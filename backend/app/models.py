import enum
from datetime import date, datetime

from sqlalchemy import ForeignKey, String, Text, Numeric, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class ExtractionStatus(str, enum.Enum):
    PENDING = "pending"
    APPROVED = "approved"
    FAILED = "failed"


class InvoiceStatus(str, enum.Enum):
    DRAFT = "draft"
    APPROVED = "approved"
    SENT = "sent"


class Contractor(Base):
    __tablename__ = "contractors"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True)
    name: Mapped[str] = mapped_column(String(255))
    password_hash: Mapped[str] = mapped_column(String(255))
    invoice_seq: Mapped[int] = mapped_column(default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(default=datetime.utcnow)

    customers: Mapped[list["Customer"]] = relationship(back_populates="contractor")
    documents: Mapped[list["Document"]] = relationship(back_populates="contractor")
    invoices: Mapped[list["Invoice"]] = relationship(back_populates="contractor")


class Customer(Base):
    __tablename__ = "customers"

    id: Mapped[int] = mapped_column(primary_key=True)
    contractor_id: Mapped[int] = mapped_column(ForeignKey("contractors.id"))
    name: Mapped[str] = mapped_column(String(255))
    email: Mapped[str] = mapped_column(String(255))
    address: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=datetime.utcnow)

    contractor: Mapped["Contractor"] = relationship(back_populates="customers")
    templates: Mapped[list["Template"]] = relationship(back_populates="customer")
    recurring_schedules: Mapped[list["RecurringSchedule"]] = relationship(back_populates="customer")


class Document(Base):
    __tablename__ = "documents"

    id: Mapped[int] = mapped_column(primary_key=True)
    contractor_id: Mapped[int] = mapped_column(ForeignKey("contractors.id"))
    filename: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(100))
    storage_path: Mapped[str] = mapped_column(String(500))
    uploaded_at: Mapped[datetime] = mapped_column(default=datetime.utcnow)

    contractor: Mapped["Contractor"] = relationship(back_populates="documents")
    extraction: Mapped["Extraction | None"] = relationship(back_populates="document")


class Extraction(Base):
    __tablename__ = "extractions"

    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"), unique=True)
    status: Mapped[str] = mapped_column(
        String(20), default=ExtractionStatus.PENDING.value
    )
    extracted_data: Mapped[dict | None] = mapped_column(JSONB)
    approved_at: Mapped[datetime | None] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(default=datetime.utcnow)

    document: Mapped["Document"] = relationship(back_populates="extraction")


class Template(Base):
    __tablename__ = "templates"

    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    name: Mapped[str] = mapped_column(String(255))
    static_fields: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(default=datetime.utcnow)

    customer: Mapped["Customer"] = relationship(back_populates="templates")
    invoices: Mapped[list["Invoice"]] = relationship(back_populates="template")
    recurring_schedules: Mapped[list["RecurringSchedule"]] = relationship(back_populates="template")


class Invoice(Base):
    __tablename__ = "invoices"
    __table_args__ = (
        UniqueConstraint("contractor_id", "invoice_number", name="uq_contractor_invoice_number"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    contractor_id: Mapped[int] = mapped_column(ForeignKey("contractors.id"))
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    template_id: Mapped[int | None] = mapped_column(ForeignKey("templates.id"))
    recurring_schedule_id: Mapped[int | None] = mapped_column(ForeignKey("recurring_schedules.id"))
    invoice_number: Mapped[str] = mapped_column(String(50))
    status: Mapped[str] = mapped_column(
        String(20), default=InvoiceStatus.DRAFT.value
    )
    billing_period_start: Mapped[date | None] = mapped_column()
    billing_period_end: Mapped[date | None] = mapped_column()
    issue_date: Mapped[date] = mapped_column()
    due_date: Mapped[date] = mapped_column()
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    notes: Mapped[str | None] = mapped_column(Text)
    wire_details: Mapped[dict | None] = mapped_column(JSONB)
    total_amount: Mapped[float] = mapped_column(Numeric(12, 2), default=0)
    pdf_path: Mapped[str | None] = mapped_column(String(500))
    sent_at: Mapped[datetime | None] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(default=datetime.utcnow)

    contractor: Mapped["Contractor"] = relationship(back_populates="invoices")
    customer: Mapped["Customer"] = relationship()
    template: Mapped["Template | None"] = relationship(back_populates="invoices")
    recurring_schedule: Mapped["RecurringSchedule | None"] = relationship(back_populates="invoices")
    line_items: Mapped[list["LineItem"]] = relationship(back_populates="invoice", cascade="all, delete-orphan")


class LineItem(Base):
    __tablename__ = "line_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    invoice_id: Mapped[int] = mapped_column(ForeignKey("invoices.id"))
    description: Mapped[str] = mapped_column(Text)
    quantity: Mapped[float] = mapped_column(Numeric(10, 2), default=1)
    unit_price: Mapped[float] = mapped_column(Numeric(12, 2))
    line_total: Mapped[float] = mapped_column(Numeric(12, 2))

    invoice: Mapped["Invoice"] = relationship(back_populates="line_items")


class RecurringSchedule(Base):
    __tablename__ = "recurring_schedules"

    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    template_id: Mapped[int] = mapped_column(ForeignKey("templates.id"))
    interval_months: Mapped[int] = mapped_column(default=1)
    next_run_at: Mapped[datetime | None] = mapped_column()
    is_active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(default=datetime.utcnow)

    customer: Mapped["Customer"] = relationship(back_populates="recurring_schedules")
    template: Mapped["Template"] = relationship(back_populates="recurring_schedules")
    invoices: Mapped[list["Invoice"]] = relationship(back_populates="recurring_schedule")
