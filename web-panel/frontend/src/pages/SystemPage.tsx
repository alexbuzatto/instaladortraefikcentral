import { useCallback, useEffect, useState } from "react";
import { Activity, ArchiveRestore, RefreshCw, RotateCcw, Terminal, Trash2 } from "lucide-react";
import { Badge } from "../components/Badge";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";
import type { AuditItem, BackupItem, HostDiagnostics } from "../types";

export function SystemPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const isAdmin = user?.role === "super_admin";

  const [tab, setTab] = useState<"diag" | "logs" | "backups" | "audit">(isAdmin ? "diag" : "audit");
  const [diag, setDiag] = useState<HostDiagnostics | null>(null);
  const [logs, setLogs] = useState("");
  const [logFilter, setLogFilter] = useState("");
  const [logTail, setLogTail] = useState(120);
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [audit, setAudit] = useState<AuditItem[]>([]);
  const [loading, setLoading] = useState(false);

  const loadTab = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === "diag" && isAdmin) {
        setDiag(await api.diagnostics());
      } else if (tab === "logs" && isAdmin) {
        const res = await api.logs(logTail);
        setLogs(res.logs || res.error || "");
      } else if (tab === "backups" && isAdmin) {
        const res = await api.backups();
        setBackups(res.items);
      } else if (tab === "audit") {
        const res = await api.audit({ limit: 100 });
        setAudit(res.items);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao carregar dados.", "error");
    } finally {
      setLoading(false);
    }
  }, [tab, isAdmin, logTail, notify]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  const handleRestartTraefik = async () => {
    if (!window.confirm("Reiniciar o serviço Traefik Central (rolling update)?")) return;
    try {
      const res = await api.restartTraefik();
      notify(res.message || "Traefik reiniciado.", res.success ? "success" : "error");
      await loadTab();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao reiniciar Traefik.", "error");
    }
  };

  const handleRestore = async (filename: string) => {
    if (!window.confirm(`Restaurar o backup '${filename}'? Um snapshot atual será salvo antes.`)) {
      return;
    }
    try {
      const res = await api.restoreBackup(filename);
      notify(`Backup restaurado para '${res.target}'.`);
      await loadTab();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao restaurar backup.", "error");
    }
  };

  const handleCleanup = async () => {
    try {
      const res = await api.cleanupBackups(5);
      notify(`${res.removed_count} backup(s) antigo(s) removido(s) (mantidos últimos 5 por tipo).`);
      await loadTab();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro na limpeza.", "error");
    }
  };

  const filteredLogs = logFilter
    ? logs
        .split("\n")
        .filter((l) => l.toLowerCase().includes(logFilter.toLowerCase()))
        .join("\n")
    : logs;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Activity className="h-6 w-6 text-blue-600 dark:text-blue-400" />
            {isAdmin ? "Sistema, Logs, Backups & Auditoria" : "Minhas Atividades"}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {isAdmin
              ? "Diagnóstico do servidor Traefik Central, logs em tempo real e restauração de backups"
              : "Histórico das alterações realizadas pela sua conta"}
          </p>
        </div>
        <button
          onClick={() => void loadTab()}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm font-medium hover:border-blue-400"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Atualizar
        </button>
      </div>

      {isAdmin && (
        <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800">
          {[
            { id: "diag", label: "Diagnóstico & Portas" },
            { id: "logs", label: "Logs do Traefik" },
            { id: "backups", label: "Backups" },
            { id: "audit", label: "Auditoria" },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as typeof tab)}
              className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                tab === t.id
                  ? "border-blue-600 text-blue-600 dark:text-blue-400"
                  : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {tab === "diag" && diag && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-1.5 text-sm">
              <div className="text-xs text-slate-500">Sistema Operacional</div>
              <div className="font-semibold">{diag.os}</div>
              <div className="text-xs text-slate-500">CPUs: {diag.cpu_count}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-1.5 text-sm">
              <div className="text-xs text-slate-500">Memória & Disco</div>
              <div className="font-semibold">
                RAM Livre: {diag.memory.available_mb}/{diag.memory.total_mb} MB
              </div>
              <div className="text-xs text-slate-500">
                Disco: {diag.disk.used_gb}/{diag.disk.total_gb} GB ({diag.disk.used_percent}%)
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-1.5 text-sm">
              <div className="text-xs text-slate-500">Docker & Swarm</div>
              <div className="font-semibold">{diag.docker_version || "Docker indisponível"}</div>
              <div className="flex items-center gap-2 pt-1">
                <Badge variant={diag.swarm_state === "active" ? "green" : "amber"}>
                  Swarm: {diag.swarm_state}
                </Badge>
                <Badge variant={diag.traefik.replicas === "1/1" ? "green" : "slate"}>
                  Traefik: {diag.traefik.replicas}
                </Badge>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <h2 className="font-semibold text-sm mb-3">Portas do Host</h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
              {diag.ports.map((p) => (
                <div
                  key={`${p.port}/${p.protocol}`}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center justify-between text-xs"
                >
                  <span className="font-mono font-semibold">
                    {p.port}/{p.protocol}
                  </span>
                  <Badge
                    variant={p.listening === true ? "green" : p.listening === false ? "slate" : "amber"}
                  >
                    {p.listening === true ? "Aberta" : p.listening === false ? "Livre" : "N/D"}
                  </Badge>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === "logs" && isAdmin && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-1 min-w-[220px]">
              <Terminal className="h-4 w-4 text-blue-600" />
              <input
                type="text"
                placeholder="Filtrar linhas de log..."
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
                className="flex-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
              <select
                value={logTail}
                onChange={(e) => setLogTail(Number(e.target.value))}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
              >
                <option value={50}>50 linhas</option>
                <option value={120}>120 linhas</option>
                <option value={300}>300 linhas</option>
              </select>
            </div>
            <button
              onClick={() => void handleRestartTraefik()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-sm font-medium"
            >
              <RotateCcw className="h-4 w-4" />
              Reiniciar Traefik
            </button>
          </div>
          <pre className="rounded-2xl border border-slate-800 bg-slate-950 text-slate-100 p-4 text-xs font-mono overflow-x-auto max-h-[540px] scrollbar-thin whitespace-pre-wrap">
            {filteredLogs || "Sem logs disponíveis."}
          </pre>
        </div>
      )}

      {tab === "backups" && isAdmin && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              onClick={() => void handleCleanup()}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2 text-sm font-medium hover:border-blue-400"
            >
              <Trash2 className="h-4 w-4 text-amber-500" />
              Limpar antigos (manter 5 por tipo)
            </button>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-5 py-3">Arquivo</th>
                  <th className="px-5 py-3">Destino</th>
                  <th className="px-5 py-3">Tamanho</th>
                  <th className="px-5 py-3">Data</th>
                  <th className="px-5 py-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {backups.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                      Nenhum backup encontrado.
                    </td>
                  </tr>
                ) : (
                  backups.map((b) => (
                    <tr key={b.filename}>
                      <td className="px-5 py-3 font-mono text-xs">{b.filename}</td>
                      <td className="px-5 py-3 text-xs">{b.target}</td>
                      <td className="px-5 py-3 text-xs">
                        {b.size_bytes >= 1024
                          ? `${(b.size_bytes / 1024).toFixed(1)} KB`
                          : `${b.size_bytes} B`}
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        {new Date(b.modified_at).toLocaleString("pt-BR")}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {b.restorable === false ? (
                          <span className="text-xs text-slate-400">Backup SSL</span>
                        ) : (
                          <button
                            onClick={() => void handleRestore(b.filename)}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400 px-2.5 py-1 text-xs font-medium hover:bg-blue-50 dark:hover:bg-blue-950/40"
                          >
                            <ArchiveRestore className="h-3.5 w-3.5" />
                            Restaurar
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "audit" && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Data/Hora</th>
                <th className="px-5 py-3">Usuário</th>
                <th className="px-5 py-3">Ação</th>
                <th className="px-5 py-3">Alvo</th>
                <th className="px-5 py-3">Backup</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {audit.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                    Nenhum registro encontrado.
                  </td>
                </tr>
              ) : (
                audit.map((a) => (
                  <tr key={a.id}>
                    <td className="px-5 py-3 text-xs text-slate-500">
                      {new Date(a.created_at).toLocaleString("pt-BR")}
                    </td>
                    <td className="px-5 py-3 text-xs font-semibold">{a.username}</td>
                    <td className="px-5 py-3 font-mono text-xs text-blue-600 dark:text-blue-400">
                      {a.action}
                    </td>
                    <td className="px-5 py-3 text-xs">{a.target || "—"}</td>
                    <td className="px-5 py-3 font-mono text-xs text-slate-400">
                      {a.backup_file || "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
