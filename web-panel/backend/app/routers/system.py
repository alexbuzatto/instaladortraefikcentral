"""System diagnostics, Traefik logs, backup management, and audit endpoints."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.schemas import CleanupBackupsRequest, RestoreBackupRequest
from app.security import get_current_user, require_super_admin
from app.services import docker_manager, servers_manager
from app.services.audit_service import list_audit_logs, log_action

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/diagnostics")
def diagnostics(_admin: User = Depends(require_super_admin)):
    """Return host, Docker Swarm, and listening ports diagnostics."""
    return docker_manager.get_host_diagnostics()


@router.get("/logs")
def traefik_logs(
    tail: int = Query(default=100, ge=10, le=1000),
    _admin: User = Depends(require_super_admin),
):
    """Return recent logs from Traefik Central service."""
    return docker_manager.get_traefik_logs(tail=tail)


@router.post("/restart-traefik")
def restart_traefik(
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Trigger rolling restart of Traefik Central Swarm service."""
    res = docker_manager.restart_traefik()
    log_action(db, admin, "system.restart_traefik", target="traefik-central", details=res)
    return res


@router.get("/backups")
def list_backups(_admin: User = Depends(require_super_admin)):
    """List configuration backup files."""
    return {"items": servers_manager.list_backups()}


@router.post("/backups/restore")
def restore_backup(
    body: RestoreBackupRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Restore a selected backup file."""
    try:
        res = servers_manager.restore_backup(body.filename)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    log_action(
        db,
        admin,
        "backup.restore",
        target=res["target"],
        details={"restored": res["restored"]},
        backup_file=res.get("pre_restore_backup"),
    )
    return res


@router.post("/backups/cleanup")
def cleanup_backups(
    body: CleanupBackupsRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Remove old backup files keeping the newest N per config."""
    res = servers_manager.cleanup_backups(keep=body.keep)
    log_action(db, admin, "backup.cleanup", target="dynamic-config", details=res)
    return res


@router.get("/audit")
def get_audit(
    action: str | None = Query(default=None),
    target: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List audit logs (full log for Super Admin; own actions for regular users)."""
    user_filter = None if current_user.role == "super_admin" else current_user.id
    items, total = list_audit_logs(
        db,
        user_id=user_filter,
        action=action,
        target=target,
        limit=limit,
        offset=offset,
    )
    return {"items": items, "total": total}
