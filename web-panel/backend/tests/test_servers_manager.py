"""Unit tests for servers_manager 1:1 compatibility with traefikcentral.sh."""

from pathlib import Path
import yaml
import pytest

from app.services import servers_manager


def test_add_list_domains_remove_server_exact_yaml(isolated_env):
    res = servers_manager.add_server(
        name="srv-riquest",
        ip="192.168.25.103",
        port=443,
        domains=["painel.riquest.com.br", "api.riquest.com.br"],
    )
    assert res["server"]["name"] == "srv-riquest"
    assert res["dns_warnings"] == []
    assert res["backup_file"] is not None

    srv_file = Path(isolated_env["traefik_dir"]) / "dynamic-config" / "servers.yml"
    raw = srv_file.read_text(encoding="utf-8")
    assert 'rule: "Host(`painel.riquest.com.br`) || Host(`api.riquest.com.br`)"' in raw
    assert "serversTransport: insecure@file" in raw
    assert 'url: "https://192.168.25.103:443"' in raw
    assert "          - main: painel.riquest.com.br\n" in raw
    assert "          - main: api.riquest.com.br\n" in raw

    parsed = yaml.safe_load(raw)
    assert "srv-riquest" in parsed["http"]["routers"]
    assert "srv-riquest-svc" in parsed["http"]["services"]

    # Add domains including duplicate + invalid DNS warning (non-blocking)
    add_res = servers_manager.add_domains(
        "srv-riquest",
        ["api.riquest.com.br", "n8n.riquest.com.br", "broken.invalid.test"],
    )
    assert add_res["added"] == ["n8n.riquest.com.br", "broken.invalid.test"]
    assert add_res["skipped"] == ["api.riquest.com.br"]
    assert add_res["dns_warnings"] == ["broken.invalid.test"]
    assert len(add_res["server"]["domains"]) == 4

    # Remove single domain
    rem_dom = servers_manager.remove_domain("srv-riquest", "broken.invalid.test")
    assert rem_dom["removed_domain"] == "broken.invalid.test"
    assert len(rem_dom["server"]["domains"]) == 3

    # Add second server and verify both coexist
    servers_manager.add_server(
        name="srv-eclick",
        ip="192.168.25.102",
        port=443,
        domains=["app.eclicksolucoes.com.br"],
    )
    assert len(servers_manager.list_servers()) == 2

    # Refuse removing last remaining domain
    with pytest.raises(ValueError, match="último domínio"):
        servers_manager.remove_domain("srv-eclick", "app.eclicksolucoes.com.br")

    # Remove server
    servers_manager.remove_server("srv-eclick")
    remaining = servers_manager.list_servers()
    assert [s["name"] for s in remaining] == ["srv-riquest"]


def test_diagnose_fix_and_backup_restore_cleanup(isolated_env):
    servers_manager.add_server(
        name="srv-ok",
        ip="192.168.25.10",
        port=443,
        domains=["ok.empresa.com.br", "dead.invalid.test"],
    )
    servers_manager.add_server(
        name="srv-all-dead",
        ip="192.168.25.11",
        port=443,
        domains=["gone.invalid.test"],
    )

    preview = servers_manager.diagnose_and_fix(dry_run=True)
    assert preview["total_invalid"] == 2
    assert preview["removed_routers"] == ["srv-all-dead"]
    assert len(servers_manager.list_servers()) == 2

    applied = servers_manager.diagnose_and_fix(dry_run=False)
    assert applied["total_invalid"] == 2
    assert applied["backup_file"] is not None
    srvs = servers_manager.list_servers()
    assert [s["name"] for s in srvs] == ["srv-ok"]
    assert srvs[0]["domains"] == ["ok.empresa.com.br"]

    # Restore backup and verify both servers return
    backups = servers_manager.list_backups()
    assert len(backups) >= 2
    diag_bak = next(b["filename"] for b in backups if ".bak.diag." in b["filename"])
    servers_manager.restore_backup(diag_bak)
    assert len(servers_manager.list_servers()) == 2

    # Cleanup keeping 2
    clean = servers_manager.cleanup_backups(keep=2)
    assert clean["kept_per_group"] == 2
    assert len(servers_manager.list_backups()) <= 2


def test_cleanup_backups_includes_acme_and_dynamic_groups(isolated_env):
    import os
    import time

    base = Path(isolated_env["traefik_dir"])
    dyn = base / "dynamic-config"
    backups_dir = base / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)

    now = time.time()
    for idx in range(8):
        p = backups_dir / f"acme.json.bak.20261211_10000{idx}"
        p.write_text("{}", encoding="utf-8")
        os.utime(p, (now + idx, now + idx))

    for idx in range(7):
        p = dyn / f"rustdesk.yml.bak.20261211_10000{idx}"
        p.write_text("tcp: {}", encoding="utf-8")
        os.utime(p, (now + idx, now + idx))

    listed = servers_manager.list_backups()
    acme_items = [b for b in listed if b["filename"].startswith("acme.json.bak.")]
    assert len(acme_items) == 8
    assert all(b["restorable"] is False for b in acme_items)
    assert all(b["target"] == "acme.json (backups/)" for b in acme_items)

    clean = servers_manager.cleanup_backups(keep=5)
    assert clean["removed_count"] == 5
    assert len(list(backups_dir.glob("acme.json.bak.*"))) == 5
    assert len(list(dyn.glob("rustdesk.yml.bak.*"))) == 5
