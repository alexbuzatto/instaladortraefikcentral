"""API and RBAC integration tests for FastAPI endpoints."""

from fastapi.testclient import TestClient

from app.main import app
from app.services import docker_manager, servers_manager


def test_setup_rbac_and_permissions_flow(isolated_env, monkeypatch):
    monkeypatch.setattr(
        docker_manager,
        "update_traefik_service_with_rollback",
        lambda *_args, **_kwargs: (True, "OK"),
    )

    with TestClient(app) as client:
        # 1. Initial setup status
        st = client.get("/api/auth/setup-status")
        assert st.status_code == 200
        assert st.json()["needs_setup"] is True

        # 2. Setup Super Admin
        setup_res = client.post(
            "/api/auth/setup",
            json={
                "username": "master",
                "email": "master@empresa.com.br",
                "full_name": "Admin Master",
                "password": "MasterPassword123",
            },
        )
        assert setup_res.status_code == 201
        master_token = setup_res.json()["token"]
        master_hdr = {"Authorization": f"Bearer {master_token}"}

        # Setup cannot run twice
        assert client.post(
            "/api/auth/setup",
            json={"username": "hack", "password": "Password123"},
        ).status_code == 400

        # 3. Super Admin creates two servers
        assert (
            client.post(
                "/api/servers",
                headers=master_hdr,
                json={
                    "name": "srv-riquest",
                    "ip": "192.168.25.103",
                    "port": 443,
                    "domains": ["painel.riquest.com.br"],
                },
            ).status_code
            == 201
        )
        assert (
            client.post(
                "/api/servers",
                headers=master_hdr,
                json={
                    "name": "srv-eclick",
                    "ip": "192.168.25.102",
                    "port": 443,
                    "domains": ["app.eclicksolucoes.com.br"],
                },
            ).status_code
            == 201
        )

        # 4. Super Admin creates a regular user with access ONLY to srv-riquest (add=True, remove=False)
        user_res = client.post(
            "/api/users",
            headers=master_hdr,
            json={
                "username": "operador1",
                "email": "op1@empresa.com.br",
                "full_name": "Operador Um",
                "password": "UserPass123",
                "role": "user",
                "permissions": [
                    {
                        "server_name": "srv-riquest",
                        "can_view": True,
                        "can_add_domains": True,
                        "can_remove_domains": False,
                    }
                ],
            },
        )
        assert user_res.status_code == 201
        op_id = user_res.json()["id"]

        # 5. Login as regular user (use a clean client without master cookie)
        with TestClient(app) as op_client:
            login_res = op_client.post(
                "/api/auth/login",
                json={"username": "operador1", "password": "UserPass123"},
            )
            assert login_res.status_code == 200
            op_hdr = {"Authorization": f"Bearer {login_res.json()['token']}"}

            # Sees ONLY srv-riquest
            srvs = op_client.get("/api/servers", headers=op_hdr)
            assert srvs.status_code == 200
            assert [s["name"] for s in srvs.json()["items"]] == ["srv-riquest"]

            # Cannot access srv-eclick
            assert op_client.get("/api/servers/srv-eclick", headers=op_hdr).status_code == 403

            # Can add domain to srv-riquest
            add_dom = op_client.post(
                "/api/servers/srv-riquest/domains",
                headers=op_hdr,
                json={"domains": ["api.riquest.com.br"]},
            )
            assert add_dom.status_code == 200
            assert add_dom.json()["added"] == ["api.riquest.com.br"]

            # Cannot remove domain from srv-riquest (can_remove_domains=False)
            assert (
                op_client.delete(
                    "/api/servers/srv-riquest/domains/api.riquest.com.br",
                    headers=op_hdr,
                ).status_code
                == 403
            )

            # Regular user CAN read network services & releases (read-only view), but CANNOT mutate Traefik TCP/UDP config
            assert op_client.get("/api/services/network", headers=op_hdr).status_code == 200
            assert (
                op_client.put(
                    "/api/services/rustdesk",
                    headers=op_hdr,
                    json={"ip": "192.168.25.230", "web_ports": True},
                ).status_code
                == 403
            )
            assert op_client.delete("/api/services/rustdesk", headers=op_hdr).status_code == 403
            assert (
                op_client.put(
                    "/api/services/go2rtc",
                    headers=op_hdr,
                    json={"ip": "192.168.25.200", "public_port": 8555, "target_port": 8555},
                ).status_code
                == 403
            )
            assert (
                op_client.put(
                    "/api/services/rustdesk/client-config",
                    headers=op_hdr,
                    json={"public_domain": "rustdesk.riquest.com.br"},
                ).status_code
                == 403
            )

            # Cannot access Super Admin endpoints
            assert op_client.get("/api/users", headers=op_hdr).status_code == 403
            assert op_client.get("/api/system/diagnostics", headers=op_hdr).status_code == 403
            assert (
                op_client.post(
                    "/api/servers",
                    headers=op_hdr,
                    json={"name": "srv-x", "ip": "10.0.0.1", "port": 443, "domains": ["a.com.br"]},
                ).status_code
                == 403
            )

            # Master grants remove permission on srv-riquest + access to srv-eclick
            perm_up = client.put(
                f"/api/users/{op_id}/permissions",
                headers=master_hdr,
                json={
                    "permissions": [
                        {
                            "server_name": "srv-riquest",
                            "can_view": True,
                            "can_add_domains": True,
                            "can_remove_domains": True,
                        },
                        {
                            "server_name": "srv-eclick",
                            "can_view": True,
                            "can_add_domains": False,
                            "can_remove_domains": False,
                        },
                    ]
                },
            )
            assert perm_up.status_code == 200

            # Now operator can delete domain on srv-riquest and view srv-eclick
            del_dom = op_client.delete(
                "/api/servers/srv-riquest/domains/api.riquest.com.br",
                headers=op_hdr,
            )
            assert del_dom.status_code == 200
            assert op_client.get("/api/servers/srv-eclick", headers=op_hdr).status_code == 200

            # Audit log for operator shows only operator's own actions
            op_audit = op_client.get("/api/system/audit", headers=op_hdr).json()
            assert all(item["username"] == "operador1" for item in op_audit["items"])

        # 6. Super Admin configures RustDesk and verifies full audit trail
        rd_res = client.put(
            "/api/services/rustdesk",
            headers=master_hdr,
            json={"ip": "192.168.25.230", "web_ports": False},
        )
        assert rd_res.status_code == 200
        assert rd_res.json()["config"]["ip"] == "192.168.25.230"

        full_audit = client.get("/api/system/audit", headers=master_hdr).json()
        actions = {item["action"] for item in full_audit["items"]}
        assert {"auth.setup", "server.create", "domain.add", "domain.remove", "rustdesk.update"} <= actions
        assert len(servers_manager.list_servers()) == 2


def test_login_by_email_case_insensitive_and_remember_me(isolated_env):
    from app.security import decode_access_token

    with TestClient(app) as client:
        setup_res = client.post(
            "/api/auth/setup",
            json={
                "username": "master",
                "email": "master@empresa.com.br",
                "full_name": "Admin Master",
                "password": "MasterPassword123",
            },
        )
        assert setup_res.status_code == 201

        # 1. Login using uppercase email + remember_me=True -> 30 days
        res_long = client.post(
            "/api/auth/login",
            json={
                "username": "MASTER@EMPRESA.COM.BR",
                "password": "MasterPassword123",
                "remember_me": True,
            },
        )
        assert res_long.status_code == 200
        assert res_long.json()["user"]["username"] == "master"
        cookie_long = res_long.headers.get("set-cookie", "")
        assert "Max-Age=2592000" in cookie_long
        payload_long = decode_access_token(res_long.json()["token"])
        assert payload_long["exp"] - payload_long["iat"] == 30 * 24 * 3600

        # 2. Login using mixed-case username + remember_me=False -> 24 hours
        res_short = client.post(
            "/api/auth/login",
            json={
                "username": "MaStEr",
                "password": "MasterPassword123",
                "remember_me": False,
            },
        )
        assert res_short.status_code == 200
        cookie_short = res_short.headers.get("set-cookie", "")
        assert "Max-Age=86400" in cookie_short
        payload_short = decode_access_token(res_short.json()["token"])
        assert payload_short["exp"] - payload_short["iat"] == 24 * 3600


def test_custom_base_domains_combobox_only_not_in_servers_yml(isolated_env):
    from pathlib import Path

    with TestClient(app) as client:
        setup_res = client.post(
            "/api/auth/setup",
            json={"username": "master", "full_name": "Master", "password": "MasterPassword123"},
        )
        hdr = {"Authorization": f"Bearer {setup_res.json()['token']}"}

        assert (
            client.post(
                "/api/servers",
                headers=hdr,
                json={
                    "name": "srv-riquest",
                    "ip": "192.168.25.103",
                    "port": 443,
                    "domains": ["painel.riquest.com.br"],
                },
            ).status_code
            == 201
        )

        # Add custom base domain -> ONLY appears in base_domains / custom_base_domains
        add_bd = client.post(
            "/api/servers/srv-riquest/base-domains",
            headers=hdr,
            json={"base_domain": "novodominio.com.br"},
        )
        assert add_bd.status_code == 200
        body = add_bd.json()
        assert body["added"] is True
        assert body["base_domain"] == "novodominio.com.br"
        srv = body["server"]
        assert "novodominio.com.br" in srv["base_domains"]
        assert "novodominio.com.br" in srv["custom_base_domains"]
        assert "novodominio.com.br" not in srv["domains"]
        assert "novodominio.com.br" not in srv["tls_domains"]

        # servers.yml must NOT contain novodominio.com.br
        servers_yml = Path(isolated_env["traefik_dir"]) / "dynamic-config" / "servers.yml"
        assert "novodominio.com.br" not in servers_yml.read_text(encoding="utf-8")

        # Remove custom base domain
        del_bd = client.delete(
            "/api/servers/srv-riquest/base-domains/novodominio.com.br",
            headers=hdr,
        )
        assert del_bd.status_code == 200
        srv_after = del_bd.json()["server"]
        assert "novodominio.com.br" not in srv_after["base_domains"]
        assert "novodominio.com.br" not in srv_after["custom_base_domains"]
