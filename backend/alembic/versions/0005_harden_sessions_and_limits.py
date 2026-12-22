"""harden sessions, message order, and durable rate limits

Revision ID: 0005_harden_sessions_and_limits
Revises: 0004_messages_and_revoked_tokens
Create Date: 2026-12-22 16:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0005_harden_sessions_and_limits"
down_revision: Union[str, Sequence[str], None] = "0004_messages_and_revoked_tokens"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("token_version", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "messages",
        sa.Column("seq", sa.Integer(), nullable=False, server_default="0"),
    )
    op.execute(
        """
        WITH numbered AS (
            SELECT id, ROW_NUMBER() OVER (
                PARTITION BY chat_id ORDER BY created_at, id
            ) - 1 AS seq
            FROM messages
        )
        UPDATE messages
        SET seq = numbered.seq
        FROM numbered
        WHERE messages.id = numbered.id
        """
    )
    op.create_unique_constraint("uq_messages_chat_id_seq", "messages", ["chat_id", "seq"])

    op.create_table(
        "rate_limit_hits",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("key", sa.String(length=255), nullable=False),
        sa.Column("hit_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_rate_limit_hits_key", "rate_limit_hits", ["key"], unique=False)
    op.create_index("ix_rate_limit_hits_hit_at", "rate_limit_hits", ["hit_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_rate_limit_hits_hit_at", table_name="rate_limit_hits")
    op.drop_index("ix_rate_limit_hits_key", table_name="rate_limit_hits")
    op.drop_table("rate_limit_hits")
    op.drop_constraint("uq_messages_chat_id_seq", "messages", type_="unique")
    op.drop_column("messages", "seq")
    op.drop_column("users", "token_version")
