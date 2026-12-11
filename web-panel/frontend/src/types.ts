export type Role = "super_admin" | "user";

export interface ServerPermission {
  id?: number;
  server_name: string;
  can_view: boolean;
  can_add_domains: boolean;
  can_remove_domains: boolean;
}

export interface User {
  id: number;
  username: string;
  email: string | null;
  full_name: string;
  role: Role;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  permissions: ServerPermission[];
}

export interface ServerPermissionsFlags {
  can_view: boolean;
  can_add_domains: boolean;
  can_remove_domains: boolean;
}

export interface DestinationServer {
  name: string;
  ip: string;
  port: number;
  url: string;
  domains: string[];
  base_domains: string[];
  custom_base_domains?: string[];
  tls_domains: string[];
  permissions: ServerPermissionsFlags;
}

export interface DnsCheckResult {
  domain: string;
  valid: boolean;
  ips: string[];
  error?: string;
}

export interface SslItem {
  domain: string;
  server_name: string;
  dns_valid: boolean;
  status: "valid" | "expiring_soon" | "expired" | "pending" | "no_dns";
  days_left: number | null;
  not_after: string | null;
  issuer?: string | null;
}

export interface SslStatusResponse {
  summary: {
    total: number;
    valid: number;
    expiring_soon: number;
    expired?: number;
    pending: number;
    no_dns: number;
  };
  acme_certs_count?: number;
  items: SslItem[];
}

export interface InvalidDnsItem {
  domain: string;
  servers: string[];
  error: string;
}

export interface Go2RtcConfig {
  enabled: boolean;
  ip: string;
  public_port: number;
  target_port: number;
}

export interface RustDeskConfig {
  enabled: boolean;
  ip: string;
  web_ports: boolean;
  ports: string[];
}

export interface RustDeskClientConfig {
  public_domain: string;
  relay_domain: string;
  public_key: string;
  api_url: string;
  config_string: string;
  cli_command: string;
  saved?: boolean;
  auto_detected?: boolean;
}

export interface RustDeskDownloadItem {
  id: string;
  platform: "windows" | "macos" | "linux" | "android";
  label: string;
  note: string;
  filename: string;
  url: string;
  size_mb: number;
}

export interface RustDeskReleasesResponse {
  live: boolean;
  version: string | null;
  published_at: string | null;
  release_url: string;
  website_url: string;
  downloads: RustDeskDownloadItem[];
  error: string | null;
}

export interface PortProbeResult {
  port: number;
  protocol: "tcp" | "udp";
  ok: boolean;
  reply_hex?: string | null;
  error: string | null;
}

export interface NetworkTestResult {
  ip: string;
  public_domain: string;
  dns: { domain: string; valid: boolean; ips: string[]; error?: string } | null;
  internal: PortProbeResult[];
  external: PortProbeResult[];
  hints: string[];
}

export interface BackupItem {
  filename: string;
  target: string;
  restorable?: boolean;
  size_bytes: number;
  modified_at: string;
}

export interface AuditItem {
  id: number;
  user_id: number | null;
  username: string;
  action: string;
  target: string;
  details: Record<string, unknown>;
  backup_file: string | null;
  created_at: string;
}

export interface HostDiagnostics {
  os: string;
  cpu_count: number;
  memory: { total_mb: number; available_mb: number };
  disk: { total_gb: number; used_gb: number; free_gb: number; used_percent: number };
  docker_version: string | null;
  swarm_state: string;
  traefik: {
    docker_available: boolean;
    stack_active: boolean;
    replicas: string;
    container_id: string | null;
    image: string | null;
  };
  ports: { port: number; protocol: string; listening: boolean | null }[];
}

export interface DashboardData {
  stats: {
    servers_count: number;
    domains_count: number;
    ssl_valid: number;
    ssl_expiring_soon: number;
    ssl_pending: number;
    dns_invalid: number;
  };
  servers: DestinationServer[];
  recent_audit: AuditItem[];
  admin?: {
    go2rtc: Go2RtcConfig;
    rustdesk: RustDeskConfig;
    traefik: HostDiagnostics["traefik"];
    host: {
      os: string;
      cpu_count: number;
      memory: { total_mb: number; available_mb: number };
      disk: HostDiagnostics["disk"];
      swarm_state: string;
    };
    backups_count: number;
  };
}
