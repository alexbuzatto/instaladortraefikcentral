import type {
  AuditItem,
  BackupItem,
  DashboardData,
  DestinationServer,
  DnsCheckResult,
  Go2RtcConfig,
  HostDiagnostics,
  InvalidDnsItem,
  NetworkTestResult,
  RustDeskClientConfig,
  RustDeskConfig,
  RustDeskReleasesResponse,
  ServerPermission,
  SslStatusResponse,
  User,
} from "../types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });

  if (!res.ok) {
    let msg = `Erro HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (typeof data.detail === "string") {
        msg = data.detail;
      } else if (Array.isArray(data.detail) && data.detail[0]?.msg) {
        msg = data.detail[0].msg;
      }
    } catch {
      // ignore json parse error
    }
    throw new ApiError(res.status, msg);
  }

  return res.json() as Promise<T>;
}

export const api = {
  // Auth
  setupStatus: () => request<{ needs_setup: boolean }>("/api/auth/setup-status"),
  setup: (payload: { username: string; email?: string; full_name: string; password: string }) =>
    request<{ user: User; token: string }>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  login: (username: string, password: string, rememberMe = false) =>
    request<{ user: User; token: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, remember_me: rememberMe }),
    }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  me: () => request<User>("/api/auth/me"),
  changePassword: (current_password: string, new_password: string) =>
    request<{ ok: boolean }>("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ current_password, new_password }),
    }),

  // Dashboard
  dashboard: () => request<DashboardData>("/api/dashboard"),

  // Servers & Domains
  listServers: () => request<{ items: DestinationServer[] }>("/api/servers"),
  getServer: (name: string) => request<{ server: DestinationServer }>(`/api/servers/${encodeURIComponent(name)}`),
  createServer: (payload: { name: string; ip: string; port: number; domains: string[] }) =>
    request<{ server: DestinationServer; dns_warnings: string[]; backup_file: string | null }>("/api/servers", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteServer: (name: string) =>
    request<{ removed: string; backup_file: string | null }>(`/api/servers/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
  addDomains: (serverName: string, domains: string[]) =>
    request<{
      server: DestinationServer;
      added: string[];
      skipped: string[];
      dns_warnings: string[];
      backup_file: string | null;
    }>(`/api/servers/${encodeURIComponent(serverName)}/domains`, {
      method: "POST",
      body: JSON.stringify({ domains }),
    }),
  removeDomain: (serverName: string, domain: string) =>
    request<{ server: DestinationServer; removed_domain: string; backup_file: string | null }>(
      `/api/servers/${encodeURIComponent(serverName)}/domains/${encodeURIComponent(domain)}`,
      { method: "DELETE" }
    ),
  addBaseDomain: (serverName: string, baseDomain: string) =>
    request<{ server: DestinationServer; base_domain: string; added: boolean }>(
      `/api/servers/${encodeURIComponent(serverName)}/base-domains`,
      {
        method: "POST",
        body: JSON.stringify({ base_domain: baseDomain }),
      }
    ),
  removeBaseDomain: (serverName: string, baseDomain: string) =>
    request<{ server: DestinationServer; removed_base_domain: string }>(
      `/api/servers/${encodeURIComponent(serverName)}/base-domains/${encodeURIComponent(baseDomain)}`,
      { method: "DELETE" }
    ),
  checkDns: (domains: string[]) =>
    request<{ results: DnsCheckResult[] }>("/api/servers/check-dns", {
      method: "POST",
      body: JSON.stringify({ domains }),
    }),
  testConnection: (ip: string, port: number) =>
    request<{ ip: string; port: number; reachable: boolean; error: string | null }>(
      "/api/servers/test-connection",
      {
        method: "POST",
        body: JSON.stringify({ ip, port }),
      }
    ),

  // SSL & DNS
  sslStatus: () => request<SslStatusResponse>("/api/ssl/status"),
  invalidDns: () => request<{ items: InvalidDnsItem[] }>("/api/ssl/invalid-dns"),
  diagnoseFix: (dry_run: boolean) =>
    request<{
      dry_run: boolean;
      invalid_by_server: Record<string, string[]>;
      removed_routers: string[];
      backup_file: string | null;
      total_invalid: number;
    }>("/api/ssl/diagnose-fix", {
      method: "POST",
      body: JSON.stringify({ dry_run }),
    }),
  applyQueue: (restart: boolean) =>
    request<{
      backup_file: string | null;
      servers_count: number;
      restart_result: { success: boolean; message: string } | null;
    }>("/api/ssl/apply-queue", {
      method: "POST",
      body: JSON.stringify({ restart }),
    }),

  // TCP/UDP Network Services
  networkServices: () =>
    request<{ go2rtc: Go2RtcConfig; rustdesk: RustDeskConfig; rustdesk_client: RustDeskClientConfig }>(
      "/api/services/network"
    ),
  saveGo2Rtc: (payload: { ip: string; public_port: number; target_port: number }) =>
    request<{ config: Go2RtcConfig; message: string; backup_file: string | null }>("/api/services/go2rtc", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  removeGo2Rtc: () =>
    request<{ config: Go2RtcConfig; message: string }>("/api/services/go2rtc", {
      method: "DELETE",
    }),
  saveRustDesk: (payload: { ip: string; web_ports: boolean }) =>
    request<{ config: RustDeskConfig; message: string; backup_file: string | null }>(
      "/api/services/rustdesk",
      {
        method: "PUT",
        body: JSON.stringify(payload),
      }
    ),
  removeRustDesk: () =>
    request<{ config: RustDeskConfig; message: string }>("/api/services/rustdesk", {
      method: "DELETE",
    }),
  saveRustDeskClientConfig: (payload: {
    public_domain: string;
    relay_domain: string;
    public_key: string;
    api_url?: string;
  }) =>
    request<RustDeskClientConfig>("/api/services/rustdesk/client-config", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  testRustDesk: (payload: { ip: string; public_domain?: string; web_ports: boolean }) =>
    request<NetworkTestResult>("/api/services/rustdesk/test", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  rustdeskReleases: (refresh = false) =>
    request<RustDeskReleasesResponse>(
      `/api/services/rustdesk/releases?refresh=${refresh ? "true" : "false"}`
    ),
  testGo2Rtc: (payload: {
    ip: string;
    public_port: number;
    target_port: number;
    public_domain?: string;
  }) =>
    request<NetworkTestResult>("/api/services/go2rtc/test", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Users & Permissions
  listUsers: () => request<{ items: User[] }>("/api/users"),
  createUser: (payload: {
    username: string;
    email?: string;
    full_name: string;
    password: string;
    role: "super_admin" | "user";
    is_active: boolean;
    permissions: ServerPermission[];
  }) =>
    request<User>("/api/users", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateUser: (
    userId: number,
    payload: { email?: string | null; full_name?: string; role?: "super_admin" | "user"; is_active?: boolean }
  ) =>
    request<User>(`/api/users/${userId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  updateUserPermissions: (userId: number, permissions: ServerPermission[]) =>
    request<User>(`/api/users/${userId}/permissions`, {
      method: "PUT",
      body: JSON.stringify({ permissions }),
    }),
  resetUserPassword: (userId: number, new_password: string) =>
    request<{ ok: boolean }>(`/api/users/${userId}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ new_password }),
    }),
  deleteUser: (userId: number) =>
    request<{ deleted: string }>(`/api/users/${userId}`, { method: "DELETE" }),

  // System, Logs, Backups, Audit
  diagnostics: () => request<HostDiagnostics>("/api/system/diagnostics"),
  logs: (tail = 120) =>
    request<{ available: boolean; logs: string; error: string | null }>(`/api/system/logs?tail=${tail}`),
  restartTraefik: () =>
    request<{ success: boolean; message: string }>("/api/system/restart-traefik", { method: "POST" }),
  backups: () => request<{ items: BackupItem[] }>("/api/system/backups"),
  restoreBackup: (filename: string) =>
    request<{ restored: string; target: string; pre_restore_backup: string | null }>(
      "/api/system/backups/restore",
      {
        method: "POST",
        body: JSON.stringify({ filename }),
      }
    ),
  cleanupBackups: (keep = 5) =>
    request<{ removed_count: number; removed: string[]; kept_per_group: number }>(
      "/api/system/backups/cleanup",
      {
        method: "POST",
        body: JSON.stringify({ keep }),
      }
    ),
  audit: (params?: { action?: string; target?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.action) qs.set("action", params.action);
    if (params?.target) qs.set("target", params.target);
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.offset) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ items: AuditItem[]; total: number }>(`/api/system/audit${suffix}`);
  },
};
