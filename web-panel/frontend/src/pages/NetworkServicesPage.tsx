import React, { useCallback, useEffect, useState } from "react";
import { Network, Save, Trash2, Video, Monitor } from "lucide-react";
import { Badge } from "../components/Badge";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";

export function NetworkServicesPage() {
  const { notify } = useToast();
  const [loading, setLoading] = useState(true);

  // go2rtc
  const [goEnabled, setGoEnabled] = useState(false);
  const [goIp, setGoIp] = useState("");
  const [goPublicPort, setGoPublicPort] = useState("8555");
  const [goTargetPort, setGoTargetPort] = useState("8555");
  const [savingGo, setSavingGo] = useState(false);

  // RustDesk
  const [rdEnabled, setRdEnabled] = useState(false);
  const [rdIp, setRdIp] = useState("");
  const [rdWebPorts, setRdWebPorts] = useState(false);
  const [savingRd, setSavingRd] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.networkServices();
      setGoEnabled(res.go2rtc.enabled);
      setGoIp(res.go2rtc.ip);
      setGoPublicPort(String(res.go2rtc.public_port || 8555));
      setGoTargetPort(String(res.go2rtc.target_port || 8555));

      setRdEnabled(res.rustdesk.enabled);
      setRdIp(res.rustdesk.ip);
      setRdWebPorts(res.rustdesk.web_ports);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao carregar serviços TCP/UDP.", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveGo2Rtc = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGo(true);
    try {
      const res = await api.saveGo2Rtc({
        ip: goIp.trim(),
        public_port: Number(goPublicPort) || 8555,
        target_port: Number(goTargetPort) || 8555,
      });
      notify(res.message || "go2rtc salvo com sucesso!");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao salvar go2rtc.", "error");
    } finally {
      setSavingGo(false);
    }
  };

  const handleRemoveGo2Rtc = async () => {
    if (!window.confirm("Remover a configuração TCP/UDP do go2rtc?")) return;
    setSavingGo(true);
    try {
      await api.removeGo2Rtc();
      notify("Configuração do go2rtc removida.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao remover go2rtc.", "error");
    } finally {
      setSavingGo(false);
    }
  };

  const handleSaveRustDesk = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRd(true);
    try {
      const res = await api.saveRustDesk({
        ip: rdIp.trim(),
        web_ports: rdWebPorts,
      });
      notify(res.message || "RustDesk salvo com sucesso!");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao salvar RustDesk.", "error");
    } finally {
      setSavingRd(false);
    }
  };

  const handleRemoveRustDesk = async () => {
    if (!window.confirm("Remover a configuração TCP/UDP do RustDesk?")) return;
    setSavingRd(true);
    try {
      await api.removeRustDesk();
      notify("Configuração do RustDesk removida.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao remover RustDesk.", "error");
    } finally {
      setSavingRd(false);
    }
  };

  if (loading) return <div className="text-sm text-slate-500">Carregando serviços TCP/UDP...</div>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <Network className="h-6 w-6 text-blue-600 dark:text-blue-400" />
          Serviços TCP/UDP Dedicados
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Publica portas brutas em <code className="font-mono">mode: host</code> no Traefik Central
          com rollback automático em caso de falha.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* go2rtc */}
        <form
          onSubmit={handleSaveGo2Rtc}
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="h-10 w-10 rounded-xl bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <Video className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-semibold">go2rtc / WebRTC</h2>
                <p className="text-xs text-slate-500">Gera go2rtc.yml + portas TCP/UDP</p>
              </div>
            </div>
            <Badge variant={goEnabled ? "green" : "slate"}>
              {goEnabled ? "Ativo" : "Não configurado"}
            </Badge>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">IP do servidor go2rtc</label>
            <input
              type="text"
              required
              placeholder="192.168.25.200"
              value={goIp}
              onChange={(e) => setGoIp(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">Porta pública (Central)</label>
              <input
                type="number"
                required
                min={1}
                max={65535}
                value={goPublicPort}
                onChange={(e) => setGoPublicPort(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Porta no destino</label>
              <input
                type="number"
                required
                min={1}
                max={65535}
                value={goTargetPort}
                onChange={(e) => setGoTargetPort(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2">
            {goEnabled ? (
              <button
                type="button"
                onClick={() => void handleRemoveGo2Rtc()}
                disabled={savingGo}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-900/70 text-rose-600 dark:text-rose-400 px-3.5 py-2 text-sm font-medium hover:bg-rose-50 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-4 w-4" />
                Remover
              </button>
            ) : (
              <span />
            )}
            <button
              type="submit"
              disabled={savingGo}
              className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-semibold"
            >
              <Save className="h-4 w-4" />
              {savingGo ? "Aplicando..." : goEnabled ? "Atualizar go2rtc" : "Habilitar go2rtc"}
            </button>
          </div>
        </form>

        {/* RustDesk */}
        <form
          onSubmit={handleSaveRustDesk}
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="h-10 w-10 rounded-xl bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <Monitor className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-semibold">RustDesk (hbbs + hbbr)</h2>
                <p className="text-xs text-slate-500">Gera rustdesk.yml + 21115-21117/TCP e 21116/UDP</p>
              </div>
            </div>
            <Badge variant={rdEnabled ? "green" : "slate"}>
              {rdEnabled ? "Ativo" : "Não configurado"}
            </Badge>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">IP do servidor RustDesk</label>
            <input
              type="text"
              required
              placeholder="192.168.25.230"
              value={rdIp}
              onChange={(e) => setRdIp(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={rdWebPorts}
              onChange={(e) => setRdWebPorts(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            Incluir portas Web Client (21118/TCP e 21119/TCP)
          </label>

          <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200/70 dark:border-blue-900/60 p-3 text-xs text-blue-900 dark:text-blue-200 space-y-1">
            <div>
              <strong>MikroTik:</strong> encaminhe <code className="font-mono">21115-21117/TCP</code> e{" "}
              <code className="font-mono">21116/UDP</code> para o IP deste Traefik Central.
            </div>
            <div>
              <strong>Dica P2P:</strong> se clientes ficarem online mas travarem ao abrir a tela, use{" "}
              <code className="font-mono">ALWAYS_USE_RELAY=Y</code> no <code className="font-mono">hbbs</code>.
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2">
            {rdEnabled ? (
              <button
                type="button"
                onClick={() => void handleRemoveRustDesk()}
                disabled={savingRd}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-900/70 text-rose-600 dark:text-rose-400 px-3.5 py-2 text-sm font-medium hover:bg-rose-50 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-4 w-4" />
                Remover
              </button>
            ) : (
              <span />
            )}
            <button
              type="submit"
              disabled={savingRd}
              className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-semibold"
            >
              <Save className="h-4 w-4" />
              {savingRd ? "Aplicando..." : rdEnabled ? "Atualizar RustDesk" : "Habilitar RustDesk"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
