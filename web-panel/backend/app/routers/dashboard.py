"""Dashboard summary endpoint."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.security import get_allowed_server_names, get_current_user, get_server_permission_flags
from app.services import docker_manager, servers_manager, ssl_manager, tcp_udp_manager
from app.services.audit_service import list_audit_logs

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("")
def get_dashboard(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return overview metrics, permitted servers, SSL summary, and recent activity."""
    allowed = get_allowed_server_names(db, current_user)
    all_servers = servers_manager.list_servers()
    if allowed is not None:
        visible_servers = [s for s in all_servers if s["name"] in allowed]
    else:
        visible_servers = all_servers

    servers_with_perms = [
        {
            **srv,
            "permissions": get_server_permission_flags(db, current_user, srv["name"]),
        }
        for srv in visible_servers
    ]

    ssl_data = ssl_manager.get_ssl_status(allowed)
    audit_user_filter = None if current_user.role == "super_admin" else current_user.id
    recent_audit, _ = list_audit_logs(db, user_id=audit_user_filter, limit=8, offset=0)

    payload: dict = {
        "stats": {
            "servers_count": len(visible_servers),
            "domains_count": sum(len(s["domains"]) for s in visible_servers),
            "ssl_valid": ssl_data["summary"]["valid"],
            "ssl_expiring_soon": ssl_data["summary"]["expiring_soon"],
            "ssl_pending": ssl_data["summary"]["pending"],
            "dns_invalid": ssl_data["summary"]["no_dns"],
        },
        "servers": servers_with_perms,
        "recent_audit": recent_audit,
    }

    if current_user.role == "super_admin":
        diag = docker_manager.get_host_diagnostics()
        payload["admin"] = {
            "go2rtc": tcp_udp_manager.get_go2rtc(),
            "rustdesk": tcp_udp_manager.get_rustdesk(),
            "traefik": diag["traefik"],
            "host": {
                "os": diag["os"],
                "cpu_count": diag["cpu_count"],
                "memory": diag["memory"],
                "disk": diag["disk"],
                "swarm_state": diag["swarm_state"],
            },
            "backups_count": len(servers_manager.list_backups()),
        }

    return payload
