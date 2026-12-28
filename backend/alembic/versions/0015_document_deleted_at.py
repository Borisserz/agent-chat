"""add soft delete to documents

Revision ID: 0015_document_deleted_at
Revises: 0014_refresh_document_tokens
Create Date: 2026-12-28 15:30:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

revision: str = "0015_document_deleted_at"
down_revision: Union[str, Sequence[str], None] = "0014_refresh_document_tokens"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "documents",
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_documents_deleted_at", "documents", ["deleted_at"])


def downgrade() -> None:
    op.execute("DELETE FROM documents WHERE deleted_at IS NOT NULL")
    op.drop_index("ix_documents_deleted_at", table_name="documents")
    op.drop_column("documents", "deleted_at")
