import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from app.core.config import get_settings
from app.core.database import Base
import app.models.app_setting  # noqa: F401 - register models on Base.metadata
import app.models.chat  # noqa: F401 - register models on Base.metadata
import app.models.chat_generation  # noqa: F401 - register models on Base.metadata
import app.models.document  # noqa: F401 - register models on Base.metadata
import app.models.folder  # noqa: F401 - register models on Base.metadata
import app.models.message  # noqa: F401 - register models on Base.metadata
import app.models.rate_limit_hit  # noqa: F401 - register models on Base.metadata
import app.models.revoked_token  # noqa: F401 - register models on Base.metadata
import app.models.saved_model  # noqa: F401 - register models on Base.metadata
import app.models.token_usage  # noqa: F401 - register models on Base.metadata
import app.models.user  # noqa: F401 - register models on Base.metadata

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def get_database_url() -> str:
    """Resolve database URL from environment settings."""
    return get_settings().database_url


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode."""
    url = get_database_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    """Run migrations synchronously using the provided connection."""
    context.configure(connection=connection, target_metadata=target_metadata)

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Create an async engine and run migrations."""
    section = config.get_section(config.config_ini_section, {})
    section["sqlalchemy.url"] = get_database_url()

    connectable = async_engine_from_config(
        section,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode."""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
