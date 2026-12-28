"""refresh document token estimates

Revision ID: 0014_refresh_document_tokens
Revises: 0013_hardening_indexes
Create Date: 2026-12-28 12:00:00.000000

"""
import math
import re
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

revision: str = "0014_refresh_document_tokens"
down_revision: Union[str, Sequence[str], None] = "0013_hardening_indexes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_DENSE_RE = re.compile(r"[0-9!-/:-@\[-`{-~]")
_CYRILLIC_RE = re.compile(r"[\u0400-\u052F]")


def _new_estimate(text: str) -> int:
    compact = text.strip()
    if not compact:
        return 0
    dense = len(_DENSE_RE.findall(compact))
    cyrillic = len(_CYRILLIC_RE.findall(compact))
    units = dense * 52 + cyrillic * 20 + (len(compact) - dense - cyrillic) * 13
    return -(-units // 52)


def _old_estimate(text: str) -> int:
    compact = text.strip()
    if not compact:
        return 0
    cyrillic = len(_CYRILLIC_RE.findall(compact))
    return max(1, math.ceil((len(compact) - cyrillic) / 4.0 + cyrillic / 2.6))


def _refresh(estimate) -> None:
    bind = op.get_bind()
    documents = sa.table(
        "documents",
        sa.column("id", sa.Uuid()),
        sa.column("kind", sa.String()),
        sa.column("parsed_markdown", sa.Text()),
        sa.column("token_estimate", sa.Integer()),
    )
    ids = bind.execute(
        sa.select(documents.c.id).where(documents.c.kind == "document")
    ).scalars().all()
    for doc_id in ids:
        markdown = bind.execute(
            sa.select(documents.c.parsed_markdown).where(documents.c.id == doc_id)
        ).scalar()
        bind.execute(
            documents.update()
            .where(documents.c.id == doc_id)
            .values(token_estimate=estimate(markdown or ""))
        )


def upgrade() -> None:
    _refresh(_new_estimate)


def downgrade() -> None:
    _refresh(_old_estimate)
