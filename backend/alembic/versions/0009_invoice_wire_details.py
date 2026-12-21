"""wire details on invoices, and a per-contractor invoice number counter

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-21
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "0009"
down_revision: Union[str, None] = "0008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("invoices", sa.Column("wire_details", JSONB(), nullable=True))
    # Last INV-n handed out, so a deleted Invoice's number is never reused.
    op.add_column("contractors", sa.Column("invoice_seq", sa.Integer(), nullable=False, server_default="0"))
    op.execute(r"""
        UPDATE contractors c SET invoice_seq = s.top
        FROM (SELECT contractor_id, max(substr(invoice_number, 5)::int) AS top
              FROM invoices WHERE invoice_number ~ '^INV-[0-9]+$' GROUP BY contractor_id) s
        WHERE s.contractor_id = c.id
    """)


def downgrade() -> None:
    op.drop_column("contractors", "invoice_seq")
    op.drop_column("invoices", "wire_details")
