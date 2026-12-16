from datetime import datetime, timedelta, timezone

import jwt
from fastapi import APIRouter, Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from passlib.hash import bcrypt
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.models import Contractor

router = APIRouter(prefix="/api/auth", tags=["auth"])
_bearer = HTTPBearer()


class SignupRequest(BaseModel):
    email: str
    name: str
    password: str


class LoginRequest(BaseModel):
    email: str
    password: str


class ContractorOut(BaseModel):
    id: int
    email: str
    name: str


class AuthResponse(BaseModel):
    token: str
    contractor: ContractorOut


def _make_token(contractor_id: int) -> str:
    exp = datetime.now(timezone.utc) + timedelta(days=settings.jwt_expiry_days)
    return jwt.encode({"sub": str(contractor_id), "exp": exp}, settings.jwt_secret, algorithm="HS256")


@router.post("/signup", response_model=AuthResponse, status_code=201)
async def signup(body: SignupRequest, db: AsyncSession = Depends(get_db)):
    existing = await db.scalar(select(Contractor).where(Contractor.email == body.email))
    if existing:
        raise HTTPException(409, "Email already registered")
    contractor = Contractor(
        email=body.email,
        name=body.name,
        password_hash=bcrypt.hash(body.password),
    )
    db.add(contractor)
    await db.commit()
    await db.refresh(contractor)
    return AuthResponse(
        token=_make_token(contractor.id),
        contractor=ContractorOut(id=contractor.id, email=contractor.email, name=contractor.name),
    )


@router.post("/login", response_model=AuthResponse)
async def login(body: LoginRequest, db: AsyncSession = Depends(get_db)):
    contractor = await db.scalar(select(Contractor).where(Contractor.email == body.email))
    if not contractor or not bcrypt.verify(body.password, contractor.password_hash):
        raise HTTPException(401, "Invalid email or password")
    return AuthResponse(
        token=_make_token(contractor.id),
        contractor=ContractorOut(id=contractor.id, email=contractor.email, name=contractor.name),
    )


async def get_current_contractor(
    creds: HTTPAuthorizationCredentials = Depends(_bearer),
    db: AsyncSession = Depends(get_db),
) -> Contractor:
    try:
        payload = jwt.decode(creds.credentials, settings.jwt_secret, algorithms=["HS256"])
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Invalid token")
    contractor = await db.get(Contractor, int(payload["sub"]))
    if not contractor:
        raise HTTPException(401, "Invalid token")
    return contractor
