"""SSL certificate inspection, DNS diagnostics, and queue regeneration endpoints."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.schemas import ApplyQueueRequest, DiagnoseFixRequest
from app.security import get_allowed_server_names, get_current_user, require_super_admin
from app.services import docker_manager, servers_manager, ssl_manager
from app.services.audit_service import log_action

router = APIRouter(prefix="/api/ssl", tags=["ssl"])


@router.get("/status")
def ssl_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return SSL certificate and DNS status filtered by user's allowed servers."""
    allowed = get_allowed_server_names(db, current_user)
    return ssl_manager.get_ssl_status(allowed)


@router.get("/invalid-dns")
def invalid_dns(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List domains with invalid DNS resolution across user's allowed servers."""
    allowed = get_allowed_server_names(db, current_user)
    return {"items": servers_manager.list_invalid_dns(allowed)}


@router.post("/diagnose-fix")
def diagnose_fix(
    body: DiagnoseFixRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Preview or remove invalid DNS domains from servers.yml and regenerate tls.domains."""
    result = servers_manager.diagnose_and_fix(dry_run=body.dry_run)
    if not body.dry_run and result["total_invalid"] > 0:
        log_action(
            db,
            admin,
            "ssl.diagnose_fix",
            target="servers.yml",
            details={
                "invalid_by_server": result["invalid_by_server"],
                "removed_routers": result["removed_routers"],
            },
            backup_file=result.get("backup_file"),
        )
    return result


@router.post("/apply-queue")
def apply_queue(
    body: ApplyQueueRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Regenerate tls.domains (1 cert per domain) and optionally restart Traefik."""
    res = servers_manager.apply_cert_queue()
    restart_res = None
    if body.restart:
        restart_res = docker_manager.restart_traefik()

    log_action(
        db,
        admin,
        "ssl.apply_queue",
        target="servers.yml",
        details={"restart": body.restart, "servers_count": res["servers_count"]},
        backup_file=res.get("backup_file"),
    )
    return {**res, "restart_result": restart_res}
