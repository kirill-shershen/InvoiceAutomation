from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import get_current_contractor
from app.database import get_db
from app.models import Contractor, Customer, Template

router = APIRouter(prefix="/api", tags=["customers"])


class CustomerOut(BaseModel):
    id: int
    name: str
    email: str
    address: str | None


class CustomerCreate(BaseModel):
    name: str
    email: str = ""
    address: str | None = None


class TemplateOut(BaseModel):
    id: int
    name: str
    static_fields: dict


@router.get("/customers", response_model=list[CustomerOut])
async def list_customers(
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Customer)
        .where(Customer.contractor_id == contractor.id)
        .order_by(Customer.name)
    )
    return [
        CustomerOut(id=c.id, name=c.name, email=c.email, address=c.address)
        for c in result.scalars()
    ]


@router.post("/customers", response_model=CustomerOut, status_code=201)
async def create_customer(
    body: CustomerCreate,
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    name = body.name.strip()
    if not 1 <= len(name) <= 255:
        raise HTTPException(422, "Customer name must be 1 to 255 characters")
    # ponytail: app-level check, two concurrent adds can both pass; add a unique index on lower(trim(name)) if that bites
    if await db.scalar(select(Customer.id).where(
        Customer.contractor_id == contractor.id,
        func.lower(func.trim(Customer.name)) == name.lower(),
    )):
        raise HTTPException(409, f"Customer {name} already exists")
    c = Customer(contractor_id=contractor.id, name=name, email=body.email.strip(),
                 address=(body.address or "").strip() or None)
    db.add(c)
    await db.commit()
    return CustomerOut(id=c.id, name=c.name, email=c.email, address=c.address)


@router.get("/templates", response_model=list[TemplateOut])
async def list_templates(
    customer_id: int = Query(...),
    contractor: Contractor = Depends(get_current_contractor),
    db: AsyncSession = Depends(get_db),
):
    customer = await db.scalar(
        select(Customer).where(
            Customer.id == customer_id,
            Customer.contractor_id == contractor.id,
        )
    )
    if not customer:
        raise HTTPException(404, "Customer not found")
    result = await db.execute(
        select(Template).where(Template.customer_id == customer_id)
    )
    return [
        TemplateOut(id=t.id, name=t.name, static_fields=t.static_fields)
        for t in result.scalars()
    ]
