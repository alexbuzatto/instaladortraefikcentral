"""Unit tests for go2rtc and RustDesk TCP/UDP manager."""

from pathlib import Path
import pytest
import yaml

from app.services import docker_manager, tcp_udp_manager


def test_go2rtc_and_rustdesk_coexist_and_rollback(isolated_env, monkeypatch):
    monkeypatch.setattr(
        docker_manager,
        "deploy_stack_with_rollback",
        lambda *_args: (True, "OK"),
    )

    # 1) Enable go2rtc
    g_res = tcp_udp_manager.save_go2rtc("192.168.25.200", 8555, 8555)
    assert g_res["config"]["enabled"] is True

    # 2) Enable RustDesk with web ports
    r_res = tcp_udp_manager.save_rustdesk("192.168.25.230", web_ports=True)
    assert r_res["config"]["enabled"] is True
    assert r_res["config"]["web_ports"] is True
    assert "21118/tcp" in r_res["config"]["ports"]

    compose_path = Path(isolated_env["traefik_dir"]) / "docker-compose.yml"
    compose_parsed = yaml.safe_load(compose_path.read_text(encoding="utf-8"))
    cmds = compose_parsed["services"]["traefik-central"]["command"]
    ports = compose_parsed["services"]["traefik-central"]["ports"]

    assert "--entrypoints.go2rtc-tcp.address=:8555/tcp" in cmds
    assert "--entrypoints.rustdesk-21116-udp.address=:21116/udp" in cmds
    assert "--entrypoints.rustdesk-21118.address=:21118/tcp" in cmds
    assert len(ports) == 11  # 3 base + 2 go2rtc + 6 rustdesk

    rustdesk_yml = Path(isolated_env["traefik_dir"]) / "dynamic-config" / "rustdesk.yml"
    rd_parsed = yaml.safe_load(rustdesk_yml.read_text(encoding="utf-8"))
    assert "rustdesk-21116-tcp" in rd_parsed["tcp"]["routers"]
    assert "rustdesk-21118" in rd_parsed["tcp"]["routers"]
    assert "rustdesk-21116-udp" in rd_parsed["udp"]["routers"]

    # 3) Remove go2rtc and verify RustDesk remains untouched
    tcp_udp_manager.remove_go2rtc()
    assert tcp_udp_manager.get_go2rtc()["enabled"] is False
    assert tcp_udp_manager.get_rustdesk()["enabled"] is True

    # 4) Verify rollback on failed deploy preserves previous RustDesk state
    def failing_deploy(compose_file, compose_bak, dyn_file, dyn_bak):
        import shutil
        shutil.copy2(compose_bak, compose_file)
        if dyn_bak and dyn_bak.exists():
            shutil.copy2(dyn_bak, dyn_file)
        return False, "Falha simulada"

    monkeypatch.setattr(docker_manager, "deploy_stack_with_rollback", failing_deploy)
    with pytest.raises(RuntimeError, match="Falha simulada"):
        tcp_udp_manager.save_rustdesk("192.168.25.231", web_ports=False)

    # Rolled back to previous IP and web_ports=True
    current_rd = tcp_udp_manager.get_rustdesk()
    assert current_rd["ip"] == "192.168.25.230"
    assert current_rd["web_ports"] is True
