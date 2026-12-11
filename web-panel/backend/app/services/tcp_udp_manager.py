"""1:1 compatible manager for go2rtc and RustDesk TCP/UDP routing in Traefik Central."""

import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
from pathlib import Path
import re
import shutil
import socket
import time
from typing import Any
import urllib.error
import urllib.request

from app.config import settings
from app.services import docker_manager
from app.services.file_lock import config_lock
from app.services.servers_manager import check_dns_domains, list_servers, validate_ip


def _base_dir() -> Path:
    return Path(settings.TRAEFIK_DIR)


def _dynamic_dir() -> Path:
    return _base_dir() / "dynamic-config"


def _compose_file() -> Path:
    return _base_dir() / "docker-compose.yml"


def _lock_file() -> Path:
    return _dynamic_dir() / ".config.lock"


def _backup_file(filepath: Path) -> Path | None:
    if not filepath.exists():
        return None
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    bak = filepath.parent / f"{filepath.name}.bak.{ts}"
    counter = 1
    while bak.exists():
        bak = filepath.parent / f"{filepath.name}.bak.{ts}_{counter}"
        counter += 1
    shutil.copy2(filepath, bak)
    return bak


def get_go2rtc() -> dict[str, Any]:
    """Read current go2rtc configuration from dynamic-config/go2rtc.yml."""
    go2rtc_file = _dynamic_dir() / "go2rtc.yml"
    if not go2rtc_file.exists():
        return {
            "enabled": False,
            "ip": "",
            "public_port": 8555,
            "target_port": 8555,
        }

    content = go2rtc_file.read_text(encoding="utf-8")
    pub_match = re.search(r"Porta publicada no Central:\s*(\d+)", content)
    addr_match = re.search(r'address:\s*"([0-9.]+):(\d+)"', content)
    return {
        "enabled": True,
        "ip": addr_match.group(1) if addr_match else "",
        "public_port": int(pub_match.group(1)) if pub_match else 8555,
        "target_port": int(addr_match.group(2)) if addr_match else 8555,
    }


def _update_compose_go2rtc(
    compose_path: Path, old_port: int | None, enabled: bool, new_port: int
) -> None:
    content = compose_path.read_text(encoding="utf-8")
    content = re.sub(
        r"[ \t]*# BEGIN GO2RTC ENTRYPOINTS.*?# END GO2RTC ENTRYPOINTS[ \t]*\n?",
        "",
        content,
        flags=re.DOTALL,
    )
    content = re.sub(
        r"[ \t]*# BEGIN GO2RTC PORTS.*?# END GO2RTC PORTS[ \t]*\n?",
        "",
        content,
        flags=re.DOTALL,
    )
    content = re.sub(
        r'^[ \t]*-[ \t]*"--entrypoints\.go2rtc-(tcp|udp)\.address=.*"[ \t]*\n',
        "",
        content,
        flags=re.MULTILINE,
    )
    if old_port is not None:
        for proto in ("tcp", "udp"):
            pattern = (
                rf"^[ \t]*-[ \t]*target:[ \t]*{old_port}\n"
                rf"[ \t]*published:[ \t]*{old_port}\n"
                rf"[ \t]*protocol:[ \t]*{proto}\n"
                rf"[ \t]*mode:[ \t]*host\n"
            )
            content = re.sub(pattern, "", content, flags=re.MULTILINE)

    if enabled:
        entry_anchor = '      - "--entrypoints.dashboard.address=:8080"\n'
        if entry_anchor not in content:
            raise ValueError("Anchor de entrypoint (:8080) não encontrado no docker-compose.yml.")
        entry_block = (
            "      # BEGIN GO2RTC ENTRYPOINTS\n"
            f'      - "--entrypoints.go2rtc-tcp.address=:{new_port}/tcp"\n'
            f'      - "--entrypoints.go2rtc-udp.address=:{new_port}/udp"\n'
            "      # END GO2RTC ENTRYPOINTS\n"
        )
        content = content.replace(entry_anchor, entry_anchor + entry_block, 1)

        port_anchor = (
            "      - target: 8080\n"
            "        published: 8080\n"
            "        mode: host\n"
        )
        if port_anchor not in content:
            raise ValueError("Anchor de porta (8080) não encontrado no docker-compose.yml.")
        port_block = (
            "      # BEGIN GO2RTC PORTS\n"
            f"      - target: {new_port}\n"
            f"        published: {new_port}\n"
            "        protocol: tcp\n"
            "        mode: host\n"
            f"      - target: {new_port}\n"
            f"        published: {new_port}\n"
            "        protocol: udp\n"
            "        mode: host\n"
            "      # END GO2RTC PORTS\n"
        )
        content = content.replace(port_anchor, port_anchor + port_block, 1)

    content = re.sub(r"\n{3,}", "\n\n", content)
    compose_path.write_text(content, encoding="utf-8")


def _write_go2rtc_yml(path: Path, ip: str, public_port: int, target_port: int) -> None:
    content = (
        "# ============================================================================\n"
        "# GO2RTC / WEBRTC\n"
        "# ============================================================================\n"
        f"# Porta publicada no Central: {public_port}/TCP+UDP\n"
        f"# Destino configurado: {ip}:{target_port}\n"
        "# ============================================================================\n\n"
        "tcp:\n"
        "  routers:\n"
        "    go2rtc-tcp:\n"
        "      entryPoints: [go2rtc-tcp]\n"
        '      rule: "HostSNI(`*`)"\n'
        "      service: go2rtc-tcp\n"
        "  services:\n"
        "    go2rtc-tcp:\n"
        "      loadBalancer:\n"
        "        servers:\n"
        f'          - address: "{ip}:{target_port}"\n\n'
        "udp:\n"
        "  routers:\n"
        "    go2rtc-udp:\n"
        "      entryPoints: [go2rtc-udp]\n"
        "      service: go2rtc-udp\n"
        "  services:\n"
        "    go2rtc-udp:\n"
        "      loadBalancer:\n"
        "        servers:\n"
        f'          - address: "{ip}:{target_port}"\n'
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def save_go2rtc(ip: str, public_port: int, target_port: int) -> dict[str, Any]:
    """Enable or update go2rtc TCP+UDP configuration and deploy with rollback."""
    valid_ip = validate_ip(ip)
    if public_port in (80, 443, 8080):
        raise ValueError("As portas 80, 443 e 8080 são reservadas pelo Traefik Central.")

    with config_lock(_lock_file()):
        compose_path = _compose_file()
        if not compose_path.exists():
            raise FileNotFoundError("docker-compose.yml do Traefik Central não encontrado.")

        current = get_go2rtc()
        old_port = current["public_port"] if current["enabled"] else None
        go2rtc_path = _dynamic_dir() / "go2rtc.yml"

        compose_bak = _backup_file(compose_path)
        dynamic_bak = _backup_file(go2rtc_path)
        assert compose_bak is not None

        _update_compose_go2rtc(compose_path, old_port, True, public_port)
        _write_go2rtc_yml(go2rtc_path, valid_ip, public_port, target_port)

        managed_ports = [(public_port, "tcp"), (public_port, "udp")]
        if old_port is not None and old_port != public_port:
            managed_ports.extend([(old_port, "tcp"), (old_port, "udp")])

        ok, msg = docker_manager.update_traefik_service_with_rollback(
            compose_file=compose_path,
            compose_backup=compose_bak,
            dynamic_file=go2rtc_path,
            dynamic_backup=dynamic_bak,
            remove_arg_prefixes=("--entrypoints.go2rtc-",),
            add_args=[
                f"--entrypoints.go2rtc-tcp.address=:{public_port}/tcp",
                f"--entrypoints.go2rtc-udp.address=:{public_port}/udp",
            ],
            managed_ports=managed_ports,
            desired_ports=[(public_port, "tcp"), (public_port, "udp")],
        )
        if not ok:
            raise RuntimeError(msg)

    return {"config": get_go2rtc(), "message": msg, "backup_file": compose_bak.name}


def remove_go2rtc() -> dict[str, Any]:
    """Remove go2rtc configuration from Traefik Central and deploy with rollback."""
    with config_lock(_lock_file()):
        compose_path = _compose_file()
        go2rtc_path = _dynamic_dir() / "go2rtc.yml"
        if not compose_path.exists():
            raise FileNotFoundError("docker-compose.yml do Traefik Central não encontrado.")
        if not go2rtc_path.exists():
            raise FileNotFoundError("go2rtc não está configurado.")

        current = get_go2rtc()
        compose_bak = _backup_file(compose_path)
        dynamic_bak = _backup_file(go2rtc_path)
        assert compose_bak is not None

        _update_compose_go2rtc(compose_path, current["public_port"], False, current["public_port"])
        go2rtc_path.unlink(missing_ok=True)

        managed_ports = [
            (current["public_port"], "tcp"),
            (current["public_port"], "udp"),
        ]
        ok, msg = docker_manager.update_traefik_service_with_rollback(
            compose_file=compose_path,
            compose_backup=compose_bak,
            dynamic_file=go2rtc_path,
            dynamic_backup=dynamic_bak,
            remove_arg_prefixes=("--entrypoints.go2rtc-",),
            add_args=[],
            managed_ports=managed_ports,
            desired_ports=[],
        )
        if not ok:
            raise RuntimeError(msg)

    return {"config": get_go2rtc(), "message": msg, "backup_file": compose_bak.name}


def get_rustdesk() -> dict[str, Any]:
    """Read current RustDesk configuration from dynamic-config/rustdesk.yml."""
    rustdesk_file = _dynamic_dir() / "rustdesk.yml"
    if not rustdesk_file.exists():
        return {
            "enabled": False,
            "ip": "",
            "web_ports": False,
            "ports": [],
        }

    content = rustdesk_file.read_text(encoding="utf-8")
    addr_match = re.search(r'address:\s*"([0-9.]+):', content)
    web_ports = "rustdesk-21118:" in content
    ports = ["21115/tcp", "21116/tcp", "21116/udp", "21117/tcp"]
    if web_ports:
        ports.extend(["21118/tcp", "21119/tcp"])
    return {
        "enabled": True,
        "ip": addr_match.group(1) if addr_match else "",
        "web_ports": web_ports,
        "ports": ports,
    }


def _update_compose_rustdesk(compose_path: Path, enabled: bool, web_ports: bool) -> None:
    content = compose_path.read_text(encoding="utf-8")
    content = re.sub(
        r"[ \t]*# BEGIN RUSTDESK ENTRYPOINTS.*?# END RUSTDESK ENTRYPOINTS[ \t]*\n?",
        "",
        content,
        flags=re.DOTALL,
    )
    content = re.sub(
        r"[ \t]*# BEGIN RUSTDESK PORTS.*?# END RUSTDESK PORTS[ \t]*\n?",
        "",
        content,
        flags=re.DOTALL,
    )
    content = re.sub(
        r'^[ \t]*-[ \t]*"--entrypoints\.rustdesk-[^"]*"[ \t]*\n',
        "",
        content,
        flags=re.MULTILINE,
    )

    if enabled:
        entry_anchor = '      - "--entrypoints.dashboard.address=:8080"\n'
        if entry_anchor not in content:
            raise ValueError("Anchor de entrypoint (:8080) não encontrado no docker-compose.yml.")

        entry_lines = [
            "      # BEGIN RUSTDESK ENTRYPOINTS\n",
            '      - "--entrypoints.rustdesk-21115.address=:21115/tcp"\n',
            '      - "--entrypoints.rustdesk-21116-tcp.address=:21116/tcp"\n',
            '      - "--entrypoints.rustdesk-21116-udp.address=:21116/udp"\n',
            '      - "--entrypoints.rustdesk-21116-udp.udp.timeout=120s"\n',
            '      - "--entrypoints.rustdesk-21117.address=:21117/tcp"\n',
        ]
        if web_ports:
            entry_lines.extend(
                [
                    '      - "--entrypoints.rustdesk-21118.address=:21118/tcp"\n',
                    '      - "--entrypoints.rustdesk-21119.address=:21119/tcp"\n',
                ]
            )
        entry_lines.append("      # END RUSTDESK ENTRYPOINTS\n")
        content = content.replace(entry_anchor, entry_anchor + "".join(entry_lines), 1)

        port_anchor = (
            "      - target: 8080\n"
            "        published: 8080\n"
            "        mode: host\n"
        )
        if port_anchor not in content:
            raise ValueError("Anchor de porta (8080) não encontrado no docker-compose.yml.")

        port_defs = [(21115, "tcp"), (21116, "tcp"), (21116, "udp"), (21117, "tcp")]
        if web_ports:
            port_defs.extend([(21118, "tcp"), (21119, "tcp")])

        port_lines = ["      # BEGIN RUSTDESK PORTS\n"]
        for port, proto in port_defs:
            port_lines.extend(
                [
                    f"      - target: {port}\n",
                    f"        published: {port}\n",
                    f"        protocol: {proto}\n",
                    "        mode: host\n",
                ]
            )
        port_lines.append("      # END RUSTDESK PORTS\n")
        content = content.replace(port_anchor, port_anchor + "".join(port_lines), 1)

    content = re.sub(r"\n{3,}", "\n\n", content)
    compose_path.write_text(content, encoding="utf-8")


def _write_rustdesk_yml(path: Path, ip: str, web_ports: bool) -> None:
    web_routers = ""
    web_services = ""
    if web_ports:
        web_routers = (
            "    rustdesk-21118:\n"
            "      entryPoints: [rustdesk-21118]\n"
            '      rule: "HostSNI(`*`)"\n'
            "      service: rustdesk-21118\n"
            "    rustdesk-21119:\n"
            "      entryPoints: [rustdesk-21119]\n"
            '      rule: "HostSNI(`*`)"\n'
            "      service: rustdesk-21119\n"
        )
        web_services = (
            "    rustdesk-21118:\n"
            "      loadBalancer:\n"
            "        servers:\n"
            f'          - address: "{ip}:21118"\n'
            "    rustdesk-21119:\n"
            "      loadBalancer:\n"
            "        servers:\n"
            f'          - address: "{ip}:21119"\n'
        )

    content = (
        "# ============================================================================\n"
        "# RUSTDESK (HBBS + HBBR)\n"
        "# ============================================================================\n"
        f"# Destino configurado: {ip}\n"
        f"# Web Client (21118/21119): {1 if web_ports else 0}\n"
        "# ============================================================================\n\n"
        "tcp:\n"
        "  routers:\n"
        "    rustdesk-21115:\n"
        "      entryPoints: [rustdesk-21115]\n"
        '      rule: "HostSNI(`*`)"\n'
        "      service: rustdesk-21115\n"
        "    rustdesk-21116-tcp:\n"
        "      entryPoints: [rustdesk-21116-tcp]\n"
        '      rule: "HostSNI(`*`)"\n'
        "      service: rustdesk-21116-tcp\n"
        "    rustdesk-21117:\n"
        "      entryPoints: [rustdesk-21117]\n"
        '      rule: "HostSNI(`*`)"\n'
        "      service: rustdesk-21117\n"
        f"{web_routers}"
        "  services:\n"
        "    rustdesk-21115:\n"
        "      loadBalancer:\n"
        "        servers:\n"
        f'          - address: "{ip}:21115"\n'
        "    rustdesk-21116-tcp:\n"
        "      loadBalancer:\n"
        "        servers:\n"
        f'          - address: "{ip}:21116"\n'
        "    rustdesk-21117:\n"
        "      loadBalancer:\n"
        "        servers:\n"
        f'          - address: "{ip}:21117"\n'
        f"{web_services}\n"
        "udp:\n"
        "  routers:\n"
        "    rustdesk-21116-udp:\n"
        "      entryPoints: [rustdesk-21116-udp]\n"
        "      service: rustdesk-21116-udp\n"
        "  services:\n"
        "    rustdesk-21116-udp:\n"
        "      loadBalancer:\n"
        "        servers:\n"
        f'          - address: "{ip}:21116"\n'
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def save_rustdesk(ip: str, web_ports: bool = False) -> dict[str, Any]:
    """Enable or update RustDesk TCP/UDP routing and deploy with rollback."""
    valid_ip = validate_ip(ip)
    with config_lock(_lock_file()):
        compose_path = _compose_file()
        if not compose_path.exists():
            raise FileNotFoundError("docker-compose.yml do Traefik Central não encontrado.")

        rustdesk_path = _dynamic_dir() / "rustdesk.yml"
        compose_bak = _backup_file(compose_path)
        dynamic_bak = _backup_file(rustdesk_path)
        assert compose_bak is not None

        _update_compose_rustdesk(compose_path, True, web_ports)
        _write_rustdesk_yml(rustdesk_path, valid_ip, web_ports)

        add_args = [
            "--entrypoints.rustdesk-21115.address=:21115/tcp",
            "--entrypoints.rustdesk-21116-tcp.address=:21116/tcp",
            "--entrypoints.rustdesk-21116-udp.address=:21116/udp",
            "--entrypoints.rustdesk-21116-udp.udp.timeout=120s",
            "--entrypoints.rustdesk-21117.address=:21117/tcp",
        ]
        desired_ports = [
            (21115, "tcp"),
            (21116, "tcp"),
            (21116, "udp"),
            (21117, "tcp"),
        ]
        if web_ports:
            add_args.extend(
                [
                    "--entrypoints.rustdesk-21118.address=:21118/tcp",
                    "--entrypoints.rustdesk-21119.address=:21119/tcp",
                ]
            )
            desired_ports.extend([(21118, "tcp"), (21119, "tcp")])

        managed_ports = [
            (21115, "tcp"),
            (21116, "tcp"),
            (21116, "udp"),
            (21117, "tcp"),
            (21118, "tcp"),
            (21119, "tcp"),
        ]
        ok, msg = docker_manager.update_traefik_service_with_rollback(
            compose_file=compose_path,
            compose_backup=compose_bak,
            dynamic_file=rustdesk_path,
            dynamic_backup=dynamic_bak,
            remove_arg_prefixes=("--entrypoints.rustdesk-",),
            add_args=add_args,
            managed_ports=managed_ports,
            desired_ports=desired_ports,
        )
        if not ok:
            raise RuntimeError(msg)

    return {"config": get_rustdesk(), "message": msg, "backup_file": compose_bak.name}


def remove_rustdesk() -> dict[str, Any]:
    """Remove RustDesk TCP/UDP routing and deploy with rollback."""
    with config_lock(_lock_file()):
        compose_path = _compose_file()
        rustdesk_path = _dynamic_dir() / "rustdesk.yml"
        if not compose_path.exists():
            raise FileNotFoundError("docker-compose.yml do Traefik Central não encontrado.")
        if not rustdesk_path.exists():
            raise FileNotFoundError("RustDesk não está configurado.")

        compose_bak = _backup_file(compose_path)
        dynamic_bak = _backup_file(rustdesk_path)
        assert compose_bak is not None

        _update_compose_rustdesk(compose_path, False, False)
        rustdesk_path.unlink(missing_ok=True)

        managed_ports = [
            (21115, "tcp"),
            (21116, "tcp"),
            (21116, "udp"),
            (21117, "tcp"),
            (21118, "tcp"),
            (21119, "tcp"),
        ]
        ok, msg = docker_manager.update_traefik_service_with_rollback(
            compose_file=compose_path,
            compose_backup=compose_bak,
            dynamic_file=rustdesk_path,
            dynamic_backup=dynamic_bak,
            remove_arg_prefixes=("--entrypoints.rustdesk-",),
            add_args=[],
            managed_ports=managed_ports,
            desired_ports=[],
        )
        if not ok:
            raise RuntimeError(msg)

    return {"config": get_rustdesk(), "message": msg, "backup_file": compose_bak.name}


def _client_config_path() -> Path:
    return Path(settings.PANEL_DATA_DIR) / "rustdesk_client.json"


def generate_rustdesk_config_string(
    host: str, relay: str = "", key: str = "", api: str = ""
) -> str:
    """Build official RustDesk 1-click import string (unpadded base64 reversed)."""
    cleaned_host = host.strip()
    if not cleaned_host:
        return ""
    payload = {
        "host": cleaned_host,
        "relay": relay.strip() or cleaned_host,
        "key": key.strip(),
        "api": api.strip(),
    }
    raw_json = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    b64 = base64.b64encode(raw_json.encode("utf-8")).decode("utf-8").rstrip("=")
    return b64[::-1]


def _detect_rustdesk_domains_from_servers() -> dict[str, str]:
    """Infer RustDesk ID/Relay/API domains already registered in Traefik servers.yml."""
    try:
        servers = list_servers()
    except Exception:
        return {}

    rd_ip = str(get_rustdesk().get("ip") or "").strip()
    ordered = sorted(servers, key=lambda s: 0 if rd_ip and s.get("ip") == rd_ip else 1)

    public_domain = ""
    relay_domain = ""
    for srv in ordered:
        for domain in srv.get("domains") or []:
            d = str(domain).strip().lower()
            if "rustdesk" not in d:
                continue
            if ("hbbr" in d or "relay" in d) and not relay_domain:
                relay_domain = d
            elif "hbbr" not in d and "relay" not in d and not public_domain:
                public_domain = d

    if not public_domain and not relay_domain:
        return {}
    return {
        "public_domain": public_domain,
        "relay_domain": relay_domain,
        "api_url": f"https://{public_domain}" if public_domain else "",
    }


def _format_client_config(
    data: dict[str, Any], *, saved: bool = False, auto_detected: bool = False
) -> dict[str, Any]:
    public_domain = str(data.get("public_domain") or "").strip()
    relay_domain = str(data.get("relay_domain") or "").strip()
    public_key = str(data.get("public_key") or "").strip()
    api_url = str(data.get("api_url") or "").strip()
    config_string = generate_rustdesk_config_string(
        host=public_domain,
        relay=relay_domain or public_domain,
        key=public_key,
        api=api_url,
    )
    cli_command = f'rustdesk.exe --config "{config_string}"' if config_string else ""
    return {
        "public_domain": public_domain,
        "relay_domain": relay_domain,
        "public_key": public_key,
        "api_url": api_url,
        "config_string": config_string,
        "cli_command": cli_command,
        "saved": saved,
        "auto_detected": auto_detected,
    }


def get_rustdesk_client_config() -> dict[str, Any]:
    """Read persisted RustDesk client configuration metadata, falling back to servers.yml."""
    path = _client_config_path()
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and any(
                str(raw.get(k) or "").strip()
                for k in ("public_domain", "relay_domain", "public_key", "api_url")
            ):
                return _format_client_config(raw, saved=True, auto_detected=False)
        except (OSError, json.JSONDecodeError):
            pass

    detected = _detect_rustdesk_domains_from_servers()
    if detected:
        return _format_client_config(detected, saved=False, auto_detected=True)
    return _format_client_config({}, saved=False, auto_detected=False)


def save_rustdesk_client_config(
    public_domain: str,
    relay_domain: str = "",
    public_key: str = "",
    api_url: str = "",
) -> dict[str, Any]:
    """Persist RustDesk client parameters for easy copy and 1-click import."""
    path = _client_config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "public_domain": public_domain.strip().lower(),
        "relay_domain": relay_domain.strip().lower(),
        "public_key": public_key.strip(),
        "api_url": api_url.strip(),
    }
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return _format_client_config(payload, saved=True, auto_detected=False)


def _probe_tcp(host: str, port: int, timeout: float = 2.5) -> dict[str, Any]:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return {"port": port, "protocol": "tcp", "ok": True, "error": None}
    except OSError as exc:
        return {"port": port, "protocol": "tcp", "ok": False, "error": str(exc)}


def _probe_rustdesk_udp(host: str, port: int = 21116, timeout: float = 2.5) -> dict[str, Any]:
    """Send real RustDesk RegisterPeer protobuf probe over UDP and verify response."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    try:
        # RendezvousMessage { register_peer (field 6, tag 0x32): { id: "probe" } }
        sock.sendto(b"\x32\x07\x0a\x05probe", (host, port))
        data, _ = sock.recvfrom(1024)
        valid_reply = len(data) > 0 and data[0] == 0x3A
        return {
            "port": port,
            "protocol": "udp",
            "ok": valid_reply,
            "reply_hex": data.hex(),
            "error": None if valid_reply else "Resposta UDP inesperada",
        }
    except OSError as exc:
        return {
            "port": port,
            "protocol": "udp",
            "ok": False,
            "reply_hex": None,
            "error": str(exc),
        }
    finally:
        sock.close()


def _probe_rustdesk_target(host: str, web_ports: bool) -> list[dict[str, Any]]:
    tcp_ports = [21115, 21116, 21117] + ([21118, 21119] if web_ports else [])
    tasks = [("tcp", p) for p in tcp_ports] + [("udp", 21116)]

    def _run_probe(item: tuple[str, int]) -> dict[str, Any]:
        proto, port = item
        return _probe_tcp(host, port) if proto == "tcp" else _probe_rustdesk_udp(host, port)

    with ThreadPoolExecutor(max_workers=len(tasks)) as pool:
        return list(pool.map(_run_probe, tasks))


def test_rustdesk_connectivity(
    ip: str, public_domain: str = "", web_ports: bool = False
) -> dict[str, Any]:
    """Probe RustDesk TCP and real UDP handshake both internally and via public domain."""
    valid_ip = validate_ip(ip)
    internal = _probe_rustdesk_target(valid_ip, web_ports)

    domain_clean = public_domain.strip().lower()
    dns_info = None
    external: list[dict[str, Any]] = []
    if domain_clean:
        dns_res = check_dns_domains([domain_clean])
        dns_info = dns_res[0] if dns_res else {"domain": domain_clean, "valid": False, "ips": []}
        if dns_info["valid"]:
            external = _probe_rustdesk_target(domain_clean, web_ports)

    int_ok = all(r["ok"] for r in internal)
    ext_ok = bool(external) and all(r["ok"] for r in external)
    hints: list[str] = []

    if not int_ok:
        hints.append(
            f"O servidor destino ({valid_ip}) falhou em responder em uma ou mais portas. "
            "Verifique se os containers hbbs/hbbr estão rodando e publicados em mode: host."
        )
    if domain_clean:
        if dns_info and not dns_info["valid"]:
            hints.append(
                f"O domínio '{domain_clean}' não resolveu no DNS público. Verifique o registro A/CNAME."
            )
        elif not ext_ok and int_ok:
            hints.append(
                "O destino interno respondeu, mas falhou pelo domínio externo. Confira o NAT / Port Forward "
                "no roteador para este Traefik Central (e desligue a nuvem laranja da Cloudflare)."
            )
        elif int_ok and ext_ok:
            hints.append(
                "Todas as portas (incluindo 21116/UDP) responderam externamente! Se falhar dentro da "
                "mesma rede local, ative Hairpin NAT ou teste pelo 4G; se ficar verde mas travar a tela, "
                "use ALWAYS_USE_RELAY=Y no hbbs e confira a Key (id_ed25519.pub)."
            )
    elif int_ok:
        hints.append(
            "Destino interno respondendo normalmente. Informe o domínio público nos dados do cliente "
            "para testar também o acesso externo."
        )

    return {
        "ip": valid_ip,
        "public_domain": domain_clean,
        "dns": dns_info,
        "internal": internal,
        "external": external,
        "hints": hints,
    }


def test_go2rtc_connectivity(
    ip: str, public_port: int = 8555, target_port: int = 8555, public_domain: str = ""
) -> dict[str, Any]:
    """Probe go2rtc TCP port internally and optionally via public domain."""
    valid_ip = validate_ip(ip)
    internal = [_probe_tcp(valid_ip, target_port)]

    domain_clean = public_domain.strip().lower()
    dns_info = None
    external: list[dict[str, Any]] = []
    if domain_clean:
        dns_res = check_dns_domains([domain_clean])
        dns_info = dns_res[0] if dns_res else {"domain": domain_clean, "valid": False, "ips": []}
        if dns_info["valid"]:
            external = [_probe_tcp(domain_clean, public_port)]

    hints: list[str] = []
    if not internal[0]["ok"]:
        hints.append(f"Porta {target_port}/TCP inacessível em {valid_ip}.")
    elif domain_clean and dns_info and dns_info["valid"] and external and not external[0]["ok"]:
        hints.append(
            f"Porta {public_port}/TCP inacessível pelo domínio {domain_clean}. Confira o NAT no roteador."
        )
    elif internal[0]["ok"]:
        hints.append("Conectividade TCP verificada com sucesso (lembre de também liberar UDP no roteador).")

    return {
        "ip": valid_ip,
        "public_domain": domain_clean,
        "dns": dns_info,
        "internal": internal,
        "external": external,
        "hints": hints,
    }


_RELEASES_TTL_SECONDS = 3600
_RELEASES_CACHE: dict[str, Any] = {"fetched_at": 0.0, "data": None}
_GITHUB_LATEST_RELEASE_URL = "https://api.github.com/repos/rustdesk/rustdesk/releases/latest"
_RELEASES_PAGE_URL = "https://github.com/rustdesk/rustdesk/releases/latest"
_WEBSITE_DOWNLOAD_URL = "https://rustdesk.com/download"


def _fetch_github_latest_release() -> dict[str, Any]:
    req = urllib.request.Request(
        _GITHUB_LATEST_RELEASE_URL,
        headers={
            "User-Agent": "traefik-central-panel",
            "Accept": "application/vnd.github+json",
        },
    )
    with urllib.request.urlopen(req, timeout=6) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _match_rustdesk_release_assets(assets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_name = {
        str(a.get("name") or ""): a
        for a in assets
        if isinstance(a, dict) and a.get("name") and a.get("browser_download_url")
    }

    specs = [
        (
            "windows_x64_exe",
            "windows",
            "Windows 64-bit (.exe)",
            "Recomendado / GPO",
            lambda n: n.endswith("-x86_64.exe"),
        ),
        (
            "windows_x64_msi",
            "windows",
            "Windows 64-bit (.msi)",
            "Instalador MSI / GPO",
            lambda n: n.endswith("-x86_64.msi"),
        ),
        (
            "windows_x86_exe",
            "windows",
            "Windows 32-bit x86 (.exe)",
            "PCs 32-bit",
            lambda n: n.endswith("-x86-sciter.exe") or n.endswith("-x86.exe"),
        ),
        (
            "windows_arm64_exe",
            "windows",
            "Windows ARM64 (.exe)",
            "Snapdragon / ARM",
            lambda n: n.endswith("-aarch64.exe"),
        ),
        (
            "macos_arm64",
            "macos",
            "macOS Apple Silicon",
            "M1 / M2 / M3 / M4",
            lambda n: n.endswith("-aarch64.dmg"),
        ),
        (
            "macos_x64",
            "macos",
            "macOS Intel",
            "x86_64 (.dmg)",
            lambda n: n.endswith("-x86_64.dmg"),
        ),
        (
            "linux_deb_x64",
            "linux",
            "Ubuntu / Debian (.deb)",
            "64-bit x86_64",
            lambda n: n.endswith("-x86_64.deb") and "-sciter" not in n,
        ),
        (
            "linux_rpm_x64",
            "linux",
            "Fedora / RHEL (.rpm)",
            "64-bit x86_64",
            lambda n: (n.endswith(".x86_64.rpm") or n.endswith("-x86_64.rpm")) and "-suse" not in n,
        ),
        (
            "linux_appimage_x64",
            "linux",
            "Linux Universal (.AppImage)",
            "64-bit portátil",
            lambda n: n.endswith("-x86_64.AppImage"),
        ),
        (
            "android_universal",
            "android",
            "Android Universal (.apk)",
            "Todos os aparelhos",
            lambda n: n.endswith("-universal-signed.apk"),
        ),
        (
            "android_arm64",
            "android",
            "Android 64-bit (.apk)",
            "Mais leve (ARM64)",
            lambda n: n.endswith("-aarch64-signed.apk"),
        ),
    ]

    downloads: list[dict[str, Any]] = []
    for item_id, platform_name, label, note, matcher in specs:
        matched = next((a for name, a in by_name.items() if matcher(name)), None)
        if not matched:
            continue
        size_bytes = int(matched.get("size") or 0)
        downloads.append(
            {
                "id": item_id,
                "platform": platform_name,
                "label": label,
                "note": note,
                "filename": str(matched["name"]),
                "url": str(matched["browser_download_url"]),
                "size_mb": round(size_bytes / (1024 * 1024), 1),
            }
        )
    return downloads


def get_rustdesk_releases(force_refresh: bool = False) -> dict[str, Any]:
    """Fetch latest official RustDesk client downloads from GitHub with 1-hour cache."""
    now = time.time()
    cached = _RELEASES_CACHE.get("data")
    fetched_at = float(_RELEASES_CACHE.get("fetched_at") or 0.0)
    if (
        not force_refresh
        and isinstance(cached, dict)
        and (now - fetched_at) < _RELEASES_TTL_SECONDS
    ):
        return cached

    try:
        release = _fetch_github_latest_release()
        raw_tag = str(release.get("tag_name") or "").strip()
        version = raw_tag.lstrip("vV") if raw_tag else None
        downloads = _match_rustdesk_release_assets(list(release.get("assets") or []))
        result: dict[str, Any] = {
            "live": True,
            "version": version,
            "published_at": release.get("published_at"),
            "release_url": str(release.get("html_url") or _RELEASES_PAGE_URL),
            "website_url": _WEBSITE_DOWNLOAD_URL,
            "downloads": downloads,
            "error": None,
        }
        _RELEASES_CACHE["fetched_at"] = now
        _RELEASES_CACHE["data"] = result
        return result
    except (OSError, urllib.error.URLError, json.JSONDecodeError, ValueError):
        return {
            "live": False,
            "version": None,
            "published_at": None,
            "release_url": _RELEASES_PAGE_URL,
            "website_url": _WEBSITE_DOWNLOAD_URL,
            "downloads": [],
            "error": "Não foi possível consultar a última versão no GitHub no momento.",
        }
