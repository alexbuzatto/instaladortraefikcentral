"""Pytest fixtures providing isolated Traefik config and SQLite directories."""

from pathlib import Path
import sys

import pytest

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.config import settings
from app.database import init_db
from app.services import servers_manager

SAMPLE_COMPOSE = """version: "3.8"
services:
  traefik-central:
    image: traefik:v3.3
    command:
      - "--api.dashboard=true"
      - "--api.insecure=false"
      - "--entrypoints.web.address=:80"
      - "--entrypoints.websecure.address=:443"
      - "--entrypoints.dashboard.address=:8080"
      - "--providers.swarm=true"
    ports:
      - target: 80
        published: 80
        mode: host
      - target: 443
        published: 443
        mode: host
      - target: 8080
        published: 8080
        mode: host
    deploy:
      replicas: 1
"""


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Isolate TRAEFIK_DIR and PANEL_DATA_DIR per test and mock DNS/Docker cleanly."""
    traefik_dir = tmp_path / "traefik-central"
    panel_dir = tmp_path / "panel"
    (traefik_dir / "dynamic-config").mkdir(parents=True)
    (traefik_dir / "certificates").mkdir(parents=True)
    (traefik_dir / "docker-compose.yml").write_text(SAMPLE_COMPOSE, encoding="utf-8")

    monkeypatch.setattr(settings, "TRAEFIK_DIR", str(traefik_dir))
    monkeypatch.setattr(settings, "PANEL_DATA_DIR", str(panel_dir))
    monkeypatch.setattr(settings, "PANEL_JWT_SECRET", "test-secret-0123456789abcdef0123456789abcdef")
    monkeypatch.setattr(settings, "PANEL_ADMIN_USER", "")
    monkeypatch.setattr(settings, "PANEL_ADMIN_PASSWORD", "")

    # Deterministic DNS check: *.invalid.test fails DNS, everything else passes
    def fake_resolve(domain: str):
        if domain.endswith(".invalid.test"):
            return {"domain": domain, "valid": False, "ips": [], "error": "NXDOMAIN"}
        return {"domain": domain, "valid": True, "ips": ["170.83.214.246"]}

    monkeypatch.setattr(servers_manager, "_resolve_single_dns", fake_resolve)
    init_db()
    return {"traefik_dir": traefik_dir, "panel_dir": panel_dir}
