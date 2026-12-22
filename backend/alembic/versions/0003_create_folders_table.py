"""create folders table and chat folder binding

Revision ID: 0003_create_folders_table
Revises: 0002_create_chats_table
Create Date: 2026-12-22 16:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0003_create_folders_table"
down_revision: Union[str, Sequence[str], None] = "0002_create_chats_table"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "folders",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=40), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "name", name="uq_folders_user_id_name"),
    )
    op.create_index("ix_folders_user_id", "folders", ["user_id"], unique=False)

    op.add_column("chats", sa.Column("folder_id", sa.Uuid(as_uuid=True), nullable=True))
    op.create_index("ix_chats_folder_id", "chats", ["folder_id"], unique=False)
    op.create_foreign_key(
        "fk_chats_folder_id_folders",
        "chats",
        "folders",
        ["folder_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint("fk_chats_folder_id_folders", "chats", type_="foreignkey")
    op.drop_index("ix_chats_folder_id", table_name="chats")
    op.drop_column("chats", "folder_id")
    op.drop_index("ix_folders_user_id", table_name="folders")
    op.drop_table("folders")
