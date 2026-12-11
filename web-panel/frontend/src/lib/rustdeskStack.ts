export interface RustDeskStackOptions {
  idDomain: string;
  relayDomain: string;
  networkName: string;
  includeWebApi: boolean;
  usePtBrImage: boolean;
  adminTitle: string;
  alwaysUseRelay: boolean;
  webPorts: boolean;
}

function sanitizeYamlScalar(value: string): string {
  return value.replace(/\r?\n/g, "").trim();
}

export function buildRustDeskSwarmStack(opts: RustDeskStackOptions): string {
  const idDomain = sanitizeYamlScalar(opts.idDomain) || "rustdesk.empresa.com.br";
  const relayDomain = sanitizeYamlScalar(opts.relayDomain) || idDomain;
  const networkName = sanitizeYamlScalar(opts.networkName) || "rede_interna";
  const adminTitle = sanitizeYamlScalar(opts.adminTitle) || "RustDesk Admin";
  const relayMode = opts.alwaysUseRelay ? "Y" : "N";
  const apiImage = opts.usePtBrImage
    ? "ghcr.io/alexbuzatto/rustdesk-api-ptbr:v1.0.0"
    : "lejianwen/rustdesk-api:latest";
  const apiLang = opts.usePtBrImage ? "pt-BR" : "en";

  const lines: string[] = [
    'version: "3.8"',
    "",
    "services:",
    "",
    "## --------------------------- HBBS --------------------------- ##",
    "",
    "  rustdesk_hbbs:",
    "    image: rustdesk/rustdesk-server:latest",
    `    command: hbbs -r ${relayDomain}:21117 -k _`,
    "",
    "    volumes:",
    "      - rustdesk_data:/root",
    "",
    "    networks:",
    `      - ${networkName}`,
    "",
    "    ports:",
    "      - target: 21115",
    "        published: 21115",
    "        protocol: tcp",
    "        mode: host",
    "      - target: 21116",
    "        published: 21116",
    "        protocol: tcp",
    "        mode: host",
    "      - target: 21116",
    "        published: 21116",
    "        protocol: udp",
    "        mode: host",
  ];

  if (opts.webPorts) {
    lines.push(
      "      - target: 21118",
      "        published: 21118",
      "        protocol: tcp",
      "        mode: host"
    );
  }

  lines.push(
    "",
    "    environment:",
    "      - TZ=America/Sao_Paulo",
    `      - ALWAYS_USE_RELAY=${relayMode}`,
    "      - RUST_LOG=info",
    "",
    "    deploy:",
    "      mode: replicated",
    "      replicas: 1",
    "      placement:",
    "        constraints:",
    "          - node.role == manager",
    "      resources:",
    "        limits:",
    '          cpus: "0.5"',
    "          memory: 256M"
  );

  if (opts.includeWebApi && opts.webPorts) {
    lines.push(
      "      labels:",
      "        - traefik.enable=true",
      `        - traefik.http.routers.rustdesk_ws_id.rule=Host(\`${idDomain}\`) && PathPrefix(\`/ws/id\`)`,
      "        - traefik.http.routers.rustdesk_ws_id.entrypoints=websecure",
      "        - traefik.http.routers.rustdesk_ws_id.priority=20",
      "        - traefik.http.routers.rustdesk_ws_id.tls.certresolver=letsencryptresolver",
      "        - traefik.http.routers.rustdesk_ws_id.tls=true",
      "        - traefik.http.routers.rustdesk_ws_id.service=rustdesk_ws_id",
      "        - traefik.http.services.rustdesk_ws_id.loadbalancer.server.port=21118",
      "        - traefik.http.services.rustdesk_ws_id.loadbalancer.passHostHeader=true"
    );
  }

  lines.push(
    "",
    "## --------------------------- HBBR --------------------------- ##",
    "",
    "  rustdesk_hbbr:",
    "    image: rustdesk/rustdesk-server:latest",
    "    command: hbbr -k _",
    "",
    "    volumes:",
    "      - rustdesk_data:/root",
    "",
    "    networks:",
    `      - ${networkName}`,
    "",
    "    ports:",
    "      - target: 21117",
    "        published: 21117",
    "        protocol: tcp",
    "        mode: host"
  );

  if (opts.webPorts) {
    lines.push(
      "      - target: 21119",
      "        published: 21119",
      "        protocol: tcp",
      "        mode: host"
    );
  }

  lines.push(
    "",
    "    environment:",
    "      - TZ=America/Sao_Paulo",
    "      - LIMIT_SPEED=200",
    "      - SINGLE_BANDWIDTH=50",
    "      - TOTAL_BANDWIDTH=500",
    "      - RUST_LOG=info",
    "",
    "    deploy:",
    "      mode: replicated",
    "      replicas: 1",
    "      placement:",
    "        constraints:",
    "          - node.role == manager",
    "      resources:",
    "        limits:",
    '          cpus: "1"',
    "          memory: 512M"
  );

  if (opts.includeWebApi && opts.webPorts) {
    lines.push(
      "      labels:",
      "        - traefik.enable=true",
      `        - traefik.http.routers.rustdesk_ws_relay.rule=Host(\`${idDomain}\`) && PathPrefix(\`/ws/relay\`)`,
      "        - traefik.http.routers.rustdesk_ws_relay.entrypoints=websecure",
      "        - traefik.http.routers.rustdesk_ws_relay.priority=20",
      "        - traefik.http.routers.rustdesk_ws_relay.tls.certresolver=letsencryptresolver",
      "        - traefik.http.routers.rustdesk_ws_relay.tls=true",
      "        - traefik.http.routers.rustdesk_ws_relay.service=rustdesk_ws_relay",
      "        - traefik.http.services.rustdesk_ws_relay.loadbalancer.server.port=21119",
      "        - traefik.http.services.rustdesk_ws_relay.loadbalancer.passHostHeader=true"
    );
  }

  if (opts.includeWebApi) {
    lines.push(
      "",
      "## --------------------------- API --------------------------- ##",
      "",
      "  rustdesk_api:",
      `    image: ${apiImage}`,
      "",
      "    volumes:",
      "      - rustdesk_api_data:/app/data",
      "      - rustdesk_data:/rustdesk-server:ro",
      "",
      "    networks:",
      `      - ${networkName}`,
      "",
      "    environment:",
      "      - TZ=America/Sao_Paulo",
      `      - RUSTDESK_API_LANG=${apiLang}`,
      `      - RUSTDESK_API_ADMIN_TITLE=${adminTitle}`,
      "      - RUSTDESK_API_APP_WEB_CLIENT=1",
      `      - RUSTDESK_API_RUSTDESK_ID_SERVER=${idDomain}:21116`,
      `      - RUSTDESK_API_RUSTDESK_RELAY_SERVER=${relayDomain}:21117`,
      `      - RUSTDESK_API_RUSTDESK_API_SERVER=https://${idDomain}`,
      "      - RUSTDESK_API_RUSTDESK_KEY_FILE=/rustdesk-server/id_ed25519.pub",
      "",
      "    deploy:",
      "      mode: replicated",
      "      replicas: 1",
      "      placement:",
      "        constraints:",
      "          - node.role == manager",
      "      resources:",
      "        limits:",
      '          cpus: "0.5"',
      "          memory: 512M",
      "      labels:",
      "        - traefik.enable=true",
      `        - traefik.http.routers.rustdesk_api.rule=Host(\`${idDomain}\`)`,
      "        - traefik.http.routers.rustdesk_api.entrypoints=websecure",
      "        - traefik.http.routers.rustdesk_api.priority=10",
      "        - traefik.http.routers.rustdesk_api.tls.certresolver=letsencryptresolver",
      "        - traefik.http.routers.rustdesk_api.tls=true",
      "        - traefik.http.routers.rustdesk_api.service=rustdesk_api",
      "        - traefik.http.services.rustdesk_api.loadbalancer.server.port=21114",
      "        - traefik.http.services.rustdesk_api.loadbalancer.passHostHeader=true"
    );
  }

  lines.push(
    "",
    "## --------------------------- VOLUMES --------------------------- ##",
    "",
    "volumes:",
    "  rustdesk_data:",
    "    external: true",
    "    name: rustdesk_data"
  );

  if (opts.includeWebApi) {
    lines.push(
      "  rustdesk_api_data:",
      "    external: true",
      "    name: rustdesk_api_data"
    );
  }

  lines.push(
    "",
    "## --------------------------- NETWORKS --------------------------- ##",
    "",
    "networks:",
    `  ${networkName}:`,
    "    external: true",
    `    name: ${networkName}`
  );

  return lines.join("\n") + "\n";
}
