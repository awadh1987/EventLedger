"""Backwards-compatible configuration module re-exporting application settings."""
from app.core.config import (
    DEFAULT_GEMINI_FALLBACK_MODELS,
    DEFAULT_GEMINI_MODEL,
    Settings,
    settings,
)

__all__ = [
    "DEFAULT_GEMINI_FALLBACK_MODELS",
    "DEFAULT_GEMINI_MODEL",
    "Settings",
    "settings",
]
