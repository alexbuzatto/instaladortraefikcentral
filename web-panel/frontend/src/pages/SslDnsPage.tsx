import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, Search, ShieldCheck, Wrench, Zap } from "lucide-react";
import { Badge } from "../components/Badge";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";
import type { InvalidDnsItem, SslStatusResponse } from "../types";

export function SslDnsPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const isAdmin = user?.role === "super_admin";

  const [tab, setTab] = useState<"ssl" | "dns" | "maint">("ssl");
  const [sslData, setSslData] = useState<SslStatusResponse | null>(null);
  const [invalidDns, setInvalidDns] = useState<InvalidDnsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const [previewDiag, setPreviewDiag] = useState<{
    invalid_by_server: Record<string, string[]>;
    removed_routers: string[];
    total_invalid: number;
  } | null>(null);
  const [runningMaint, setRunningMaint] = useState(false);
  const [restartOnQueue, setRestartOnQueue] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, d] = await Promise.all([api.sslStatus(), api.invalidDns()]);
      setSslData(s);
      setInvalidDns(d.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao carregar SSL/DNS.", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDryRun = async () => {
    setRunningMaint(true);
    try {
      const res = await api.diagnoseFix(true);
      setPreviewDiag(res);
      if (res.total_invalid === 0) {
        notify("Todos os domínios possuem DNS válido!");
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro no diagnóstico.", "error");
    } finally {
      setRunningMaint(false);
    }
  };

  const handleApplyFix = async () => {
    if (!window.confirm("Remover os domínios sem DNS listados e regenerar tls.domains?")) return;
    setRunningMaint(true);
    try {
      const res = await api.diagnoseFix(false);
      notify(`${res.total_invalid} domínio(s) inválido(s) removido(s) com backup.`);
      setPreviewDiag(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao aplicar correção.", "error");
    } finally {
      setRunningMaint(false);
    }
  };

  const handleApplyQueue = async () => {
    setRunningMaint(true);
    try {
      const res = await api.applyQueue(restartOnQueue);
      notify(
        `Fila de certificados aplicada (${res.servers_count} servidores).` +
          (res.restart_result ? ` Restart: ${res.restart_result.success ? "OK" : "Falha"}` : "")
      );
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao aplicar fila.", "error");
    } finally {
      setRunningMaint(false);
    }
  };

  const statusBadge = (st: SslStatusResponse["items"][number]["status"]) => {
    if (st === "valid") return <Badge variant="green">Válido</Badge>;
    if (st === "expiring_soon") return <Badge variant="amber">Expirando</Badge>;
    if (st === "expired") return <Badge variant="red">Expirado</Badge>;
    if (st === "pending") return <Badge variant="blue">Pendente</Badge>;
    return <Badge variant="red">Sem DNS</Badge>;
  };

  const filteredSslItems = (sslData?.items || []).filter((item) => {
    const matchesStatus = statusFilter === "all" || item.status === statusFilter;
    const q = search.trim().toLowerCase();
    const matchesQuery =
      !q || item.domain.toLowerCase().includes(q) || item.server_name.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Certificados SSL & DNS
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Monitoramento de certificados Let's Encrypt, validação DNS e fila de emissão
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

      {/* Summary Strip */}
      {sslData && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">Total</div>
            <div className="text-2xl font-bold mt-1">{sslData.summary.total}</div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">Válidos</div>
            <div className="text-2xl font-bold mt-1 text-emerald-600 dark:text-emerald-400">
              {sslData.summary.valid}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">Pendentes</div>
            <div className="text-2xl font-bold mt-1 text-blue-600 dark:text-blue-400">
              {sslData.summary.pending}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">Expirando (&lt;15d)</div>
            <div className="text-2xl font-bold mt-1 text-amber-600 dark:text-amber-400">
              {sslData.summary.expiring_soon}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500">Sem DNS</div>
            <div className="text-2xl font-bold mt-1 text-rose-600 dark:text-rose-400">
              {sslData.summary.no_dns}
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800">
        <button
          onClick={() => setTab("ssl")}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
            tab === "ssl"
              ? "border-blue-600 text-blue-600 dark:text-blue-400"
              : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          }`}
        >
          Certificados SSL
        </button>
        <button
          onClick={() => setTab("dns")}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
            tab === "dns"
              ? "border-blue-600 text-blue-600 dark:text-blue-400"
              : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          }`}
        >
          Domínios sem DNS ({invalidDns.length})
        </button>
        {isAdmin && (
          <button
            onClick={() => setTab("maint")}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              tab === "maint"
                ? "border-blue-600 text-blue-600 dark:text-blue-400"
                : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            }`}
          >
            Manutenção & Fila
          </button>
        )}
      </div>

      {tab === "ssl" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Buscar domínio ou servidor..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-10 pr-4 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm"
            >
              <option value="all">Todos os status</option>
              <option value="valid">Válido</option>
              <option value="expiring_soon">Expirando (&lt;15d)</option>
              <option value="expired">Expirado</option>
              <option value="pending">Pendente</option>
              <option value="no_dns">Sem DNS</option>
            </select>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-5 py-3">Domínio</th>
                  <th className="px-5 py-3">Servidor</th>
                  <th className="px-5 py-3">DNS</th>
                  <th className="px-5 py-3">Status SSL</th>
                  <th className="px-5 py-3">Validade</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredSslItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                      Nenhum domínio encontrado.
                    </td>
                  </tr>
                ) : (
                  filteredSslItems.map((item) => (
                    <tr key={`${item.server_name}:${item.domain}`}>
                      <td className="px-5 py-3 font-mono text-xs">{item.domain}</td>
                      <td className="px-5 py-3 text-xs font-medium">{item.server_name}</td>
                      <td className="px-5 py-3">
                        {item.dns_valid ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-rose-500" />
                        )}
                      </td>
                      <td className="px-5 py-3">{statusBadge(item.status)}</td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        {item.days_left !== null
                          ? item.days_left < 0
                            ? `Expirado há ${Math.abs(item.days_left)} dia(s)`
                            : `${item.days_left} dia(s)`
                          : item.status === "valid"
                          ? "Emitido"
                          : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "dns" && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          {invalidDns.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
              Todos os domínios configurados possuem resolução DNS válida!
            </div>
          ) : (
            <div className="space-y-2">
              {invalidDns.map((item) => (
                <div
                  key={item.domain}
                  className="flex items-center justify-between gap-4 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20 px-4 py-3 text-xs"
                >
                  <div>
                    <div className="font-mono font-semibold text-rose-700 dark:text-rose-300">
                      {item.domain}
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      Servidores: {item.servers.join(", ")}
                    </div>
                  </div>
                  <Badge variant="red">Sem DNS</Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "maint" && isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center gap-2 font-semibold">
              <Wrench className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              Diagnosticar e Corrigir DNS Inválido (Opção 8)
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Verifica domínios sem DNS público no <code className="font-mono">servers.yml</code> e
              permite removê-los em lote com backup automático.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => void handleDryRun()}
                disabled={runningMaint}
                className="rounded-xl border border-blue-600 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 px-4 py-2 text-sm font-medium"
              >
                Simular Diagnóstico
              </button>
              {previewDiag && previewDiag.total_invalid > 0 && (
                <button
                  onClick={() => void handleApplyFix()}
                  disabled={runningMaint}
                  className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 text-sm font-medium"
                >
                  Remover {previewDiag.total_invalid} Domínio(s) Inválido(s)
                </button>
              )}
            </div>
            {previewDiag && (
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-4 text-xs space-y-2">
                <div>
                  Total inválidos encontrados: <strong>{previewDiag.total_invalid}</strong>
                </div>
                {Object.entries(previewDiag.invalid_by_server).map(([srv, doms]) => (
                  <div key={srv}>
                    <strong>{srv}:</strong> {doms.join(", ")}
                  </div>
                ))}
                {previewDiag.removed_routers.length > 0 && (
                  <div className="text-rose-600 dark:text-rose-400">
                    Routers que ficarão vazios e serão removidos:{" "}
                    {previewDiag.removed_routers.join(", ")}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center gap-2 font-semibold">
              <Zap className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              Aplicar Fila de Certificados (Opção 10)
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Regenera <code className="font-mono">tls.domains</code> (1 certificado por domínio)
              para todos os servidores mantendo todos os domínios existentes.
            </p>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={restartOnQueue}
                onChange={(e) => setRestartOnQueue(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Reiniciar serviço Traefik Central após aplicar
            </label>
            <button
              onClick={() => void handleApplyQueue()}
              disabled={runningMaint}
              className="rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-sm font-semibold"
            >
              Regenerar tls.domains Agora
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
