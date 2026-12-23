"""admin saved model catalog

Revision ID: 0009_saved_models
Revises: 0008_runtime_hardening
Create Date: 2026-12-23 12:35:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0009_saved_models"
down_revision: Union[str, Sequence[str], None] = "0008_runtime_hardening"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "saved_models",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("context_window", sa.Integer(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name"),
    )
    op.create_index(
        "uq_saved_models_one_enabled",
        "saved_models",
        ["enabled"],
        unique=True,
        postgresql_where=sa.text("enabled IS TRUE"),
    )


def downgrade() -> None:
    op.drop_index("uq_saved_models_one_enabled", table_name="saved_models")
    op.drop_table("saved_models")
