"""unique invoice per recurring schedule and billing period

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-18
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0008"
down_revision: Union[str, None] = "0007"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        "uq_invoices_schedule_period",
        "invoices",
        ["recurring_schedule_id", "billing_period_start"],
        unique=True,
        postgresql_where=sa.text("recurring_schedule_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_invoices_schedule_period", table_name="invoices")
