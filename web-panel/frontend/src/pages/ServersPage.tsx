import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Globe, Plus, Search, Server, Trash2, Wifi } from "lucide-react";
import { Badge } from "../components/Badge";
import { Modal } from "../components/Modal";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";
import type { DestinationServer } from "../types";

export function ServersPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const isAdmin = user?.role === "super_admin";

  const [servers, setServers] = useState<DestinationServer[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  // Create server modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [ip, setIp] = useState("");
  const [port, setPort] = useState("443");
  const [baseDomain, setBaseDomain] = useState("");
  const [subdomains, setSubdomains] = useState("");
  const [includeApex, setIncludeApex] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connStatus, setConnStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.listServers();
      setServers(res.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao carregar servidores.", "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = servers.filter(
    (s) =>
      s.name.toLowerCase().includes(search.toLowerCase()) ||
      s.ip.includes(search) ||
      s.domains.some((d) => d.toLowerCase().includes(search.toLowerCase()))
  );

  const handleTestConn = async () => {
    if (!ip.trim()) return;
    setTestingConn(true);
    setConnStatus(null);
    try {
      const res = await api.testConnection(ip.trim(), Number(port) || 443);
      setConnStatus(
        res.reachable
          ? `Conectividade OK em ${res.ip}:${res.port}`
          : `Sem resposta em ${res.ip}:${res.port} (${res.error || "timeout"})`
      );
    } catch (err) {
      setConnStatus(err instanceof Error ? err.message : "Falha no teste.");
    } finally {
      setTestingConn(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBase = baseDomain.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
    const subs = subdomains
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, ""))
      .filter(Boolean);

    const rawDomains = subs.map((s) => (s.includes(".") ? s : cleanBase ? `${s}.${cleanBase}` : s));
    if (cleanBase && (subs.length === 0 || includeApex)) {
      rawDomains.unshift(cleanBase);
    }
    const domains = Array.from(new Set(rawDomains)).filter((d) => d.includes("."));
    if (domains.length === 0) {
      notify("Informe o domínio principal ou pelo menos um subdomínio.", "error");
      return;
    }

    setSaving(true);
    try {
      const res = await api.createServer({
        name: name.trim(),
        ip: ip.trim(),
        port: Number(port) || 443,
        domains,
      });
      if (res.dns_warnings.length > 0) {
        notify(
          `Servidor criado! Aviso: ${res.dns_warnings.join(", ")} ainda sem DNS público.`,
          "warning"
        );
      } else {
        notify(`Servidor '${res.server.name}' cadastrado com sucesso!`);
      }
      setCreateOpen(false);
      setName("");
      setIp("");
      setPort("443");
      setBaseDomain("");
      setSubdomains("");
      setIncludeApex(false);
      setConnStatus(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao criar servidor.", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (serverName: string) => {
    if (!window.confirm(`Remover completamente o servidor '${serverName}' e todas as suas rotas?`)) {
      return;
    }
    try {
      await api.deleteServer(serverName);
      notify(`Servidor '${serverName}' removido.`);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao remover servidor.", "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Servidores & Domínios
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {isAdmin
              ? "Gerencie servidores destino e seus domínios HTTPS no Traefik Central"
              : "Selecione um servidor liberado para gerenciar seus domínios"}
          </p>
        </div>
        {isAdmin && (
          <button
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 text-sm font-semibold shadow-sm shadow-blue-600/25"
          >
            <Plus className="h-4 w-4" />
            Novo Servidor
          </button>
        )}
      </div>

      <div className="relative">
        <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          placeholder="Buscar por nome do servidor, IP ou domínio..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-10 pr-4 py-2.5 text-sm focus:border-blue-500 focus:outline-none"
        />
      </div>

      {loading ? (
        <div className="text-sm text-slate-500">Carregando servidores...</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center text-sm text-slate-500">
          Nenhum servidor encontrado.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((srv) => (
            <div
              key={srv.name}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4 hover:border-blue-400/70 transition-colors"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="h-9 w-9 rounded-xl bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                      <Server className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold text-base truncate">{srv.name}</h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                        https://{srv.ip}:{srv.port}
                      </p>
                    </div>
                  </div>
                  {isAdmin && (
                    <button
                      onClick={() => void handleDelete(srv.name)}
                      title="Remover servidor"
                      className="rounded-lg p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="blue">
                    <Globe className="h-3 w-3" />
                    {srv.domains.length} domínio(s)
                  </Badge>
                  {srv.permissions.can_add_domains && <Badge variant="green">+ Adicionar</Badge>}
                  {srv.permissions.can_remove_domains && <Badge variant="amber">- Remover</Badge>}
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                  {srv.domains.slice(0, 3).map((d) => (
                    <div key={d} className="truncate font-mono">
                      • {d}
                    </div>
                  ))}
                  {srv.domains.length > 3 && (
                    <div className="text-blue-600 dark:text-blue-400 font-medium">
                      +{srv.domains.length - 3} domínio(s)...
                    </div>
                  )}
                </div>
              </div>

              <Link
                to={`/servers/${encodeURIComponent(srv.name)}`}
                className="w-full inline-flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white dark:hover:bg-blue-600 py-2 text-sm font-medium transition-colors"
              >
                Gerenciar Domínios
              </Link>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={createOpen}
        title="Cadastrar Novo Servidor Destino"
        subtitle="O Traefik Central termina o TLS e encaminha via HTTPS para este destino."
        onClose={() => setCreateOpen(false)}
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">Nome identificador</label>
              <input
                type="text"
                required
                placeholder="ex: srv-riquest"
                pattern="^[a-zA-Z0-9_-]+$"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="block text-sm font-medium mb-1">IP Destino</label>
                <input
                  type="text"
                  required
                  placeholder="192.168.25.103"
                  value={ip}
                  onChange={(e) => setIp(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Porta</label>
                <input
                  type="number"
                  required
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void handleTestConn()}
              disabled={!ip.trim() || testingConn}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:border-blue-500 disabled:opacity-50"
            >
              <Wifi className="h-3.5 w-3.5" />
              {testingConn ? "Testando..." : "Testar conexão TCP"}
            </button>
            {connStatus && (
              <span className="text-xs text-slate-600 dark:text-slate-300">{connStatus}</span>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Domínio base</label>
            <input
              type="text"
              required
              placeholder="ex: empresa.com.br"
              value={baseDomain}
              onChange={(e) => setBaseDomain(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">
              Subdomínios (opcional — separados por espaço ou vírgula)
            </label>
            <textarea
              rows={3}
              placeholder="painel api n8n"
              value={subdomains}
              onChange={(e) => setSubdomains(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Deixe em branco para cadastrar apenas o domínio principal (ex: empresa.com.br).
            </p>
            {subdomains.trim() !== "" && baseDomain.trim() !== "" && (
              <label className="mt-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeApex}
                  onChange={(e) => setIncludeApex(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                Incluir também o domínio principal (
                {baseDomain.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "")})
              </label>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-medium"
            >
              {saving ? "Salvando..." : "Cadastrar Servidor"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
