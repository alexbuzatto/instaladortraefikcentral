"""1:1 compatible manager for go2rtc and RustDesk TCP/UDP routing in Traefik Central."""

from datetime import datetime
from pathlib import Path
import re
import shutil
from typing import Any

from app.config import settings
from app.services import docker_manager
from app.services.file_lock import config_lock
from app.services.servers_manager import validate_ip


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
