"""SSL certificate inspection combining servers.yml, acme.json, live TLS, and DNS status."""

import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import re
import shutil
import socket
import ssl
import subprocess
from typing import Any

from app.services import docker_manager, servers_manager


def _parse_pem_metadata(pem_bytes: bytes) -> tuple[str | None, int | None, str | None, bool]:
    """Inspect PEM certificate expiry, issuer, and default-cert flag via openssl."""
    if not pem_bytes or not shutil.which("openssl"):
        return None, None, None, False
    try:
        proc = subprocess.run(
            ["openssl", "x509", "-noout", "-enddate", "-issuer", "-subject"],
            input=pem_bytes,
            capture_output=True,
            timeout=5,
        )
        if proc.returncode != 0:
            return None, None, None, False
        out = proc.stdout.decode("utf-8", errors="ignore")
        is_default = "TRAEFIK DEFAULT CERT" in out.upper()

        not_after: str | None = None
        days_left: int | None = None
        m_date = re.search(r"notAfter=(.+)", out)
        if m_date:
            raw_date = m_date.group(1).strip()
            dt = datetime.strptime(raw_date, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
            days_left = (dt - datetime.now(timezone.utc)).days
            not_after = dt.isoformat()

        issuer: str | None = None
        m_iss = re.search(r"issuer=(.+)", out)
        if m_iss:
            raw_iss = m_iss.group(1).strip()
            cn_match = re.search(r"CN\s*=\s*([^,/]+)", raw_iss)
            o_match = re.search(r"O\s*=\s*([^,/]+)", raw_iss)
            issuer = (cn_match.group(1) if cn_match else (o_match.group(1) if o_match else raw_iss)).strip()

        return not_after, days_left, issuer, is_default
    except Exception:
        return None, None, None, False


def _parse_cert_metadata(cert_b64: str) -> tuple[str | None, int | None, str | None]:
    """Decode base64 PEM certificate from acme.json and inspect expiry + issuer."""
    if not cert_b64:
        return None, None, None
    try:
        pem_bytes = base64.b64decode(cert_b64)
    except Exception:
        return None, None, None
    not_after, days_left, issuer, _ = _parse_pem_metadata(pem_bytes)
    return not_after, days_left, issuer


def _probe_live_tls(domain: str, timeout: float = 3.5) -> dict[str, Any] | None:
    """Connect to domain:443 to read live TLS certificate (e.g. Cloudflare proxy certs)."""
    try:
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        with socket.create_connection((domain, 443), timeout=timeout) as sock:
            sock.settimeout(timeout)
            with ctx.wrap_socket(sock, server_hostname=domain) as ssock:
                der = ssock.getpeercert(binary_form=True)
        if not der:
            return None
        pem = ssl.DER_cert_to_PEM_cert(der).encode("utf-8")
        not_after, days_left, issuer, is_default = _parse_pem_metadata(pem)
        if is_default or not_after is None:
            return None
        return {
            "main": domain,
            "not_after": not_after,
            "days_left": days_left,
            "issuer": issuer,
            "has_cert": True,
            "source": "live_tls",
        }
    except Exception:
        return None


def _lookup_cert(domain: str, cert_by_domain: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
    dom_l = domain.lower()
    if dom_l in cert_by_domain:
        return cert_by_domain[dom_l]
    if "." in dom_l:
        wildcard = f"*.{dom_l.split('.', 1)[1]}"
        if wildcard in cert_by_domain:
            return cert_by_domain[wildcard]
    return None


def get_ssl_status(allowed_servers: set[str] | None = None) -> dict[str, Any]:
    """Return per-domain SSL and DNS status filtered by allowed_servers."""
    servers = servers_manager.list_servers()
    if allowed_servers is not None:
        servers = [s for s in servers if s["name"] in allowed_servers]

    acme_certs = docker_manager.read_acme_json()
    cert_by_domain: dict[str, dict[str, Any]] = {}
    parsed_cache: dict[str, tuple[str | None, int | None, str | None]] = {}

    for entry in acme_certs:
        dom_info = entry.get("domain") or {}
        main_dom = str(dom_info.get("main") or "").lower().strip()
        sans = [str(s).lower().strip() for s in (dom_info.get("sans") or []) if s]
        cert_b64 = str(entry.get("certificate") or "")

        if cert_b64:
            if cert_b64 not in parsed_cache:
                parsed_cache[cert_b64] = _parse_cert_metadata(cert_b64)
            not_after, days_left, issuer = parsed_cache[cert_b64]
        else:
            not_after, days_left, issuer = None, None, None

        info = {
            "main": main_dom,
            "not_after": not_after,
            "days_left": days_left,
            "issuer": issuer,
            "has_cert": bool(cert_b64),
        }
        if main_dom:
            cert_by_domain[main_dom] = info
        for san in sans:
            cert_by_domain.setdefault(san, info)

    all_domains = sorted({d for s in servers for d in s["domains"]})
    dns_map = {r["domain"]: r["valid"] for r in servers_manager.check_dns_domains(all_domains)}

    missing_domains = sorted(
        {
            d
            for d in all_domains
            if dns_map.get(d, False) and _lookup_cert(d, cert_by_domain) is None
        }
    )
    if missing_domains:
        with ThreadPoolExecutor(max_workers=min(15, len(missing_domains))) as pool:
            probed = list(pool.map(_probe_live_tls, missing_domains))
        for dom, info in zip(missing_domains, probed):
            if info is not None:
                cert_by_domain[dom.lower()] = info

    items: list[dict[str, Any]] = []
    summary = {
        "total": 0,
        "valid": 0,
        "expiring_soon": 0,
        "expired": 0,
        "pending": 0,
        "no_dns": 0,
    }

    for srv in servers:
        for dom in srv["domains"]:
            dns_ok = dns_map.get(dom, False)
            cert_info = _lookup_cert(dom, cert_by_domain)
            if not dns_ok:
                status = "no_dns"
                summary["no_dns"] += 1
            elif cert_info and cert_info["has_cert"]:
                days_left = cert_info["days_left"]
                if days_left is not None and days_left < 0:
                    status = "expired"
                    summary["expired"] += 1
                elif days_left is not None and days_left < 15:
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
                    "issuer": cert_info["issuer"] if cert_info else None,
                }
            )

    return {
        "summary": summary,
        "acme_certs_count": len(acme_certs),
        "items": items,
    }
