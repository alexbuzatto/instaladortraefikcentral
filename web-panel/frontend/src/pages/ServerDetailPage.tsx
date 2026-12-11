import React, { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Globe, Plus, Search, ShieldCheck, Trash2, AlertTriangle } from "lucide-react";
import { Badge } from "../components/Badge";
import { Modal } from "../components/Modal";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";
import type { DestinationServer, DnsCheckResult } from "../types";

export function ServerDetailPage() {
  const { serverName } = useParams<{ serverName: string }>();
  const { notify } = useToast();

  const [server, setServer] = useState<DestinationServer | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  // Add domains modal
  const [addOpen, setAddOpen] = useState(false);
  const [selectedBase, setSelectedBase] = useState("");
  const [customBase, setCustomBase] = useState("");
  const [subdomains, setSubdomains] = useState("");
  const [includeApex, setIncludeApex] = useState(false);
  const [dnsPreview, setDnsPreview] = useState<DnsCheckResult[] | null>(null);
  const [checkingDns, setCheckingDns] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!serverName) return;
    setLoading(true);
    try {
      const res = await api.getServer(serverName);
      setServer(res.server);
      if (res.server.base_domains.length > 0) {
        setSelectedBase(res.server.base_domains[0]);
      } else {
        setSelectedBase("__custom__");
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao carregar servidor.", "error");
    } finally {
      setLoading(false);
    }
  }, [serverName, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const getCurrentBase = (): string => {
    return selectedBase === "__custom__"
      ? customBase.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "")
      : selectedBase.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  };

  const buildCandidateDomains = (): string[] => {
    const base = getCurrentBase();
    const subs = subdomains
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, ""))
      .filter(Boolean);
    const result = subs.map((s) => (s.includes(".") ? s : base ? `${s}.${base}` : s));
    if (base && (subs.length === 0 || includeApex)) {
      result.unshift(base);
    }
    return Array.from(new Set(result)).filter((d) => d.includes("."));
  };

  const handleCheckDns = async () => {
    const candidates = buildCandidateDomains();
    if (candidates.length === 0) return;
    setCheckingDns(true);
    try {
      const res = await api.checkDns(candidates);
      setDnsPreview(res.results);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao verificar DNS.", "error");
    } finally {
      setCheckingDns(false);
    }
  };

  const handleAddDomains = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) return;
    const candidates = buildCandidateDomains();
    if (candidates.length === 0) {
      notify("Informe o domínio principal ou pelo menos um subdomínio.", "error");
      return;
    }
    setSaving(true);
    try {
      const res = await api.addDomains(server.name, candidates);
      setServer(res.server);
      if (res.added.length === 0) {
        notify("Todos os domínios informados já existem neste servidor.", "warning");
      } else if (res.dns_warnings.length > 0) {
        notify(
          `${res.added.length} domínio(s) adicionado(s). Aviso: ${res.dns_warnings.join(", ")} ainda sem DNS público.`,
          "warning"
        );
      } else {
        notify(`${res.added.length} domínio(s) adicionado(s) com sucesso!`);
      }
      setAddOpen(false);
      setSubdomains("");
      setIncludeApex(false);
      setDnsPreview(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao adicionar domínios.", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveDomain = async (domain: string) => {
    if (!server) return;
    if (!window.confirm(`Remover o domínio '${domain}' de '${server.name}'?`)) return;
    try {
      const res = await api.removeDomain(server.name, domain);
      setServer(res.server);
      notify(`Domínio '${domain}' removido.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao remover domínio.", "error");
    }
  };

  if (loading) return <div className="text-sm text-slate-500">Carregando...</div>;
  if (!server) return <div className="text-sm text-rose-500">Servidor não encontrado.</div>;

  const filteredDomains = server.domains.filter((d) =>
    d.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            to="/servers"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Voltar para Servidores
          </Link>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">{server.name}</h1>
            <Badge variant="blue">{server.domains.length} domínio(s)</Badge>
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 font-mono">
            Destino: https://{server.ip}:{server.port} • TLS: letsencrypt
          </p>
        </div>

        {server.permissions.can_add_domains && (
          <button
            onClick={() => {
              setDnsPreview(null);
              setIncludeApex(false);
              setAddOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 text-sm font-semibold shadow-sm shadow-blue-600/25"
          >
            <Plus className="h-4 w-4" />
            Adicionar Domínios
          </button>
        )}
      </div>

      <div className="relative">
        <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          placeholder="Filtrar domínios deste servidor..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-10 pr-4 py-2.5 text-sm focus:border-blue-500 focus:outline-none"
        />
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {filteredDomains.map((dom) => (
            <div
              key={dom}
              className="flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/40"
            >
              <div className="flex items-center gap-3 min-w-0">
                <Globe className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="font-mono text-sm truncate">{dom}</span>
                {server.tls_domains.includes(dom) && (
                  <Badge variant="green">
                    <ShieldCheck className="h-3 w-3" /> tls.domains
                  </Badge>
                )}
              </div>
              {server.permissions.can_remove_domains && (
                <button
                  onClick={() => void handleRemoveDomain(dom)}
                  disabled={server.domains.length <= 1}
                  title={
                    server.domains.length <= 1
                      ? "Não é possível remover o último domínio"
                      : "Remover domínio"
                  }
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remover
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      <Modal
        open={addOpen}
        title={`Adicionar domínios em ${server.name}`}
        subtitle="Mesma lógica do instalador: mantém todos os domínios existentes e atualiza tls.domains."
        onClose={() => setAddOpen(false)}
      >
        <form onSubmit={handleAddDomains} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Domínio base</label>
            <select
              value={selectedBase}
              onChange={(e) => {
                setSelectedBase(e.target.value);
                setDnsPreview(null);
              }}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            >
              {server.base_domains.map((b) => (
                <option key={b} value={b}>
                  .{b}
                </option>
              ))}
              <option value="__custom__">Outro domínio base (digitar manualmente)</option>
            </select>
          </div>

          {selectedBase === "__custom__" && (
            <div>
              <label className="block text-sm font-medium mb-1">Novo domínio base</label>
              <input
                type="text"
                required
                placeholder="outrodominio.com.br"
                value={customBase}
                onChange={(e) => {
                  setCustomBase(e.target.value);
                  setDnsPreview(null);
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="block text-sm font-medium mb-1">
              Subdomínios (opcional — separados por espaço ou vírgula)
            </label>
            <textarea
              rows={3}
              placeholder="painel api n8n typebot"
              value={subdomains}
              onChange={(e) => {
                setSubdomains(e.target.value);
                setDnsPreview(null);
              }}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Deixe em branco para cadastrar apenas o domínio principal (ex: outrodominio.com.br).
            </p>
            {subdomains.trim() !== "" && getCurrentBase() && (
              <label className="mt-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeApex}
                  onChange={(e) => {
                    setIncludeApex(e.target.checked);
                    setDnsPreview(null);
                  }}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                Incluir também o domínio principal ({getCurrentBase()})
              </label>
            )}
            {buildCandidateDomains().length > 0 && (
              <div className="mt-2 text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1">
                <span>Será adicionado:</span>
                {buildCandidateDomains().map((d) => (
                  <code
                    key={d}
                    className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-slate-700 dark:text-slate-200"
                  >
                    {d}
                  </code>
                ))}
              </div>
            )}
          </div>

          <div>
            <button
              type="button"
              onClick={() => void handleCheckDns()}
              disabled={buildCandidateDomains().length === 0 || checkingDns}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:border-blue-500 disabled:opacity-50"
            >
              {checkingDns ? "Verificando DNS..." : "Pré-verificar DNS antes de salvar"}
            </button>

            {dnsPreview && (
              <div className="mt-2 rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-1.5 text-xs">
                {dnsPreview.map((r) => (
                  <div key={r.domain} className="flex items-center justify-between gap-2">
                    <span className="font-mono">{r.domain}</span>
                    {r.valid ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" /> {r.ips.join(", ")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                        <AlertTriangle className="h-3.5 w-3.5" /> Sem DNS (será salvo mesmo assim)
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-medium"
            >
              {saving ? "Salvando..." : "Adicionar Domínios"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
