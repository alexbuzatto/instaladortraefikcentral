"""Application configuration settings for Traefik Central Web Panel."""

from pathlib import Path
import secrets
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Environment-driven settings for Traefik Central Web Panel."""

    model_config = SettingsConfigDict(env_prefix="", extra="ignore")

    TRAEFIK_DIR: str = "/data/traefik-central"
    PANEL_DATA_DIR: str = "/data/panel"
    PANEL_JWT_SECRET: str = ""
    PANEL_JWT_EXPIRE_HOURS: int = 24
    PANEL_JWT_REMEMBER_DAYS: int = 30
    PANEL_ADMIN_USER: str = ""
    PANEL_ADMIN_EMAIL: str = ""
    PANEL_ADMIN_PASSWORD: str = ""
    PANEL_COOKIE_SECURE: str = "auto"
    TRAEFIK_STACK_NAME: str = "traefik-central"
    TRAEFIK_SERVICE_NAME: str = "traefik-central_traefik-central"


settings = Settings()


def get_jwt_secret() -> str:
    """Return configured JWT secret or auto-generate and persist one."""
    if settings.PANEL_JWT_SECRET:
        return settings.PANEL_JWT_SECRET

    data_dir = Path(settings.PANEL_DATA_DIR)
    data_dir.mkdir(parents=True, exist_ok=True)
    secret_file = data_dir / ".jwt_secret"
    if secret_file.exists():
        stored = secret_file.read_text(encoding="utf-8").strip()
        if stored:
            return stored

    generated = secrets.token_hex(32)
    secret_file.write_text(generated, encoding="utf-8")
    try:
        secret_file.chmod(0o600)
    except OSError:
        pass
    return generated
