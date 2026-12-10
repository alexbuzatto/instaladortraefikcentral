"""Destination servers and domain management endpoints."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User, UserServerPermission
from app.schemas import (
    AddDomainsRequest,
    CheckDnsRequest,
    ServerCreateRequest,
    TestConnectionRequest,
)
from app.security import (
    check_server_permission,
    get_allowed_server_names,
    get_current_user,
    get_server_permission_flags,
    require_super_admin,
)
from app.services import servers_manager
from app.services.audit_service import log_action

router = APIRouter(prefix="/api/servers", tags=["servers"])


@router.get("")
def list_servers(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List destination servers permitted for the current user."""
    allowed = get_allowed_server_names(db, current_user)
    servers = servers_manager.list_servers()
    if allowed is not None:
        servers = [s for s in servers if s["name"] in allowed]
    return {
        "items": [
            {
                **srv,
                "permissions": get_server_permission_flags(db, current_user, srv["name"]),
            }
            for srv in servers
        ]
    }


@router.post("", status_code=status.HTTP_201_CREATED)
def create_server(
    body: ServerCreateRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Register a new destination server in servers.yml (Super Admin only)."""
    try:
        result = servers_manager.add_server(
            name=body.name,
            ip=body.ip,
            port=body.port,
            domains=body.domains,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    log_action(
        db,
        admin,
        "server.create",
        target=body.name,
        details={"ip": body.ip, "port": body.port, "domains": body.domains},
        backup_file=result.get("backup_file"),
    )
    srv = result["server"]
    return {
        "server": {
            **srv,
            "permissions": get_server_permission_flags(db, admin, srv["name"]),
        },
        "dns_warnings": result["dns_warnings"],
        "backup_file": result["backup_file"],
    }


@router.post("/check-dns")
def check_dns(
    body: CheckDnsRequest,
    _current_user: User = Depends(get_current_user),
):
    """Run live DNS resolution check for one or more domains."""
    cleaned = [d.strip().lower() for d in body.domains if d and d.strip()]
    return {"results": servers_manager.check_dns_domains(cleaned)}


@router.post("/test-connection")
def test_connection(
    body: TestConnectionRequest,
    _admin: User = Depends(require_super_admin),
):
    """Test TCP connectivity to a destination server IP and port."""
    try:
        return servers_manager.test_server_connectivity(body.ip, body.port)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get("/{server_name}")
def get_server(
    server_name: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return details and domains for a single permitted server."""
    check_server_permission(db, current_user, server_name, "view")
    srv = servers_manager.get_server(server_name)
    if not srv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servidor não encontrado.")
    return {
        "server": {
            **srv,
            "permissions": get_server_permission_flags(db, current_user, server_name),
        }
    }


@router.delete("/{server_name}")
def delete_server(
    server_name: str,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Remove a destination server from servers.yml and clean up its permissions."""
    try:
        result = servers_manager.remove_server(server_name)
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    db.query(UserServerPermission).filter(
        UserServerPermission.server_name == server_name
    ).delete()
    db.commit()

    log_action(
        db,
        admin,
        "server.delete",
        target=server_name,
        backup_file=result.get("backup_file"),
    )
    return result


@router.post("/{server_name}/domains")
def add_domains(
    server_name: str,
    body: AddDomainsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Add one or more domains to a server (requires add permission)."""
    check_server_permission(db, current_user, server_name, "add")
    try:
        result = servers_manager.add_domains(server_name, body.domains)
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if result["added"]:
        log_action(
            db,
            current_user,
            "domain.add",
            target=server_name,
            details={"added": result["added"], "skipped": result["skipped"]},
            backup_file=result.get("backup_file"),
        )
    srv = result["server"]
    return {
        "server": {
            **srv,
            "permissions": get_server_permission_flags(db, current_user, server_name),
        },
        "added": result["added"],
        "skipped": result["skipped"],
        "dns_warnings": result["dns_warnings"],
        "backup_file": result["backup_file"],
    }


@router.delete("/{server_name}/domains/{domain}")
def delete_domain(
    server_name: str,
    domain: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Remove a single domain from a server (requires remove permission)."""
    check_server_permission(db, current_user, server_name, "remove")
    try:
        result = servers_manager.remove_domain(server_name, domain)
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    log_action(
        db,
        current_user,
        "domain.remove",
        target=server_name,
        details={"removed_domain": result["removed_domain"]},
        backup_file=result.get("backup_file"),
    )
    srv = result["server"]
    return {
        "server": {
            **srv,
            "permissions": get_server_permission_flags(db, current_user, server_name),
        },
        "removed_domain": result["removed_domain"],
        "backup_file": result["backup_file"],
    }
