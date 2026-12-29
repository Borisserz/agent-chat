"""add personal system prompt to users

Revision ID: 0016_user_system_prompt
Revises: 0015_document_deleted_at
Create Date: 2026-12-29 16:40:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

revision: str = "0016_user_system_prompt"
down_revision: Union[str, Sequence[str], None] = "0015_document_deleted_at"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("system_prompt", sa.Text(), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("users", "system_prompt")
