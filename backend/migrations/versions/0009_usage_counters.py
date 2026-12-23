"""Usage counters for daily limits

Adds one new table, usage_counters, which holds the daily usage limits: interviews
and uploads per user per UTC day, and the site-wide Gemini request count per
Pacific day and per short window. Each row is one (scope, subject, period) count;
the primary key is what the atomic INSERT ... ON CONFLICT DO UPDATE increment
relies on.

Existing tables are not touched, and no existing row is read or changed.

Row-level security is enabled with no policies, so Supabase's anon/authenticated
roles (PostgREST) cannot read or write the table at all; the backend's own
connection owns the table and is unaffected (see migration 0006).

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "usage_counters",
        sa.Column("scope", sa.String(length=32), nullable=False),
        sa.Column("subject", sa.String(length=64), nullable=False),
        sa.Column("period", sa.String(length=20), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.PrimaryKeyConstraint("scope", "subject", "period", name="pk_usage_counters"),
    )
    op.execute("ALTER TABLE usage_counters ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table("usage_counters")
