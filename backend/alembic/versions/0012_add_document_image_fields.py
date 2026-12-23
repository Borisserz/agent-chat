"""add document image fields

Revision ID: 0012_add_document_image_fields
Revises: 0011_create_documents_table
Create Date: 2026-12-23 15:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0012_add_document_image_fields"
down_revision: Union[str, Sequence[str], None] = "0011_create_documents_table"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "documents",
        sa.Column("kind", sa.String(length=16), nullable=False, server_default="document"),
    )
    op.alter_column("documents", "kind", server_default=None)
    op.add_column("documents", sa.Column("width", sa.Integer(), nullable=True))
    op.add_column("documents", sa.Column("height", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("documents", "height")
    op.drop_column("documents", "width")
    op.drop_column("documents", "kind")
