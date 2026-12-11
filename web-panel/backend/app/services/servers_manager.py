"""1:1 compatible manager for /root/traefik-central/dynamic-config/servers.yml."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from ipaddress import ip_address
from pathlib import Path
import re
import shutil
import socket
from typing import Any

import yaml

from app.config import settings
from app.services.file_lock import config_lock

SERVER_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]+$")
DOMAIN_RE = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
HOST_RE = re.compile(r"Host\(`([^`]+)`\)")

EMPTY_SERVERS_HEADER = "# Nenhum servidor configurado. Use o Painel Web ou o menu opção 5.\n"


def _dynamic_dir() -> Path:
    return Path(settings.TRAEFIK_DIR) / "dynamic-config"


def _servers_file() -> Path:
    return _dynamic_dir() / "servers.yml"


def _lock_file() -> Path:
    return _dynamic_dir() / ".config.lock"


def ensure_servers_file() -> Path:
    """Ensure dynamic-config directory and servers.yml exist."""
    dyn = _dynamic_dir()
    dyn.mkdir(parents=True, exist_ok=True)
    srv = _servers_file()
    if not srv.exists():
        srv.write_text(EMPTY_SERVERS_HEADER, encoding="utf-8")
    return srv


def validate_ip(ip: str) -> str:
    """Validate IPv4 address string."""
    cleaned = ip.strip()
    try:
        parsed = ip_address(cleaned)
    except ValueError as exc:
        raise ValueError(f"IP inválido: {ip}") from exc
    if parsed.version != 4:
        raise ValueError(f"Informe um endereço IPv4 válido: {ip}")
    return str(parsed)


def normalize_domain(domain: str) -> str:
    """Normalize and validate a domain name."""
    cleaned = domain.strip().lower().rstrip(".")
    if not DOMAIN_RE.match(cleaned):
        raise ValueError(f"Domínio inválido: {domain}")
    return cleaned


def _create_backup(filepath: Path, prefix_tag: str = "") -> str | None:
    """Create a timestamped backup of filepath and return its filename."""
    if not filepath.exists():
        return None
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    tag = f".{prefix_tag}" if prefix_tag else ""
    bak_name = f"{filepath.name}.bak{tag}.{ts}"
    bak_path = filepath.parent / bak_name
    counter = 1
    while bak_path.exists():
        bak_name = f"{filepath.name}.bak{tag}.{ts}_{counter}"
        bak_path = filepath.parent / bak_name
        counter += 1
    shutil.copy2(filepath, bak_path)
    return bak_name


def _extract_base_domains(domains: list[str]) -> list[str]:
    bases = set()
    for dom in domains:
        parts = dom.split(".")
        if len(parts) >= 2:
            bases.add(".".join(parts[1:]))
    return sorted(bases)


def _parse_servers_from_text(content: str) -> list[dict[str, Any]]:
    """Parse destination servers from servers.yml content."""
    if not content.strip():
        return []
    try:
        data = yaml.safe_load(content)
    except yaml.YAMLError:
        data = None

    if not isinstance(data, dict) or "http" not in data:
        return []

    http_cfg = data.get("http") or {}
    routers = http_cfg.get("routers") or {}
    services = http_cfg.get("services") or {}
    if not isinstance(routers, dict):
        return []

    servers: list[dict[str, Any]] = []
    for name, router_cfg in routers.items():
        if not isinstance(router_cfg, dict):
            continue
        rule = str(router_cfg.get("rule") or "")
        domains = HOST_RE.findall(rule)
        svc_name = str(router_cfg.get("service") or f"{name}-svc")
        svc_cfg = services.get(svc_name) if isinstance(services, dict) else None

        ip = ""
        port = 443
        url = ""
        if isinstance(svc_cfg, dict):
            lb = svc_cfg.get("loadBalancer") or {}
            srv_list = lb.get("servers") or []
            if srv_list and isinstance(srv_list[0], dict):
                url = str(srv_list[0].get("url") or "")
                m = re.match(r"^https?://([^:/]+)(?::(\d+))?", url)
                if m:
                    ip = m.group(1)
                    if m.group(2):
                        port = int(m.group(2))

        tls_cfg = router_cfg.get("tls") or {}
        tls_domains = []
        if isinstance(tls_cfg, dict) and isinstance(tls_cfg.get("domains"), list):
            for entry in tls_cfg["domains"]:
                if isinstance(entry, dict) and entry.get("main"):
                    tls_domains.append(str(entry["main"]))

        servers.append(
            {
                "name": str(name),
                "ip": ip,
                "port": port,
                "url": url,
                "domains": domains,
                "base_domains": _extract_base_domains(domains),
                "tls_domains": tls_domains,
            }
        )
    return servers


def list_servers() -> list[dict[str, Any]]:
    """List all destination servers configured in servers.yml."""
    srv_file = _servers_file()
    if not srv_file.exists():
        return []
    content = srv_file.read_text(encoding="utf-8")
    return _parse_servers_from_text(content)


def get_server(server_name: str) -> dict[str, Any] | None:
    """Return a single server configuration by name, or None."""
    for srv in list_servers():
        if srv["name"] == server_name:
            return srv
    return None


def _resolve_single_dns(domain: str) -> dict[str, Any]:
    """Check if domain resolves via DNS (A/AAAA/CNAME)."""
    try:
        infos = socket.getaddrinfo(domain, 80, socket.AF_INET)
        ips = sorted({item[4][0] for item in infos if item[4]})
        return {"domain": domain, "valid": True, "ips": ips}
    except socket.gaierror as exc:
        return {"domain": domain, "valid": False, "ips": [], "error": str(exc)}


def check_dns_domains(domains: list[str]) -> list[dict[str, Any]]:
    """Check DNS resolution for a list of domains in parallel."""
    cleaned = [d.strip().lower() for d in domains if d and d.strip()]
    if not cleaned:
        return []
    with ThreadPoolExecutor(max_workers=min(10, len(cleaned))) as pool:
        return list(pool.map(_resolve_single_dns, cleaned))


def _sync_tls_domains_text(content: str, keep_all: bool = True) -> tuple[str, dict[str, list[str]]]:
    """Port of traefik_sync_domains.py keeping exact servers.yml structure."""
    routers_found: dict[str, list[str]] = {}
    for match in re.finditer(r'    ([^\s:]+):\n      rule: "([^"]+)"', content, re.MULTILINE):
        name = match.group(1)
        if name.endswith("-svc") or name == "insecure":
            continue
        doms = HOST_RE.findall(match.group(2))
        if doms:
            routers_found[name] = sorted(set(doms))

    removed_by_router: dict[str, list[str]] = {}
    if not routers_found:
        return content, removed_by_router

    if not keep_all:
        all_doms = sorted({d for doms in routers_found.values() for d in doms})
        dns_map = {r["domain"]: r["valid"] for r in check_dns_domains(all_doms)}
        for rname, doms in routers_found.items():
            bad = [d for d in doms if not dns_map.get(d, False)]
            if bad:
                removed_by_router[rname] = bad
                good = [d for d in doms if d not in bad]
                if not good:
                    content = re.sub(
                        rf"    {re.escape(rname)}:.*?(?=\n    [a-zA-Z0-9_-]+:|\n  services:|\Z)",
                        "",
                        content,
                        flags=re.DOTALL,
                    )
                    content = re.sub(
                        rf"    {re.escape(rname)}-svc:.*?(?=\n    [a-zA-Z0-9_-]+:|\Z)",
                        "",
                        content,
                        flags=re.DOTALL,
                    )
                else:
                    new_rule = " || ".join(f"Host(`{d}`)" for d in good)
                    content = re.sub(
                        rf'(    {re.escape(rname)}:\n      rule: )"[^"]*"',
                        lambda m, nr=new_rule: f'{m.group(1)}"{nr}"',
                        content,
                    )

    block_re = re.compile(
        r"^    ([a-zA-Z0-9_-]+):\n(.*?)(?=^    [a-zA-Z0-9_-]+:|^  services:|\Z)",
        re.MULTILINE | re.DOTALL,
    )

    def _replace_tls_domains(match: re.Match[str]) -> str:
        name, block = match.group(1), match.group(2)
        if "      rule:" not in block or "certResolver: letsencrypt" not in block:
            return match.group(0)
        mrule = re.search(r'      rule: "([^"]*)"', block)
        if not mrule:
            return match.group(0)
        doms = HOST_RE.findall(mrule.group(1))
        if not doms:
            return match.group(0)
        new_domains = "        domains:\n" + "".join(f"          - main: {d}\n" for d in doms)
        marker = "        certResolver: letsencrypt\n"
        idx = block.find(marker)
        if idx < 0:
            return match.group(0)
        prefix = block[: idx + len(marker)]
        return f"    {name}:\n" + prefix + new_domains

    out = block_re.sub(_replace_tls_domains, content)
    out = re.sub(r"(\n  services:)", r"\n\1", out, count=1)
    out = re.sub(r"\n{3,}", "\n\n", out)
    if not re.search(r"^    [a-zA-Z0-9_-]+:", out, re.MULTILINE):
        out = EMPTY_SERVERS_HEADER
    elif not out.endswith("\n"):
        out += "\n"
    return out, removed_by_router


def add_server(name: str, ip: str, port: int, domains: list[str]) -> dict[str, Any]:
    """Add a new destination server router + service to servers.yml."""
    cleaned_name = name.strip()
    if not SERVER_NAME_RE.match(cleaned_name):
        raise ValueError("Nome do servidor deve conter apenas letras, números, '-' ou '_'.")
    valid_ip = validate_ip(ip)
    normalized_domains = []
    seen = set()
    for d in domains:
        nd = normalize_domain(d)
        if nd not in seen:
            seen.add(nd)
            normalized_domains.append(nd)
    if not normalized_domains:
        raise ValueError("Informe pelo menos um domínio válido.")

    with config_lock(_lock_file()):
        srv_file = ensure_servers_file()
        existing = list_servers()
        if any(s["name"] == cleaned_name for s in existing):
            raise ValueError(f"Servidor '{cleaned_name}' já existe.")

        dns_results = check_dns_domains(normalized_domains)
        dns_warnings = [r["domain"] for r in dns_results if not r["valid"]]

        backup_file = _create_backup(srv_file)
        content = srv_file.read_text(encoding="utf-8")

        rule = " || ".join(f"Host(`{d}`)" for d in normalized_domains)
        router_block = (
            f"\n    {cleaned_name}:\n"
            f'      rule: "{rule}"\n'
            f"      entryPoints:\n"
            f"        - websecure\n"
            f"      service: {cleaned_name}-svc\n"
            f"      tls:\n"
            f"        certResolver: letsencrypt\n"
        )
        service_block = (
            f"\n    {cleaned_name}-svc:\n"
            f"      loadBalancer:\n"
            f"        passHostHeader: true\n"
            f"        serversTransport: insecure@file\n"
            f"        servers:\n"
            f'          - url: "https://{valid_ip}:{port}"\n'
        )

        has_http = bool(re.search(r"^http:", content, re.MULTILINE))
        if not has_http:
            new_content = (
                "# ROTEAMENTO - TRAEFIK CENTRAL (TLS TERMINATION)\n\n"
                "http:\n"
                "  serversTransports:\n"
                "    insecure:\n"
                "      insecureSkipVerify: true\n"
                "  routers:\n"
                + router_block
                + "\n  services:\n"
                + service_block
            )
        else:
            new_content = re.sub(
                r"(  routers:)(.*?)(  services:)",
                lambda m: f"{m.group(1)}{m.group(2)}{router_block}{m.group(3)}",
                content,
                count=1,
                flags=re.DOTALL,
            )
            new_content = new_content.rstrip() + "\n" + service_block

        synced, _ = _sync_tls_domains_text(new_content, keep_all=True)
        srv_file.write_text(synced, encoding="utf-8")

    return {
        "server": get_server(cleaned_name),
        "dns_warnings": dns_warnings,
        "backup_file": backup_file,
    }


def remove_server(server_name: str) -> dict[str, Any]:
    """Remove a destination server and its -svc block from servers.yml."""
    with config_lock(_lock_file()):
        srv_file = ensure_servers_file()
        target = get_server(server_name)
        if not target:
            raise KeyError(f"Servidor '{server_name}' não encontrado.")

        backup_file = _create_backup(srv_file)
        lines = srv_file.read_text(encoding="utf-8").splitlines(keepends=True)
        result: list[str] = []
        skip = False
        pattern = re.compile(rf"^    {re.escape(server_name)}(-svc)?:\s*$")

        for line in lines:
            if pattern.match(line):
                skip = True
                continue
            if skip:
                stripped = line.rstrip("\r\n")
                if stripped == "" or (len(stripped) - len(stripped.lstrip())) > 4:
                    continue
                skip = False
            if not skip:
                result.append(line)

        content = "".join(result)
        if not re.search(r"^    [a-zA-Z0-9_-]+:", content, re.MULTILINE):
            content = EMPTY_SERVERS_HEADER
        else:
            content = re.sub(r"\n{3,}", "\n\n", content)
            if not content.endswith("\n"):
                content += "\n"

        srv_file.write_text(content, encoding="utf-8")

    return {"removed": server_name, "backup_file": backup_file}


def add_domains(server_name: str, domains: list[str]) -> dict[str, Any]:
    """Add new domains to an existing server keeping all existing domains."""
    normalized: list[str] = []
    seen_input = set()
    for d in domains:
        nd = normalize_domain(d)
        if nd not in seen_input:
            seen_input.add(nd)
            normalized.append(nd)

    with config_lock(_lock_file()):
        srv_file = ensure_servers_file()
        srv = get_server(server_name)
        if not srv:
            raise KeyError(f"Servidor '{server_name}' não encontrado.")

        existing = srv["domains"]
        existing_set = set(existing)
        added = [d for d in normalized if d not in existing_set]
        skipped = [d for d in normalized if d in existing_set]
        if not added:
            return {
                "server": srv,
                "added": [],
                "skipped": skipped,
                "dns_warnings": [],
                "backup_file": None,
            }

        dns_results = check_dns_domains(added)
        dns_warnings = [r["domain"] for r in dns_results if not r["valid"]]

        all_domains = existing + added
        new_rule = " || ".join(f"Host(`{d}`)" for d in all_domains)

        backup_file = _create_backup(srv_file)
        content = srv_file.read_text(encoding="utf-8")
        updated, count = re.subn(
            rf'(    {re.escape(server_name)}:\n      rule: )"[^"]*"',
            lambda m: f'{m.group(1)}"{new_rule}"',
            content,
        )
        if count == 0:
            raise ValueError(f"Bloco rule de '{server_name}' não encontrado no servers.yml.")

        synced, _ = _sync_tls_domains_text(updated, keep_all=True)
        srv_file.write_text(synced, encoding="utf-8")

    return {
        "server": get_server(server_name),
        "added": added,
        "skipped": skipped,
        "dns_warnings": dns_warnings,
        "backup_file": backup_file,
    }


def remove_domain(server_name: str, domain: str) -> dict[str, Any]:
    """Remove a single domain from an existing server."""
    target_dom = domain.strip().lower()
    with config_lock(_lock_file()):
        srv_file = ensure_servers_file()
        srv = get_server(server_name)
        if not srv:
            raise KeyError(f"Servidor '{server_name}' não encontrado.")

        existing = srv["domains"]
        if target_dom not in existing:
            raise KeyError(f"Domínio '{target_dom}' não encontrado em '{server_name}'.")
        if len(existing) <= 1:
            raise ValueError(
                "Não é possível remover o último domínio do servidor. Remova o servidor se desejar."
            )

        remaining = [d for d in existing if d != target_dom]
        new_rule = " || ".join(f"Host(`{d}`)" for d in remaining)

        backup_file = _create_backup(srv_file)
        content = srv_file.read_text(encoding="utf-8")
        updated, count = re.subn(
            rf'(    {re.escape(server_name)}:\n      rule: )"[^"]*"',
            lambda m: f'{m.group(1)}"{new_rule}"',
            content,
        )
        if count == 0:
            raise ValueError(f"Bloco rule de '{server_name}' não encontrado no servers.yml.")

        synced, _ = _sync_tls_domains_text(updated, keep_all=True)
        srv_file.write_text(synced, encoding="utf-8")

    return {
        "server": get_server(server_name),
        "removed_domain": target_dom,
        "backup_file": backup_file,
    }


def list_invalid_dns(allowed_servers: set[str] | None = None) -> list[dict[str, Any]]:
    """Return DNS resolution status for domains across allowed servers."""
    servers = list_servers()
    if allowed_servers is not None:
        servers = [s for s in servers if s["name"] in allowed_servers]

    domain_to_servers: dict[str, list[str]] = {}
    for srv in servers:
        for dom in srv["domains"]:
            domain_to_servers.setdefault(dom, []).append(srv["name"])

    all_domains = sorted(domain_to_servers.keys())
    dns_results = check_dns_domains(all_domains)
    output: list[dict[str, Any]] = []
    for res in dns_results:
        if not res["valid"]:
            output.append(
                {
                    "domain": res["domain"],
                    "servers": domain_to_servers.get(res["domain"], []),
                    "error": res.get("error", "NXDOMAIN"),
                }
            )
    return output


def diagnose_and_fix(dry_run: bool = True) -> dict[str, Any]:
    """Find domains without valid DNS; optionally remove them and regenerate tls.domains."""
    with config_lock(_lock_file()):
        srv_file = ensure_servers_file()
        servers = list_servers()
        all_domains = sorted({d for s in servers for d in s["domains"]})
        if not all_domains:
            return {
                "dry_run": dry_run,
                "invalid_by_server": {},
                "removed_routers": [],
                "backup_file": None,
                "total_invalid": 0,
            }

        dns_map = {r["domain"]: r["valid"] for r in check_dns_domains(all_domains)}
        invalid_by_server: dict[str, list[str]] = {}
        removed_routers: list[str] = []

        for srv in servers:
            bad = [d for d in srv["domains"] if not dns_map.get(d, False)]
            if bad:
                invalid_by_server[srv["name"]] = bad
                if len(bad) >= len(srv["domains"]):
                    removed_routers.append(srv["name"])

        total_invalid = sum(len(v) for v in invalid_by_server.values())
        backup_file = None

        if not dry_run and total_invalid > 0:
            backup_file = _create_backup(srv_file, prefix_tag="diag")
            content = srv_file.read_text(encoding="utf-8")
            updated, _ = _sync_tls_domains_text(content, keep_all=False)
            srv_file.write_text(updated, encoding="utf-8")

    return {
        "dry_run": dry_run,
        "invalid_by_server": invalid_by_server,
        "removed_routers": removed_routers,
        "backup_file": backup_file,
        "total_invalid": total_invalid,
    }


def apply_cert_queue() -> dict[str, Any]:
    """Regenerate tls.domains (1 cert per domain) across all routers keeping all domains."""
    with config_lock(_lock_file()):
        srv_file = ensure_servers_file()
        backup_file = _create_backup(srv_file, prefix_tag="fila")
        content = srv_file.read_text(encoding="utf-8")
        updated, _ = _sync_tls_domains_text(content, keep_all=True)
        srv_file.write_text(updated, encoding="utf-8")
    return {"backup_file": backup_file, "servers_count": len(list_servers())}


def test_server_connectivity(ip: str, port: int = 443, timeout: float = 3.0) -> dict[str, Any]:
    """Test raw TCP connectivity to a destination server IP and port."""
    valid_ip = validate_ip(ip)
    try:
        with socket.create_connection((valid_ip, port), timeout=timeout):
            return {"ip": valid_ip, "port": port, "reachable": True, "error": None}
    except OSError as exc:
        return {"ip": valid_ip, "port": port, "reachable": False, "error": str(exc)}


def _backup_target_path(filename: str) -> Path | None:
    """Resolve the target file path for a known backup filename."""
    if filename.startswith("servers.yml.bak."):
        return _dynamic_dir() / "servers.yml"
    if filename.startswith("go2rtc.yml.bak."):
        return _dynamic_dir() / "go2rtc.yml"
    if filename.startswith("rustdesk.yml.bak."):
        return _dynamic_dir() / "rustdesk.yml"
    if filename.startswith("docker-compose.yml.bak."):
        return Path(settings.TRAEFIK_DIR) / "docker-compose.yml"
    return None


def _backup_source_path(filename: str) -> Path | None:
    """Validate safe backup filename and locate it on disk."""
    if not filename or Path(filename).name != filename:
        return None
    if filename.startswith("docker-compose.yml.bak."):
        return Path(settings.TRAEFIK_DIR) / filename
    if ".bak." in filename:
        return _dynamic_dir() / filename
    return None


def list_backups() -> list[dict[str, Any]]:
    """List available configuration backups sorted newest first."""
    items: list[dict[str, Any]] = []
    dyn = _dynamic_dir()
    base = Path(settings.TRAEFIK_DIR)
    backups_dir = base / "backups"

    candidates: list[Path] = []
    if dyn.exists():
        candidates.extend(dyn.glob("*.bak.*"))
    if base.exists():
        candidates.extend(base.glob("docker-compose.yml.bak.*"))
    if backups_dir.exists():
        candidates.extend(backups_dir.glob("*.bak.*"))

    for path in candidates:
        if not path.is_file():
            continue
        stat = path.stat()
        target = _backup_target_path(path.name)
        if target is not None:
            target_label = target.name
            restorable = True
        elif path.name.startswith("acme.json.bak."):
            target_label = "acme.json (backups/)"
            restorable = False
        else:
            target_label = "desconhecido"
            restorable = False
        items.append(
            {
                "filename": path.name,
                "target": target_label,
                "restorable": restorable,
                "size_bytes": stat.st_size,
                "modified_at": datetime.fromtimestamp(stat.st_mtime).isoformat(),
                "mtime": stat.st_mtime,
            }
        )

    items.sort(key=lambda x: x["mtime"], reverse=True)
    for item in items:
        item.pop("mtime", None)
    return items


def restore_backup(filename: str) -> dict[str, Any]:
    """Restore a backup file safely after saving a pre-restore snapshot."""
    src = _backup_source_path(filename)
    target = _backup_target_path(filename)
    if src is None or target is None or not src.is_file():
        raise FileNotFoundError(f"Backup '{filename}' não encontrado.")

    with config_lock(_lock_file()):
        pre_restore = _create_backup(target, prefix_tag="pre_restore")
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, target)

    return {"restored": filename, "target": target.name, "pre_restore_backup": pre_restore}


def cleanup_backups(keep: int = 5) -> dict[str, Any]:
    """Keep the newest `keep` backups per config prefix and remove older ones."""
    dyn = _dynamic_dir()
    base = Path(settings.TRAEFIK_DIR)
    backups_dir = base / "backups"
    removed: list[str] = []

    groups_map: dict[tuple[str, str], list[Path]] = {}
    for scope, directory in (
        ("dynamic", dyn),
        ("base", base),
        ("backups", backups_dir),
    ):
        if not directory.exists():
            continue
        glob_pat = "docker-compose.yml.bak.*" if scope == "base" else "*.bak.*"
        for path in directory.glob(glob_pat):
            if not path.is_file():
                continue
            prefix = path.name.split(".bak.", 1)[0]
            groups_map.setdefault((scope, prefix), []).append(path)

    with config_lock(_lock_file()):
        for files in groups_map.values():
            ordered = sorted(files, key=lambda p: p.stat().st_mtime, reverse=True)
            for old_file in ordered[keep:]:
                try:
                    old_file.unlink()
                    removed.append(old_file.name)
                except OSError:
                    pass

    return {"removed_count": len(removed), "removed": removed, "kept_per_group": keep}
