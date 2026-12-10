"""Docker CLI and host diagnostics wrapper for Traefik Central."""

import json
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import time
from typing import Any

from app.config import settings


def _has_docker() -> bool:
    return shutil.which("docker") is not None


def _run(cmd: list[str], timeout: int = 15) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except (OSError, subprocess.TimeoutExpired) as exc:
        return 1, "", str(exc)


def get_traefik_status() -> dict[str, Any]:
    """Inspect Traefik Central Docker Swarm service and container status."""
    if not _has_docker():
        return {
            "docker_available": False,
            "stack_active": False,
            "replicas": "0/0",
            "container_id": None,
            "image": None,
        }

    rc, out, _ = _run(
        [
            "docker",
            "service",
            "ls",
            "--filter",
            f"name={settings.TRAEFIK_SERVICE_NAME}",
            "--format",
            "{{.Name}}|{{.Replicas}}|{{.Image}}",
        ]
    )
    replicas = "0/0"
    image = None
    stack_active = False
    if rc == 0 and out:
        for line in out.splitlines():
            parts = line.split("|")
            if parts[0] == settings.TRAEFIK_SERVICE_NAME:
                stack_active = True
                replicas = parts[1] if len(parts) > 1 else "0/0"
                image = parts[2] if len(parts) > 2 else None
                break

    rc_ps, cid, _ = _run(
        ["docker", "ps", "-q", "--filter", f"name={settings.TRAEFIK_STACK_NAME}"]
    )
    container_id = cid.splitlines()[0] if rc_ps == 0 and cid else None

    return {
        "docker_available": True,
        "stack_active": stack_active,
        "replicas": replicas,
        "container_id": container_id,
        "image": image,
    }


def get_traefik_logs(tail: int = 100) -> dict[str, Any]:
    """Fetch recent logs from the Traefik Central Swarm service."""
    if not _has_docker():
        return {"available": False, "logs": "", "error": "Docker CLI indisponível neste ambiente."}

    rc, out, err = _run(
        [
            "docker",
            "service",
            "logs",
            "--tail",
            str(max(10, min(tail, 1000))),
            settings.TRAEFIK_SERVICE_NAME,
        ],
        timeout=15,
    )
    combined = "\n".join(part for part in (out, err) if part)
    return {
        "available": rc == 0,
        "logs": combined,
        "error": None if rc == 0 else (err or "Falha ao ler logs do Traefik."),
    }


def restart_traefik() -> dict[str, Any]:
    """Force-update the Traefik Central Swarm service."""
    if not _has_docker():
        return {"success": False, "message": "Docker CLI indisponível neste ambiente."}
    rc, out, err = _run(
        ["docker", "service", "update", "--force", settings.TRAEFIK_SERVICE_NAME],
        timeout=30,
    )
    return {
        "success": rc == 0,
        "message": out if rc == 0 else (err or "Falha ao reiniciar Traefik Central."),
    }


def deploy_stack_with_rollback(
    compose_file: Path,
    compose_backup: Path,
    dynamic_file: Path,
    dynamic_backup: Path | None,
) -> tuple[bool, str]:
    """Deploy traefik-central stack and rollback files if Swarm service fails to stabilize."""
    if not _has_docker():
        return True, "Arquivos atualizados (Docker CLI indisponível para redeploy automático)."

    rc, out, err = _run(
        [
            "docker",
            "stack",
            "deploy",
            "-c",
            str(compose_file),
            settings.TRAEFIK_STACK_NAME,
        ],
        timeout=30,
    )
    if rc == 0:
        for _ in range(20):
            status = get_traefik_status()
            if status.get("replicas") == "1/1":
                return True, "Stack aplicada e serviço estabilizado (1/1)."
            time.sleep(1)

    # Rollback
    if compose_backup.exists():
        shutil.copy2(compose_backup, compose_file)
    if dynamic_backup and dynamic_backup.exists():
        shutil.copy2(dynamic_backup, dynamic_file)
    elif dynamic_file.exists():
        dynamic_file.unlink()

    _run(
        [
            "docker",
            "stack",
            "deploy",
            "-c",
            str(compose_file),
            settings.TRAEFIK_STACK_NAME,
        ],
        timeout=30,
    )
    reason = err or out or "Serviço não atingiu 1/1 em 20s."
    return False, f"Falha no deploy; backup restaurado ({reason})."


def read_acme_json() -> list[dict[str, Any]]:
    """Read certificates from Traefik's acme.json via docker exec or local fallback."""
    raw = ""
    if _has_docker():
        status = get_traefik_status()
        cid = status.get("container_id")
        if cid:
            rc, out, _ = _run(
                ["docker", "exec", cid, "cat", "/etc/traefik/certificates/acme.json"],
                timeout=10,
            )
            if rc == 0 and out:
                raw = out

    if not raw:
        local_acme = Path(settings.TRAEFIK_DIR) / "certificates" / "acme.json"
        if local_acme.exists():
            raw = local_acme.read_text(encoding="utf-8")

    if not raw:
        return []

    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return []

    for resolver in ("letsencrypt", "letsencryptresolver"):
        if resolver in parsed and isinstance(parsed[resolver], dict):
            certs = parsed[resolver].get("Certificates")
            if isinstance(certs, list):
                return certs
    return []


def _read_os_name() -> str:
    os_release = Path("/etc/os-release")
    if os_release.exists():
        for line in os_release.read_text(encoding="utf-8").splitlines():
            if line.startswith("PRETTY_NAME="):
                return line.split("=", 1)[1].strip().strip('"')
    return platform.platform()


def _read_memory_info() -> dict[str, int]:
    meminfo = Path("/proc/meminfo")
    if not meminfo.exists():
        return {"total_mb": 0, "available_mb": 0}
    total_kb = 0
    avail_kb = 0
    for line in meminfo.read_text(encoding="utf-8").splitlines():
        if line.startswith("MemTotal:"):
            total_kb = int(line.split()[1])
        elif line.startswith("MemAvailable:"):
            avail_kb = int(line.split()[1])
    return {"total_mb": total_kb // 1024, "available_mb": avail_kb // 1024}


def _check_listening_ports(ports: list[tuple[int, str]]) -> list[dict[str, Any]]:
    """Check whether TCP/UDP ports are listening on the host (via ss when available)."""
    rc_tcp, ss_tcp, _ = _run(["ss", "-tln"], timeout=5)
    rc_udp, ss_udp, _ = _run(["ss", "-uln"], timeout=5)
    results = []
    for port, proto in ports:
        listening = None
        if proto == "tcp" and rc_tcp == 0:
            listening = f":{port} " in ss_tcp or f":{port}\n" in ss_tcp
        elif proto == "udp" and rc_udp == 0:
            listening = f":{port} " in ss_udp or f":{port}\n" in ss_udp
        elif proto == "tcp":
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                    listening = True
            except OSError:
                listening = False
        results.append({"port": port, "protocol": proto, "listening": listening})
    return results


def get_host_diagnostics() -> dict[str, Any]:
    """Gather host OS, CPU, RAM, disk, Docker Swarm, and port diagnostics."""
    disk = shutil.disk_usage("/")
    mem = _read_memory_info()
    docker_version = None
    swarm_state = "inactive"
    if _has_docker():
        rc_v, out_v, _ = _run(["docker", "--version"])
        if rc_v == 0:
            docker_version = out_v
        rc_s, out_s, _ = _run(["docker", "info", "--format", "{{.Swarm.LocalNodeState}}"])
        if rc_s == 0 and out_s:
            swarm_state = out_s

    ports = _check_listening_ports(
        [
            (80, "tcp"),
            (443, "tcp"),
            (8080, "tcp"),
            (8555, "tcp"),
            (8555, "udp"),
            (21115, "tcp"),
            (21116, "tcp"),
            (21116, "udp"),
            (21117, "tcp"),
            (21118, "tcp"),
            (21119, "tcp"),
        ]
    )

    return {
        "os": _read_os_name(),
        "cpu_count": os.cpu_count() or 1,
        "memory": mem,
        "disk": {
            "total_gb": round(disk.total / (1024**3), 1),
            "used_gb": round(disk.used / (1024**3), 1),
            "free_gb": round(disk.free / (1024**3), 1),
            "used_percent": round((disk.used / disk.total) * 100, 1) if disk.total else 0.0,
        },
        "docker_version": docker_version,
        "swarm_state": swarm_state,
        "traefik": get_traefik_status(),
        "ports": ports,
    }
