"""SSL certificate inspection combining servers.yml, acme.json, and DNS status."""

import base64
from datetime import datetime, timezone
import re
import shutil
import subprocess
from typing import Any

from app.services import docker_manager, servers_manager


def _parse_cert_expiry(cert_b64: str) -> tuple[str | None, int | None]:
    """Decode PEM certificate from acme.json and inspect its expiry via openssl."""
    if not cert_b64 or not shutil.which("openssl"):
        return None, None
    try:
        pem_bytes = base64.b64decode(cert_b64)
        proc = subprocess.run(
            ["openssl", "x509", "-noout", "-enddate"],
            input=pem_bytes,
            capture_output=True,
            timeout=5,
        )
        if proc.returncode != 0:
            return None, None
        out = proc.stdout.decode("utf-8", errors="ignore").strip()
        m = re.search(r"notAfter=(.+)", out)
        if not m:
            return None, None
        raw_date = m.group(1).strip()
        # OpenSSL prints e.g. "Dec  9 19:20:00 2026 GMT"
        dt = datetime.strptime(raw_date, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
        days_left = (dt - datetime.now(timezone.utc)).days
        return dt.isoformat(), days_left
    except Exception:
        return None, None


def get_ssl_status(allowed_servers: set[str] | None = None) -> dict[str, Any]:
    """Return per-domain SSL and DNS status filtered by allowed_servers."""
    servers = servers_manager.list_servers()
    if allowed_servers is not None:
        servers = [s for s in servers if s["name"] in allowed_servers]

    acme_certs = docker_manager.read_acme_json()
    cert_by_domain: dict[str, dict[str, Any]] = {}
    for entry in acme_certs:
        dom_info = entry.get("domain") or {}
        main_dom = str(dom_info.get("main") or "").lower()
        sans = [str(s).lower() for s in (dom_info.get("sans") or [])]
        cert_b64 = str(entry.get("certificate") or "")
        not_after, days_left = _parse_cert_expiry(cert_b64) if cert_b64 else (None, None)
        info = {
            "main": main_dom,
            "not_after": not_after,
            "days_left": days_left,
            "has_cert": bool(cert_b64),
        }
        if main_dom:
            cert_by_domain[main_dom] = info
        for san in sans:
            cert_by_domain.setdefault(san, info)

    all_domains = sorted({d for s in servers for d in s["domains"]})
    dns_map = {r["domain"]: r["valid"] for r in servers_manager.check_dns_domains(all_domains)}

    items: list[dict[str, Any]] = []
    summary = {"total": 0, "valid": 0, "expiring_soon": 0, "pending": 0, "no_dns": 0}

    for srv in servers:
        for dom in srv["domains"]:
            dns_ok = dns_map.get(dom, False)
            cert_info = cert_by_domain.get(dom)
            if not dns_ok:
                status = "no_dns"
                summary["no_dns"] += 1
            elif cert_info and cert_info["has_cert"]:
                days_left = cert_info["days_left"]
                if days_left is not None and days_left < 15:
                    status = "expiring_soon"
                    summary["expiring_soon"] += 1
                else:
                    status = "valid"
                    summary["valid"] += 1
            else:
                status = "pending"
                summary["pending"] += 1

            summary["total"] += 1
            items.append(
                {
                    "domain": dom,
                    "server_name": srv["name"],
                    "dns_valid": dns_ok,
                    "status": status,
                    "days_left": cert_info["days_left"] if cert_info else None,
                    "not_after": cert_info["not_after"] if cert_info else None,
                }
            )

    return {"summary": summary, "items": items}
