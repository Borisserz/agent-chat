from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]
INSECURE_JWT_SECRETS = {
    "dev-only-insecure-secret-change-in-env",
    "change-me-use-secrets-token-hex-32",
}


class Settings(BaseSettings):
    """Application settings loaded from environment variables and root .env."""

    model_config = SettingsConfigDict(
        env_file=REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = "postgresql+asyncpg://agent_chat:agent_chat@127.0.0.1:5432/agent_chat"
    jwt_secret: str
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 24 * 7
    auth_cookie_name: str = "access_token"
    auth_cookie_secure: bool = False
    auth_cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    model_api_key: str = ""
    model_name: str = ""
    model_path: str = "http://127.0.0.1:1234/v1"
    auth_rate_limit: int = 10
    auth_rate_window_seconds: int = 600
    chat_rate_limit: int = 30
    chat_rate_window_seconds: int = 60

    @field_validator("jwt_secret")
    @classmethod
    def validate_jwt_secret(cls, value: str) -> str:
        secret = value.strip()
        if len(secret) < 32 or secret in INSECURE_JWT_SECRETS:
            raise ValueError("JWT_SECRET must be a random string of at least 32 characters")
        return secret

    @property
    def cors_origins_list(self) -> list[str]:
        """Return non-empty CORS origins split by comma."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def checkpoint_database_url(self) -> str:
        """Return a psycopg DSN for the LangGraph Postgres saver."""
        return self.database_url.replace("postgresql+asyncpg://", "postgresql://", 1)


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
