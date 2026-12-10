"""FastAPI entrypoint for Traefik Central Web Panel."""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import settings
from app.database import get_session_factory, init_db
from app.models import User
from app.routers import auth, dashboard, servers, services_net, ssl, system, users
from app.security import hash_password
from app.services.audit_service import log_action


def _seed_initial_admin() -> None:
    """Seed initial Super Admin from env vars when DB has zero users."""
    if not settings.PANEL_ADMIN_USER or not settings.PANEL_ADMIN_PASSWORD:
        return
    SessionLocal = get_session_factory()
    with SessionLocal() as db:
        if db.query(User).count() > 0:
            return
        email = settings.PANEL_ADMIN_EMAIL.strip() or None
        admin = User(
            username=settings.PANEL_ADMIN_USER.strip(),
            email=email,
            full_name="Administrador Master",
            password_hash=hash_password(settings.PANEL_ADMIN_PASSWORD),
            role="super_admin",
            is_active=True,
        )
        db.add(admin)
        db.commit()
        db.refresh(admin)
        log_action(db, admin, "auth.seed_admin", target=admin.username)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize SQLite tables and optional seed admin on startup."""
    init_db()
    _seed_initial_admin()
    yield


app = FastAPI(
    title="Traefik Central Web Panel",
    version="1.0.0",
    lifespan=lifespan,
)

app.include_router(auth.router)
app.include_router(dashboard.router)
app.include_router(servers.router)
app.include_router(ssl.router)
app.include_router(services_net.router)
app.include_router(users.router)
app.include_router(system.router)


@app.get("/api/health", tags=["health"])
def health_check():
    """Unauthenticated container health endpoint."""
    return {"status": "ok", "version": "1.0.0"}


STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
if STATIC_DIR.is_dir():
    assets_dir = STATIC_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Endpoint não encontrado.")
        candidate = (STATIC_DIR / full_path).resolve()
        if (
            full_path
            and candidate.is_file()
            and STATIC_DIR.resolve() in candidate.parents
        ):
            return FileResponse(candidate)
        return FileResponse(STATIC_DIR / "index.html")
