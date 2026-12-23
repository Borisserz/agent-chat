"""hardening indexes and bigint generation event id

Revision ID: 0013_hardening_indexes
Revises: 0012_add_document_image_fields
Create Date: 2026-12-23 21:45:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

revision: str = "0013_hardening_indexes"
down_revision: Union[str, Sequence[str], None] = "0012_add_document_image_fields"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column(
        "chat_generation_events",
        "id",
        existing_type=sa.Integer(),
        type_=sa.BigInteger(),
        nullable=False,
    )
    op.execute(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'chat_generation_events_id_seq') THEN "
        "ALTER SEQUENCE chat_generation_events_id_seq AS BIGINT; "
        "END IF; END $$;"
    )
    op.create_index(
        "ix_chat_generation_events_chat_id_id",
        "chat_generation_events",
        ["chat_id", "id"],
        unique=False,
    )
    op.drop_index("ix_chat_generation_events_chat_id", table_name="chat_generation_events")

    op.create_index(
        "ix_documents_chat_created_id",
        "documents",
        ["chat_id", "created_at", "id"],
        unique=False,
    )
    op.drop_index("ix_documents_chat_id", table_name="documents")
    op.drop_index("ix_documents_sha256", table_name="documents")

    op.create_index(
        "ix_token_usage_chat_created",
        "token_usage",
        ["chat_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_token_usage_chat_created", table_name="token_usage")

    op.create_index("ix_documents_sha256", "documents", ["sha256"], unique=False)
    op.create_index("ix_documents_chat_id", "documents", ["chat_id"], unique=False)
    op.drop_index("ix_documents_chat_created_id", table_name="documents")

    op.create_index(
        "ix_chat_generation_events_chat_id",
        "chat_generation_events",
        ["chat_id"],
        unique=False,
    )
    op.drop_index("ix_chat_generation_events_chat_id_id", table_name="chat_generation_events")
    op.execute(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'chat_generation_events_id_seq') THEN "
        "ALTER SEQUENCE chat_generation_events_id_seq AS INTEGER; "
        "END IF; END $$;"
    )
    op.alter_column(
        "chat_generation_events",
        "id",
        existing_type=sa.BigInteger(),
        type_=sa.Integer(),
        nullable=False,
    )
