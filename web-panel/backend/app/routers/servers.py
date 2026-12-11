"""Destination servers and domain management endpoints."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import ServerBaseDomain, User, UserServerPermission
from app.schemas import (
    AddDomainsRequest,
    BaseDomainRequest,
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


def _enrich_server(db: Session, user: User, srv: dict) -> dict:
    """Attach merged base_domains, custom_base_domains, and RBAC flags."""
    rows = (
        db.query(ServerBaseDomain)
        .filter(ServerBaseDomain.server_name == srv["name"])
        .all()
    )
    custom_bases = sorted({r.base_domain for r in rows})
    merged_bases = sorted(set(srv.get("base_domains", [])) | set(custom_bases))
    return {
        **srv,
        "base_domains": merged_bases,
        "custom_base_domains": custom_bases,
        "permissions": get_server_permission_flags(db, user, srv["name"]),
    }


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
    return {"items": [_enrich_server(db, current_user, srv) for srv in servers]}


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
        "server": _enrich_server(db, admin, srv),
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
    return {"server": _enrich_server(db, current_user, srv)}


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
    db.query(ServerBaseDomain).filter(
        ServerBaseDomain.server_name == server_name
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
        "server": _enrich_server(db, current_user, srv),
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
        "server": _enrich_server(db, current_user, srv),
        "removed_domain": result["removed_domain"],
        "backup_file": result["backup_file"],
    }


@router.post("/{server_name}/base-domains")
def add_base_domain(
    server_name: str,
    body: BaseDomainRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Register a custom base domain for combobox selection only (not in servers.yml)."""
    check_server_permission(db, current_user, server_name, "add")
    srv = servers_manager.get_server(server_name)
    if not srv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servidor não encontrado.")
    try:
        clean = servers_manager.normalize_domain(body.base_domain.strip().lstrip("."))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    existing = (
        db.query(ServerBaseDomain)
        .filter(
            ServerBaseDomain.server_name == server_name,
            ServerBaseDomain.base_domain == clean,
        )
        .first()
    )
    added = False
    if not existing:
        db.add(ServerBaseDomain(server_name=server_name, base_domain=clean))
        db.commit()
        added = True
        log_action(
            db,
            current_user,
            "base_domain.add",
            target=server_name,
            details={"base_domain": clean},
        )

    return {
        "server": _enrich_server(db, current_user, srv),
        "base_domain": clean,
        "added": added,
    }


@router.delete("/{server_name}/base-domains/{base_domain}")
def delete_base_domain(
    server_name: str,
    base_domain: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Remove a custom base domain from the server's combobox list."""
    check_server_permission(db, current_user, server_name, "remove")
    srv = servers_manager.get_server(server_name)
    if not srv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servidor não encontrado.")
    clean = base_domain.strip().lower().lstrip(".").rstrip(".")
    row = (
        db.query(ServerBaseDomain)
        .filter(
            ServerBaseDomain.server_name == server_name,
            ServerBaseDomain.base_domain == clean,
        )
        .first()
    )
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Domínio base customizado não encontrado.",
        )
    db.delete(row)
    db.commit()
    log_action(
        db,
        current_user,
        "base_domain.remove",
        target=server_name,
        details={"base_domain": clean},
    )
    return {
        "server": _enrich_server(db, current_user, srv),
        "removed_base_domain": clean,
    }
