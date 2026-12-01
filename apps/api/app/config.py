"""Backwards-compatible configuration module re-exporting application settings."""
from app.core.config import Settings, settings

__all__ = ["Settings", "settings"]
