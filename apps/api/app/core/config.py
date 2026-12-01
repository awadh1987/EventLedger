import os
from typing import Any

from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_GEMINI_MODEL = "gemini-4-argon"
DEFAULT_GEMINI_FALLBACK_MODELS = "gemini-4-hydrogen,gemini-3.8-flash,gemini-3.5-flash-lite"


class Settings(BaseSettings):
    APP_ENV: str = "development"
    BRAND_NAME_EN: str = "EventLedger"
    BRAND_NAME_AR: str = "إيفنت ليدجر"
    ROOT_DOMAIN: str = "events-ye.services"
    DATABASE_URL: str = "postgresql+asyncpg://venue_admin:venue_secret_password@localhost:5432/venue_erp_db"
    REDIS_URL: str = "redis://localhost:6379"
    JWT_SECRET: str = "change-this-to-a-64-char-random-secret-key-for-eventledger"
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_MINUTES: int = 10080
    DEBUG: bool = True
    UPLOAD_DIR: str = "uploads"
    MEDIA_DIR: str = "/opt/eventledger/media"
    BACKUP_DIR: str = ""
    BACKUP_RETENTION_DAYS: int = 7
    BACKUP_MAX_PER_SCOPE: int = 30
    BACKUP_MIN_FREE_DISK_MB: int = 128
    AGENT_STORAGE_DIR: str = ""
    AGENT_LLM_PROVIDER: str = "auto"
    AGENT_LLM_MODEL: str = DEFAULT_GEMINI_MODEL
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = DEFAULT_GEMINI_MODEL
    GEMINI_FALLBACK_MODELS: str = DEFAULT_GEMINI_FALLBACK_MODELS
    GEMINI_TIMEOUT_SECONDS: float = 25.0
    GEMINI_ATTEMPT_TIMEOUT_SECONDS: float = 16.0
    GEMINI_API_BASE_URL: str = "https://generativelanguage.googleapis.com/v1beta"
    GEMINI_MAX_OUTPUT_TOKENS: int = 4096
    GEMINI_HISTORY_LIMIT: int = 16
    GEMINI_TEMPERATURE: float = 0.45
    # Latency / routing controls for interactive Smart Hall Assistant replies.
    # GEMINI_THINKING_LEVEL: "" / "off" disables thinkingConfig; otherwise minimal|low|medium|high.
    GEMINI_THINKING_LEVEL: str = "low"
    # Optional comma list limiting which models receive thinkingConfig (empty = all candidates).
    GEMINI_THINKING_MODELS: str = ""
    # Optional per-model attempt caps, e.g. "gemini-4-argon=12,gemini-3.5-flash-lite=8".
    GEMINI_MODEL_TIMEOUTS: str = ""
    # Hard wall-clock budget across the whole failover cascade for one turn.
    GEMINI_TOTAL_BUDGET_SECONDS: float = 30.0
    # After a timeout / 5xx / 429, demote that model to the back of the order for this many seconds.
    GEMINI_MODEL_COOLDOWN_SECONDS: float = 120.0
    # Hedged routing: if the current model has not answered after this many seconds, race the next
    # candidate in parallel and take the first good answer (0 disables hedging = strictly sequential).
    GEMINI_HEDGE_DELAY_SECONDS: float = 6.0
    # Successful replies slower than this are logged at WARNING so slow primaries are visible on qat.
    GEMINI_SLOW_REPLY_MS: int = 8000
    # Cloud neural TTS models (used by web clients when browser has no native male/Arabic voice)
    GEMINI_TTS_MODEL: str = "gemini-3.8-flash-lite-tts"
    GEMINI_TTS_FALLBACK_MODELS: str = "gemini-3.8-flash-tts,gemini-2.5-flash-preview-tts"
    GEMINI_TTS_TIMEOUT_SECONDS: float = 9.0
    OPENAI_API_KEY: str = ""
    AGENT_MAX_ATTACHMENT_MB: int = 15
    AGENT_ACTION_TTL_MINUTES: int = 30
    S3_ENDPOINT: str = "http://localhost:9000"
    S3_ACCESS_KEY: str = "minio_admin"
    S3_SECRET_KEY: str = "minio_secret_password"
    S3_BUCKET: str = "eventledger-assets"
    WHATSAPP_API_URL: str = "https://graph.facebook.com/v20.0"
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: str = "eventledger_wa_verify_token"
    WHATSAPP_APP_SECRET: str = ""
    SUPER_ADMIN_EMAIL: str = ""
    SUPER_ADMIN_PHONE: str = ""
    SUPER_ADMIN_PASSWORD: str = ""
    SUPER_ADMIN_NAME: str = "Platform Super Admin"

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    def model_post_init(self, __context: Any) -> None:
        if self.APP_ENV.lower() == "test" and "GEMINI_API_KEY" not in os.environ:
            self.GEMINI_API_KEY = ""


settings = Settings()
