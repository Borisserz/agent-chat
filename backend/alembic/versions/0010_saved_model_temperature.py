"""saved model temperature

Revision ID: 0010_saved_model_temperature
Revises: 0009_saved_models
Create Date: 2026-12-23 12:40:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0010_saved_model_temperature"
down_revision: Union[str, Sequence[str], None] = "0009_saved_models"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "saved_models",
        sa.Column("temperature", sa.Float(), nullable=False, server_default="0.7"),
    )
    op.alter_column("saved_models", "temperature", server_default=None)


def downgrade() -> None:
    op.drop_column("saved_models", "temperature")
