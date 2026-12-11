import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  Info,
  KeyRound,
  Laptop,
  Monitor,
  Network,
  RefreshCw,
  Router,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  Video,
  XCircle,
} from "lucide-react";
import { Badge } from "../components/Badge";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";
import {
  buildRustDeskGpoScript,
  downloadTextFile,
  type GpoApproveMode,
  type GpoVerificationMethod,
} from "../lib/rustdeskGpo";
import { buildRustDeskSwarmStack } from "../lib/rustdeskStack";
import type {
  NetworkTestResult,
  PortProbeResult,
  RustDeskDownloadItem,
  RustDeskReleasesResponse,
} from "../types";

type GuideService = "rustdesk" | "go2rtc";
type FirewallTab = "generic" | "mikrotik" | "linux";

export function NetworkServicesPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "super_admin";
  const { notify } = useToast();
  const [loading, setLoading] = useState(true);

  // go2rtc
  const [goEnabled, setGoEnabled] = useState(false);
  const [goIp, setGoIp] = useState("");
  const [goPublicPort, setGoPublicPort] = useState("8555");
  const [goTargetPort, setGoTargetPort] = useState("8555");
  const [goDomain, setGoDomain] = useState("");
  const [savingGo, setSavingGo] = useState(false);
  const [testingGo, setTestingGo] = useState(false);
  const [goTestResult, setGoTestResult] = useState<NetworkTestResult | null>(null);

  // RustDesk
  const [rdEnabled, setRdEnabled] = useState(false);
  const [rdIp, setRdIp] = useState("");
  const [rdWebPorts, setRdWebPorts] = useState(false);
  const [savingRd, setSavingRd] = useState(false);
  const [testingRd, setTestingRd] = useState(false);
  const [rdTestResult, setRdTestResult] = useState<NetworkTestResult | null>(null);

  // Saved RustDesk Client Config
  const [clientDomain, setClientDomain] = useState("");
  const [clientRelay, setClientRelay] = useState("");
  const [clientApi, setClientApi] = useState("");
  const [clientKey, setClientKey] = useState("");
  const [configString, setConfigString] = useState("");
  const [cliCommand, setCliCommand] = useState("");
  const [clientSaved, setClientSaved] = useState(false);
  const [clientAutoDetected, setClientAutoDetected] = useState(false);
  const [savingClient, setSavingClient] = useState(false);

  // RustDesk Docker Swarm Stack Generator
  const [stackNetwork, setStackNetwork] = useState("rede_cidade");
  const [stackIncludeApi, setStackIncludeApi] = useState(true);
  const [stackUsePtBr, setStackUsePtBr] = useState(true);
  const [stackAdminTitle, setStackAdminTitle] = useState("RustDesk Admin");
  const [stackAlwaysRelay, setStackAlwaysRelay] = useState(true);
  const [stackShowPreview, setStackShowPreview] = useState(false);

  // GPO Script Generator (100% browser-side; password never sent to backend)
  const [gpoInstallerPath, setGpoInstallerPath] = useState(
    "\\\\SEU-SERVIDOR\\DeployRustDesk$\\rustdesk.msi"
  );
  const [gpoPassword, setGpoPassword] = useState("");
  const [gpoShowPassword, setGpoShowPassword] = useState(false);
  const [gpoVerification, setGpoVerification] = useState<GpoVerificationMethod>(
    "use-permanent-password"
  );
  const [gpoApprove, setGpoApprove] = useState<GpoApproveMode>("password");
  const [gpoShowPreview, setGpoShowPreview] = useState(false);

  // Official RustDesk Releases
  const [releases, setReleases] = useState<RustDeskReleasesResponse | null>(null);
  const [loadingReleases, setLoadingReleases] = useState(false);

  // Interactive guide state
  const [guideService, setGuideService] = useState<GuideService>("rustdesk");
  const [fwTab, setFwTab] = useState<FirewallTab>("generic");
  const [copiedId, setCopiedId] = useState<string | null>(null);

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

      setClientDomain(res.rustdesk_client.public_domain || "");
      setClientRelay(res.rustdesk_client.relay_domain || "");
      setClientApi(res.rustdesk_client.api_url || "");
      setClientKey(res.rustdesk_client.public_key || "");
      setConfigString(res.rustdesk_client.config_string || "");
      setCliCommand(res.rustdesk_client.cli_command || "");
      setClientSaved(Boolean(res.rustdesk_client.saved));
      setClientAutoDetected(Boolean(res.rustdesk_client.auto_detected));
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao carregar serviços TCP/UDP.", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadReleases = useCallback(
    async (refresh = false) => {
      setLoadingReleases(true);
      try {
        const res = await api.rustdeskReleases(refresh);
        setReleases(res);
      } catch (err) {
        if (refresh) {
          notify(
            err instanceof Error ? err.message : "Não foi possível atualizar os links do RustDesk.",
            "error"
          );
        }
      } finally {
        setLoadingReleases(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    void load();
    void loadReleases(false);
  }, [load, loadReleases]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      notify("Copiado para a área de transferência!");
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      notify("Não foi possível copiar automaticamente.", "warning");
    }
  };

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
      setGoTestResult(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao remover go2rtc.", "error");
    } finally {
      setSavingGo(false);
    }
  };

  const handleTestGo2Rtc = async () => {
    if (!goIp.trim()) {
      notify("Informe o IP do servidor go2rtc para testar.", "error");
      return;
    }
    setTestingGo(true);
    try {
      const res = await api.testGo2Rtc({
        ip: goIp.trim(),
        public_port: Number(goPublicPort) || 8555,
        target_port: Number(goTargetPort) || 8555,
        public_domain: goDomain.trim() || undefined,
      });
      setGoTestResult(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao testar go2rtc.", "error");
    } finally {
      setTestingGo(false);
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
      setRdTestResult(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao remover RustDesk.", "error");
    } finally {
      setSavingRd(false);
    }
  };

  const handleTestRustDesk = async () => {
    if (!rdIp.trim()) {
      notify("Informe o IP do servidor RustDesk para testar.", "error");
      return;
    }
    setTestingRd(true);
    try {
      const res = await api.testRustDesk({
        ip: rdIp.trim(),
        public_domain: clientDomain.trim() || undefined,
        web_ports: rdWebPorts,
      });
      setRdTestResult(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao testar RustDesk.", "error");
    } finally {
      setTestingRd(false);
    }
  };

  const handleSaveClientConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingClient(true);
    try {
      const res = await api.saveRustDeskClientConfig({
        public_domain: clientDomain.trim(),
        relay_domain: clientRelay.trim(),
        public_key: clientKey.trim(),
        api_url: clientApi.trim(),
      });
      setClientDomain(res.public_domain);
      setClientRelay(res.relay_domain);
      setClientApi(res.api_url || "");
      setClientKey(res.public_key);
      setConfigString(res.config_string);
      setCliCommand(res.cli_command);
      setClientSaved(true);
      setClientAutoDetected(false);
      notify("Configuração do cliente RustDesk salva!");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao salvar dados do cliente.", "error");
    } finally {
      setSavingClient(false);
    }
  };

  if (loading) return <div className="text-sm text-slate-500">Carregando serviços TCP/UDP...</div>;

  const rdTargetIp = rdIp.trim() || "<IP-SERVIDOR-RUSTDESK>";
  const goTargetIp = goIp.trim() || "<IP-SERVIDOR-GO2RTC>";
  const goPub = Number(goPublicPort) || 8555;
  const goDst = Number(goTargetPort) || 8555;
  const effectiveIdDomain = clientDomain.trim() || "rustdesk.seudominio.com.br";
  const effectiveRelayDomain = clientRelay.trim() || effectiveIdDomain;

  const rustdeskPorts = [
    {
      port: "21115",
      proto: "TCP",
      service: "hbbs (ID Server)",
      role: "Teste de tipo de NAT entre clientes",
      required: true,
      active: true,
    },
    {
      port: "21116",
      proto: "TCP",
      service: "hbbs (ID Server)",
      role: "TCP Hole Punching e estabelecimento de sessão",
      required: true,
      active: true,
    },
    {
      port: "21116",
      proto: "UDP",
      service: "hbbs (ID Server)",
      role: "Registro de ID e Heartbeat (crítica: sem UDP o cliente fica 'Não pronto')",
      required: true,
      active: true,
    },
    {
      port: "21117",
      proto: "TCP",
      service: "hbbr (Relay Server)",
      role: "Tráfego criptografado via Relay quando o P2P direto não conecta",
      required: true,
      active: true,
    },
    {
      port: "21118",
      proto: "TCP",
      service: "hbbs (WebSocket)",
      role: "Suporte ao Web Client (acesso pelo navegador)",
      required: false,
      active: rdWebPorts,
    },
    {
      port: "21119",
      proto: "TCP",
      service: "hbbr (WebSocket)",
      role: "Relay WebSocket para o Web Client",
      required: false,
      active: rdWebPorts,
    },
  ];

  const go2rtcPorts = [
    {
      port: String(goPub),
      proto: "TCP",
      service: `go2rtc (${goTargetIp}:${goDst})`,
      role: "Conexão WebRTC via TCP (fallback quando UDP direto falha)",
      required: true,
      active: true,
    },
    {
      port: String(goPub),
      proto: "UDP",
      service: `go2rtc (${goTargetIp}:${goDst})`,
      role: "Mídia WebRTC em tempo real / ICE (menor latência)",
      required: true,
      active: true,
    },
  ];

  const mikrotikScript =
    guideService === "rustdesk"
      ? [
          "# Substitua <IP_TRAEFIK_CENTRAL> pelo IP interno do servidor onde o Traefik Central roda",
          "# Opcional: adicione in-interface=<INTERFACE_WAN> para restringir apenas à entrada WAN",
          "/ip firewall nat",
          'add chain=dstnat protocol=tcp dst-port=21115 action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=21115 comment="RustDesk hbbs NAT test"',
          'add chain=dstnat protocol=tcp dst-port=21116 action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=21116 comment="RustDesk hbbs TCP"',
          'add chain=dstnat protocol=udp dst-port=21116 action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=21116 comment="RustDesk hbbs UDP (critica)"',
          'add chain=dstnat protocol=tcp dst-port=21117 action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=21117 comment="RustDesk hbbr Relay"',
          ...(rdWebPorts
            ? [
                'add chain=dstnat protocol=tcp dst-port=21118 action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=21118 comment="RustDesk Web hbbs"',
                'add chain=dstnat protocol=tcp dst-port=21119 action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=21119 comment="RustDesk Web hbbr"',
              ]
            : []),
        ].join("\n")
      : [
          "# Substitua <IP_TRAEFIK_CENTRAL> pelo IP interno do servidor do Traefik Central",
          "/ip firewall nat",
          `add chain=dstnat protocol=tcp dst-port=${goPub} action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=${goPub} comment="go2rtc WebRTC TCP"`,
          `add chain=dstnat protocol=udp dst-port=${goPub} action=dst-nat to-addresses=<IP_TRAEFIK_CENTRAL> to-ports=${goPub} comment="go2rtc WebRTC UDP"`,
        ].join("\n");

  const linuxUfwScript =
    guideService === "rustdesk"
      ? [
          "# Se o Traefik Central usar UFW no host (e libere as mesmas portas no Firewall da VPS/Cloud):",
          "sudo ufw allow 21115/tcp",
          "sudo ufw allow 21116/tcp",
          "sudo ufw allow 21116/udp",
          "sudo ufw allow 21117/tcp",
          ...(rdWebPorts ? ["sudo ufw allow 21118/tcp", "sudo ufw allow 21119/tcp"] : []),
          "sudo ufw reload",
        ].join("\n")
      : [
          "# Se o Traefik Central usar UFW no host (e libere as mesmas portas no Firewall da VPS/Cloud):",
          `sudo ufw allow ${goPub}/tcp`,
          `sudo ufw allow ${goPub}/udp`,
          "sudo ufw reload",
        ].join("\n");

  const keyCmd =
    'cat "$(docker volume inspect rustdesk_data --format \'{{.Mountpoint}}\')/id_ed25519.pub"; echo';

  const renderProbeBadges = (probes: PortProbeResult[]) => (
    <div className="flex flex-wrap gap-1.5">
      {probes.map((p) => (
        <span
          key={`${p.protocol}-${p.port}`}
          title={p.error || (p.reply_hex ? `Resposta UDP: ${p.reply_hex}` : "OK")}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-mono font-medium ${
            p.ok
              ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800"
              : "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800"
          }`}
        >
          {p.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
          {p.port}/{p.protocol.toUpperCase()}
        </span>
      ))}
    </div>
  );

  const renderTestBox = (res: NetworkTestResult) => (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3.5 text-xs space-y-2.5">
      <div>
        <div className="font-semibold text-slate-800 dark:text-slate-100 mb-1">
          Destino Interno ({res.ip})
        </div>
        {renderProbeBadges(res.internal)}
      </div>

      {res.public_domain && (
        <div>
          <div className="font-semibold text-slate-800 dark:text-slate-100 mb-1">
            Acesso Externo ({res.public_domain})
            {res.dns && (
              <span className="ml-2 font-normal text-slate-500">
                {res.dns.valid ? `DNS: ${res.dns.ips.join(", ")}` : "Sem DNS público"}
              </span>
            )}
          </div>
          {res.external.length > 0 ? (
            renderProbeBadges(res.external)
          ) : (
            <span className="text-rose-600 dark:text-rose-400">
              Não foi possível testar externamente (DNS inválido).
            </span>
          )}
        </div>
      )}

      {res.hints.length > 0 && (
        <div className="space-y-1 pt-1 border-t border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
          {res.hints.map((h, idx) => (
            <div key={idx}>• {h}</div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Network className="h-6 w-6 text-blue-600 dark:text-blue-400" />
            Serviços TCP/UDP Dedicados
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Publica portas brutas em <code className="font-mono">mode: host</code> no Traefik Central
            para serviços que não usam HTTP/HTTPS.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <a
            href="#sec-servidor"
            className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 px-3 py-2 font-semibold hover:border-blue-500"
          >
            <Server className="h-3.5 w-3.5" />
            1. Configuração no Servidor
          </a>
          <a
            href="#sec-clientes"
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 px-3 py-2 font-semibold hover:border-emerald-500"
          >
            <Laptop className="h-3.5 w-3.5" />
            2. Configuração nos Clientes
          </a>
        </div>
      </div>

      {/* How traffic flows banner */}
      <div className="rounded-2xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 p-4 space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-blue-900 dark:text-blue-200">
          <Info className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
          Como o tráfego chega até o servidor destino
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 font-medium">
          <span className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-1">
            Internet (Cliente)
          </span>
          <ArrowRight className="h-3.5 w-3.5 text-blue-500" />
          <span className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-1">
            Roteador / Firewall (Port Forward)
          </span>
          <ArrowRight className="h-3.5 w-3.5 text-blue-500" />
          <span className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-1">
            Traefik Central (IP desta máquina)
          </span>
          <ArrowRight className="h-3.5 w-3.5 text-blue-500" />
          <span className="rounded-lg bg-blue-600 text-white px-2.5 py-1">
            Servidor Destino (ex: {guideService === "rustdesk" ? rdTargetIp : goTargetIp})
          </span>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          <strong>Importante:</strong> essas portas usam protocolo binário próprio (TCP/UDP bruto),{" "}
          <strong>não</strong> passam pela porta HTTPS 443 e <strong>não</strong> funcionam atrás da
          nuvem laranja da Cloudflare (o domínio usado deve estar em modo <em>Somente DNS</em>).
        </p>
      </div>

      {/* ETAPA 1: SERVIDOR */}
      <section id="sec-servidor" className="space-y-6 scroll-mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200 dark:border-blue-900/70 bg-gradient-to-r from-blue-600/10 via-blue-500/5 to-transparent px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
              <Server className="h-4 w-4" />
            </div>
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                Etapa 1 · Configuração no Servidor
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300">
                Aplique apenas na infraestrutura: Traefik Central, servidor Docker destino e
                roteador/firewall.
              </div>
            </div>
          </div>
          <Badge variant="blue">LADO DO SERVIDOR</Badge>
        </div>

        {!isAdmin && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2">
            <Info className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
            Modo visualização — alterações de portas TCP/UDP no Traefik Central são exclusivas do
            Super Admin. Você pode testar portas, baixar o app, copiar dados do cliente e gerar
            scripts normalmente.
          </div>
        )}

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
              disabled={!isAdmin}
              placeholder="192.168.25.200"
              value={goIp}
              onChange={(e) => setGoIp(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">Porta pública (Central)</label>
              <input
                type="number"
                required
                disabled={!isAdmin}
                min={1}
                max={65535}
                value={goPublicPort}
                onChange={(e) => setGoPublicPort(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Porta no destino</label>
              <input
                type="number"
                required
                disabled={!isAdmin}
                min={1}
                max={65535}
                value={goTargetPort}
                onChange={(e) => setGoTargetPort(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">
              Domínio para teste externo (opcional)
            </label>
            <input
              type="text"
              placeholder="ex: webrtc.empresa.com.br"
              value={goDomain}
              onChange={(e) => setGoDomain(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
            />
          </div>

          {goTestResult && renderTestBox(goTestResult)}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex items-center gap-2">
              {isAdmin && goEnabled && (
                <button
                  type="button"
                  onClick={() => void handleRemoveGo2Rtc()}
                  disabled={savingGo}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-900/70 text-rose-600 dark:text-rose-400 px-3 py-2 text-xs font-medium hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remover
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleTestGo2Rtc()}
                disabled={testingGo || !goIp.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:border-blue-500 disabled:opacity-50"
              >
                <Activity className={`h-3.5 w-3.5 text-blue-600 ${testingGo ? "animate-pulse" : ""}`} />
                {testingGo ? "Testando..." : "Testar Conexão"}
              </button>
            </div>
            {isAdmin && (
              <button
                type="submit"
                disabled={savingGo}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-semibold"
              >
                <Save className="h-4 w-4" />
                {savingGo ? "Aplicando..." : goEnabled ? "Atualizar go2rtc" : "Habilitar go2rtc"}
              </button>
            )}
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
              disabled={!isAdmin}
              placeholder="192.168.25.230"
              value={rdIp}
              onChange={(e) => setRdIp(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={rdWebPorts}
              onChange={(e) => setRdWebPorts(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:opacity-60"
            />
            Incluir portas Web Client (21118/TCP e 21119/TCP)
          </label>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70 p-3 text-xs text-slate-600 dark:text-slate-300">
            Portas encaminhadas para <strong>{rdTargetIp}</strong>:{" "}
            <code className="font-mono">
              21115/TCP, 21116/TCP, 21116/UDP, 21117/TCP
              {rdWebPorts ? ", 21118/TCP, 21119/TCP" : ""}
            </code>
          </div>

          {rdTestResult && renderTestBox(rdTestResult)}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex items-center gap-2">
              {isAdmin && rdEnabled && (
                <button
                  type="button"
                  onClick={() => void handleRemoveRustDesk()}
                  disabled={savingRd}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 dark:border-rose-900/70 text-rose-600 dark:text-rose-400 px-3 py-2 text-xs font-medium hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remover
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleTestRustDesk()}
                disabled={testingRd || !rdIp.trim()}
                title="Testa todas as portas TCP e envia handshake UDP 21116 real"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:border-blue-500 disabled:opacity-50"
              >
                <Activity className={`h-3.5 w-3.5 text-blue-600 ${testingRd ? "animate-pulse" : ""}`} />
                {testingRd ? "Testando..." : "Testar Portas + UDP"}
              </button>
            </div>
            {isAdmin && (
              <button
                type="submit"
                disabled={savingRd}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-semibold"
              >
                <Save className="h-4 w-4" />
                {savingRd ? "Aplicando..." : rdEnabled ? "Atualizar RustDesk" : "Habilitar RustDesk"}
              </button>
            )}
          </div>
        </form>
      </div>

      {/* RustDesk Docker Swarm Stack Generator */}
      {(() => {
        const stackYaml = buildRustDeskSwarmStack({
          idDomain: effectiveIdDomain,
          relayDomain: effectiveRelayDomain,
          networkName: stackNetwork,
          includeWebApi: stackIncludeApi,
          usePtBrImage: stackUsePtBr,
          adminTitle: stackAdminTitle,
          alwaysUseRelay: stackAlwaysRelay,
          webPorts: rdWebPorts,
        });
        const volCmd = stackIncludeApi
          ? "docker volume create rustdesk_data && docker volume create rustdesk_api_data"
          : "docker volume create rustdesk_data";
        const pwdCmd =
          "docker exec $(docker ps -qf name=rustdesk_api) ./apimain reset-admin-pwd 'SuaNovaSenhaForte'";

        return (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
              <div className="flex items-center gap-2.5">
                <Server className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                <div>
                  <h2 className="font-semibold text-base">
                    Stack Docker Swarm — Servidor Próprio RustDesk (hbbs + hbbr + Painel Web PT-BR)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Gera o YAML pronto para colar no Portainer do servidor{" "}
                    <strong>{rdTargetIp}</strong> já corrigido com{" "}
                    <code className="font-mono">mode: host</code> e{" "}
                    <code className="font-mono">-k _</code>.
                  </p>
                </div>
              </div>
              <Badge variant={stackUsePtBr ? "green" : "blue"}>
                {stackIncludeApi
                  ? stackUsePtBr
                    ? "Com Painel Web 100% PT-BR"
                    : "Com Painel Web Oficial"
                  : "Somente hbbs + hbbr"}
              </Badge>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      Rede overlay do Swarm
                    </label>
                    <input
                      type="text"
                      value={stackNetwork}
                      onChange={(e) => setStackNetwork(e.target.value)}
                      placeholder="rede_cidade"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm font-mono focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      Título do Painel Web
                    </label>
                    <input
                      type="text"
                      value={stackAdminTitle}
                      onChange={(e) => setStackAdminTitle(e.target.value)}
                      disabled={!stackIncludeApi}
                      placeholder="RustDesk Admin"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={stackIncludeApi}
                      onChange={(e) => setStackIncludeApi(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    Incluir Painel Web + API (porta <code className="font-mono">21114</code> via
                    Traefik HTTPS)
                  </label>
                  {stackIncludeApi && (
                    <label className="flex items-center gap-2 pl-5">
                      <input
                        type="checkbox"
                        checked={stackUsePtBr}
                        onChange={(e) => setStackUsePtBr(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      Usar imagem traduzida 100% PT-BR (
                      <code className="font-mono">ghcr.io/alexbuzatto/rustdesk-api-ptbr:v1.0.0</code>
                      )
                    </label>
                  )}
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={stackAlwaysRelay}
                      onChange={(e) => setStackAlwaysRelay(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    Forçar Relay (<code className="font-mono">ALWAYS_USE_RELAY=Y</code> — recomendado
                    atrás do Traefik Central para conexão em ~1s sem espera de P2P)
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleCopy("stack-yaml", stackYaml)}
                    className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-sm font-semibold"
                  >
                    {copiedId === "stack-yaml" ? (
                      <Check className="h-4 w-4" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                    {copiedId === "stack-yaml" ? "YAML Copiado!" : "Copiar Stack YAML"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      downloadTextFile("docker-stack.yml", stackYaml);
                      notify("Arquivo docker-stack.yml baixado!");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-blue-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Baixar docker-stack.yml
                  </button>
                  <button
                    type="button"
                    onClick={() => setStackShowPreview((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-blue-500"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-blue-600" />
                    {stackShowPreview ? "Ocultar YAML" : "Ver YAML"}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-4 space-y-3 text-xs">
                <div className="font-semibold text-sm text-slate-900 dark:text-white">
                  Comandos rápidos no servidor destino ({rdTargetIp})
                </div>

                {[
                  { id: "svol", label: "1. Criar volumes externos (antes do Portainer)", value: volCmd },
                  { id: "skey", label: "2. Ler chave pública (id_ed25519.pub)", value: keyCmd },
                  ...(stackIncludeApi
                    ? [
                        {
                          id: "spwd",
                          label: "3. Definir senha do admin do painel web",
                          value: pwdCmd,
                        },
                      ]
                    : []),
                ].map((cmd) => (
                  <div key={cmd.id} className="space-y-1">
                    <div className="text-slate-500 dark:text-slate-400 font-medium">{cmd.label}</div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 rounded-lg bg-slate-950 text-slate-100 px-3 py-1.5 font-mono overflow-x-auto">
                        {cmd.value}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopy(cmd.id, cmd.value)}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1.5 hover:border-blue-500 shrink-0"
                        title="Copiar comando"
                      >
                        {copiedId === cmd.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                ))}

                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  No Portainer, cole o YAML e marque <strong>Re-pull image</strong>. No Painel Web
                  (<code className="font-mono">https://{effectiveIdDomain}/_admin/</code>), entre
                  com usuário <code className="font-mono">admin</code>.
                </div>
              </div>
            </div>

            {stackShowPreview && (
              <pre className="max-h-96 overflow-auto rounded-xl bg-slate-950 text-slate-100 p-4 text-xs font-mono whitespace-pre">
                {stackYaml}
              </pre>
            )}
          </div>
        );
      })()}

      {/* Detailed Network, Ports & Firewall Guide */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Router className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="font-semibold text-base">
                Guia Detalhado de Portas, Roteadores e Firewalls
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                O que cada porta faz e como liberar no seu roteador, firewall ou VPS
              </p>
            </div>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setGuideService("rustdesk")}
              className={`px-3 py-1.5 rounded-lg transition-colors ${
                guideService === "rustdesk"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              RustDesk (hbbs + hbbr)
            </button>
            <button
              type="button"
              onClick={() => setGuideService("go2rtc")}
              className={`px-3 py-1.5 rounded-lg transition-colors ${
                guideService === "go2rtc"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              go2rtc / WebRTC
            </button>
          </div>
        </div>

        {/* Port Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-left uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Porta</th>
                <th className="px-4 py-2.5">Protocolo</th>
                <th className="px-4 py-2.5">Serviço / Destino</th>
                <th className="px-4 py-2.5">Para que serve</th>
                <th className="px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {(guideService === "rustdesk" ? rustdeskPorts : go2rtcPorts).map((row) => (
                <tr key={`${row.port}-${row.proto}`} className={!row.active ? "opacity-50" : ""}>
                  <td className="px-4 py-2.5 font-mono font-semibold">{row.port}</td>
                  <td className="px-4 py-2.5">
                    <Badge variant={row.proto === "UDP" ? "amber" : "blue"}>{row.proto}</Badge>
                  </td>
                  <td className="px-4 py-2.5 font-medium">{row.service}</td>
                  <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{row.role}</td>
                  <td className="px-4 py-2.5">
                    {row.active ? (
                      <Badge variant={row.required ? "green" : "blue"}>
                        {row.required ? "Obrigatória" : "Opcional (Ativa)"}
                      </Badge>
                    ) : (
                      <Badge variant="slate">Opcional (Inativa)</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Router / Firewall Tabs */}
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800">
            {[
              { id: "generic", label: "Qualquer Roteador / Firewall (pfSense, UniFi, FortiGate...)" },
              { id: "mikrotik", label: "MikroTik (RouterOS)" },
              { id: "linux", label: "Linux (UFW) & VPS / Cloud" },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFwTab(t.id as FirewallTab)}
                className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
                  fwTab === t.id
                    ? "border-blue-600 text-blue-600 dark:text-blue-400"
                    : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {fwTab === "generic" && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/70 p-4 text-xs space-y-2.5 text-slate-700 dark:text-slate-300">
              <div className="font-semibold text-sm text-slate-900 dark:text-white">
                Passo a passo em qualquer roteador ou firewall (pfSense, OPNsense, UniFi, FortiGate,
                Huawei, TP-Link, etc.)
              </div>
              <ol className="list-decimal list-inside space-y-1.5">
                <li>
                  Abra a aba de <strong>Redirecionamento de Portas / Port Forward / NAT (DNAT)</strong>{" "}
                  do seu roteador de borda.
                </li>
                <li>
                  Para cada porta listada como ativa na tabela acima, crie uma regra apontando da{" "}
                  <strong>interface WAN (Internet)</strong> para o{" "}
                  <strong>IP interno do servidor Traefik Central</strong>, mantendo a{" "}
                  <strong>mesma porta externa, porta interna e protocolo (TCP ou UDP)</strong>.
                </li>
                <li>
                  Em firewalls com filtro explícito (pfSense, OPNsense, FortiGate), certifique-se de
                  que a regra de <strong>Firewall WAN → Allow</strong> também foi criada para TCP e
                  UDP (especialmente <strong>21116/UDP</strong> no RustDesk).
                </li>
                <li>
                  <strong>Acesso da rede interna (LAN):</strong> se os computadores da mesma rede
                  forem usar o domínio público, ative <strong>NAT Reflection / Hairpin NAT</strong>{" "}
                  no roteador ou crie um apontamento DNS interno para o IP do Traefik Central.
                </li>
                <li>
                  <strong>DNS / Cloudflare:</strong> mantenha os subdomínios de serviços TCP/UDP com
                  o proxy da Cloudflare <strong>desativado (nuvem cinza / Somente DNS)</strong>.
                </li>
              </ol>
            </div>
          )}

          {fwTab === "mikrotik" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <Terminal className="h-3.5 w-3.5 text-blue-600" />
                  Comandos prontos para colar no Terminal / New Terminal do MikroTik
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy("mikrotik", mikrotikScript)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium hover:border-blue-500"
                >
                  {copiedId === "mikrotik" ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" /> Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" /> Copiar comandos
                    </>
                  )}
                </button>
              </div>
              <pre className="rounded-xl bg-slate-950 text-slate-100 p-4 text-xs font-mono overflow-x-auto whitespace-pre">
                {mikrotikScript}
              </pre>
            </div>
          )}

          {fwTab === "linux" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <Terminal className="h-3.5 w-3.5 text-blue-600" />
                  Comandos UFW no host do Traefik Central + dica para Cloud/VPS
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy("ufw", linuxUfwScript)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium hover:border-blue-500"
                >
                  {copiedId === "ufw" ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" /> Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" /> Copiar comandos
                    </>
                  )}
                </button>
              </div>
              <pre className="rounded-xl bg-slate-950 text-slate-100 p-4 text-xs font-mono overflow-x-auto whitespace-pre">
                {linuxUfwScript}
              </pre>
              <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Se este Traefik Central estiver em uma <strong>VPS / Cloud</strong> (AWS, Oracle
                  Cloud, Hetzner, DigitalOcean, Contabo, etc.), libere as mesmas portas TCP e UDP
                  também no <strong>Security Group / Firewall externo</strong> do provedor.
                </span>
              </div>
            </div>
          )}
        </div>

        {/* RustDesk Server Key Command & P2P Tips */}
        {guideService === "rustdesk" && (
          <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/25 p-4 space-y-2.5 text-xs">
            <div className="font-semibold text-sm text-blue-900 dark:text-blue-200">
              Como pegar a Chave Pública no Servidor & Dica de P2P atrás de Proxy
            </div>
            <ol className="list-decimal list-inside space-y-1.5 text-slate-700 dark:text-slate-300">
              <li>
                No servidor RustDesk (<strong>{rdTargetIp}</strong>), leia a chave{" "}
                <code className="font-mono">id_ed25519.pub</code> direto do volume com o comando:
                <div className="mt-1.5 flex items-center gap-2">
                  <code className="flex-1 rounded-lg bg-slate-950 text-slate-100 px-3 py-2 font-mono overflow-x-auto">
                    {keyCmd}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy("rdkey", keyCmd)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-medium hover:border-blue-500 shrink-0"
                  >
                    {copiedId === "rdkey" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </li>
              <li>
                <strong>Se o cliente ficar online (verde) mas travar ao abrir a tela:</strong> como o
                tráfego UDP passa pelo Traefik Central, defina{" "}
                <code className="font-mono">ALWAYS_USE_RELAY=Y</code> no serviço{" "}
                <code className="font-mono">hbbs</code> do servidor RustDesk (<strong>{rdTargetIp}</strong>)
                para forçar o relay via <code className="font-mono">21117/TCP</code>.
              </li>
            </ol>
          </div>
        )}
      </div>
      </section>

      {/* ETAPA 2: CLIENTES */}
      <section id="sec-clientes" className="space-y-6 scroll-mt-6 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 dark:border-emerald-900/70 bg-gradient-to-r from-emerald-600/10 via-emerald-500/5 to-transparent px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Laptop className="h-4 w-4" />
            </div>
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                Etapa 2 · Configuração nos Computadores Clientes
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300">
                Use nas estações dos usuários (Windows, macOS, Linux e Android): baixe o app, cole os
                dados em Configurações → Rede ou distribua em massa via GPO.
              </div>
            </div>
          </div>
          <Badge variant="green">LADO DO CLIENTE</Badge>
        </div>

      {/* RustDesk Client Configuration Generator & Saver */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Laptop className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="font-semibold text-base">
                Configuração Pronta para os Computadores Clientes (RustDesk)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Salve os domínios e a chave pública do servidor para testar o acesso externo e gerar a
                configuração pronta para copiar nos computadores.
              </p>
            </div>
          </div>
          {clientSaved ? (
            <Badge variant="green">Salvo</Badge>
          ) : clientAutoDetected ? (
            <Badge variant="blue">Detectado do servidor — cole a Key e clique em Salvar</Badge>
          ) : (
            <Badge variant="slate">Não salvo</Badge>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleSaveClientConfig} className="space-y-3.5">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              1. Cadastrar dados do servidor neste painel
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">
                Domínio Público — Servidor ID (ex: rustdesk.empresa.com.br)
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                placeholder="rustdesk.empresa.com.br"
                value={clientDomain}
                onChange={(e) => setClientDomain(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">
                Domínio do Relay — opcional (ex: rustdeskhbbr.empresa.com.br)
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                placeholder="Se vazio, usa o mesmo domínio do Servidor ID"
                value={clientRelay}
                onChange={(e) => setClientRelay(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">
                Servidor API / Painel Web — opcional (ex: https://rustdesk.empresa.com.br)
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                placeholder="https://rustdesk.empresa.com.br"
                value={clientApi}
                onChange={(e) => setClientApi(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">
                Chave Pública (Key — saída de id_ed25519.pub em {rdTargetIp})
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                placeholder="Cole aqui o conteúdo de id_ed25519.pub"
                value={clientKey}
                onChange={(e) => setClientKey(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm font-mono focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {isAdmin && (
                <button
                  type="submit"
                  disabled={savingClient}
                  className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-semibold"
                >
                  <Save className="h-4 w-4" />
                  {savingClient ? "Salvando..." : "Salvar & Gerar Config Cliente"}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleTestRustDesk()}
                disabled={testingRd || !rdIp.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-blue-500 disabled:opacity-50"
              >
                <Activity className="h-3.5 w-3.5 text-blue-600" />
                Testar Interno + Externo
              </button>
            </div>
          </form>

          {/* Ready-to-use Client Output */}
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-sm text-slate-900 dark:text-white">
                2. Colocar no App RustDesk do cliente (Configurações → Rede)
              </div>
              <Badge variant="green">APP CLIENTE</Badge>
            </div>

            {[
              { id: "cid", label: "Servidor ID", value: effectiveIdDomain },
              { id: "crelay", label: "Servidor Relay", value: effectiveRelayDomain },
              {
                id: "capi",
                label: "Servidor API",
                value: clientApi.trim() || "(opcional — deixe em branco se não usar rustdesk-api)",
              },
              { id: "ckey", label: "Key", value: clientKey.trim() || "(cole a chave id_ed25519.pub ao lado)" },
            ].map((field) => (
              <div key={field.id} className="space-y-1">
                <div className="text-slate-500 dark:text-slate-400 font-medium">{field.label}</div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-mono truncate">
                    {field.value}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy(field.id, field.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1.5 hover:border-blue-500 shrink-0"
                    title="Copiar"
                  >
                    {copiedId === field.id ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            ))}

            {configString && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2">
                <div className="font-medium text-blue-700 dark:text-blue-300">
                  Importação em 1 clique (colar em Configurações → Rede ou usar via linha de comando):
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded-lg bg-slate-950 text-slate-100 px-3 py-2 font-mono truncate">
                    {configString}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy("cstr", configString)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-medium hover:border-blue-500 shrink-0"
                  >
                    {copiedId === "cstr" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Copiar String
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded-lg bg-slate-950 text-slate-100 px-3 py-2 font-mono truncate">
                    {cliCommand}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy("ccli", cliCommand)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-medium hover:border-blue-500 shrink-0"
                  >
                    {copiedId === "ccli" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Copiar CLI
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Official RustDesk Client Downloads */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Download className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="font-semibold text-base">
                Download Oficial do Aplicativo RustDesk
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Instaladores oficiais sincronizados automaticamente com o repositório do RustDesk no
                GitHub (Windows 64/32-bit, macOS, Linux e Android).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {releases?.live && releases.version && (
              <Badge variant="green">Versão v{releases.version}</Badge>
            )}
            <button
              type="button"
              onClick={() => void loadReleases(true)}
              disabled={loadingReleases}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:border-blue-500 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-blue-600 ${loadingReleases ? "animate-spin" : ""}`}
              />
              {loadingReleases ? "Buscando..." : "Atualizar"}
            </button>
            <a
              href={releases?.release_url || "https://github.com/rustdesk/rustdesk/releases/latest"}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:border-blue-500"
            >
              <ExternalLink className="h-3.5 w-3.5 text-blue-600" />
              GitHub Releases
            </a>
          </div>
        </div>

        {loadingReleases && !releases ? (
          <div className="text-xs text-slate-500">
            Consultando última versão oficial do RustDesk no GitHub...
          </div>
        ) : releases?.live && releases.downloads.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(
              [
                {
                  key: "windows",
                  title: "Windows (64-bit e 32-bit x86)",
                  icon: Monitor,
                },
                {
                  key: "macos",
                  title: "macOS (Apple Silicon & Intel)",
                  icon: Laptop,
                },
                {
                  key: "linux",
                  title: "Linux (.deb / .rpm / AppImage)",
                  icon: Terminal,
                },
                {
                  key: "android",
                  title: "Android (.apk)",
                  icon: Smartphone,
                },
              ] as const
            ).map((group) => {
              const items: RustDeskDownloadItem[] = releases.downloads.filter(
                (d) => d.platform === group.key
              );
              if (items.length === 0) return null;
              const Icon = group.icon;
              return (
                <div
                  key={group.key}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                    <Icon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    {group.title}
                  </div>
                  <div className="space-y-2">
                    {items.map((item) => (
                      <a
                        key={item.id}
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-xs hover:border-blue-500 hover:bg-blue-50/40 dark:hover:bg-blue-950/30 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {item.label}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {item.note} • <span className="font-mono">{item.filename}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 text-blue-600 dark:text-blue-400 font-semibold">
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 font-normal">
                            {item.size_mb} MB
                          </span>
                          <Download className="h-4 w-4" />
                        </div>
                      </a>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3">
            <span>
              {releases?.error ||
                "Não foi possível carregar os links automáticos no momento. Acesse diretamente:"}
            </span>
            <div className="flex items-center gap-2">
              <a
                href={releases?.release_url || "https://github.com/rustdesk/rustdesk/releases/latest"}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 text-white px-3 py-1.5 font-semibold hover:bg-blue-700"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                GitHub Releases
              </a>
              <a
                href={releases?.website_url || "https://rustdesk.com/download"}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-medium hover:border-blue-500"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                rustdesk.com/download
              </a>
            </div>
          </div>
        )}
      </div>

      {/* GPO Windows / Active Directory Automation */}
      {(() => {
        const gpoScript = buildRustDeskGpoScript({
          installerPath: gpoInstallerPath,
          idServer: effectiveIdDomain,
          relayServer: effectiveRelayDomain,
          apiServer: clientApi.trim(),
          publicKey: clientKey.trim(),
          permanentPassword: gpoPassword,
          verificationMethod: gpoVerification,
          approveMode: gpoApprove,
        });

        const handleDownloadGpo = () => {
          downloadTextFile("Deploy-RustDesk.ps1", gpoScript);
          if (!clientKey.trim() || !gpoPassword) {
            notify(
              "Script baixado! Preencha a Key e a senha padrão antes de publicar na GPO.",
              "warning"
            );
          } else {
            notify("Script Deploy-RustDesk.ps1 gerado e baixado!");
          }
        };

        return (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
              <div className="flex items-center gap-2.5">
                <FileCode2 className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                <div>
                  <h2 className="font-semibold text-base">
                    Automação em Massa via GPO (Windows / Active Directory)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Gera e baixa o script PowerShell (Deploy-RustDesk.ps1) já preenchido com ID,
                    Relay, API, Key e senha permanente padrão para as estações do domínio.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="green">v2 · IPC RustDesk 1.5+</Badge>
                <Badge variant="blue">100% local no navegador</Badge>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Left: Local generator inputs */}
              <div className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium mb-1">
                    Caminho do instalador na rede ($InstallerPath)
                  </label>
                  <input
                    type="text"
                    value={gpoInstallerPath}
                    onChange={(e) => setGpoInstallerPath(e.target.value)}
                    placeholder="\\SEU-SERVIDOR\DeployRustDesk$\rustdesk-x.x.x-x86_64.msi"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm font-mono focus:border-blue-500 focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    Recomendado: <code className="font-mono">.msi</code> 64-bit com o nome exato do
                    arquivo no compartilhamento (sempre caminho UNC{" "}
                    <code className="font-mono">\\SERVIDOR\...</code>, nunca{" "}
                    <code className="font-mono">C:\</code>).
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">
                    Senha permanente padrão das estações ($PermanentPassword)
                  </label>
                  <div className="relative">
                    <KeyRound className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={gpoShowPassword ? "text" : "password"}
                      value={gpoPassword}
                      onChange={(e) => setGpoPassword(e.target.value)}
                      placeholder="Digite a senha padrão fixa de acesso remoto"
                      autoComplete="new-password"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 pl-10 pr-10 py-2 text-sm font-mono focus:border-blue-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setGpoShowPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      title={gpoShowPassword ? "Ocultar senha" : "Mostrar senha"}
                    >
                      {gpoShowPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    Gerado 100% no navegador — esta senha nunca é enviada nem salva no servidor.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">Método de verificação</label>
                    <select
                      value={gpoVerification}
                      onChange={(e) => setGpoVerification(e.target.value as GpoVerificationMethod)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                    >
                      <option value="use-permanent-password">Somente senha fixa</option>
                      <option value="use-both-passwords">Senha fixa + temporária</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Modo de aprovação</label>
                    <select
                      value={gpoApprove}
                      onChange={(e) => setGpoApprove(e.target.value as GpoApproveMode)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                    >
                      <option value="password">Acesso direto por senha (sem clique)</option>
                      <option value="password-click">Senha ou aceitar na tela</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleDownloadGpo}
                    className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-sm font-semibold"
                  >
                    <Download className="h-4 w-4" />
                    Baixar Deploy-RustDesk.ps1
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopy("gpo-script", gpoScript)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-blue-500"
                  >
                    {copiedId === "gpo-script" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Copiar Script
                  </button>
                  <button
                    type="button"
                    onClick={() => setGpoShowPreview((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-blue-500"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-blue-600" />
                    {gpoShowPreview ? "Ocultar Script" : "Ver Script"}
                  </button>
                </div>
              </div>

              {/* Right: Security & Deployment steps */}
              <div className="space-y-3 text-xs">
                <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3.5 text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1.5">
                    <div className="font-semibold">Não coloque o script no NETLOGON / SYSVOL</div>
                    <p>
                      Usuários comuns conseguem ler o <code className="font-mono">NETLOGON</code> e
                      veriam a senha fixa. Crie um compartilhamento oculto dedicado (ex:{" "}
                      <code className="font-mono">\\SEU-SERVIDOR\DeployRustDesk$</code>):
                    </p>
                    <ul className="list-disc list-inside space-y-0.5">
                      <li>
                        <strong>Compartilhamento:</strong>{" "}
                        <strong>Computadores do domínio</strong> (<em>Domain Computers</em> →{" "}
                        <strong>Ler</strong>) e <strong>Admins. do domínio</strong> (
                        <em>Domain Admins</em> → <strong>Controle Total</strong>), removendo{" "}
                        <em>Todos</em> (<em>Everyone</em>).
                      </li>
                      <li>
                        <strong>NTFS (Segurança — desabilitar herança):</strong>{" "}
                        <strong>SISTEMA</strong> (<em>SYSTEM</em> → Controle Total),{" "}
                        <strong>Admins. do domínio</strong> (Controle Total) e{" "}
                        <strong>Computadores do domínio</strong> (<strong>Ler e executar</strong>),
                        removendo <em>Usuários</em>, <em>Usuários autenticados</em> e <em>Todos</em>.
                      </li>
                    </ul>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-4 space-y-2 text-slate-700 dark:text-slate-300">
                  <div className="font-semibold text-sm text-slate-900 dark:text-white">
                    Como publicar na GPO (Startup Script)
                  </div>
                  <ol className="list-decimal list-inside space-y-2">
                    <li>
                      Baixe o instalador oficial <strong>.msi 64-bit</strong> (recomendado para
                      GPO) na seção de downloads acima e coloque-o com o{" "}
                      <code className="font-mono">Deploy-RustDesk.ps1</code> na pasta{" "}
                      <code className="font-mono">DeployRustDesk$</code> (ative{" "}
                      <em>Extensões de nomes de arquivos</em> no Explorer para evitar extensão
                      duplicada).
                    </li>
                    <li>
                      <strong>Desbloqueie os arquivos baixados</strong> no servidor Windows
                      (PowerShell como Admin):
                      <div className="mt-1.5 flex items-center gap-2">
                        <code className="flex-1 rounded-lg bg-slate-950 text-slate-100 px-3 py-1.5 font-mono truncate">
                          {'Unblock-File -Path "C:\\DeployRustDesk\\*"'}
                        </code>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopy(
                              "gpo-unblock",
                              'Unblock-File -Path "C:\\DeployRustDesk\\*"'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-medium hover:border-blue-500 shrink-0"
                          title="Copiar comando"
                        >
                          {copiedId === "gpo-unblock" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          Copiar
                        </button>
                      </div>
                      <p className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-300 font-medium">
                        <strong>Observação:</strong> rode esse comando novamente no servidor sempre
                        que substituir o <code className="font-mono">.ps1</code> ou o{" "}
                        <code className="font-mono">.msi</code> por um arquivo novo baixado do
                        navegador.
                      </p>
                    </li>
                    <li>
                      No <code className="font-mono">gpmc.msc</code>:{" "}
                      <strong>
                        Configuração do Computador → Políticas → Configurações do Windows → Scripts
                        (Inicialização/Encerramento) → Inicialização → aba Scripts do PowerShell
                      </strong>
                      , adicione o caminho UNC (
                      <code className="font-mono">
                        \\SEU-SERVIDOR\DeployRustDesk$\Deploy-RustDesk.ps1
                      </code>
                      , nunca <code className="font-mono">C:\</code>) e marque{" "}
                      <strong>Executar primeiro scripts do Windows PowerShell</strong>.
                    </li>
                    <li>
                      Habilite{" "}
                      <strong>
                        Sempre aguardar a rede na inicialização do computador e no logon
                      </strong>{" "}
                      (<em>Modelos Administrativos → Sistema → Logon</em>). Scripts de inicialização
                      rodam ao <strong>Reiniciar</strong> (<em>Desligar</em> com Inicialização
                      Rápida pula scripts).
                    </li>
                    <li>
                      Audite em <code className="font-mono">C:\ProgramData\RustDesk-Deploy\deploy.log</code>{" "}
                      (confirme <code className="font-mono">Retorno --password: Done!</code> e{" "}
                      <code className="font-mono">Validacao pos-reinicio</code>; idempotente por
                      SHA-256 <code className="font-mono">v2|</code>, atualizando automaticamente
                      se a senha mudar).
                    </li>
                  </ol>
                </div>
              </div>
            </div>

            {gpoShowPreview && (
              <pre className="max-h-96 overflow-auto rounded-xl bg-slate-950 text-slate-100 p-4 text-xs font-mono whitespace-pre">
                {gpoScript}
              </pre>
            )}
          </div>
        );
      })()}
      </section>
    </div>
  );
}
