import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Cpu,
  Globe,
  HardDrive,
  Network,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "../components/Badge";
import { useAuth } from "../contexts/AuthContext";
import { api } from "../lib/api";
import type { DashboardData } from "../types";

export function DashboardPage() {
  const { user } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      setData(await api.dashboard());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return <div className="text-sm text-slate-500">Carregando visão geral...</div>;
  }

  const stats = data?.stats;
  const admin = data?.admin;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Visão Geral</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {user?.role === "super_admin"
              ? "Resumo completo da infraestrutura do Traefik Central"
              : "Resumo dos servidores e domínios liberados para sua conta"}
          </p>
        </div>
        <button
          onClick={() => void load()}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm font-medium hover:border-blue-400"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Atualizar
        </button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Servidores Acessíveis
            </span>
            <div className="h-9 w-9 rounded-xl bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Server className="h-5 w-5" />
            </div>
          </div>
          <div className="text-3xl font-bold mt-2">{stats?.servers_count ?? 0}</div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Domínios Configurados
            </span>
            <div className="h-9 w-9 rounded-xl bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Globe className="h-5 w-5" />
            </div>
          </div>
          <div className="text-3xl font-bold mt-2">{stats?.domains_count ?? 0}</div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Certificados Válidos
            </span>
            <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/70 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <ShieldCheck className="h-5 w-5" />
            </div>
          </div>
          <div className="text-3xl font-bold mt-2 text-emerald-600 dark:text-emerald-400">
            {stats?.ssl_valid ?? 0}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Alertas (Pendente / Sem DNS)
            </span>
            <div className="h-9 w-9 rounded-xl bg-amber-50 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <AlertTriangle className="h-5 w-5" />
            </div>
          </div>
          <div className="text-3xl font-bold mt-2 text-amber-600 dark:text-amber-400">
            {(stats?.ssl_pending ?? 0) + (stats?.dns_invalid ?? 0) + (stats?.ssl_expiring_soon ?? 0)}
          </div>
        </div>
      </div>

      {/* Super Admin Infrastructure Strip */}
      {admin && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm flex items-center gap-2">
                <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                Traefik & Host
              </h2>
              <Badge variant={admin.traefik.replicas === "1/1" ? "green" : "amber"}>
                {admin.traefik.stack_active ? `Replicas ${admin.traefik.replicas}` : "Docker local/off"}
              </Badge>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
              <div>SO: {admin.host.os}</div>
              <div>
                CPU: {admin.host.cpu_count} vCPU | RAM: {admin.host.memory.available_mb}/
                {admin.host.memory.total_mb} MB livres
              </div>
              <div className="flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                Disco: {admin.host.disk.used_gb}/{admin.host.disk.total_gb} GB (
                {admin.host.disk.used_percent}%)
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm flex items-center gap-2">
                <Network className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                go2rtc / WebRTC
              </h2>
              <Badge variant={admin.go2rtc.enabled ? "green" : "slate"}>
                {admin.go2rtc.enabled ? "Ativo" : "Desativado"}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {admin.go2rtc.enabled
                ? `Porta ${admin.go2rtc.public_port}/TCP+UDP → ${admin.go2rtc.ip}:${admin.go2rtc.target_port}`
                : "Nenhuma porta TCP/UDP configurada para go2rtc."}
            </p>
            <Link
              to="/network"
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Gerenciar serviços TCP/UDP <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm flex items-center gap-2">
                <Network className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                RustDesk (hbbs/hbbr)
              </h2>
              <Badge variant={admin.rustdesk.enabled ? "green" : "slate"}>
                {admin.rustdesk.enabled ? "Ativo" : "Desativado"}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {admin.rustdesk.enabled
                ? `${admin.rustdesk.ports.join(", ")} → ${admin.rustdesk.ip}`
                : "Roteamento TCP/UDP do RustDesk ainda não configurado."}
            </p>
            <Link
              to="/network"
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Configurar RustDesk <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      )}

      {/* Servers + Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="font-semibold text-sm">Servidores Permitidos</h2>
            <Link
              to="/servers"
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Ver todos
            </Link>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {data?.servers.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                Nenhum servidor disponível para exibição.
              </div>
            ) : (
              data?.servers.slice(0, 6).map((srv) => (
                <Link
                  key={srv.name}
                  to={`/servers/${encodeURIComponent(srv.name)}`}
                  className="flex items-center justify-between px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                >
                  <div>
                    <div className="font-medium text-sm">{srv.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      https://{srv.ip}:{srv.port}
                    </div>
                  </div>
                  <Badge variant="blue">{srv.domains.length} domínio(s)</Badge>
                </Link>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="font-semibold text-sm">Atividades Recentes</h2>
            <Link
              to="/system"
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Ver auditoria
            </Link>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {data?.recent_audit.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                Nenhuma ação registrada ainda.
              </div>
            ) : (
              data?.recent_audit.map((item) => (
                <div key={item.id} className="px-5 py-3 text-xs flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      {item.username}
                    </span>{" "}
                    <span className="text-blue-600 dark:text-blue-400 font-mono">{item.action}</span>
                    {item.target && (
                      <span className="text-slate-500 dark:text-slate-400"> → {item.target}</span>
                    )}
                  </div>
                  <span className="text-slate-400 shrink-0">
                    {new Date(item.created_at).toLocaleString("pt-BR")}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
