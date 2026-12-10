"""Unit tests for go2rtc and RustDesk TCP/UDP manager."""

from pathlib import Path
import pytest
import yaml

from app.services import docker_manager, tcp_udp_manager


def test_go2rtc_and_rustdesk_coexist_and_rollback(isolated_env, monkeypatch):
    monkeypatch.setattr(
        docker_manager,
        "update_traefik_service_with_rollback",
        lambda *_args, **_kwargs: (True, "OK"),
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
    def failing_update(compose_file, compose_backup, dynamic_file, dynamic_backup, **_kwargs):
        import shutil
        shutil.copy2(compose_backup, compose_file)
        if dynamic_backup and dynamic_backup.exists():
            shutil.copy2(dynamic_backup, dynamic_file)
        return False, "Falha simulada"

    monkeypatch.setattr(docker_manager, "update_traefik_service_with_rollback", failing_update)
    with pytest.raises(RuntimeError, match="Falha simulada"):
        tcp_udp_manager.save_rustdesk("192.168.25.231", web_ports=False)

    # Rolled back to previous IP and web_ports=True
    current_rd = tcp_udp_manager.get_rustdesk()
    assert current_rd["ip"] == "192.168.25.230"
    assert current_rd["web_ports"] is True


def test_update_traefik_service_preserves_ingress_8080_and_go2rtc(isolated_env, monkeypatch):
    import json
    import shlex

    recorded_cmds = []

    fake_spec = {
        "TaskTemplate": {
            "ContainerSpec": {
                "Args": [
                    "--api.dashboard=true",
                    "--entrypoints.web.address=:80",
                    "--entrypoints.websecure.address=:443",
                    "--entrypoints.dashboard.address=:8080",
                    "--entrypoints.go2rtc-tcp.address=:8555/tcp",
                    "--entrypoints.go2rtc-udp.address=:8555/udp",
                ]
            }
        },
        "EndpointSpec": {
            "Ports": [
                {"Protocol": "tcp", "TargetPort": 80, "PublishedPort": 80, "PublishMode": "host"},
                {"Protocol": "tcp", "TargetPort": 443, "PublishedPort": 443, "PublishMode": "host"},
                {"Protocol": "tcp", "TargetPort": 8080, "PublishedPort": 8080, "PublishMode": "ingress"},
                {"Protocol": "tcp", "TargetPort": 8555, "PublishedPort": 8555, "PublishMode": "host"},
                {"Protocol": "udp", "TargetPort": 8555, "PublishedPort": 8555, "PublishMode": "host"},
            ]
        },
    }

    monkeypatch.setattr(docker_manager, "_has_docker", lambda: True)
    monkeypatch.setattr(
        docker_manager,
        "get_traefik_status",
        lambda: {"docker_available": True, "stack_active": True, "replicas": "1/1"},
    )

    def fake_run(cmd, timeout=15):
        recorded_cmds.append(cmd)
        if cmd[:3] == ["docker", "service", "inspect"]:
            return 0, json.dumps(fake_spec), ""
        return 0, "updated", ""

    monkeypatch.setattr(docker_manager, "_run", fake_run)

    res = tcp_udp_manager.save_rustdesk("192.168.25.230", web_ports=True)
    assert res["config"]["enabled"] is True

    update_cmd = next(c for c in recorded_cmds if c[:3] == ["docker", "service", "update"])
    joined = " ".join(update_cmd)
    assert "8080" in joined  # only inside --args dashboard entrypoint, NEVER in publish flags
    assert "--publish-rm" not in update_cmd
    for i, tok in enumerate(update_cmd):
        if tok == "--publish-add":
            val = update_cmd[i + 1]
            assert not val.startswith("published=8080,")
            assert not val.startswith("published=8555,")
            assert "mode=host" in val

    args_idx = update_cmd.index("--args")
    new_args = shlex.split(update_cmd[args_idx + 1])
    assert "--entrypoints.go2rtc-tcp.address=:8555/tcp" in new_args
    assert "--entrypoints.rustdesk-21115.address=:21115/tcp" in new_args
    assert "--entrypoints.rustdesk-21116-udp.address=:21116/udp" in new_args
    assert "--entrypoints.rustdesk-21118.address=:21118/tcp" in new_args
    assert "--entrypoints.rustdesk-21119.address=:21119/tcp" in new_args


def test_rustdesk_client_config_and_live_connectivity_probe(isolated_env, monkeypatch):
    import base64
    import json
    from fastapi.testclient import TestClient
    from app.main import app

    # 1) Verify official RustDesk reversed unpadded base64 config string
    s = tcp_udp_manager.generate_rustdesk_config_string(
        host="rustdesk.riquest.com.br",
        relay="rustdeskhbbr.riquest.com.br",
        key="PubKeySample123=",
    )
    assert s
    padded = s[::-1]
    padded += "=" * (-len(padded) % 4)
    decoded = json.loads(base64.b64decode(padded).decode("utf-8"))
    assert decoded == {
        "host": "rustdesk.riquest.com.br",
        "relay": "rustdeskhbbr.riquest.com.br",
        "key": "PubKeySample123=",
        "api": "",
    }

    # 2) Mock network probes and test API endpoints
    monkeypatch.setattr(
        tcp_udp_manager,
        "_probe_tcp",
        lambda host, port, timeout=2.5: {"port": port, "protocol": "tcp", "ok": True, "error": None},
    )
    monkeypatch.setattr(
        tcp_udp_manager,
        "_probe_rustdesk_udp",
        lambda host, port=21116, timeout=2.5: {
            "port": port,
            "protocol": "udp",
            "ok": True,
            "reply_hex": "3a021001",
            "error": None,
        },
    )

    with TestClient(app) as client:
        setup_res = client.post(
            "/api/auth/setup",
            json={"username": "master", "full_name": "Master", "password": "MasterPassword123"},
        )
        hdr = {"Authorization": f"Bearer {setup_res.json()['token']}"}

        put_cfg = client.put(
            "/api/services/rustdesk/client-config",
            headers=hdr,
            json={
                "public_domain": "rustdesk.riquest.com.br",
                "relay_domain": "rustdeskhbbr.riquest.com.br",
                "public_key": "PubKeySample123=",
            },
        )
        assert put_cfg.status_code == 200
        assert put_cfg.json()["config_string"] == s
        assert f'rustdesk.exe --config "{s}"' == put_cfg.json()["cli_command"]

        net_res = client.get("/api/services/network", headers=hdr)
        assert net_res.status_code == 200
        assert net_res.json()["rustdesk_client"]["public_domain"] == "rustdesk.riquest.com.br"

        probe_res = client.post(
            "/api/services/rustdesk/test",
            headers=hdr,
            json={
                "ip": "192.168.25.230",
                "public_domain": "rustdesk.riquest.com.br",
                "web_ports": True,
            },
        )
        assert probe_res.status_code == 200
        body = probe_res.json()
        assert body["dns"]["valid"] is True
        assert len(body["internal"]) == 6
        assert len(body["external"]) == 6
        assert all(p["ok"] for p in body["internal"])
        assert all(p["ok"] for p in body["external"])
