import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, Float, Index, Integer, String, Uuid, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class SavedModel(Base):
    """Admin catalog of models; exactly one row is enabled for chat."""

    __tablename__ = "saved_models"
    __table_args__ = (
        Index(
            "uq_saved_models_one_enabled",
            "enabled",
            unique=True,
            postgresql_where=text("enabled IS TRUE"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200), unique=True, nullable=False)
    context_window: Mapped[int] = mapped_column(Integer, nullable=False, default=40000)
    temperature: Mapped[float] = mapped_column(Float, nullable=False, default=0.7)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
