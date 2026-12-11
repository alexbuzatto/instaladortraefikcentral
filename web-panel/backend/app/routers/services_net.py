"""TCP/UDP network routing endpoints for go2rtc and RustDesk (read/test for all users; mutations Super Admin only)."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.schemas import (
    Go2RtcRequest,
    Go2RtcTestRequest,
    RustDeskClientConfigRequest,
    RustDeskRequest,
    RustDeskTestRequest,
)
from app.security import get_current_user, require_super_admin
from app.services import tcp_udp_manager
from app.services.audit_service import log_action

router = APIRouter(prefix="/api/services", tags=["services"])


@router.get("/network")
def get_network_services(_user: User = Depends(get_current_user)):
    """Return current go2rtc, RustDesk, and saved RustDesk client configurations."""
    return {
        "go2rtc": tcp_udp_manager.get_go2rtc(),
        "rustdesk": tcp_udp_manager.get_rustdesk(),
        "rustdesk_client": tcp_udp_manager.get_rustdesk_client_config(),
    }


@router.put("/go2rtc")
def save_go2rtc(
    body: Go2RtcRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Create or update go2rtc TCP+UDP routing in Traefik Central."""
    try:
        res = tcp_udp_manager.save_go2rtc(body.ip, body.public_port, body.target_port)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    log_action(
        db,
        admin,
        "go2rtc.update",
        target=f"{body.ip}:{body.target_port}",
        details={"public_port": body.public_port, "target_port": body.target_port},
        backup_file=res.get("backup_file"),
    )
    return res


@router.delete("/go2rtc")
def delete_go2rtc(
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Remove go2rtc TCP+UDP routing from Traefik Central."""
    try:
        res = tcp_udp_manager.remove_go2rtc()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    log_action(
        db,
        admin,
        "go2rtc.remove",
        target="go2rtc",
        backup_file=res.get("backup_file"),
    )
    return res


@router.put("/rustdesk")
def save_rustdesk(
    body: RustDeskRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Create or update RustDesk (hbbs + hbbr) TCP/UDP routing in Traefik Central."""
    try:
        res = tcp_udp_manager.save_rustdesk(body.ip, body.web_ports)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    log_action(
        db,
        admin,
        "rustdesk.update",
        target=body.ip,
        details={"web_ports": body.web_ports},
        backup_file=res.get("backup_file"),
    )
    return res


@router.delete("/rustdesk")
def delete_rustdesk(
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Remove RustDesk TCP/UDP routing from Traefik Central."""
    try:
        res = tcp_udp_manager.remove_rustdesk()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    log_action(
        db,
        admin,
        "rustdesk.remove",
        target="rustdesk",
        backup_file=res.get("backup_file"),
    )
    return res


@router.put("/rustdesk/client-config")
def save_rustdesk_client_config(
    body: RustDeskClientConfigRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Save RustDesk client domains and public key for 1-click client configuration."""
    res = tcp_udp_manager.save_rustdesk_client_config(
        public_domain=body.public_domain,
        relay_domain=body.relay_domain,
        public_key=body.public_key,
        api_url=body.api_url,
    )
    log_action(
        db,
        admin,
        "rustdesk.client_config",
        target=res["public_domain"] or "rustdesk-client",
        details={"relay_domain": res["relay_domain"], "has_key": bool(res["public_key"])},
    )
    return res


@router.post("/rustdesk/test")
def test_rustdesk(
    body: RustDeskTestRequest,
    _user: User = Depends(get_current_user),
):
    """Run live TCP + UDP handshake probes for RustDesk internally and externally."""
    try:
        return tcp_udp_manager.test_rustdesk_connectivity(
            ip=body.ip,
            public_domain=body.public_domain,
            web_ports=body.web_ports,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post("/go2rtc/test")
def test_go2rtc(
    body: Go2RtcTestRequest,
    _user: User = Depends(get_current_user),
):
    """Run live TCP probe for go2rtc internally and optionally externally."""
    try:
        return tcp_udp_manager.test_go2rtc_connectivity(
            ip=body.ip,
            public_port=body.public_port,
            target_port=body.target_port,
            public_domain=body.public_domain,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.get("/rustdesk/releases")
def get_rustdesk_releases(
    refresh: bool = False,
    _user: User = Depends(get_current_user),
):
    """Return official RustDesk client downloads for Windows, macOS, Linux, and Android."""
    return tcp_udp_manager.get_rustdesk_releases(force_refresh=refresh)
