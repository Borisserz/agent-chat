"""runtime hardening, generation registry, and usage backfill

Revision ID: 0008_runtime_hardening
Revises: 0007_admin_runtime_and_usage
Create Date: 2026-12-23 12:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0008_runtime_hardening"
down_revision: Union[str, Sequence[str], None] = "0007_admin_runtime_and_usage"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "chat_generations",
        sa.Column("chat_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("worker_id", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("reply", sa.Text(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("cancel_requested", sa.Boolean(), nullable=False),
        sa.Column("prompt_tokens", sa.Integer(), nullable=True),
        sa.Column("completion_tokens", sa.Integer(), nullable=True),
        sa.Column("total_tokens", sa.Integer(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["chat_id"], ["chats.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("chat_id"),
    )
    op.create_index("ix_chat_generations_user_id", "chat_generations", ["user_id"], unique=False)
    op.create_index("ix_chat_generations_updated_at", "chat_generations", ["updated_at"], unique=False)
    op.create_table(
        "chat_generation_events",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("chat_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("payload", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["chat_id"], ["chats.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_chat_generation_events_chat_id",
        "chat_generation_events",
        ["chat_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_chat_generation_events_chat_id", table_name="chat_generation_events")
    op.drop_table("chat_generation_events")
    op.drop_index("ix_chat_generations_updated_at", table_name="chat_generations")
    op.drop_index("ix_chat_generations_user_id", table_name="chat_generations")
    op.drop_table("chat_generations")
