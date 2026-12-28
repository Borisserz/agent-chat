from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import Field, field_validator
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
    model_health_timeout_seconds: float = 4
    model_allow_private_urls: bool = True
    model_context_window: int = 40000
    model_temperature: float = 0.7
    model_supports_vision: Literal["auto", "true", "false"] = "auto"
    model_disable_reasoning: bool = False
    system_prompt: str = ""
    settings_encryption_key: str = ""
    auth_rate_limit: int = 10
    auth_rate_window_seconds: int = 600
    chat_rate_limit: int = 30
    chat_rate_window_seconds: int = 60
    signup_enabled: bool = True
    message_max_length: int = 8000
    search_hit_limit: int = 8
    search_query_max_length: int = 200
    search_snippet_radius: int = 56
    chat_title_max_length: int = 120
    folder_name_max_length: int = 40
    stream_persist_interval_seconds: float = 0.3
    generation_poll_interval_seconds: float = 0.4
    deleted_chat_retention_days: int = 30
    deleted_chat_purge_interval_seconds: int = 3600
    upload_dir: str = str(REPO_ROOT / "data" / "uploads")
    document_storage: Literal["local", "s3"] = "local"
    s3_endpoint: str = "http://127.0.0.1:9000"
    s3_access_key: str = ""
    s3_secret_key: str = ""
    s3_bucket: str = "agent-chat-documents"
    s3_region: str = ""
    upload_max_file_bytes: int = 20 * 1024 * 1024
    upload_max_image_bytes: int = 10 * 1024 * 1024
    upload_max_files_per_chat: int = 10
    upload_max_pages: int = 150
    excel_max_sheets: int = Field(default=20, gt=0)
    excel_max_rows_per_sheet: int = Field(default=500, gt=0)
    excel_max_cols_per_sheet: int = Field(default=50, gt=0)
    upload_rate_limit: int = 20
    upload_rate_window_seconds: int = 60
    document_max_parsed_chars: int = 500_000
    document_context_max_tokens: int = 24_000
    document_parse_timeout_seconds: float = Field(default=60.0, gt=0)
    document_libreoffice_concurrency: int = 2
    document_allowed_extensions: str = ".pdf,.docx,.doc,.pptx,.txt,.md,.xlsx,.xls"
    document_allowed_image_extensions: str = ".png,.jpg,.jpeg,.webp,.gif"
    vision_max_images_per_turn: int = 4

    @field_validator("jwt_secret")
    @classmethod
    def validate_jwt_secret(cls, value: str) -> str:
        secret = value.strip()
        if len(secret) < 32 or secret in INSECURE_JWT_SECRETS:
            raise ValueError("JWT_SECRET must be a random string of at least 32 characters")
        return secret

    @field_validator("model_temperature")
    @classmethod
    def validate_temperature(cls, value: float) -> float:
        if value < 0 or value > 2:
            raise ValueError("temperature must be between 0 and 2")
        return value

    @field_validator("model_supports_vision", mode="before")
    @classmethod
    def validate_model_supports_vision(cls, value: Any) -> str:
        if isinstance(value, bool):
            return "true" if value else "false"
        if isinstance(value, str):
            cleaned = value.strip().lower()
            if not cleaned:
                return "auto"
            if cleaned in {"auto", "true", "false"}:
                return cleaned
        raise ValueError("MODEL_SUPPORTS_VISION must be 'auto', 'true', or 'false'")

    @field_validator("document_storage", mode="before")
    @classmethod
    def validate_document_storage(cls, value: Any) -> Any:
        if isinstance(value, str):
            cleaned = value.strip().lower() or "local"
            return "s3" if cleaned == "minio" else cleaned
        return value

    @field_validator("upload_dir")
    @classmethod
    def validate_upload_dir(cls, value: str) -> str:
        cleaned = value.strip()
        return cleaned or str(REPO_ROOT / "data" / "uploads")

    @field_validator(
        "message_max_length",
        "search_hit_limit",
        "search_query_max_length",
        "search_snippet_radius",
        "chat_title_max_length",
        "folder_name_max_length",
        "auth_rate_limit",
        "chat_rate_limit",
        "deleted_chat_retention_days",
        "deleted_chat_purge_interval_seconds",
        "model_context_window",
        "upload_max_file_bytes",
        "upload_max_image_bytes",
        "upload_max_files_per_chat",
        "upload_max_pages",
        "upload_rate_limit",
        "upload_rate_window_seconds",
        "document_max_parsed_chars",
        "document_context_max_tokens",
        "document_libreoffice_concurrency",
        "vision_max_images_per_turn",
    )
    @classmethod
    def validate_positive_int(cls, value: int) -> int:
        if value < 1:
            raise ValueError("limit must be at least 1")
        return value

    @property
    def cors_origins_list(self) -> list[str]:
        """Return non-empty CORS origins split by comma."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def checkpoint_database_url(self) -> str:
        """Return a psycopg DSN for the LangGraph Postgres saver."""
        return self.database_url.replace("postgresql+asyncpg://", "postgresql://", 1)

    @staticmethod
    def _normalize_extensions(raw_value: str) -> list[str]:
        extensions: list[str] = []
        for raw in raw_value.split(","):
            ext = raw.strip().lower()
            if not ext:
                continue
            if not ext.startswith("."):
                ext = f".{ext}"
            extensions.append(ext)
        return extensions

    @property
    def allowed_document_extensions(self) -> list[str]:
        """Return normalized lowercase allowed document extensions."""
        return self._normalize_extensions(self.document_allowed_extensions)

    @property
    def allowed_image_extensions(self) -> list[str]:
        """Return normalized lowercase allowed image extensions."""
        return self._normalize_extensions(self.document_allowed_image_extensions)

    @property
    def all_allowed_upload_extensions(self) -> list[str]:
        """Return deduplicated allowed document and image extensions preserving order."""
        return list(
            dict.fromkeys([*self.allowed_document_extensions, *self.allowed_image_extensions])
        )


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
