from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.auth import router as auth_router
from app.api.customers import router as customers_router
from app.api.documents import router as documents_router
from app.api.extraction import router as extraction_router
from app.api.invoices import router as invoices_router
from app.api.recurring_schedules import generate_due
from app.api.recurring_schedules import router as recurring_router
from app.api.routes import router
from app.database import async_session


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator:
    # ponytail: in-process, one uvicorn worker; the unique index keeps extra workers from duplicating Drafts
    scheduler = AsyncIOScheduler()
    scheduler.add_job(generate_due, "interval", hours=1, args=[async_session],
                      next_run_time=datetime.now())
    scheduler.start()
    yield
    scheduler.shutdown(wait=False)


app = FastAPI(title="Invoice Automation", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)
app.include_router(auth_router)
app.include_router(customers_router)
app.include_router(documents_router)
app.include_router(extraction_router)
app.include_router(invoices_router)
app.include_router(recurring_router)
