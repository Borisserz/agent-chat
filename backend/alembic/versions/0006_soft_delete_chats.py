"""soft delete chats for admin history

Revision ID: 0006_soft_delete_chats
Revises: 0005_harden_sessions_and_limits
Create Date: 2026-12-22 17:35:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0006_soft_delete_chats"
down_revision: Union[str, Sequence[str], None] = "0005_harden_sessions_and_limits"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "chats",
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "chats",
        sa.Column("deleted_by", sa.Uuid(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_chats_deleted_by_users",
        "chats",
        "users",
        ["deleted_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_chats_deleted_at", "chats", ["deleted_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_chats_deleted_at", table_name="chats")
    op.drop_constraint("fk_chats_deleted_by_users", "chats", type_="foreignkey")
    op.drop_column("chats", "deleted_by")
    op.drop_column("chats", "deleted_at")
