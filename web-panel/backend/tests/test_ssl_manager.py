"""Unit tests for Traefik container lookup, acme.json parsing, and SSL status."""

from datetime import datetime, timedelta, timezone
import json

from app.services import docker_manager, servers_manager, ssl_manager


def test_get_traefik_status_uses_swarm_service_label(isolated_env, monkeypatch):
    seen_cmds = []
    monkeypatch.setattr(docker_manager, "_has_docker", lambda: True)

    def fake_run(cmd, timeout=15):
        seen_cmds.append(cmd)
        if cmd[:3] == ["docker", "service", "ls"]:
            return 0, "traefik-central_traefik-central|1/1|traefik:v3.3", ""
        if cmd[:3] == ["docker", "ps", "-q"]:
            return 0, "abc123traefik", ""
        return 1, "", ""

    monkeypatch.setattr(docker_manager, "_run", fake_run)
    st = docker_manager.get_traefik_status()
    assert st["container_id"] == "abc123traefik"
    assert st["replicas"] == "1/1"

    ps_cmd = next(c for c in seen_cmds if c[:3] == ["docker", "ps", "-q"])
    assert "label=com.docker.swarm.service.name=traefik-central_traefik-central" in ps_cmd


def test_read_acme_json_any_resolver_and_ssl_status(isolated_env, monkeypatch):
    servers_manager.add_server(
        name="riquest",
        ip="192.168.25.103",
        port=443,
        domains=[
            "painel.riquest.com.br",
            "api.riquest.com.br",
            "expiring.riquest.com.br",
            "expired.riquest.com.br",
            "pending.riquest.com.br",
            "nodns.invalid.test",
        ],
    )

    acme_payload = {
        "customresolver": {
            "Certificates": [
                {
                    "domain": {"main": "painel.riquest.com.br", "sans": ["*.riquest.com.br"]},
                    "certificate": "VALID_CERT",
                },
                {
                    "domain": {"main": "expiring.riquest.com.br"},
                    "certificate": "EXPIRING_CERT",
                },
                {
                    "domain": {"main": "expired.riquest.com.br"},
                    "certificate": "EXPIRED_CERT",
                },
            ]
        }
    }

    monkeypatch.setattr(docker_manager, "_has_docker", lambda: True)
    monkeypatch.setattr(
        docker_manager,
        "get_traefik_status",
        lambda: {"container_id": "abc123traefik", "replicas": "1/1"},
    )

    def fake_run(cmd, timeout=15):
        if cmd[:3] == ["docker", "exec", "abc123traefik"]:
            return 0, json.dumps(acme_payload), ""
        return 1, "", ""

    monkeypatch.setattr(docker_manager, "_run", fake_run)

    certs = docker_manager.read_acme_json()
    assert len(certs) == 3

    now = datetime.now(timezone.utc)
    meta_map = {
        "VALID_CERT": ((now + timedelta(days=75)).isoformat(), 75, "R11"),
        "EXPIRING_CERT": ((now + timedelta(days=8)).isoformat(), 8, "R11"),
        "EXPIRED_CERT": ((now - timedelta(days=3)).isoformat(), -3, "R11"),
    }
    monkeypatch.setattr(ssl_manager, "_parse_cert_metadata", lambda b64: meta_map[b64])
    monkeypatch.setattr(ssl_manager, "_probe_live_tls", lambda _dom: None)

    # Remove wildcard from first cert so pending.riquest.com.br stays pending; test wildcard separately
    acme_payload["customresolver"]["Certificates"][0]["domain"]["sans"] = ["api.riquest.com.br"]
    res = ssl_manager.get_ssl_status()
    by_dom = {item["domain"]: item for item in res["items"]}

    assert by_dom["painel.riquest.com.br"]["status"] == "valid"
    assert by_dom["api.riquest.com.br"]["status"] == "valid"
    assert by_dom["expiring.riquest.com.br"]["status"] == "expiring_soon"
    assert by_dom["expired.riquest.com.br"]["status"] == "expired"
    assert by_dom["pending.riquest.com.br"]["status"] == "pending"
    assert by_dom["nodns.invalid.test"]["status"] == "no_dns"
    assert res["summary"] == {
        "total": 6,
        "valid": 2,
        "expiring_soon": 1,
        "expired": 1,
        "pending": 1,
        "no_dns": 1,
    }


def test_ssl_live_tls_fallback_for_cloudflare_domains(isolated_env, monkeypatch):
    servers_manager.add_server(
        name="srv-braundev",
        ip="192.168.25.105",
        port=443,
        domains=["painel.braundev.com.br", "semcert.braundev.com.br"],
    )

    monkeypatch.setattr(docker_manager, "read_acme_json", lambda: [])

    def fake_probe(domain: str):
        if domain == "painel.braundev.com.br":
            return {
                "main": domain,
                "not_after": "2027-01-18T23:04:19+00:00",
                "days_left": 39,
                "issuer": "WE1",
                "has_cert": True,
                "source": "live_tls",
            }
        return None

    monkeypatch.setattr(ssl_manager, "_probe_live_tls", fake_probe)

    res = ssl_manager.get_ssl_status()
    by_dom = {item["domain"]: item for item in res["items"]}

    assert by_dom["painel.braundev.com.br"]["status"] == "valid"
    assert by_dom["painel.braundev.com.br"]["days_left"] == 39
    assert by_dom["painel.braundev.com.br"]["issuer"] == "WE1"
    assert by_dom["semcert.braundev.com.br"]["status"] == "pending"
    assert res["summary"]["valid"] == 1
    assert res["summary"]["pending"] == 1
