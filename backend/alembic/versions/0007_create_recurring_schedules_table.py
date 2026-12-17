"""create recurring_schedules table

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0007"
down_revision: Union[str, None] = "0006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "recurring_schedules",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("customer_id", sa.Integer, sa.ForeignKey("customers.id"), nullable=False),
        sa.Column("template_id", sa.Integer, sa.ForeignKey("templates.id"), nullable=False),
        sa.Column("interval_months", sa.Integer, nullable=False, server_default="1"),
        sa.Column("next_run_at", sa.DateTime, nullable=True),
        sa.Column("is_active", sa.Boolean, nullable=False, server_default="true"),
        sa.Column("created_at", sa.DateTime, nullable=False, server_default=sa.func.now()),
    )
    op.create_foreign_key(
        "fk_invoices_recurring_schedule_id",
        "invoices",
        "recurring_schedules",
        ["recurring_schedule_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint("fk_invoices_recurring_schedule_id", "invoices", type_="foreignkey")
    op.drop_table("recurring_schedules")
