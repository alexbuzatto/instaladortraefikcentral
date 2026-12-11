#!/bin/bash

# ============================================================================
# 🚀 INSTALADOR DO TRAEFIK CENTRAL — TLS TERMINATION
# ============================================================================
# Versão: 1.2.0
# Data: 2026-10-13
# Estratégia: HTTPS Reverse Proxy com TLS Termination no Central
#
# Fluxo:
#   INTERNET → MIKROTIK → TRAEFIK CENTRAL (certificados Let's Encrypt)
#                              ├─ porta 80  → redirect para HTTPS
#                              └─ porta 443 → TLS termination → HTTP → servidor destino
#
# ✅ Certificados Let's Encrypt gerenciados pelo Central
# ✅ Servidores destino NÃO precisam de SSL/TLS
# ✅ Zero alterações nas stacks existentes
# ============================================================================

set -e

GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
WHITE='\033[1;37m'
BOLD='\033[1m'
NC='\033[0m'

header()    { echo -e "\n${BLUE}================================================================${NC}\n${BOLD}${WHITE}  $1${NC}\n${BLUE}================================================================${NC}"; }
step()      { echo -e "\n${CYAN}▶ $1${NC}"; }
ok()        { echo -e "  ${GREEN}✔ $1${NC}"; }
warn()      { echo -e "  ${YELLOW}⚠ $1${NC}"; }
erro()      { echo -e "  ${RED}✖ $1${NC}"; }
info()      { echo -e "  ${WHITE}ℹ $1${NC}"; }
separador() { echo -e "${BLUE}----------------------------------------------------------------${NC}"; }
pausar()    { echo -e "\n${YELLOW}Pressione ENTER para continuar...${NC}"; read -r < /dev/tty; }

# ============================================================================
# LIMPAR BACKUPS ANTIGOS (mantém só os últimos N)
# ============================================================================
limpar_backups() {
    local MAX="${1:-5}"
    local VERBOSE="${2:-}"
    local BASE_DIR="/root/traefik-central"
    local DYN_DIR="$BASE_DIR/dynamic-config"
    local ACME_DIR="$BASE_DIR/backups"
    local TOTAL_REMOVED=0
    local PATTERN

    local PATTERNS=(
        "$DYN_DIR/servers.yml.bak.*"
        "$DYN_DIR/rustdesk.yml.bak.*"
        "$DYN_DIR/go2rtc.yml.bak.*"
        "$BASE_DIR/docker-compose.yml.bak.*"
        "$ACME_DIR/acme.json.bak.*"
    )

    for PATTERN in "${PATTERNS[@]}"; do
        local BAKS=()
        mapfile -t BAKS < <(ls -1t $PATTERN 2>/dev/null || true)
        local COUNT=${#BAKS[@]}
        if [ "$COUNT" -gt "$MAX" ]; then
            local bak
            for bak in "${BAKS[@]:$MAX}"; do
                if rm -f "$bak"; then
                    TOTAL_REMOVED=$((TOTAL_REMOVED + 1))
                fi
            done
        fi
    done

    if [ "$VERBOSE" = "verbose" ]; then
        if [ "$TOTAL_REMOVED" -gt 0 ]; then
            ok "${TOTAL_REMOVED} backup(s) antigo(s) removido(s) (mantidos últimos ${MAX} por tipo)."
        else
            info "Nenhum backup excedente encontrado (máx. ${MAX} por tipo)."
        fi
    fi
}

# ============================================================================
# ROOT
# ============================================================================
verificar_root() {
    if [ "$EUID" -ne 0 ]; then
        echo -e "${RED}✖ Execute como root: sudo bash $0${NC}"
        exit 1
    fi
}

# ============================================================================
# LOGS
# ============================================================================
verificar_logs_recentes() {
    local LINES="${1:-10}"
    echo -e "\n${CYAN}📄 ÚLTIMOS LOGS (${LINES} linhas):${NC}"
    separador
    if docker stack ls 2>/dev/null | grep -q "traefik-central"; then
        docker service logs --tail "$LINES" traefik-central_traefik-central 2>/dev/null || warn "Não foi possível ler logs."
    else
        warn "Nenhum serviço Traefik Central encontrado."
    fi
    separador
}

# ============================================================================
# GO2RTC / WEBRTC
# ============================================================================
coletar_detalhes_go2rtc() {
    GO2RTC_ENABLED=1
    GO2RTC_PUBLIC_PORT="${GO2RTC_PUBLIC_PORT:-8555}"
    GO2RTC_TARGET_PORT="${GO2RTC_TARGET_PORT:-8555}"
    GO2RTC_IP="${GO2RTC_IP:-}"
    CURRENT_GO2RTC_PUBLIC_PORT="${CURRENT_GO2RTC_PUBLIC_PORT:-}"

    while true; do
        read -p "  IP do go2rtc (ex: 192.168.25.200): " GO2RTC_IP < /dev/tty
        [[ "$GO2RTC_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && break
        erro "IP inválido."
    done

    while true; do
        read -p "  Porta publicada no Central [${GO2RTC_PUBLIC_PORT}]: " GO2RTC_PUBLIC_PORT < /dev/tty
        GO2RTC_PUBLIC_PORT="${GO2RTC_PUBLIC_PORT:-8555}"
        [[ "$GO2RTC_PUBLIC_PORT" =~ ^[0-9]+$ ]] && [ "$GO2RTC_PUBLIC_PORT" -ge 1 ] && [ "$GO2RTC_PUBLIC_PORT" -le 65535 ] || { erro "Porta inválida."; continue; }
        [[ "$GO2RTC_PUBLIC_PORT" != "80" && "$GO2RTC_PUBLIC_PORT" != "443" && "$GO2RTC_PUBLIC_PORT" != "8080" ]] || { erro "Essa porta é reservada pelo Traefik Central."; continue; }
        break
    done

    if [ -n "$CURRENT_GO2RTC_PUBLIC_PORT" ] && [ "$GO2RTC_PUBLIC_PORT" = "$CURRENT_GO2RTC_PUBLIC_PORT" ]; then
        :
    elif ss -tln 2>/dev/null | grep -q ":${GO2RTC_PUBLIC_PORT} " || ss -uln 2>/dev/null | grep -q ":${GO2RTC_PUBLIC_PORT} "; then
        erro "A porta ${GO2RTC_PUBLIC_PORT} já está em uso neste servidor. Escolha outra."
        return 1
    fi

    while true; do
        read -p "  Porta do go2rtc no destino [${GO2RTC_TARGET_PORT}]: " GO2RTC_TARGET_PORT < /dev/tty
        GO2RTC_TARGET_PORT="${GO2RTC_TARGET_PORT:-8555}"
        [[ "$GO2RTC_TARGET_PORT" =~ ^[0-9]+$ ]] && [ "$GO2RTC_TARGET_PORT" -ge 1 ] && [ "$GO2RTC_TARGET_PORT" -le 65535 ] && break
        erro "Porta inválida."
    done

    ok "go2rtc/WebRTC: ${GO2RTC_PUBLIC_PORT}/TCP+UDP → ${GO2RTC_IP}:${GO2RTC_TARGET_PORT}"
}

escrever_go2rtc_yml() {
    local BASE_DIR="${1:-/root/traefik-central}"
    cat > "$BASE_DIR/dynamic-config/go2rtc.yml" <<EOF
# ============================================================================
# GO2RTC / WEBRTC
# ============================================================================
# Porta publicada no Central: ${GO2RTC_PUBLIC_PORT}/TCP+UDP
# Destino configurado: ${GO2RTC_IP}:${GO2RTC_TARGET_PORT}
# ============================================================================

tcp:
  routers:
    go2rtc-tcp:
      entryPoints: [go2rtc-tcp]
      rule: "HostSNI(\`*\`)"
      service: go2rtc-tcp
  services:
    go2rtc-tcp:
      loadBalancer:
        servers:
          - address: "${GO2RTC_IP}:${GO2RTC_TARGET_PORT}"

udp:
  routers:
    go2rtc-udp:
      entryPoints: [go2rtc-udp]
      service: go2rtc-udp
  services:
    go2rtc-udp:
      loadBalancer:
        servers:
          - address: "${GO2RTC_IP}:${GO2RTC_TARGET_PORT}"
EOF
}

atualizar_compose_go2rtc() {
    local COMPOSE_FILE="$1"
    local OLD_PUBLIC_PORT="${2:-}"
    local ENABLED="${3:-0}"
    local NEW_PUBLIC_PORT="${4:-8555}"

    python3 - "$COMPOSE_FILE" "$OLD_PUBLIC_PORT" "$ENABLED" "$NEW_PUBLIC_PORT" << 'PYGO2RTC'
import re
import sys

compose_file, old_port, enabled, new_port = sys.argv[1:5]

with open(compose_file, "r", encoding="utf-8") as f:
    content = f.read()

content = re.sub(
    r"\n\s*# BEGIN GO2RTC ENTRYPOINTS.*?# END GO2RTC ENTRYPOINTS\s*",
    "\n",
    content,
    flags=re.DOTALL,
)
content = re.sub(
    r"\n\s*# BEGIN GO2RTC PORTS.*?# END GO2RTC PORTS\s*",
    "\n",
    content,
    flags=re.DOTALL,
)
content = re.sub(
    r'^\s*-\s*"--entrypoints\.go2rtc-(tcp|udp)\.address=.*"\n',
    "",
    content,
    flags=re.MULTILINE,
)

if old_port.isdigit():
    for proto in ("tcp", "udp"):
        pattern = (
            rf'^\s*-\s*target:\s*{re.escape(old_port)}\n'
            rf'\s*published:\s*{re.escape(old_port)}\n'
            rf'\s*protocol:\s*{proto}\n'
            rf'\s*mode:\s*host\n'
        )
        content = re.sub(pattern, "", content, flags=re.MULTILINE)

if enabled == "1":
    entry_anchor = '      - "--entrypoints.dashboard.address=:8080"\n'
    if entry_anchor not in content:
        raise SystemExit("Anchor de entrypoint não encontrado no docker-compose.yml")
    entry_block = (
        "      # BEGIN GO2RTC ENTRYPOINTS\n"
        f'      - "--entrypoints.go2rtc-tcp.address=:{new_port}/tcp"\n'
        f'      - "--entrypoints.go2rtc-udp.address=:{new_port}/udp"\n'
        "      # END GO2RTC ENTRYPOINTS\n"
    )
    content = content.replace(entry_anchor, entry_anchor + entry_block, 1)

    port_anchor = (
        "      - target: 8080\n"
        "        published: 8080\n"
        "        mode: host\n"
    )
    if port_anchor not in content:
        raise SystemExit("Anchor de porta não encontrado no docker-compose.yml")
    port_block = (
        "      # BEGIN GO2RTC PORTS\n"
        f"      - target: {new_port}\n"
        f"        published: {new_port}\n"
        "        protocol: tcp\n"
        "        mode: host\n"
        f"      - target: {new_port}\n"
        f"        published: {new_port}\n"
        "        protocol: udp\n"
        "        mode: host\n"
        "      # END GO2RTC PORTS\n"
    )
    content = content.replace(port_anchor, port_anchor + port_block, 1)

content = re.sub(r"\n{3,}", "\n\n", content)

with open(compose_file, "w", encoding="utf-8") as f:
    f.write(content)
PYGO2RTC
}

restaurar_backup_go2rtc() {
    local GO2RTC_FILE="$1"
    local GO2RTC_BACKUP="$2"

    if [ -n "$GO2RTC_BACKUP" ] && [ -f "$GO2RTC_BACKUP" ]; then
        cp "$GO2RTC_BACKUP" "$GO2RTC_FILE"
    else
        rm -f "$GO2RTC_FILE"
    fi
}

aplicar_stack_com_rollback() {
    local COMPOSE_FILE="$1"
    local COMPOSE_BACKUP="$2"
    local GO2RTC_FILE="$3"
    local GO2RTC_BACKUP="$4"
    local ACTION_LABEL="$5"

    step "Aplicando stack..."
    if ! docker stack deploy -c "$COMPOSE_FILE" traefik-central; then
        warn "Falha no deploy. Restaurando backup..."
        cp "$COMPOSE_BACKUP" "$COMPOSE_FILE"
        restaurar_backup_go2rtc "$GO2RTC_FILE" "$GO2RTC_BACKUP"
        docker stack deploy -c "$COMPOSE_FILE" traefik-central >/dev/null 2>&1 || true
        erro "Não foi possível ${ACTION_LABEL}. Backup restaurado."
        return 1
    fi

    for i in $(seq 1 20); do
        REPLICAS=$(docker service ls --filter "name=traefik-central_traefik-central" --format "{{.Replicas}}" 2>/dev/null | head -1)
        [ "$REPLICAS" = "1/1" ] && return 0
        sleep 1
    done

    warn "A stack não estabilizou após a atualização. Restaurando backup..."
    cp "$COMPOSE_BACKUP" "$COMPOSE_FILE"
    restaurar_backup_go2rtc "$GO2RTC_FILE" "$GO2RTC_BACKUP"
    docker stack deploy -c "$COMPOSE_FILE" traefik-central >/dev/null 2>&1 || true
    erro "Não foi possível ${ACTION_LABEL}. Backup restaurado."
    return 1
}

configurar_go2rtc_existente() {
    header "🎥 CONFIGURAR GO2RTC / WEBRTC"
    local BASE_DIR="/root/traefik-central"
    local COMPOSE_FILE="$BASE_DIR/docker-compose.yml"
    local GO2RTC_FILE="$BASE_DIR/dynamic-config/go2rtc.yml"
    local OLD_PUBLIC_PORT="8555"

    [ ! -f "$COMPOSE_FILE" ] && { erro "docker-compose.yml não encontrado em $BASE_DIR"; return; }

    if [ -f "$GO2RTC_FILE" ]; then
        OLD_PUBLIC_PORT=$(grep -oP '(?<=Porta publicada no Central: )\d+' "$GO2RTC_FILE" 2>/dev/null | head -1 || echo "8555")
        info "Configuração atual detectada:"
        info "  Porta pública: ${OLD_PUBLIC_PORT}/TCP+UDP"
        info "  Destino: $(grep -oP '(?<=address: ")[^"]+' "$GO2RTC_FILE" 2>/dev/null | head -1 || echo "?")"
        echo
    fi

    GO2RTC_ENABLED=1
    CURRENT_GO2RTC_PUBLIC_PORT="$OLD_PUBLIC_PORT"
    GO2RTC_PUBLIC_PORT="$OLD_PUBLIC_PORT"
    GO2RTC_TARGET_PORT=$(grep -oP '(?<=address: "[0-9.]+:)\d+' "$GO2RTC_FILE" 2>/dev/null | head -1 || echo "8555")
    GO2RTC_IP=$(grep -oP '(?<=address: ")[0-9.]+' "$GO2RTC_FILE" 2>/dev/null | head -1 || echo "")

    coletar_detalhes_go2rtc || return

    local COMPOSE_BACKUP="${COMPOSE_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    local GO2RTC_BACKUP=""
    cp "$COMPOSE_FILE" "$COMPOSE_BACKUP"
    [ -f "$GO2RTC_FILE" ] && { GO2RTC_BACKUP="${GO2RTC_FILE}.bak.$(date +%Y%m%d_%H%M%S)"; cp "$GO2RTC_FILE" "$GO2RTC_BACKUP"; }
    limpar_backups

    atualizar_compose_go2rtc "$COMPOSE_FILE" "$OLD_PUBLIC_PORT" "1" "$GO2RTC_PUBLIC_PORT"
    escrever_go2rtc_yml "$BASE_DIR"
    ok "go2rtc.yml"

    aplicar_stack_com_rollback "$COMPOSE_FILE" "$COMPOSE_BACKUP" "$GO2RTC_FILE" "$GO2RTC_BACKUP" "aplicar a configuração do go2rtc" || return

    ss -tlnp | grep -q ":${GO2RTC_PUBLIC_PORT} " && ok "Porta ${GO2RTC_PUBLIC_PORT}/TCP: ok" || warn "Porta ${GO2RTC_PUBLIC_PORT}/TCP: aguarde"
    ss -ulnp | grep -q ":${GO2RTC_PUBLIC_PORT} " && ok "Porta ${GO2RTC_PUBLIC_PORT}/UDP: ok" || warn "Porta ${GO2RTC_PUBLIC_PORT}/UDP: aguarde"
    verificar_logs_recentes 15
}

remover_go2rtc_existente() {
    header "🗑️ REMOVER GO2RTC / WEBRTC"
    local BASE_DIR="/root/traefik-central"
    local COMPOSE_FILE="$BASE_DIR/docker-compose.yml"
    local GO2RTC_FILE="$BASE_DIR/dynamic-config/go2rtc.yml"
    local OLD_PUBLIC_PORT

    [ ! -f "$COMPOSE_FILE" ] && { erro "docker-compose.yml não encontrado em $BASE_DIR"; return; }
    [ ! -f "$GO2RTC_FILE" ] && { warn "go2rtc.yml não encontrado."; return; }

    OLD_PUBLIC_PORT=$(grep -oP '(?<=Porta publicada no Central: )\d+' "$GO2RTC_FILE" 2>/dev/null | head -1 || echo "8555")
    info "Configuração atual: porta ${OLD_PUBLIC_PORT}/TCP+UDP"
    read -p "  Remover configuração do go2rtc? (s/N): " CONF < /dev/tty
    [[ "$CONF" =~ ^[Ss]$ ]] || { warn "Cancelado."; return; }

    local COMPOSE_BACKUP="${COMPOSE_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    local GO2RTC_BACKUP="${GO2RTC_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    cp "$COMPOSE_FILE" "$COMPOSE_BACKUP"
    cp "$GO2RTC_FILE" "$GO2RTC_BACKUP"
    limpar_backups

    atualizar_compose_go2rtc "$COMPOSE_FILE" "$OLD_PUBLIC_PORT" "0" "$OLD_PUBLIC_PORT"
    rm -f "$GO2RTC_FILE"

    aplicar_stack_com_rollback "$COMPOSE_FILE" "$COMPOSE_BACKUP" "$GO2RTC_FILE" "$GO2RTC_BACKUP" "remover a configuração do go2rtc" || return
    ok "Configuração do go2rtc removida."
    verificar_logs_recentes 15
}

gerenciar_go2rtc() {
    header "🎥 GERENCIAR GO2RTC / WEBRTC"
    local GO2RTC_FILE="/root/traefik-central/dynamic-config/go2rtc.yml"

    if [ -f "$GO2RTC_FILE" ]; then
        info "go2rtc já configurado neste Central."
        echo -e "  ${CYAN}1)${NC} Atualizar configuração"
        echo -e "  ${CYAN}2)${NC} Remover configuração"
        echo -e "  ${CYAN}0)${NC} Voltar\n"
        read -p "Escolha: " OP_GO2RTC < /dev/tty
        case "$OP_GO2RTC" in
            1) configurar_go2rtc_existente ;;
            2) remover_go2rtc_existente ;;
            0) return ;;
            *) erro "Inválido." ;;
        esac
    else
        info "go2rtc ainda não está configurado neste Central."
        echo -e "  ${CYAN}1)${NC} Configurar agora"
        echo -e "  ${CYAN}0)${NC} Voltar\n"
        read -p "Escolha: " OP_GO2RTC < /dev/tty
        case "$OP_GO2RTC" in
            1) configurar_go2rtc_existente ;;
            0) return ;;
            *) erro "Inválido." ;;
        esac
    fi
}

# ============================================================================
# RUSTDESK (HBBS + HBBR)
# ============================================================================
coletar_detalhes_rustdesk() {
    RUSTDESK_ENABLED=1
    RUSTDESK_IP="${RUSTDESK_IP:-}"
    RUSTDESK_WEB_PORTS="${RUSTDESK_WEB_PORTS:-0}"
    RUSTDESK_ALREADY_CONFIGURED="${RUSTDESK_ALREADY_CONFIGURED:-0}"
    CURRENT_RUSTDESK_WEB_PORTS="${CURRENT_RUSTDESK_WEB_PORTS:-0}"

    while true; do
        local PROMPT_DEFAULT="${RUSTDESK_IP:-ex: 192.168.25.230}"
        read -p "  IP do servidor RustDesk [${PROMPT_DEFAULT}]: " INPUT_RUSTDESK_IP < /dev/tty
        local CANDIDATE_IP="${INPUT_RUSTDESK_IP:-$RUSTDESK_IP}"
        if [[ "$CANDIDATE_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
            RUSTDESK_IP="$CANDIDATE_IP"
            break
        fi
        erro "IP inválido."
    done

    local WEB_PROMPT="s/N"
    [ "$RUSTDESK_WEB_PORTS" = "1" ] && WEB_PROMPT="S/n"
    read -p "  Incluir portas Web Client (21118/21119 TCP)? (${WEB_PROMPT}): " ENABLE_WEB_PORTS < /dev/tty
    if [ -z "$ENABLE_WEB_PORTS" ]; then
        :
    elif [[ "$ENABLE_WEB_PORTS" =~ ^[Ss]$ ]]; then
        RUSTDESK_WEB_PORTS=1
    else
        RUSTDESK_WEB_PORTS=0
    fi

    if [ "$RUSTDESK_ALREADY_CONFIGURED" != "1" ]; then
        for PORT in 21115 21116 21117; do
            if ss -tln 2>/dev/null | grep -q ":${PORT} "; then
                erro "A porta ${PORT}/TCP já está em uso neste servidor."
                return 1
            fi
        done
        if ss -uln 2>/dev/null | grep -q ":21116 "; then
            erro "A porta 21116/UDP já está em uso neste servidor."
            return 1
        fi
    fi

    if [ "$RUSTDESK_WEB_PORTS" = "1" ] && [ "$CURRENT_RUSTDESK_WEB_PORTS" != "1" ]; then
        for PORT in 21118 21119; do
            if ss -tln 2>/dev/null | grep -q ":${PORT} "; then
                erro "A porta ${PORT}/TCP já está em uso neste servidor."
                return 1
            fi
        done
    fi

    local PORTS_DESC="21115/TCP, 21116/TCP+UDP, 21117/TCP"
    [ "$RUSTDESK_WEB_PORTS" = "1" ] && PORTS_DESC="${PORTS_DESC}, 21118/TCP, 21119/TCP"
    ok "RustDesk: ${PORTS_DESC} → ${RUSTDESK_IP}"
}

escrever_rustdesk_yml() {
    local BASE_DIR="${1:-/root/traefik-central}"
    local WEB_ROUTERS=""
    local WEB_SERVICES=""

    if [ "${RUSTDESK_WEB_PORTS:-0}" = "1" ]; then
        WEB_ROUTERS=$(cat <<EOF
    rustdesk-21118:
      entryPoints: [rustdesk-21118]
      rule: "HostSNI(\`*\`)"
      service: rustdesk-21118
    rustdesk-21119:
      entryPoints: [rustdesk-21119]
      rule: "HostSNI(\`*\`)"
      service: rustdesk-21119
EOF
)
        WEB_SERVICES=$(cat <<EOF
    rustdesk-21118:
      loadBalancer:
        servers:
          - address: "${RUSTDESK_IP}:21118"
    rustdesk-21119:
      loadBalancer:
        servers:
          - address: "${RUSTDESK_IP}:21119"
EOF
)
    fi

    cat > "$BASE_DIR/dynamic-config/rustdesk.yml" <<EOF
# ============================================================================
# RUSTDESK (HBBS + HBBR)
# ============================================================================
# Destino configurado: ${RUSTDESK_IP}
# Web Client (21118/21119): ${RUSTDESK_WEB_PORTS}
# ============================================================================

tcp:
  routers:
    rustdesk-21115:
      entryPoints: [rustdesk-21115]
      rule: "HostSNI(\`*\`)"
      service: rustdesk-21115
    rustdesk-21116-tcp:
      entryPoints: [rustdesk-21116-tcp]
      rule: "HostSNI(\`*\`)"
      service: rustdesk-21116-tcp
    rustdesk-21117:
      entryPoints: [rustdesk-21117]
      rule: "HostSNI(\`*\`)"
      service: rustdesk-21117
${WEB_ROUTERS}
  services:
    rustdesk-21115:
      loadBalancer:
        servers:
          - address: "${RUSTDESK_IP}:21115"
    rustdesk-21116-tcp:
      loadBalancer:
        servers:
          - address: "${RUSTDESK_IP}:21116"
    rustdesk-21117:
      loadBalancer:
        servers:
          - address: "${RUSTDESK_IP}:21117"
${WEB_SERVICES}

udp:
  routers:
    rustdesk-21116-udp:
      entryPoints: [rustdesk-21116-udp]
      service: rustdesk-21116-udp
  services:
    rustdesk-21116-udp:
      loadBalancer:
        servers:
          - address: "${RUSTDESK_IP}:21116"
EOF
}

atualizar_compose_rustdesk() {
    local COMPOSE_FILE="$1"
    local ENABLED="${2:-0}"
    local WEB_PORTS="${3:-0}"

    python3 - "$COMPOSE_FILE" "$ENABLED" "$WEB_PORTS" << 'PYRUSTDESK'
import re
import sys

compose_file, enabled, web_ports = sys.argv[1:4]

with open(compose_file, "r", encoding="utf-8") as f:
    content = f.read()

content = re.sub(
    r"[ \t]*# BEGIN RUSTDESK ENTRYPOINTS.*?# END RUSTDESK ENTRYPOINTS[ \t]*\n?",
    "",
    content,
    flags=re.DOTALL,
)
content = re.sub(
    r"[ \t]*# BEGIN RUSTDESK PORTS.*?# END RUSTDESK PORTS[ \t]*\n?",
    "",
    content,
    flags=re.DOTALL,
)
content = re.sub(
    r'^[ \t]*-[ \t]*"--entrypoints\.rustdesk-[^"]*"[ \t]*\n',
    "",
    content,
    flags=re.MULTILINE,
)

if enabled == "1":
    entry_anchor = '      - "--entrypoints.dashboard.address=:8080"\n'
    if entry_anchor not in content:
        raise SystemExit("Anchor de entrypoint não encontrado no docker-compose.yml")

    entry_lines = [
        "      # BEGIN RUSTDESK ENTRYPOINTS\n",
        '      - "--entrypoints.rustdesk-21115.address=:21115/tcp"\n',
        '      - "--entrypoints.rustdesk-21116-tcp.address=:21116/tcp"\n',
        '      - "--entrypoints.rustdesk-21116-udp.address=:21116/udp"\n',
        '      - "--entrypoints.rustdesk-21116-udp.udp.timeout=120s"\n',
        '      - "--entrypoints.rustdesk-21117.address=:21117/tcp"\n',
    ]
    if web_ports == "1":
        entry_lines.extend([
            '      - "--entrypoints.rustdesk-21118.address=:21118/tcp"\n',
            '      - "--entrypoints.rustdesk-21119.address=:21119/tcp"\n',
        ])
    entry_lines.append("      # END RUSTDESK ENTRYPOINTS\n")
    content = content.replace(entry_anchor, entry_anchor + "".join(entry_lines), 1)

    port_anchor = (
        "      - target: 8080\n"
        "        published: 8080\n"
        "        mode: host\n"
    )
    if port_anchor not in content:
        raise SystemExit("Anchor de porta não encontrado no docker-compose.yml")

    port_defs = [
        (21115, "tcp"),
        (21116, "tcp"),
        (21116, "udp"),
        (21117, "tcp"),
    ]
    if web_ports == "1":
        port_defs.extend([(21118, "tcp"), (21119, "tcp")])

    port_lines = ["      # BEGIN RUSTDESK PORTS\n"]
    for port, proto in port_defs:
        port_lines.extend([
            f"      - target: {port}\n",
            f"        published: {port}\n",
            f"        protocol: {proto}\n",
            "        mode: host\n",
        ])
    port_lines.append("      # END RUSTDESK PORTS\n")
    content = content.replace(port_anchor, port_anchor + "".join(port_lines), 1)

content = re.sub(r"\n{3,}", "\n\n", content)

with open(compose_file, "w", encoding="utf-8") as f:
    f.write(content)
PYRUSTDESK
}

configurar_rustdesk_existente() {
    header "🖥️ CONFIGURAR RUSTDESK (HBBS + HBBR)"
    local BASE_DIR="/root/traefik-central"
    local COMPOSE_FILE="$BASE_DIR/docker-compose.yml"
    local RUSTDESK_FILE="$BASE_DIR/dynamic-config/rustdesk.yml"

    [ ! -f "$COMPOSE_FILE" ] && { erro "docker-compose.yml não encontrado em $BASE_DIR"; return; }

    RUSTDESK_ENABLED=1
    RUSTDESK_ALREADY_CONFIGURED=0
    CURRENT_RUSTDESK_WEB_PORTS=0
    RUSTDESK_WEB_PORTS=0
    RUSTDESK_IP=""

    if [ -f "$RUSTDESK_FILE" ]; then
        RUSTDESK_ALREADY_CONFIGURED=1
        RUSTDESK_IP=$(grep -oP '(?<=address: ")[0-9.]+' "$RUSTDESK_FILE" 2>/dev/null | head -1 || echo "")
        if grep -q "rustdesk-21118:" "$RUSTDESK_FILE" 2>/dev/null; then
            CURRENT_RUSTDESK_WEB_PORTS=1
            RUSTDESK_WEB_PORTS=1
        fi
        info "Configuração atual detectada:"
        info "  Destino: ${RUSTDESK_IP:-?}"
        info "  Web Client (21118/21119): $([ "$CURRENT_RUSTDESK_WEB_PORTS" = "1" ] && echo "habilitado" || echo "desabilitado")"
        echo
    fi

    coletar_detalhes_rustdesk || return

    local COMPOSE_BACKUP="${COMPOSE_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    local RUSTDESK_BACKUP=""
    cp "$COMPOSE_FILE" "$COMPOSE_BACKUP"
    [ -f "$RUSTDESK_FILE" ] && { RUSTDESK_BACKUP="${RUSTDESK_FILE}.bak.$(date +%Y%m%d_%H%M%S)"; cp "$RUSTDESK_FILE" "$RUSTDESK_BACKUP"; }
    limpar_backups

    atualizar_compose_rustdesk "$COMPOSE_FILE" "1" "$RUSTDESK_WEB_PORTS"
    escrever_rustdesk_yml "$BASE_DIR"
    ok "rustdesk.yml"

    aplicar_stack_com_rollback "$COMPOSE_FILE" "$COMPOSE_BACKUP" "$RUSTDESK_FILE" "$RUSTDESK_BACKUP" "aplicar a configuração do RustDesk" || return

    for PORT in 21115 21116 21117; do
        ss -tlnp | grep -q ":${PORT} " && ok "Porta ${PORT}/TCP: ok" || warn "Porta ${PORT}/TCP: aguarde"
    done
    ss -ulnp | grep -q ":21116 " && ok "Porta 21116/UDP: ok" || warn "Porta 21116/UDP: aguarde"
    if [ "$RUSTDESK_WEB_PORTS" = "1" ]; then
        for PORT in 21118 21119; do
            ss -tlnp | grep -q ":${PORT} " && ok "Porta ${PORT}/TCP: ok" || warn "Porta ${PORT}/TCP: aguarde"
        done
    fi

    echo
    info "MikroTik: encaminhe 21115-21117/TCP e 21116/UDP para o IP deste Traefik Central."
    [ "$RUSTDESK_WEB_PORTS" = "1" ] && info "MikroTik (Web Client): encaminhe também 21118-21119/TCP."
    info "Dica: se o cliente ficar online mas falhar ao abrir a tela (P2P), defina ALWAYS_USE_RELAY=Y no hbbs."
    verificar_logs_recentes 15
}

remover_rustdesk_existente() {
    header "🗑️ REMOVER RUSTDESK (HBBS + HBBR)"
    local BASE_DIR="/root/traefik-central"
    local COMPOSE_FILE="$BASE_DIR/docker-compose.yml"
    local RUSTDESK_FILE="$BASE_DIR/dynamic-config/rustdesk.yml"

    [ ! -f "$COMPOSE_FILE" ] && { erro "docker-compose.yml não encontrado em $BASE_DIR"; return; }
    [ ! -f "$RUSTDESK_FILE" ] && { warn "rustdesk.yml não encontrado."; return; }

    info "Destino atual: $(grep -oP '(?<=address: ")[0-9.]+' "$RUSTDESK_FILE" 2>/dev/null | head -1 || echo "?")"
    read -p "  Remover configuração do RustDesk? (s/N): " CONF < /dev/tty
    [[ "$CONF" =~ ^[Ss]$ ]] || { warn "Cancelado."; return; }

    local COMPOSE_BACKUP="${COMPOSE_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    local RUSTDESK_BACKUP="${RUSTDESK_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    cp "$COMPOSE_FILE" "$COMPOSE_BACKUP"
    cp "$RUSTDESK_FILE" "$RUSTDESK_BACKUP"
    limpar_backups

    atualizar_compose_rustdesk "$COMPOSE_FILE" "0" "0"
    rm -f "$RUSTDESK_FILE"

    aplicar_stack_com_rollback "$COMPOSE_FILE" "$COMPOSE_BACKUP" "$RUSTDESK_FILE" "$RUSTDESK_BACKUP" "remover a configuração do RustDesk" || return
    ok "Configuração do RustDesk removida."
    verificar_logs_recentes 15
}

gerenciar_rustdesk() {
    header "🖥️ GERENCIAR RUSTDESK (HBBS + HBBR)"
    local RUSTDESK_FILE="/root/traefik-central/dynamic-config/rustdesk.yml"

    if [ -f "$RUSTDESK_FILE" ]; then
        info "RustDesk já configurado neste Central."
        echo -e "  ${CYAN}1)${NC} Atualizar configuração"
        echo -e "  ${CYAN}2)${NC} Remover configuração"
        echo -e "  ${CYAN}0)${NC} Voltar\n"
        read -p "Escolha: " OP_RUSTDESK < /dev/tty
        case "$OP_RUSTDESK" in
            1) configurar_rustdesk_existente ;;
            2) remover_rustdesk_existente ;;
            0) return ;;
            *) erro "Inválido." ;;
        esac
    else
        info "RustDesk ainda não está configurado neste Central."
        echo -e "  ${CYAN}1)${NC} Configurar agora"
        echo -e "  ${CYAN}0)${NC} Voltar\n"
        read -p "Escolha: " OP_RUSTDESK < /dev/tty
        case "$OP_RUSTDESK" in
            1) configurar_rustdesk_existente ;;
            0) return ;;
            *) erro "Inválido." ;;
        esac
    fi
}

# ============================================================================
# PAINEL WEB (TRAEFIK CENTRAL WEB PANEL)
# ============================================================================
construir_imagem_painel_web() {
    local BRANCH="${1:-main}"
    local REPO_TAR="https://github.com/alexbuzatto/instaladortraefikcentral/archive/refs/heads/${BRANCH}.tar.gz"
    local BUILD_TMP
    BUILD_TMP=$(mktemp -d)

    step "Baixando código-fonte do GitHub (${BRANCH})..."
    if ! curl -fsSL "$REPO_TAR" | tar -xz -C "$BUILD_TMP"; then
        rm -rf "$BUILD_TMP"
        erro "Falha ao baixar o repositório do GitHub."
        return 1
    fi

    local SRC_DIR="$BUILD_TMP/instaladortraefikcentral-${BRANCH}"
    if [ ! -f "$SRC_DIR/web-panel/Dockerfile" ]; then
        rm -rf "$BUILD_TMP"
        erro "Pasta web-panel/Dockerfile não encontrada no repositório."
        return 1
    fi

    step "Construindo imagem Docker local (traefik-central-panel:local)..."
    if ! docker build -t traefik-central-panel:local "$SRC_DIR/web-panel"; then
        rm -rf "$BUILD_TMP"
        erro "Falha ao construir a imagem Docker do Painel Web."
        return 1
    fi

    rm -rf "$BUILD_TMP"
    ok "Imagem traefik-central-panel:local construída!"
}

coletar_detalhes_painel_web() {
    PANEL_IMAGE="traefik-central-panel:local"
    local EXISTING_STACK="/root/traefik-central/panel-stack.yml"

    PANEL_DOMAIN=""
    if [ -f "$EXISTING_STACK" ]; then
        PANEL_DOMAIN=$(grep -oP '(?<=Host\(`)([^`]+)(?=`\))' "$EXISTING_STACK" 2>/dev/null | head -1 || echo "")
    fi

    while true; do
        local PROMPT_DOM="${PANEL_DOMAIN:-ex: paineltraefik.riquest.com.br}"
        read -p "  Domínio HTTPS do Painel Web [${PROMPT_DOM}]: " INPUT_PANEL_DOMAIN < /dev/tty
        local CAND_DOM="${INPUT_PANEL_DOMAIN:-$PANEL_DOMAIN}"
        CAND_DOM=$(echo "$CAND_DOM" | tr -d ' ' | tr '[:upper:]' '[:lower:]')
        if [[ "$CAND_DOM" =~ \. ]]; then
            PANEL_DOMAIN="$CAND_DOM"
            break
        fi
        erro "Domínio inválido."
    done

    PANEL_ADMIN_USER=""
    PANEL_ADMIN_EMAIL=""
    PANEL_ADMIN_PASSWORD=""

    local HAS_VOLUME=0
    docker volume inspect traefik-panel-data >/dev/null 2>&1 && HAS_VOLUME=1

    local SEED_DEFAULT="S/n"
    [ "$HAS_VOLUME" -eq 1 ] && SEED_DEFAULT="s/N"
    read -p "  Configurar usuário Master (Super Admin) inicial via env? (${SEED_DEFAULT}): " SEED_OPT < /dev/tty

    local DO_SEED=0
    if [ -z "$SEED_OPT" ]; then
        [ "$HAS_VOLUME" -eq 0 ] && DO_SEED=1
    elif [[ "$SEED_OPT" =~ ^[Ss]$ ]]; then
        DO_SEED=1
    fi

    if [ "$DO_SEED" -eq 1 ]; then
        read -p "  Usuário Master [admin]: " PANEL_ADMIN_USER < /dev/tty
        PANEL_ADMIN_USER="${PANEL_ADMIN_USER:-admin}"
        read -p "  E-mail do Master (opcional): " PANEL_ADMIN_EMAIL < /dev/tty
        while true; do
            read -s -p "  Senha do Master (mín. 6 caracteres): " PANEL_ADMIN_PASSWORD < /dev/tty; echo
            read -s -p "  Confirme a senha: " PANEL_ADMIN_PASS_CONF < /dev/tty; echo
            if [ "$PANEL_ADMIN_PASSWORD" = "$PANEL_ADMIN_PASS_CONF" ] && [ "${#PANEL_ADMIN_PASSWORD}" -ge 6 ]; then
                break
            fi
            erro "Senhas não conferem ou têm menos de 6 caracteres."
        done
    fi

    ok "Painel Web: https://${PANEL_DOMAIN} (${PANEL_IMAGE})"
}

escrever_panel_stack_yml() {
    local BASE_DIR="${1:-/root/traefik-central}"
    local ADMIN_ENV_BLOCK=""

    if [ -n "${PANEL_ADMIN_USER:-}" ] && [ -n "${PANEL_ADMIN_PASSWORD:-}" ]; then
        ADMIN_ENV_BLOCK=$(cat <<EOF
      - PANEL_ADMIN_USER=${PANEL_ADMIN_USER}
      - PANEL_ADMIN_EMAIL=${PANEL_ADMIN_EMAIL:-}
      - PANEL_ADMIN_PASSWORD=${PANEL_ADMIN_PASSWORD}
EOF
)
    fi

    cat > "$BASE_DIR/panel-stack.yml" <<EOF
version: "3.8"

services:

## --------------------------- PANEL --------------------------- ##

  traefik-panel:
    image: ${PANEL_IMAGE}

    networks:
      - traefik-central-net

    environment:
      - TZ=America/Sao_Paulo
      - TRAEFIK_DIR=/data/traefik-central
      - PANEL_DATA_DIR=/data/panel
      - TRAEFIK_STACK_NAME=traefik-central
      - TRAEFIK_SERVICE_NAME=traefik-central_traefik-central
${ADMIN_ENV_BLOCK}

    volumes:
      - /root/traefik-central:/data/traefik-central
      - traefik-panel-data:/data/panel
      - /var/run/docker.sock:/var/run/docker.sock

    deploy:
      mode: replicated
      replicas: 1
      placement:
        constraints:
          - node.role == manager
      resources:
        limits:
          cpus: "0.5"
          memory: 512M
      labels:
        - traefik.enable=true
        - traefik.http.routers.traefik-panel.rule=Host(\`${PANEL_DOMAIN}\`)
        - traefik.http.routers.traefik-panel.entrypoints=websecure
        - traefik.http.routers.traefik-panel.tls=true
        - traefik.http.routers.traefik-panel.tls.certresolver=letsencrypt
        - traefik.http.routers.traefik-panel.service=traefik-panel
        - traefik.http.services.traefik-panel.loadbalancer.server.port=8000
        - traefik.http.services.traefik-panel.loadbalancer.passHostHeader=true

## --------------------------- VOLUMES --------------------------- ##

volumes:
  traefik-panel-data:
    external: true
    name: traefik-panel-data

## --------------------------- NETWORKS --------------------------- ##

networks:
  traefik-central-net:
    external: true
    name: traefik-central-net
EOF
}

instalar_ou_atualizar_painel_web() {
    header "🌐 INSTALAR / CONFIGURAR PAINEL WEB"
    local BASE_DIR="/root/traefik-central"
    [ ! -f "$BASE_DIR/docker-compose.yml" ] && { erro "Instale o Traefik Central primeiro (opção 1)."; return 1; }

    coletar_detalhes_painel_web || return 1

    step "Preparando rede e volume..."
    docker network create --driver overlay --attachable traefik-central-net 2>/dev/null && ok "Rede criada" || info "Rede traefik-central-net já existe"
    docker volume create traefik-panel-data 2>/dev/null && ok "Volume criado" || info "Volume traefik-panel-data já existe"

    escrever_panel_stack_yml "$BASE_DIR"
    ok "panel-stack.yml gerado em $BASE_DIR/panel-stack.yml"

    construir_imagem_painel_web || return 1

    step "Fazendo deploy do Painel Web..."
    if ! docker stack deploy --resolve-image never -c "$BASE_DIR/panel-stack.yml" traefik-central-panel; then
        erro "Falha no deploy da stack traefik-central-panel."
        return 1
    fi
    forcar_atualizacao_servico_painel >/dev/null 2>&1 || true

    for i in $(seq 1 20); do
        REPLICAS=$(docker service ls --filter "name=traefik-central-panel_traefik-panel" --format "{{.Replicas}}" 2>/dev/null | head -1)
        if [ "$REPLICAS" = "1/1" ]; then
            ok "Painel Web ativo (1/1)!"
            limpar_imagens_antigas_painel
            ok "Acesse: https://${PANEL_DOMAIN}"
            info "Certifique-se de que o DNS de ${PANEL_DOMAIN} aponta para este Traefik Central."
            return 0
        fi
        sleep 1
    done
    warn "Serviço ainda iniciando. Verifique com: docker service logs traefik-central-panel_traefik-panel"
}

limpar_imagens_antigas_painel() {
    step "Limpando imagens antigas e cache de build do Painel Web..."
    docker ps -aq --filter "name=traefik-central-panel_traefik-panel" --filter "status=exited" | xargs -r docker rm >/dev/null 2>&1 || true
    docker image prune -f >/dev/null 2>&1 || true
    docker builder prune -f >/dev/null 2>&1 || true
    ok "Limpeza concluída (imagens em uso preservadas)."
}

forcar_atualizacao_servico_painel() {
    sleep 2
    local ATTEMPT
    for ATTEMPT in 1 2 3; do
        if docker service update --force --no-resolve-image traefik-central-panel_traefik-panel; then
            return 0
        fi
        warn "Swarm ainda reconciliando o serviço (tentativa ${ATTEMPT}/3)..."
        sleep 3
    done
    return 1
}

atualizar_imagem_painel_web() {
    header "🔄 ATUALIZAR PAINEL WEB (DO GITHUB)"
    local STACK_FILE="/root/traefik-central/panel-stack.yml"
    if [ ! -f "$STACK_FILE" ]; then
        warn "panel-stack.yml não encontrado. Use a opção 1 para instalar."
        return
    fi

    construir_imagem_painel_web || return 1
    sed -i 's|^\(\s*image:\s*\).*|\1traefik-central-panel:local|' "$STACK_FILE"

    step "Atualizando serviço..."
    if docker stack deploy --resolve-image never -c "$STACK_FILE" traefik-central-panel && \
        forcar_atualizacao_servico_painel; then
        for i in $(seq 1 15); do
            REPLICAS=$(docker service ls --filter "name=traefik-central-panel_traefik-panel" --format "{{.Replicas}}" 2>/dev/null | head -1)
            [ "$REPLICAS" = "1/1" ] && break
            sleep 1
        done
        limpar_imagens_antigas_painel
        ok "Painel Web atualizado!"
    else
        erro "Falha ao atualizar serviço."
    fi
}

remover_painel_web() {
    header "🗑️ REMOVER PAINEL WEB"
    read -p "  Remover a stack traefik-central-panel? (s/N): " CONF < /dev/tty
    [[ "$CONF" =~ ^[Ss]$ ]] || { warn "Cancelado."; return; }
    docker stack rm traefik-central-panel 2>/dev/null && ok "Stack removida." || warn "Stack não estava ativa."
    rm -f /root/traefik-central/panel-stack.yml
    read -p "  Remover também o volume de usuários/auditoria (traefik-panel-data)? (s/N): " REM_VOL < /dev/tty
    if [[ "$REM_VOL" =~ ^[Ss]$ ]]; then
        sleep 5
        docker volume rm traefik-panel-data 2>/dev/null && ok "Volume removido." || warn "Não foi possível remover o volume agora."
    else
        info "Volume traefik-panel-data preservado."
    fi
}

gerenciar_painel_web() {
    header "🌐 GERENCIAR PAINEL WEB"
    echo -e "  ${CYAN}1)${NC} Instalar / Reconfigurar Painel Web"
    echo -e "  ${CYAN}2)${NC} Atualizar Painel Web (rebuild do GitHub)"
    echo -e "  ${CYAN}3)${NC} Ver logs do Painel Web"
    echo -e "  ${CYAN}4)${NC} Remover Painel Web"
    echo -e "  ${CYAN}0)${NC} Voltar\n"
    read -p "Escolha: " OP_PANEL < /dev/tty
    case "$OP_PANEL" in
        1) instalar_ou_atualizar_painel_web ;;
        2) atualizar_imagem_painel_web ;;
        3) docker service logs --tail 50 traefik-central-panel_traefik-panel 2>/dev/null || warn "Logs indisponíveis." ;;
        4) remover_painel_web ;;
        0) return ;;
        *) erro "Inválido." ;;
    esac
}

# ============================================================================
# VERIFICAR STATUS DE CERTIFICADOS (opção 8)
# ============================================================================
verificar_certificados() {
    header "🔐 STATUS DOS CERTIFICADOS SSL"

    DOMINIOS_LIST=()

    # Coletar do servers.yml (servidor central)
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    if [ -f "$SERVERS_FILE" ]; then
        step "Coletando domínios do servers.yml..."
        while IFS= read -r dom; do
            DOMINIOS_LIST+=("$dom")
        done < <(grep -oP "(?<=Host\(\`)([^\`]+)(?=\`\))" "$SERVERS_FILE" 2>/dev/null || true)
    fi

    # Coletar do acme.json local (servidor destino)
    for VOL in volume_swarm_certificates traefik-certs vol_certificates; do
        MP=$(docker volume inspect "$VOL" 2>/dev/null | grep -oP '"Mountpoint": "\K[^"]+' || echo "")
        if [ -n "$MP" ] && [ -f "${MP}/acme.json" ]; then
            step "Coletando domínios do acme.json..."
            while IFS= read -r dom; do
                DOMINIOS_LIST+=("$dom")
            done < <(cat "${MP}/acme.json" 2>/dev/null | python3 -c "
import sys,json
try:
    d=json.load(sys.stdin)
    for r in d.values():
        for c in r.get('Certificates',[]):
            main=c.get('domain',{}).get('main','')
            if main: print(main)
            for s in c.get('domain',{}).get('sans',[]): print(s)
except: pass
" 2>/dev/null | sort -u || true)
        fi
    done

    if [ ${#DOMINIOS_LIST[@]} -eq 0 ]; then
        warn "Nenhum domínio encontrado para verificar."
        info "Execute no servidor Central (opção 6 lista os servidores) ou no servidor destino."
        return
    fi

    mapfile -t DOMINIOS_LIST < <(printf '%s\n' "${DOMINIOS_LIST[@]}" | sort -u)
    echo -e "\n  Verificando ${#DOMINIOS_LIST[@]} domínio(s)...\n"
    separador

    local OK=0 PADRAO=0 ERRO=0 EXPIRANDO=0

    for DOM in "${DOMINIOS_LIST[@]}"; do
        RESULT=$(echo | timeout 5 openssl s_client -connect "${DOM}:443" \
            -servername "$DOM" 2>/dev/null | \
            openssl x509 -noout -issuer -dates 2>/dev/null || echo "ERRO")

        if [ "$RESULT" = "ERRO" ] || [ -z "$RESULT" ]; then
            erro "$DOM → sem resposta"
            ERRO=$((ERRO+1))
            continue
        fi

        ISSUER=$(echo "$RESULT" | grep issuer | head -1)
        NOT_AFTER=$(echo "$RESULT" | grep notAfter | sed 's/notAfter=//')

        if echo "$ISSUER" | grep -qi "TRAEFIK DEFAULT"; then
            warn "$DOM → ⚠ CERTIFICADO PADRÃO (Let's Encrypt não obtido ainda)"
            PADRAO=$((PADRAO+1))
            continue
        fi

        if [ -n "$NOT_AFTER" ]; then
            EXPIRY_EPOCH=$(date -d "$NOT_AFTER" +%s 2>/dev/null || echo 0)
            NOW_EPOCH=$(date +%s)
            DAYS_LEFT=$(( (EXPIRY_EPOCH - NOW_EPOCH) / 86400 ))

            if [ "$DAYS_LEFT" -lt 0 ]; then
                erro "$DOM → ❌ EXPIRADO há $(( DAYS_LEFT * -1 )) dias"
                ERRO=$((ERRO+1))
            elif [ "$DAYS_LEFT" -lt 15 ]; then
                warn "$DOM → ⚠ Expira em ${DAYS_LEFT} dias!"
                EXPIRANDO=$((EXPIRANDO+1))
            else
                ok "$DOM → ✅ Válido por ${DAYS_LEFT} dias"
                OK=$((OK+1))
            fi
        fi
    done

    separador
    echo -e "\n${WHITE}${BOLD}  RESUMO:${NC}"
    ok "Válidos: $OK"
    [ "$EXPIRANDO" -gt 0 ] && warn "Expirando em breve: $EXPIRANDO — verifique renovação automática"
    [ "$PADRAO" -gt 0 ]    && warn "Certificado padrão: $PADRAO — acesse o domínio no browser para Let's Encrypt gerar o certificado"
    [ "$ERRO" -gt 0 ]      && erro "Sem resposta/expirados: $ERRO"
    separador
}

# ============================================================================
# DIAGNÓSTICO
# ============================================================================
diagnostico_sistema() {
    header "🔍 DIAGNÓSTICO DO SISTEMA"

    step "Sistema Operacional"
    [ -f /etc/os-release ] && { . /etc/os-release; ok "OS: $PRETTY_NAME"; } || warn "OS não identificado"
    ok "Arquitetura: $(uname -m)"

    step "Memória RAM"
    MEM_TOTAL=$(grep MemTotal /proc/meminfo | awk '{print int($2/1024)}')
    MEM_AVAIL=$(grep MemAvailable /proc/meminfo | awk '{print int($2/1024)}')
    [ "$MEM_AVAIL" -lt 256 ] && warn "RAM: ${MEM_AVAIL}MB / ${MEM_TOTAL}MB" || ok "RAM: ${MEM_AVAIL}MB / ${MEM_TOTAL}MB"

    step "Disco"
    DISCO_LIVRE=$(df -Pk / | awk 'NR==2 {print int($4/1024)}')
    [ "$DISCO_LIVRE" -lt 1024 ] && warn "Livre: ${DISCO_LIVRE}MB" || ok "Livre: ${DISCO_LIVRE}MB"

    step "IP"
    ok "IP local: $(hostname -I | awk '{print $1}')"

    step "Portas (80, 443, 8080)"
    for PORT in 80 443 8080; do
        USANDO=$(ss -tlnp 2>/dev/null | grep ":${PORT} " | awk '{print $NF}' | grep -oP 'pid=\K[0-9]+' | head -1)
        if [ -n "$USANDO" ]; then
            PROC=$(cat /proc/$USANDO/comm 2>/dev/null || echo "desconhecido")
            warn "Porta $PORT: em uso por $PROC"
        else
            ok "Porta $PORT: livre"
        fi
    done

    step "Docker"
    command -v docker &>/dev/null && ok "Docker: v$(docker --version | grep -oP '\d+\.\d+\.\d+' | head -1)" || warn "Docker não instalado"

    step "Docker Swarm"
    docker info 2>/dev/null | grep -q "Swarm: active" && ok "Swarm: ativo" || warn "Swarm não inicializado"

    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    if [ -f "$SERVERS_FILE" ]; then
        step "servers.yml atual"
        cat "$SERVERS_FILE" | sed 's/^/  /'
    fi
}

# ============================================================================
# DETECTAR TRAEFIK EXISTENTE
# ============================================================================
verificar_traefik_existente() {
    header "🔎 VERIFICANDO TRAEFIK(S) INSTALADOS"
    TRAEFIK_ENCONTRADO=false

    step "Stacks..."
    STACKS=$(docker stack ls 2>/dev/null | grep -i traefik | awk '{print $1}' || true)
    if [ -n "$STACKS" ]; then
        TRAEFIK_ENCONTRADO=true
        while IFS= read -r STACK; do warn "Stack: $STACK"; done <<< "$STACKS"
    else
        ok "Nenhuma stack Traefik"
    fi

    step "Containers..."
    CONTAINERS=$(docker ps -a --filter "name=traefik" --format "{{.Names}}|{{.Status}}" 2>/dev/null || true)
    if [ -n "$CONTAINERS" ]; then
        TRAEFIK_ENCONTRADO=true
        while IFS= read -r l; do warn "Container: $(echo $l | cut -d'|' -f1) | $(echo $l | cut -d'|' -f2)"; done <<< "$CONTAINERS"
    else
        ok "Nenhum container"
    fi

    step "Redes..."
    REDES=$(docker network ls --format "{{.Name}}" 2>/dev/null | grep -i traefik || true)
    [ -n "$REDES" ] && while IFS= read -r r; do info "Rede: $r"; done <<< "$REDES" || ok "Nenhuma"

    separador
    [ "$TRAEFIK_ENCONTRADO" = true ] && \
        echo -e "\n${YELLOW}⚠ Traefik detectado neste servidor.${NC}" || \
        echo -e "\n${GREEN}✔ Ambiente limpo!${NC}"
}

# ============================================================================
# MENU REMOÇÃO
# ============================================================================
menu_remocao() {
    header "🗑️ REMOÇÃO"
    echo -e "${RED}${BOLD}ATENÇÃO: Irreversível.${NC}\n"
    echo -e "  ${CYAN}1)${NC} Remover stack traefik-central"
    echo -e "  ${CYAN}2)${NC} Remover stack específica"
    echo -e "  ${CYAN}3)${NC} Remover container standalone"
    echo -e "  ${CYAN}4)${NC} Remover TUDO"
    echo -e "  ${CYAN}5)${NC} Remover binário + systemd"
    echo -e "  ${CYAN}0)${NC} Voltar\n"
    read -p "Escolha: " OPCAO_REMOVE < /dev/tty

    case "$OPCAO_REMOVE" in
        1) remover_stack "traefik-central" ;;
        2) docker stack ls; read -p "Nome: " NS < /dev/tty; remover_stack "$NS" ;;
        3) docker ps -a --filter "name=traefik" --format "{{.Names}}"; read -p "Nome: " NC_REM < /dev/tty; remover_container "$NC_REM" ;;
        4) remover_tudo ;;
        5) remover_binario_systemd ;;
        0) return ;;
        *) erro "Inválido" ;;
    esac
}

remover_stack() {
    read -p "Remover '$1'? Digite 'sim': " C < /dev/tty
    if [ "$C" = "sim" ]; then
        docker stack rm "$1" 2>/dev/null && ok "Removida" || erro "Não encontrada"
        sleep 8
        read -p "Remover redes/volumes relacionados? (s/N): " RE < /dev/tty
        if [[ "$RE" =~ ^[Ss]$ ]]; then
            docker network ls --format "{{.Name}}" | grep -i traefik | xargs -r docker network rm 2>/dev/null && ok "Redes removidas" || true
            docker volume ls --format "{{.Name}}" | grep -i traefik | xargs -r docker volume rm 2>/dev/null && ok "Volumes removidos" || true
        fi
    else
        warn "Cancelado."
    fi
}

remover_container() {
    read -p "Remover '$1'? Digite 'sim': " C < /dev/tty
    [ "$C" = "sim" ] && { docker stop "$1" 2>/dev/null || true; docker rm "$1" 2>/dev/null && ok "Removido" || erro "Erro"; } || warn "Cancelado."
}

remover_tudo() {
    read -p "Digite 'REMOVER TUDO': " C < /dev/tty
    if [ "$C" = "REMOVER TUDO" ]; then
        docker stack ls 2>/dev/null | grep -i traefik | awk '{print $1}' | xargs -r docker stack rm 2>/dev/null; sleep 10
        docker ps -a --filter "name=traefik" --format "{{.Names}}" | xargs -r docker rm -f 2>/dev/null || true
        docker network ls --format "{{.Name}}" | grep -i traefik | xargs -r docker network rm 2>/dev/null || true
        docker volume ls --format "{{.Name}}" | grep -i traefik | xargs -r docker volume rm 2>/dev/null || true
        docker images --filter "reference=traefik*" --format "{{.ID}}" | xargs -r docker rmi -f 2>/dev/null || true
        rm -rf /root/traefik-central 2>/dev/null || true
        ok "Remoção completa!"
    else
        warn "Cancelado."
    fi
}

remover_binario_systemd() {
    read -p "Remover binário + systemd? Digite 'sim': " C < /dev/tty
    if [ "$C" = "sim" ]; then
        systemctl stop traefik 2>/dev/null || true
        systemctl disable traefik 2>/dev/null || true
        rm -f /etc/systemd/system/traefik.service /usr/local/bin/traefik
        rm -rf /etc/traefik
        systemctl daemon-reload 2>/dev/null || true
        ok "Concluído!"
    else
        warn "Cancelado."
    fi
}

# ============================================================================
# DEPENDÊNCIAS
# ============================================================================
instalar_dependencias() {
    header "📦 DEPENDÊNCIAS"

    for DEP in curl openssl python3; do
        command -v $DEP &>/dev/null && ok "$DEP: OK" || {
            apt-get update -qq && apt-get install -y -qq $DEP && ok "$DEP instalado"
        }
    done

    command -v docker &>/dev/null && ok "Docker: OK" || {
        curl -fsSL https://get.docker.com | bash && ok "Docker instalado"
    }

    systemctl is-active --quiet docker || { systemctl enable docker && systemctl start docker && ok "Docker iniciado"; }

    docker info 2>/dev/null | grep -q "Swarm: active" && ok "Swarm: ativo" || {
        IP=$(hostname -I | awk '{print $1}')
        docker swarm init --advertise-addr "$IP" && ok "Swarm inicializado: $IP"
    }
}

# ============================================================================
# COLETAR CONFIGURAÇÕES
# ============================================================================
coletar_configuracoes() {
    header "⚙️ CONFIGURAÇÃO"

    while true; do
        read -p "  Domínio do dashboard: " DASH_DOMAIN < /dev/tty
        [ -n "$DASH_DOMAIN" ] && break
        erro "Obrigatório."
    done

    while true; do
        read -p "  Email Let's Encrypt: " EMAIL < /dev/tty
        [[ "$EMAIL" == *"@"*"."* ]] && break
        erro "Email inválido."
    done

    read -p "  Usuário dashboard [admin]: " DASH_USER < /dev/tty
    DASH_USER="${DASH_USER:-admin}"

    while true; do
        read -s -p "  Senha: " DASH_PASS < /dev/tty; echo
        read -s -p "  Confirme: " DASH_PASS_CONF < /dev/tty; echo
        [ "$DASH_PASS" = "$DASH_PASS_CONF" ] && [ -n "$DASH_PASS" ] && break
        erro "Senhas não conferem."
    done

    HASH=$(openssl passwd -apr1 "$DASH_PASS")
    ok "Dashboard: https://${DASH_DOMAIN}:8080"

    separador
    echo -e "\n${YELLOW}🖥️ SERVIDORES DESTINO${NC}"
    echo -e "${WHITE}O Central gera certificados e conecta aos destinos via HTTPS.${NC}\n"

    ROUTERS_HTTPS_CONFIG=""
    SERVICES_HTTPS_CONFIG=""
    SERVER_COUNT=0
    SERVERS_SUMMARY=""

    while true; do
        SERVER_COUNT=$((SERVER_COUNT + 1))
        echo -e "${BLUE}  --- Servidor $SERVER_COUNT ---${NC}"

        read -p "  Nome (ex: srv-riquest) [vazio para parar]: " SERVER_NAME < /dev/tty
        if [ -z "$SERVER_NAME" ]; then SERVER_COUNT=$((SERVER_COUNT - 1)); break; fi
        [[ ! "$SERVER_NAME" =~ ^[a-zA-Z0-9_-]+$ ]] && { erro "Nome inválido."; SERVER_COUNT=$((SERVER_COUNT - 1)); continue; }

        while true; do
            read -p "  IP (ex: 192.168.25.100): " SERVER_IP < /dev/tty
            [[ "$SERVER_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && break
            erro "IP inválido."
        done

        read -p "  Porta HTTPS do destino [443]: " SERVER_PORT < /dev/tty
        SERVER_PORT="${SERVER_PORT:-443}"

        ALL_DOMAINS=()
        while true; do
            while true; do
                read -p "  Domínio base (ex: empresa.com.br): " BASE_DOMAIN < /dev/tty
                BASE_DOMAIN=$(echo "$BASE_DOMAIN" | tr -d ' ' | tr '[:upper:]' '[:lower:]')
                [[ "$BASE_DOMAIN" =~ \. ]] && break
                erro "Inválido."
            done
            echo -e "  ${CYAN}Subdomínios para .${BASE_DOMAIN} (ex: painel n8n api):${NC}"
            while true; do
                read -p "  Subdomínios (separados por espaço): " SUBS_INPUT < /dev/tty
                [ -n "$SUBS_INPUT" ] && break
                erro "Obrigatório."
            done
            for sub in $SUBS_INPUT; do
                FULL="$(echo "$sub" | tr -d ' .' | tr '[:upper:]' '[:lower:]').${BASE_DOMAIN}"
                ALL_DOMAINS+=("$FULL")
                ok "  $FULL"
            done
            read -p "  Mais domínios base? (s/N): " MORE < /dev/tty
            [[ "$MORE" =~ ^[Ss]$ ]] || break
        done

        RULE=""
        for dom in "${ALL_DOMAINS[@]}"; do
            [ -n "$RULE" ] && RULE="${RULE} || "
            RULE="${RULE}Host(\`${dom}\`)"
        done

        ROUTERS_HTTPS_CONFIG="${ROUTERS_HTTPS_CONFIG}
    ${SERVER_NAME}:
      rule: \"${RULE}\"
      entryPoints:
        - websecure
      service: ${SERVER_NAME}-svc
      tls:
        certResolver: letsencrypt
"
        SERVICES_HTTPS_CONFIG="${SERVICES_HTTPS_CONFIG}
    ${SERVER_NAME}-svc:
      loadBalancer:
        passHostHeader: true
        serversTransport: insecure@file
        servers:
          - url: \"https://${SERVER_IP}:${SERVER_PORT}\"
"
        DOMS_STR=$(printf '%s, ' "${ALL_DOMAINS[@]}" | sed 's/, $//')
        ok "Servidor '${SERVER_NAME}': ${#ALL_DOMAINS[@]} domínio(s) → ${SERVER_IP}:${SERVER_PORT}"
        SERVERS_SUMMARY="${SERVERS_SUMMARY}\n  • ${SERVER_NAME}: ${DOMS_STR} → ${SERVER_IP}:${SERVER_PORT}"

        read -p "  Outro servidor? (s/N): " CONTINUE < /dev/tty
        [[ "$CONTINUE" =~ ^[Ss]$ ]] || break
    done

    separador
    echo -e "\n${YELLOW}🎥 GO2RTC / WEBRTC${NC}"
    echo -e "${WHITE}Opcional: publica a porta dedicada 8555 em TCP+UDP no Central.${NC}\n"

    GO2RTC_ENABLED=0
    GO2RTC_PUBLIC_PORT=8555
    GO2RTC_TARGET_PORT=8555
    GO2RTC_IP=""

    read -p "  Configurar go2rtc/WebRTC? (s/N): " ENABLE_GO2RTC < /dev/tty
    if [[ "$ENABLE_GO2RTC" =~ ^[Ss]$ ]]; then
        coletar_detalhes_go2rtc || true
    fi

    separador
    echo -e "\n${YELLOW}🖥️ RUSTDESK (HBBS + HBBR)${NC}"
    echo -e "${WHITE}Opcional: publica portas 21115-21117/TCP e 21116/UDP no Central.${NC}\n"

    RUSTDESK_ENABLED=0
    RUSTDESK_IP=""
    RUSTDESK_WEB_PORTS=0
    RUSTDESK_ALREADY_CONFIGURED=0
    CURRENT_RUSTDESK_WEB_PORTS=0

    read -p "  Configurar RustDesk (hbbs/hbbr)? (s/N): " ENABLE_RUSTDESK < /dev/tty
    if [[ "$ENABLE_RUSTDESK" =~ ^[Ss]$ ]]; then
        coletar_detalhes_rustdesk || true
    fi
}

# ============================================================================
# CRIAR ARQUIVOS
# ============================================================================
criar_arquivos() {
    header "📝 CRIANDO ARQUIVOS"

    BASE_DIR="/root/traefik-central"
    mkdir -p "$BASE_DIR/dynamic-config"

    local GO2RTC_ENTRYPOINTS=""
    local GO2RTC_PORTS=""
    if [ "${GO2RTC_ENABLED:-0}" = "1" ]; then
        GO2RTC_ENTRYPOINTS=$(cat <<EOF
      # BEGIN GO2RTC ENTRYPOINTS
      - "--entrypoints.go2rtc-tcp.address=:${GO2RTC_PUBLIC_PORT}/tcp"
      - "--entrypoints.go2rtc-udp.address=:${GO2RTC_PUBLIC_PORT}/udp"
      # END GO2RTC ENTRYPOINTS
EOF
)
        GO2RTC_PORTS=$(cat <<EOF
      # BEGIN GO2RTC PORTS
      - target: ${GO2RTC_PUBLIC_PORT}
        published: ${GO2RTC_PUBLIC_PORT}
        protocol: tcp
        mode: host
      - target: ${GO2RTC_PUBLIC_PORT}
        published: ${GO2RTC_PUBLIC_PORT}
        protocol: udp
        mode: host
      # END GO2RTC PORTS
EOF
)
    fi

    local RUSTDESK_ENTRYPOINTS=""
    local RUSTDESK_PORTS=""
    if [ "${RUSTDESK_ENABLED:-0}" = "1" ]; then
        local RUSTDESK_WEB_ENTRYPOINTS=""
        local RUSTDESK_WEB_PORTS_YAML=""
        if [ "${RUSTDESK_WEB_PORTS:-0}" = "1" ]; then
            RUSTDESK_WEB_ENTRYPOINTS=$(cat <<EOF
      - "--entrypoints.rustdesk-21118.address=:21118/tcp"
      - "--entrypoints.rustdesk-21119.address=:21119/tcp"
EOF
)
            RUSTDESK_WEB_PORTS_YAML=$(cat <<EOF
      - target: 21118
        published: 21118
        protocol: tcp
        mode: host
      - target: 21119
        published: 21119
        protocol: tcp
        mode: host
EOF
)
        fi
        RUSTDESK_ENTRYPOINTS=$(cat <<EOF
      # BEGIN RUSTDESK ENTRYPOINTS
      - "--entrypoints.rustdesk-21115.address=:21115/tcp"
      - "--entrypoints.rustdesk-21116-tcp.address=:21116/tcp"
      - "--entrypoints.rustdesk-21116-udp.address=:21116/udp"
      - "--entrypoints.rustdesk-21116-udp.udp.timeout=120s"
      - "--entrypoints.rustdesk-21117.address=:21117/tcp"
${RUSTDESK_WEB_ENTRYPOINTS}
      # END RUSTDESK ENTRYPOINTS
EOF
)
        RUSTDESK_PORTS=$(cat <<EOF
      # BEGIN RUSTDESK PORTS
      - target: 21115
        published: 21115
        protocol: tcp
        mode: host
      - target: 21116
        published: 21116
        protocol: tcp
        mode: host
      - target: 21116
        published: 21116
        protocol: udp
        mode: host
      - target: 21117
        published: 21117
        protocol: tcp
        mode: host
${RUSTDESK_WEB_PORTS_YAML}
      # END RUSTDESK PORTS
EOF
)
    fi

    cat > "$BASE_DIR/docker-compose.yml" <<EOF
version: "3.8"
services:
  traefik-central:
    image: traefik:v3.3
    command:
      - "--api.dashboard=true"
      - "--api.insecure=false"
      - "--entrypoints.web.address=:80"
      - "--entrypoints.web.http.redirections.entryPoint.to=websecure"
      - "--entrypoints.web.http.redirections.entryPoint.scheme=https"
      - "--entrypoints.websecure.address=:443"
      - "--entrypoints.dashboard.address=:8080"
${GO2RTC_ENTRYPOINTS}
${RUSTDESK_ENTRYPOINTS}
      - "--providers.swarm=true"
      - "--providers.swarm.endpoint=unix:///var/run/docker.sock"
      - "--providers.swarm.exposedbydefault=false"
      - "--providers.swarm.network=traefik-central-net"
      - "--providers.file.directory=/etc/traefik/dynamic"
      - "--providers.file.watch=true"
      - "--certificatesresolvers.letsencrypt.acme.tlschallenge=true"
      - "--certificatesresolvers.letsencrypt.acme.email=${EMAIL}"
      - "--certificatesresolvers.letsencrypt.acme.storage=/etc/traefik/certificates/acme.json"
      - "--log.level=INFO"
      - "--accesslog=true"
    volumes:
      - "/var/run/docker.sock:/var/run/docker.sock:ro"
      - "traefik-certs:/etc/traefik/certificates"
      - "./dynamic-config:/etc/traefik/dynamic:ro"
    networks:
      - traefik-central-net
    ports:
      - target: 80
        published: 80
        mode: host
      - target: 443
        published: 443
        mode: host
      - target: 8080
        published: 8080
        mode: host
${GO2RTC_PORTS}
${RUSTDESK_PORTS}
    deploy:
      mode: replicated
      replicas: 1
      placement:
        constraints:
          - node.role == manager
      labels:
        - "traefik.enable=false"
networks:
  traefik-central-net:
    external: true
volumes:
  traefik-certs:
    external: true
EOF
    ok "docker-compose.yml"

    cat > "$BASE_DIR/dynamic-config/dashboard.yml" <<EOF
http:
  routers:
    dashboard:
      rule: "Host(\`${DASH_DOMAIN}\`)"
      entryPoints: [dashboard]
      service: api@internal
      middlewares: [dashboard-redirect@file, basicauth@file]
EOF
    ok "dashboard.yml"

    cat > "$BASE_DIR/dynamic-config/middlewares.yml" <<EOF
http:
  middlewares:
    dashboard-redirect:
      redirectRegex:
        regex: "^(http|https)://([^/]+)/?\$"
        replacement: "\${1}://\${2}/dashboard/"
    basicauth:
      basicAuth:
        users:
          - "${DASH_USER}:${HASH}"
EOF
    ok "middlewares.yml"

    if [ "$SERVER_COUNT" -gt 0 ]; then
        cat > "$BASE_DIR/dynamic-config/servers.yml" <<EOF
# ============================================================================
# ROTEAMENTO - TRAEFIK CENTRAL (TLS TERMINATION)
# ============================================================================
# O Central gerencia todos os certificados Let's Encrypt.
# Tráfego para destino via HTTPS (insecureSkipVerify).
# ⚠️ Use o menu opção 5 para gerenciar servidores.
# ============================================================================

http:
  serversTransports:
    insecure:
      insecureSkipVerify: true
  routers:
${ROUTERS_HTTPS_CONFIG}
  services:
${SERVICES_HTTPS_CONFIG}
EOF
    else
        echo "# Use o menu opção 5 para adicionar servidores." > "$BASE_DIR/dynamic-config/servers.yml"
    fi
    ok "servers.yml"

    if [ "${GO2RTC_ENABLED:-0}" = "1" ]; then
        escrever_go2rtc_yml "$BASE_DIR"
        ok "go2rtc.yml"
    else
        rm -f "$BASE_DIR/dynamic-config/go2rtc.yml"
    fi

    if [ "${RUSTDESK_ENABLED:-0}" = "1" ]; then
        escrever_rustdesk_yml "$BASE_DIR"
        ok "rustdesk.yml"
    else
        rm -f "$BASE_DIR/dynamic-config/rustdesk.yml"
    fi

    info "Arquivos em: $BASE_DIR"
}

# ============================================================================
# SCRIPTS PYTHON AUXILIARES
# ============================================================================
criar_script_auxiliar() {
    cat > /tmp/traefik_add.py << 'PYADD'
import sys, re

filepath, name, ip, port, rule = \
    sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]

router = f"\n    {name}:\n      rule: \"{rule}\"\n      entryPoints:\n        - websecure\n      service: {name}-svc\n      tls:\n        certResolver: letsencrypt\n"
service = f"\n    {name}-svc:\n      loadBalancer:\n        passHostHeader: true\n        serversTransport: insecure@file\n        servers:\n          - url: \"https://{ip}:{port}\"\n"

with open(filepath, "r") as f:
    content = f.read()

has_http = bool(re.search(r"^http:", content, re.MULTILINE))

if not has_http:
    new_content = (
        "# ROTEAMENTO - TRAEFIK CENTRAL (TLS TERMINATION)\n\n"
        "http:\n  serversTransports:\n    insecure:\n      insecureSkipVerify: true\n  routers:\n" + router + "\n  services:\n" + service + "\n"
    )
    with open(filepath, "w") as f:
        f.write(new_content)
else:
    content = re.sub(r"(  routers:)(.*?)(  services:)", lambda m: f"{m.group(1)}{m.group(2)}{router}{m.group(3)}", content, count=1, flags=re.DOTALL)
    content = content.rstrip() + "\n" + service
    with open(filepath, "w") as f:
        f.write(content)
print("OK")
PYADD

    cat > /tmp/traefik_remove.py << 'PYREMOVE'
import sys, re
filepath, name = sys.argv[1], sys.argv[2]
with open(filepath, "r") as f:
    lines = f.readlines()
result = []
skip = False
for line in lines:
    if re.match(rf"^    {re.escape(name)}(-svc)?:\s*$", line):
        skip = True; continue
    if skip:
        stripped = line.rstrip()
        if stripped == "" or (len(stripped) - len(stripped.lstrip()) > 4): continue
        else: skip = False
    if not skip:
        result.append(line)
content = "".join(result)
if not re.search(r"^    [a-zA-Z]", content, re.MULTILINE):
    content = "# Nenhum servidor configurado. Use o menu opção 5.\n"
else:
    content = re.sub(r"\n{3,}", "\n\n", content)
with open(filepath, "w") as f:
    f.write(content)
print(f"Servidor '{name}' removido.")
PYREMOVE

    # Regenera tls.domains (1 cert por dominio) de todos os routers com
    # certResolver: letsencrypt, usando os dominios da propria rule.
    # Isso da a "fila" de emissoes independentes (um dominio problematico
    # nao bloqueia os demais, ex.: atras de Cloudflare).
    cat > /tmp/traefik_sync_domains.py << 'PYDOMAINS'
import sys, re, socket

flags = [a for a in sys.argv[1:] if a.startswith('--')]
KEEP_ALL = '--keep-all' in flags
f = [a for a in sys.argv[1:] if not a.startswith('--')][0]
c = open(f).read()

# 1. Extrair todos os domínios dos routers
routers = {}
for match in re.finditer(
    r'    (\S+):\n      rule: "([^"]+)"', c, re.MULTILINE | re.DOTALL
):
    name = match.group(1)
    if name.endswith('-svc') or name in ('insecure',):
        continue
    domains = re.findall(r'Host\(`([^`]+)`\)', match.group(2))
    if domains:
        routers[name] = sorted(set(domains))

if not routers:
    print("Nenhum router encontrado.")
    sys.exit(0)

# 2. Verificar DNS de todos os domínios (aceita CNAME)
bad_domains = {}
for rname, doms in routers.items():
    bad = []
    for dom in doms:
        try:
            # Tenta resolver A/AAAA ou CNAME (getaddrinfo resolve CNAME automaticamente)
            socket.getaddrinfo(dom, 80, socket.AF_INET)
        except socket.gaierror:
            bad.append(dom)
    if bad:
        bad_domains[rname] = bad

# 3. Remover domínios sem DNS do servers.yml (exceto com --keep-all)
if bad_domains and KEEP_ALL:
    print("Domínios sem DNS detectados (mantidos via --keep-all):")
    for rname, bad in bad_domains.items():
        for d in bad:
            print(f"  ⚠ {d} (router '{rname}') — certificado sairá quando o DNS existir")
    bad_domains = {}
if bad_domains:
    print("Domínios sem DNS detectados. Corrigindo...")
    for rname, bad in bad_domains.items():
        good = [d for d in routers[rname] if d not in bad]
        if not good:
            print(f"⚠ Router '{rname}' ficaria vazio. Removendo router...")
            # Remover router inteiro
            c = re.sub(
                rf'    {re.escape(rname)}:.*?(?=\n    [a-zA-Z0-9_-]+:|\n  services:|\Z)',
                '', c, flags=re.DOTALL
            )
            # Remover serviço correspondente
            c = re.sub(
                rf'    {re.escape(rname)}-svc:.*?(?=\n    [a-zA-Z0-9_-]+:|\n$)',
                '', c, flags=re.DOTALL
            )
        else:
            # Atualizar regra do router
            new_rule = " || ".join(f"Host(`{d}`)" for d in good)
            c = re.sub(
                rf'(    {re.escape(rname)}:\n      rule: )"[^"]*"',
                lambda m: f'{m.group(1)}"{new_rule}"', c
            )
            print(f"  ✔ Router '{rname}': removidos {len(bad)} domínio(s) sem DNS")

# 4. Regenerar tls.domains
block_re = re.compile(
    r'^    ([a-zA-Z0-9_-]+):\n(.*?)(?=^    [a-zA-Z0-9_-]+:|^  services:|\Z)',
    re.MULTILINE | re.DOTALL,
)

def fix(m):
    name, block = m.group(1), m.group(2)
    if "      rule:" not in block or "certResolver: letsencrypt" not in block:
        return m.group(0)
    mrule = re.search(r'      rule: "([^"]*)"', block)
    if not mrule:
        return m.group(0)
    doms = re.findall(r"Host\(`([^`]+)`\)", mrule.group(1))
    if not doms:
        return m.group(0)
    new_domains = "        domains:\n" + "".join(f"          - main: {d}\n" for d in doms)
    marker = "        certResolver: letsencrypt\n"
    idx = block.find(marker)
    if idx < 0:
        return m.group(0)
    prefix = block[: idx + len(marker)]
    return f"    {name}:\n" + prefix + new_domains

out = block_re.sub(fix, c)
out = re.sub(r"(\n  services:)", r"\n\1", out, count=1)

# 5. Salvar e limpar
out = re.sub(r"\n{3,}", "\n\n", out)
open(f, "w").write(out)
print("tls.domains atualizado")
PYDOMAINS
}

# ============================================================================
# DEPLOY
# ============================================================================
fazer_deploy() {
    header "🚀 DEPLOY"
    criar_script_auxiliar

    step "Rede traefik-central-net..."
    docker network create --driver overlay --attachable traefik-central-net 2>/dev/null && ok "Criada" || warn "Já existe"

    step "Volume traefik-certs..."
    docker volume create traefik-certs 2>/dev/null && ok "Criado" || warn "Já existe"

    step "Deploy..."
    docker stack deploy -c /root/traefik-central/docker-compose.yml traefik-central
    ok "Deploy iniciado!"

    step "Aguardando (20s)..."
    for i in $(seq 1 20); do echo -ne "  ${CYAN}[$i/20]${NC}\r"; sleep 1; done; echo
}

# ============================================================================
# PÓS-INSTALAÇÃO
# ============================================================================
verificar_pos_instalacao() {
    header "✅ VERIFICAÇÃO"
    docker stack ls | grep traefik-central && ok "Stack ativa" || erro "Stack não encontrada!"
    REPLICAS=$(docker service ls --filter "name=traefik-central_traefik-central" --format "{{.Replicas}}" 2>/dev/null || echo "0/0")
    [[ "$REPLICAS" == "1/1" ]] && ok "Serviço: $REPLICAS ✔" || warn "Serviço: $REPLICAS"
    for PORT in 80 443 8080; do
        ss -tlnp | grep -q ":${PORT} " && ok "Porta $PORT: ok" || warn "Porta $PORT: aguarde"
    done
    if [ "${GO2RTC_ENABLED:-0}" = "1" ]; then
        ss -tlnp | grep -q ":${GO2RTC_PUBLIC_PORT} " && ok "Porta ${GO2RTC_PUBLIC_PORT}/TCP: ok" || warn "Porta ${GO2RTC_PUBLIC_PORT}/TCP: aguarde"
        ss -ulnp | grep -q ":${GO2RTC_PUBLIC_PORT} " && ok "Porta ${GO2RTC_PUBLIC_PORT}/UDP: ok" || warn "Porta ${GO2RTC_PUBLIC_PORT}/UDP: aguarde"
    fi
    if [ "${RUSTDESK_ENABLED:-0}" = "1" ]; then
        for PORT in 21115 21116 21117; do
            ss -tlnp | grep -q ":${PORT} " && ok "Porta ${PORT}/TCP: ok" || warn "Porta ${PORT}/TCP: aguarde"
        done
        ss -ulnp | grep -q ":21116 " && ok "Porta 21116/UDP: ok" || warn "Porta 21116/UDP: aguarde"
        if [ "${RUSTDESK_WEB_PORTS:-0}" = "1" ]; then
            for PORT in 21118 21119; do
                ss -tlnp | grep -q ":${PORT} " && ok "Porta ${PORT}/TCP: ok" || warn "Porta ${PORT}/TCP: aguarde"
            done
        fi
    fi
}

# ============================================================================
# RESUMO
# ============================================================================
resumo_final() {
    header "📋 INSTALAÇÃO CONCLUÍDA"
    echo -e "\n${GREEN}${BOLD}🎉 TRAEFIK CENTRAL INSTALADO!${NC}\n"
    separador
    echo -e "  ${WHITE}Dashboard:${NC} https://${DASH_DOMAIN}:8080 (${DASH_USER})"
    [ "$SERVER_COUNT" -gt 0 ] && echo -e "\n  ${WHITE}Servidores:${NC}${SERVERS_SUMMARY}"
    separador
    echo -e "\n  ${GREEN}✅ Certificados Let's Encrypt gerenciados pelo Central${NC}"
    echo -e "  ${WHITE}Os servidores destino NÃO precisam de nenhuma configuração SSL.${NC}"
    echo -e "  ${WHITE}Use a opção 7 para verificar o status dos certificados.${NC}"
    if [ "${GO2RTC_ENABLED:-0}" = "1" ]; then
        echo -e "  ${WHITE}go2rtc/WebRTC:${NC} porta ${GO2RTC_PUBLIC_PORT}/TCP+UDP → ${GO2RTC_IP}:${GO2RTC_TARGET_PORT}"
    fi
    if [ "${RUSTDESK_ENABLED:-0}" = "1" ]; then
        local RUSTDESK_PORTS_SUMMARY="21115-21117/TCP + 21116/UDP"
        [ "${RUSTDESK_WEB_PORTS:-0}" = "1" ] && RUSTDESK_PORTS_SUMMARY="21115-21119/TCP + 21116/UDP"
        echo -e "  ${WHITE}RustDesk:${NC} ${RUSTDESK_PORTS_SUMMARY} → ${RUSTDESK_IP}"
    fi
    separador
    echo -e "\n${BLUE}================================================================${NC}"
    echo -e "${GREEN}${BOLD}  ✅ PRONTO!${NC}"
    echo -e "${BLUE}================================================================${NC}\n"
}

# ============================================================================
# GARANTIR servers.yml
# ============================================================================
garantir_servers_yml() {
    local F="/root/traefik-central/dynamic-config/servers.yml"
    [ -f "$F" ] && return
    warn "servers.yml não encontrado. Recriando..."
    mkdir -p "/root/traefik-central/dynamic-config"
    echo "# Use o menu opção 5 para adicionar servidores." > "$F"
    ok "servers.yml recriado."
}

# ============================================================================
# ADICIONAR SERVIDOR
# ============================================================================
adicionar_servidor() {
    header "➕ ADICIONAR SERVIDOR"
    criar_script_auxiliar
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    garantir_servers_yml

    while true; do
        read -p "  Nome (ex: srv-riquest): " SERVER_NAME < /dev/tty
        [ -z "$SERVER_NAME" ] && { erro "Obrigatório."; continue; }
        [[ ! "$SERVER_NAME" =~ ^[a-zA-Z0-9_-]+$ ]] && { erro "Inválido."; continue; }
        grep -q "^    ${SERVER_NAME}:" "$SERVERS_FILE" 2>/dev/null && { erro "Já existe!"; continue; }
        break
    done

    while true; do
        read -p "  IP (ex: 192.168.25.100): " SERVER_IP < /dev/tty
        [[ "$SERVER_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && break
        erro "IP inválido."
    done

    read -p "  Porta HTTPS do destino [443]: " SERVER_PORT < /dev/tty
    SERVER_PORT="${SERVER_PORT:-443}"

    read -p "  Testar conectividade? (S/n): " T < /dev/tty
    if [[ ! "$T" =~ ^[Nn]$ ]]; then
        if ! timeout 3 bash -c "</dev/tcp/$SERVER_IP/$SERVER_PORT" 2>/dev/null; then
            erro "Sem resposta de $SERVER_IP:$SERVER_PORT"
            read -p "Continuar? (s/N): " C < /dev/tty
            [[ "$C" =~ ^[Ss]$ ]] || return
        else
            ok "Porta $SERVER_PORT: OK"
        fi
    fi

    ALL_DOMAINS=()
    echo -e "\n  ${WHITE}O Central gera os certificados. Informe todos os domínios deste servidor.${NC}\n"

    # Validação de DNS para todos os domínios antes de adicionar
    step "Verificando DNS dos domínios..."

    while true; do
        while true; do
            read -p "  Domínio base (ex: empresa.com.br): " BASE_DOMAIN < /dev/tty
            BASE_DOMAIN=$(echo "$BASE_DOMAIN" | tr -d ' ' | tr '[:upper:]' '[:lower:]')
            [[ "$BASE_DOMAIN" =~ \. ]] && break
            erro "Inválido."
        done
        echo -e "  ${CYAN}Subdomínios para .${BASE_DOMAIN} (ex: painel n8n api):${NC}"
        while true; do
            read -p "  Subdomínios (separados por espaço): " SUBS_INPUT < /dev/tty
            [ -n "$SUBS_INPUT" ] && break
            erro "Obrigatório."
        done
        for sub in $SUBS_INPUT; do
            FULL="$(echo "$sub" | tr -d ' .' | tr '[:upper:]' '[:lower:]').${BASE_DOMAIN}"
            ALL_DOMAINS+=("$FULL"); ok "  $FULL"
        done
        read -p "  Mais domínios base? (s/N): " M < /dev/tty
        [[ "$M" =~ ^[Ss]$ ]] || break
    done

    # Verificar DNS dos domínios (avisa, não bloqueia — o subdomínio pode
    # ser criado no DNS depois; o Traefik emite o cert quando existir)
    step "Verificando DNS dos domínios..."
    DOMS_SEM_DNS=()
    for dom in "${ALL_DOMAINS[@]}"; do
        if ! python3 -c "import socket,sys; socket.getaddrinfo(sys.argv[1], None)" "$dom" 2>/dev/null; then
            DOMS_SEM_DNS+=("$dom")
        fi
    done

    if [ ${#DOMS_SEM_DNS[@]} -gt 0 ]; then
        warn "Domínios SEM DNS público válido no momento:"
        for dom in "${DOMS_SEM_DNS[@]}"; do
            warn "  ⚠ $dom"
        done
        warn "Serão adicionados mesmo assim, mas o certificado Let's Encrypt"
        warn "só será emitido quando o DNS existir. (Opção 8 revalida depois.)"
    else
        ok "Todos os domínios têm DNS válido."
    fi

    RULE=""
    for dom in "${ALL_DOMAINS[@]}"; do
        [ -n "$RULE" ] && RULE="${RULE} || "
        RULE="${RULE}Host(\`${dom}\`)"
    done

    separador
    info "Servidor: $SERVER_NAME → $SERVER_IP:$SERVER_PORT"
    echo -e "  ${WHITE}Domínios (${#ALL_DOMAINS[@]}):${NC}"
    for dom in "${ALL_DOMAINS[@]}"; do echo -e "    ${CYAN}→${NC} $dom"; done

    read -p "  Confirmar? (s/N): " CONF < /dev/tty
    [[ "$CONF" =~ ^[Ss]$ ]] || { warn "Cancelado."; return; }

    cp "$SERVERS_FILE" "${SERVERS_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    limpar_backups
    python3 /tmp/traefik_add.py "$SERVERS_FILE" "$SERVER_NAME" "$SERVER_IP" \
            "$SERVER_PORT" "$RULE"
    python3 /tmp/traefik_sync_domains.py --keep-all "$SERVERS_FILE"
    ok "Servidor '${SERVER_NAME}' adicionado com ${#ALL_DOMAINS[@]} domínio(s)!"
    sincronizar_certificados
}

# ============================================================================
# SINCRONIZAR CERTIFICADOS (auto-refresh após mudanças)
# ============================================================================
sincronizar_certificados() {
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    local ACME_JSON="/etc/traefik/certificates/acme.json"
    local CONTAINER=$(docker ps -q --filter "name=traefik-central" 2>/dev/null | head -1)

    [ -z "$CONTAINER" ] && { warn "Container não encontrado."; return; }

    # Backup do acme.json antes de sincronizar
    step "Fazendo backup do acme.json..."
    local ACME_BACKUP_DIR="/root/traefik-central/backups"
    local ACME_BACKUP="$ACME_BACKUP_DIR/acme.json.bak.$(date +%Y%m%d_%H%M%S)"
    mkdir -p "$ACME_BACKUP_DIR"
    docker exec "$CONTAINER" sh -c "cat /etc/traefik/certificates/acme.json" > "$ACME_BACKUP" 2>/dev/null && { ok "Backup: $ACME_BACKUP"; limpar_backups; } || warn "Não foi possível fazer backup do acme.json"

    step "Verificando certificados vs domínios..."

    python3 - "$SERVERS_FILE" "$CONTAINER" << 'PYSYNC'
import sys, subprocess, json, re

servers_file = sys.argv[1]
container = sys.argv[2]

# Extrair domínios por router do servers.yml
with open(servers_file) as f:
    content = f.read()

routers = {}
for match in re.finditer(r'    (\S+):\n      rule: "([^"]+)"', content):
    name = match.group(1)
    if name.endswith('-svc') or name == 'insecure':
        continue
    domains = re.findall(r'Host\(`([^`]+)`\)', match.group(2))
    if domains:
        routers[name] = sorted(domains)

if not routers:
    print("  Nenhum router encontrado."); sys.exit(0)

# Ler acme.json do container
try:
    result = subprocess.run(
        ['docker', 'exec', container, 'cat', '/etc/traefik/certificates/acme.json'],
        capture_output=True, text=True, timeout=10
    )
    acme = json.loads(result.stdout)
    certs = acme.get('letsencrypt', {}).get('Certificates', [])
except:
    print("  ⚠ Não foi possível ler acme.json"); sys.exit(0)

# Comparar domínios
needs_refresh = []
for router_name, router_doms in routers.items():
    main_dom = router_doms[0]
    found_cert = None
    for c in certs:
        if c.get('domain', {}).get('main') == main_dom:
            found_cert = c
            break
        sans = c.get('domain', {}).get('sans', [])
        if main_dom in sans:
            found_cert = c
            break

    if not found_cert:
        print(f"  ⚠ {router_name}: sem certificado → será gerado automaticamente")
        continue

    cert_doms = [found_cert['domain']['main']] + found_cert['domain'].get('sans', [])
    cert_doms_set = set(cert_doms)
    router_doms_set = set(router_doms)

    if router_doms_set != cert_doms_set:
        missing = router_doms_set - cert_doms_set
        extra = cert_doms_set - router_doms_set
        if missing:
            print(f"  ⚠ {router_name}: {len(missing)} domínio(s) novo(s): {', '.join(missing)}")
            print(f"     → O Traefik vai adicioná-los automaticamente ao certificado existente.")
        if extra:
            print(f"  ℹ {router_name}: {len(extra)} domínio(s) extra(s) no certificado: {', '.join(extra)}")
            print(f"     → Serão mantidos para compatibilidade.")
    else:
        print(f"  ✅ {router_name}: {len(router_doms)} domínio(s) — certificado OK")

# Não remover certs desatualizados! O Traefik v3+ adiciona SANs automaticamente
if needs_refresh:
    print(f"\n  ℹ {len(needs_refresh)} router(s) com novos domínios detectados.")
    print("     O Traefik vai adicioná-los aos certificados existentes automaticamente.")
else:
    print("\n  ✅ Todos os certificados estão sincronizados!")
PYSYNC

    # O Traefik v3+ adiciona SANs automaticamente, então não precisamos forçar restart
    ok "O Traefik vai adicionar os novos domínios aos certificados existentes automaticamente."
    info "Aguarde alguns minutos para o Let's Encrypt emitir os novos certificados."
}

# ============================================================================
# SELECIONAR SERVIDOR
# ============================================================================
selecionar_servidor() {
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    ROUTERS=$(grep -E "^    [a-zA-Z0-9_-]+:$" "$SERVERS_FILE" 2>/dev/null | \
        grep -v "\-svc:" | grep -v "^    insecure:" | \
        sed 's/://g' | sed 's/^[[:space:]]*//' | sed 's/[[:space:]]*$//' || true)
    [ -z "$ROUTERS" ] && { warn "Nenhum servidor."; SERVER_NAME_SEL=""; return 1; }

    mapfile -t SRV_ARRAY <<< "$ROUTERS"
    echo -e "\n  ${YELLOW}${1:-Selecione:}${NC}\n"
    local i=1
    for srv in "${SRV_ARRAY[@]}"; do
        srv=$(echo "$srv" | tr -d ' ')
        RULE=$(grep -A1 "^    ${srv}:" "$SERVERS_FILE" | grep "rule:" | \
            sed -E 's/Host\(`//g; s/`\)//g; s/ \|\| /, /g; s/rule: "//g; s/"$//g' | xargs || echo "?")
        echo -e "  ${CYAN}${i})${NC} ${WHITE}${srv}${NC} — ${BLUE}${RULE}${NC}"
        i=$((i+1))
    done
    echo -e "  ${CYAN}0)${NC} Cancelar\n"

    while true; do
        read -p "  Escolha: " SEL < /dev/tty
        [ "$SEL" = "0" ] && { SERVER_NAME_SEL=""; return 1; }
        [[ "$SEL" =~ ^[0-9]+$ ]] && [ "$SEL" -ge 1 ] && [ "$SEL" -le "${#SRV_ARRAY[@]}" ] && break
        erro "Inválido."
    done
    SERVER_NAME_SEL=$(echo "${SRV_ARRAY[$((SEL-1))]}" | tr -d ' ')
    ok "Selecionado: $SERVER_NAME_SEL"
}

# ============================================================================
# ADICIONAR DOMÍNIO
# ============================================================================
adicionar_dominio() {
    header "🌐 ADICIONAR DOMÍNIO"
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    garantir_servers_yml
    criar_script_auxiliar
    selecionar_servidor "Qual servidor?" || return
    SERVER_NAME="$SERVER_NAME_SEL"

    SERVER_NAME=$(echo "$SERVER_NAME_SEL" | tr -d ' ')
    RULE_LINE=$(grep -A1 "^    ${SERVER_NAME}:" "$SERVERS_FILE" | grep "rule:" || echo "")
    mapfile -t EXISTING_DOMS < <(
        echo "$RULE_LINE" | grep -oP "(?<=Host\(\`)([^\`]+)(?=\`\))" || true)

    if [ ${#EXISTING_DOMS[@]} -eq 0 ]; then
        warn "Não foi possível extrair domínios de '${SERVER_NAME}'. Verifique o servers.yml."
        return
    fi

    echo -e "\n  ${WHITE}Domínios atuais de '${SERVER_NAME}':${NC}"
    for d in "${EXISTING_DOMS[@]}"; do info "  $d"; done
    echo

    # Extrair domínios base únicos (tudo após o primeiro segmento)
    mapfile -t BASE_ARRAY < <(
        printf "%s\n" "${EXISTING_DOMS[@]}" | python3 -c "
import sys
bases = set()
for line in sys.stdin:
    parts = line.strip().split('.')
    if len(parts) >= 2:
        bases.add('.'.join(parts[1:]))
for b in sorted(bases): print(b)
" || true)

    if [ ${#BASE_ARRAY[@]} -eq 0 ]; then
        warn "Não foi possível extrair domínios base."
        return
    fi

    echo -e "  ${YELLOW}Selecione o domínio base para os novos subdomínios:${NC}\n"
    local i=1
    for base in "${BASE_ARRAY[@]}"; do
        echo -e "  ${CYAN}${i})${NC} ${WHITE}.${base}${NC}"
        i=$((i+1))
    done
    echo -e "  ${CYAN}${i})${NC} Outro domínio base (digitar manualmente)\n"

    while true; do
        read -p "  Base [1-${i}]: " SEL_BASE < /dev/tty
        [[ "$SEL_BASE" =~ ^[0-9]+$ ]] && [ "$SEL_BASE" -ge 1 ] && [ "$SEL_BASE" -le "$i" ] && break
        erro "Inválido."
    done

    NEW_DOMAINS_LIST=()
    if [ "$SEL_BASE" -eq "$i" ]; then
        while true; do
            read -p "  Dominio base (ex: outrodominio.com.br): " NEW_BASE < /dev/tty
            NEW_BASE=$(echo "$NEW_BASE" | tr -d ' ' | tr '[:upper:]' '[:lower:]')
            [[ "$NEW_BASE" =~ \. ]] && break
            erro "Dominio invalido."
        done
        echo -e "  ${CYAN}Subdominios para ${WHITE}.${NEW_BASE}${NC} ${BLUE}(separados por espaco):${NC}"
        echo -e "  ${WHITE}Ex: painel api n8n typebot${NC}"
        while true; do
            read -p "  Subdominios: " SUBS < /dev/tty
            [ -n "$SUBS" ] && break
            erro "Informe pelo menos um."
        done
        for sub in $SUBS; do
            NEW_DOMAINS_LIST+=("$(echo "$sub" | tr -d ' .').${NEW_BASE}")
        done
    else
        CHOSEN_BASE="${BASE_ARRAY[$((SEL_BASE-1))]}"
        echo -e "  ${CYAN}Subdominios para ${WHITE}.${CHOSEN_BASE}${NC} ${BLUE}(separados por espaco):${NC}"
        echo -e "  ${WHITE}Ex: painel api n8n typebot${NC}"
        while true; do
            read -p "  Subdominios: " SUBS < /dev/tty
            [ -n "$SUBS" ] && break
            erro "Informe pelo menos um."
        done
        for sub in $SUBS; do
            NEW_DOMAINS_LIST+=("$(echo "$sub" | tr -d ' .').${CHOSEN_BASE}")
        done
    fi

    ADDED=()
    for dom in "${NEW_DOMAINS_LIST[@]}"; do
        local F=false
        for e in "${EXISTING_DOMS[@]}"; do [ "$e" = "$dom" ] && F=true && break; done
        $F || ADDED+=("$dom")
    done
    [ ${#ADDED[@]} -eq 0 ] && { warn "Já existem."; return; }

    # Verificar DNS dos novos domínios (avisa, não bloqueia)
    step "Verificando DNS dos novos domínios..."
    ADDED_SEM_DNS=()
    for dom in "${ADDED[@]}"; do
        if ! python3 -c "import socket,sys; socket.getaddrinfo(sys.argv[1], None)" "$dom" 2>/dev/null; then
            ADDED_SEM_DNS+=("$dom")
        fi
    done
    if [ ${#ADDED_SEM_DNS[@]} -gt 0 ]; then
        warn "Domínios SEM DNS público válido no momento:"
        for dom in "${ADDED_SEM_DNS[@]}"; do warn "  ⚠ $dom"; done
        warn "Serão adicionados, mas o certificado só sai quando o DNS existir."
    else
        ok "Todos os novos domínios têm DNS válido."
    fi

    ALL_FINAL=("${EXISTING_DOMS[@]}" "${ADDED[@]}")
    echo -e "\n  ${GREEN}Adicionando:${NC}"; for d in "${ADDED[@]}"; do ok "  $d"; done

    read -p "  Confirmar? (s/N): " CONF < /dev/tty
    [[ "$CONF" =~ ^[Ss]$ ]] || { warn "Cancelado."; return; }

    RULE=""
    for dom in "${ALL_FINAL[@]}"; do
        [ -n "$RULE" ] && RULE="${RULE} || "
        RULE="${RULE}Host(\`${dom}\`)"
    done

    cp "$SERVERS_FILE" "${SERVERS_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    limpar_backups
    python3 - "$SERVERS_FILE" "$SERVER_NAME" "$RULE" << 'PY'
import sys, re
f, s, r = sys.argv[1], sys.argv[2], sys.argv[3]
c = open(f).read()
c = re.sub(rf'(    {re.escape(s)}:\n      rule: )"[^"]*"', lambda m: f'{m.group(1)}"{r}"', c)
open(f, 'w').write(c); print("OK")
PY
    python3 /tmp/traefik_sync_domains.py --keep-all "$SERVERS_FILE"
    ok "Domínios adicionados!"; sincronizar_certificados
}

# ============================================================================
# REMOVER DOMÍNIO
# ============================================================================
remover_dominio() {
    header "🗑️ REMOVER DOMÍNIO"
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    garantir_servers_yml
    criar_script_auxiliar
    selecionar_servidor "Servidor?" || return
    SERVER_NAME="$SERVER_NAME_SEL"

    mapfile -t DOM_ARRAY < <(
        grep -A1 "^    ${SERVER_NAME}:" "$SERVERS_FILE" | \
        grep -oP "(?<=Host\(\`)([^\`]+)(?=\`\))" || true)

    [ ${#DOM_ARRAY[@]} -eq 0 ] && { erro "Sem domínios."; return; }
    [ ${#DOM_ARRAY[@]} -eq 1 ] && { warn "Só 1 domínio. Use 'Remover servidor'."; return; }

    local i=1
    for dom in "${DOM_ARRAY[@]}"; do echo -e "  ${CYAN}${i})${NC} $dom"; i=$((i+1)); done
    echo -e "  ${CYAN}0)${NC} Cancelar"

    while true; do
        read -p "  Qual? " SEL < /dev/tty
        [ "$SEL" = "0" ] && { warn "Cancelado."; return; }
        [[ "$SEL" =~ ^[0-9]+$ ]] && [ "$SEL" -ge 1 ] && [ "$SEL" -le "${#DOM_ARRAY[@]}" ] && break
        erro "Inválido."
    done

    DOM_R="${DOM_ARRAY[$((SEL-1))]}"
    read -p "  Remover '$DOM_R'? (s/N): " C < /dev/tty
    [[ "$C" =~ ^[Ss]$ ]] || { warn "Cancelado."; return; }

    NEW_HOST=""
    for dom in "${DOM_ARRAY[@]}"; do
        [ "$dom" = "$DOM_R" ] && continue
        [ -n "$NEW_HOST" ] && NEW_HOST="${NEW_HOST} || "
        NEW_HOST="${NEW_HOST}Host(\`${dom}\`)"
    done

    cp "$SERVERS_FILE" "${SERVERS_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    limpar_backups
    python3 - "$SERVERS_FILE" "$SERVER_NAME" "$NEW_HOST" << 'PY'
import sys, re
f, s, nh = sys.argv[1], sys.argv[2], sys.argv[3]
c = open(f).read()
c = re.sub(rf'(    {re.escape(s)}:\n      rule: )"[^"]*"', lambda m: f'{m.group(1)}"{nh}"', c)
open(f, 'w').write(c); print("OK")
PY
    python3 /tmp/traefik_sync_domains.py "$SERVERS_FILE"
    ok "'$DOM_R' removido!"; sincronizar_certificados
}

# ============================================================================
# REMOVER SERVIDOR
# ============================================================================
remover_servidor() {
    header "➖ REMOVER SERVIDOR"
    criar_script_auxiliar
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    garantir_servers_yml
    selecionar_servidor "Remover qual?" || return
    SERVER_NAME="$SERVER_NAME_SEL"
    read -p "  Digite 'sim': " C < /dev/tty
    [ "$C" != "sim" ] && { warn "Cancelado."; return; }
    cp "$SERVERS_FILE" "${SERVERS_FILE}.bak.$(date +%Y%m%d_%H%M%S)"
    limpar_backups
    python3 /tmp/traefik_remove.py "$SERVERS_FILE" "$SERVER_NAME"
    ok "'$SERVER_NAME' removido!"; verificar_logs_recentes 6
}

# ============================================================================
# LISTAR SERVIDORES
# ============================================================================
listar_servidores() {
    header "📋 SERVIDORES"
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    garantir_servers_yml

    mapfile -t SRV_NAMES < <(grep -E "^    [a-zA-Z0-9_-]+:$" "$SERVERS_FILE" 2>/dev/null | \
        grep -v "\-svc:" | grep -v "^    insecure:" | \
        sed 's/://g' | sed 's/^[[:space:]]*//' | sed 's/[[:space:]]*$//' || true)

    if [ ${#SRV_NAMES[@]} -gt 0 ]; then
        for r in "${SRV_NAMES[@]}"; do
            r=$(echo "$r" | tr -d ' ')
            URL=$(grep -A3 "^    ${r}-svc:" "$SERVERS_FILE" | grep "url:" | \
                grep -oP '(?<=url: ")[^"]+' || echo "?")
            RULE_LINE=$(grep -A1 "^    ${r}:" "$SERVERS_FILE" | grep "rule:" || echo "")
            DOMS=$(echo "$RULE_LINE" | grep -oP '(?<=Host\(`)([^`]+)(?=`\))' | tr '\n' ',' | sed 's/,$//' || echo "?")
            COUNT=$(echo "$RULE_LINE" | grep -oP '(?<=Host\(`)([^`]+)(?=`\))' | wc -l || echo 0)
            echo -e "  ${GREEN}✔ ${r}${NC}"
            info "  Destino: $URL"
            info "  Domínios ($COUNT): $DOMS"
            info "  TLS: certResolver=letsencrypt (Central)"
            echo
        done
    else
        warn "Nenhum servidor configurado."
    fi

    local GO2RTC_FILE="/root/traefik-central/dynamic-config/go2rtc.yml"
    local RUSTDESK_FILE="/root/traefik-central/dynamic-config/rustdesk.yml"
    if [ -f "$GO2RTC_FILE" ]; then
        local GO2RTC_PUB=$(grep -oP '(?<=Porta publicada no Central: )\d+' "$GO2RTC_FILE" 2>/dev/null | head -1 || echo "8555")
        local GO2RTC_DST=$(grep -oP '(?<=address: ")[^"]+' "$GO2RTC_FILE" 2>/dev/null | head -1 || echo "?")
        echo -e "  ${GREEN}✔ go2rtc (TCP/UDP)${NC}"
        info "  Porta ${GO2RTC_PUB}/TCP+UDP → ${GO2RTC_DST}"
        echo
    fi
    if [ -f "$RUSTDESK_FILE" ]; then
        local RD_IP=$(grep -oP '(?<=address: ")[0-9.]+' "$RUSTDESK_FILE" 2>/dev/null | head -1 || echo "?")
        local RD_PORTS="21115-21117/TCP + 21116/UDP"
        grep -q "rustdesk-21118:" "$RUSTDESK_FILE" 2>/dev/null && RD_PORTS="21115-21119/TCP + 21116/UDP"
        echo -e "  ${GREEN}✔ RustDesk (TCP/UDP)${NC}"
        info "  Portas ${RD_PORTS} → ${RD_IP}"
        echo
    fi
}
# ============================================================================
# MENU GERENCIAR
# ============================================================================
menu_gerenciar_servidores() {
    header "🖥️ GERENCIAR SERVIDORES"
    echo -e "  ${CYAN}1)${NC} Vincular novo servidor"
    echo -e "  ${CYAN}2)${NC} Adicionar domínio"
    echo -e "  ${CYAN}3)${NC} Remover domínio"
    echo -e "  ${CYAN}4)${NC} Remover servidor completo"
    echo -e "  ${CYAN}5)${NC} Configurar go2rtc / WebRTC"
    echo -e "  ${CYAN}6)${NC} Configurar RustDesk (hbbs/hbbr)"
    echo -e "  ${CYAN}0)${NC} Voltar\n"
    read -p "Escolha: " OPCAO_SERV < /dev/tty
    case "$OPCAO_SERV" in
        1) criar_script_auxiliar; adicionar_servidor ;;
        2) adicionar_dominio ;;
        3) remover_dominio ;;
        4) criar_script_auxiliar; remover_servidor ;;
        5) gerenciar_go2rtc ;;
        6) gerenciar_rustdesk ;;
        0) return ;;
        *) erro "Inválido." ;;
    esac
}

# ============================================================================
# DIAGNÓSTICO E CORREÇÃO AUTOMÁTICA (opção 8)
# ============================================================================
diagnosticar_e_corrigir() {
    header "🔧 DIAGNÓSTICO E CORREÇÃO AUTOMÁTICA"
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    [ ! -f "$SERVERS_FILE" ] && { warn "servers.yml não encontrado."; return; }

    step "1️⃣  Verificando DNS de todos os domínios..."
    echo

    # Fase 1: Diagnóstico DNS via Python
    PY_OUT=$(python3 << 'PYCHECK'
import os, re, socket, json

servers_file = "/root/traefik-central/dynamic-config/servers.yml"

with open(servers_file) as f:
    content = f.read()

routers = {}
for match in re.finditer(r'    (\S+):\n      rule: "([^\"]+)"', content):
    name = match.group(1)
    if name.endswith('-svc') or name in ('insecure',):
        continue
    domains = re.findall(r'Host\(`([^`]+)`\)', match.group(2))
    if domains:
        routers[name] = sorted(set(domains))

if not routers:
    print("ERRO:Nenhum router encontrado.")
    exit(1)

results = []
all_ok = True
for rname in sorted(routers.keys()):
    for dom in routers[rname]:
        try:
            socket.getaddrinfo(dom, 80, socket.AF_INET)
            results.append(f"OK:{rname}:{dom}")
        except socket.gaierror:
            results.append(f"NOK:{rname}:{dom}")
            all_ok = False

if all_ok:
    print("ALL_OK")
else:
    for r in results:
        print(r)
    # Lista de remoções (última seção para o bash parsear)
    print("---PROBLEMAS---")
    for rname in sorted(routers.keys()):
        bad = [d for d in routers[rname] if any(
            r.startswith(f"NOK:{rname}:{d}") for r in results
        )]
        if bad:
            remaining = [d for d in routers[rname] if d not in bad]
            if remaining:
                new_rule = " || ".join(f"Host(`{d}`)" for d in remaining)
                print(f"FIX:{rname}:{new_rule}")
                for d in bad:
                    print(f"REM:{rname}:{d}")
            else:
                print(f"SKIP:{rname}:router ficaria vazio")
PYCHECK
)
    PY_EXIT=$?

    if [ "$PY_EXIT" -ne 0 ]; then
        erro "Erro no diagnóstico: $(echo \"$PY_OUT\" | head -1)"
        return
    fi

    if echo "$PY_OUT" | grep -q "^ALL_OK"; then
        ok "Todos os domínios têm DNS válido! Nada a corrigir."
        step "2️⃣  Verificando certificados expirados no acme.json..."
        # Também verificar certs expirados
        sincronizar_certificados
        return
    fi

    # Mostrar problemas encontrados
    echo -e "\n  ${YELLOW}Domínios com problema de DNS (NXDOMAIN):${NC}\n"
    PROBLEMAS=()
    while IFS= read -r line; do
        [[ "$line" == ---* ]] && break
        if [[ "$line" == NOK:* ]]; then
            ROUTER=$(echo "$line" | cut -d: -f2)
            DOM=$(echo "$line" | cut -d: -f3)
            echo -e "  ${RED}✖${NC} ${WHITE}${DOM}${NC} → ${YELLOW}sem DNS (NXDOMAIN)${NC} ${CYAN}[router: ${ROUTER}]${NC}"
            PROBLEMAS+=("$DOM")
        fi
    done <<< "$PY_OUT"

    echo -e "\n  ${#PROBLEMAS[@]} domínio(s) com DNS inválido encontrado(s)."
    echo -e "  ${WHITE}O Let's Encrypt NÃO consegue emitir certificados para domínios sem DNS,${NC}"
    echo -e "  ${WHITE}e isso BLOQUEIA a renovação de TODOS os domínios do mesmo router.${NC}"

    echo
    read -p "  🔧 Remover automaticamente os domínios sem DNS? (s/N): " CONFIRM < /dev/tty
    [[ ! "$CONFIRM" =~ ^[Ss]$ ]] && { warn "Cancelado."; return; }

    # Fase 2: Aplicar correções
    step "2️⃣  Aplicando correções..."
    local BACKUP_FILE="${SERVERS_FILE}.bak.diag.$(date +%Y%m%d_%H%M%S)"
    cp "$SERVERS_FILE" "$BACKUP_FILE"
    ok "Backup: $BACKUP_FILE"
    limpar_backups

    # Aplicar remoções
    while IFS= read -r line; do
        [[ "$line" == ---* ]] && break
        if [[ "$line" == FIX:* ]]; then
            ROUTER=$(echo "$line" | cut -d: -f2)
            NEW_RULE=$(echo "$line" | cut -d: -f3-)
            ok "Router '$ROUTER': atualizando regra..."
            python3 - "$SERVERS_FILE" "$ROUTER" "$NEW_RULE" << 'PYFIX'
import sys, re
f, r, nr = sys.argv[1], sys.argv[2], sys.argv[3]
c = open(f).read()
c = re.sub(rf'(    {re.escape(r)}:\n      rule: )"[^"]*"', lambda m: f'{m.group(1)}"{nr}"', c)
open(f, 'w').write(c)
print("OK")
PYFIX
        fi
    done <<< "$PY_OUT"

    # Mostrar o que foi removido
    echo
    while IFS= read -r line; do
        [[ "$line" == REM:* ]] && {
            DOM=$(echo "$line" | cut -d: -f3)
            warn "  ✗ $DOM removido"
        }
    done <<< "$PY_OUT"

    echo
    step "3️⃣  Sincronizando certificados..."
    sincronizar_certificados

    echo -e "\n${GREEN}✅ Diagnóstico e correção concluídos!${NC}"
    info "Execute a opção 7 novamente para verificar o status dos certificados."
}

# ============================================================================
# MENU PRINCIPAL
# ============================================================================
menu_principal() {
    clear
    echo -e "${BLUE}================================================================${NC}"
    echo -e "${GREEN}${BOLD}     🚀 TRAEFIK CENTRAL — TLS TERMINATION (v1.2.0)${NC}"
    echo -e "${BLUE}================================================================${NC}"
    echo -e "${CYAN}  Certificados Let's Encrypt gerenciados pelo Central${NC}"
    echo -e "${WHITE}  Servidores destino recebem apenas HTTP (sem alterações)${NC}"
    echo -e "${BLUE}----------------------------------------------------------------${NC}\n"
    echo -e "  ${CYAN}1)${NC} ${WHITE}Instalar Traefik Central${NC}"
    echo -e "  ${CYAN}2)${NC} ${WHITE}Diagnóstico do sistema${NC}"
    echo -e "  ${CYAN}3)${NC} ${WHITE}Verificar Traefik(s) instalados${NC}"
    echo -e "  ${CYAN}4)${NC} ${RED}Remover Traefik instalado${NC}"
    echo -e "  ${CYAN}5)${NC} ${GREEN}Gerenciar servidores/domínios${NC}"
    echo -e "  ${CYAN}6)${NC} ${WHITE}Listar servidores configurados${NC}"
    echo -e "  ${CYAN}7)${NC} ${CYAN}🔐 Verificar status dos certificados SSL${NC}"
    echo -e "  ${CYAN}8)${NC} ${GREEN}🔧 Diagnosticar e corrigir certificados${NC}"
    echo -e "  ${CYAN}9)${NC} ${YELLOW}🧹 Limpar backups antigos (manter 5)${NC}"
    echo -e "  ${CYAN}10)${NC} ${CYAN}⚡ Aplicar fila de certificados (1 cert por domínio)${NC}"
    echo -e "  ${CYAN}11)${NC} ${RED}🔍 Listar domínios com DNS inválido${NC}"
    echo -e "  ${CYAN}12)${NC} ${BLUE}🌐 Gerenciar Painel Web (Instalar / Atualizar / Remover)${NC}"
    echo -e "  ${CYAN}0)${NC} ${WHITE}Sair${NC}\n"
    separador
    read -p "Escolha: " OPCAO_MENU < /dev/tty
    echo
}

# ============================================================================
# LISTAR DOMÍNIOS COM DNS INVÁLIDO (opção 11)
# ============================================================================
listar_dominios_sem_dns() {
    header "🔍 LISTAR DOMÍNIOS COM DNS INVÁLIDO"
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    [ ! -f "$SERVERS_FILE" ] && { warn "servers.yml não encontrado."; return; }

    step "Verificando DNS de todos os domínios..."
    echo

    # Extrair domínios e routers
    local HAS_INVALID=0
    while IFS= read -r line; do
        if [[ "$line" =~ Host\(\`([^\`]+)\`\) ]]; then
            DOM="${BASH_REMATCH[1]}"
            # Verificar DNS (aceita A/AAAA ou CNAME)
            TARGET=$(dig +short @8.8.8.8 "$DOM" 2>/dev/null | head -1)
            if [ -z "$TARGET" ]; then
                erro "$DOM → sem DNS (NXDOMAIN)"
                HAS_INVALID=1
            else
                ok "$DOM → DNS OK (IP: $TARGET)"
            fi
        fi
    done < "$SERVERS_FILE"

    if [ "$HAS_INVALID" -eq 0 ]; then
        ok "Todos os domínios têm DNS válido!"
    else
        info "Use a opção 8 para corrigir automaticamente."
    fi
}

# ============================================================================
# DIAGNÓSTICO RÁPIDO (para opção 10)
# ============================================================================
diagnostico_sistema_rapido() {
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    [ ! -f "$SERVERS_FILE" ] && { echo "ERRO:Nenhum servers.yml"; return 1; }

    # Verificar DNS de todos os domínios
    local ALL_OK=true
    while IFS= read -r line; do
        if [[ "$line" =~ Host\(\`([^\`]+)\`\) ]]; then
            DOM="${BASH_REMATCH[1]}"
            # Verificar DNS (aceita A/AAAA ou CNAME)
            TARGET=$(dig +short @8.8.8.8 "$DOM" 2>/dev/null | head -1)
            if [ -z "$TARGET" ]; then
                echo "NOK:$DOM"
                ALL_OK=false
            fi
        fi
    done < "$SERVERS_FILE"

    if $ALL_OK; then
        echo "ALL_OK"
    fi
}


# ============================================================================
# APLICAR FILA DE CERTIFICADOS (1 cert por domínio)
# ============================================================================
aplicar_fila_certificados() {
    header "⚡ APLICAR FILA DE CERTIFICADOS (1 cert por domínio)"
    local SERVERS_FILE="/root/traefik-central/dynamic-config/servers.yml"
    garantir_servers_yml
    criar_script_auxiliar

    # 1. Primeiro, executar diagnóstico e correção automática (opção 8)
    step "Verificando e corrigindo domínios sem DNS..."
    
    # Executar diagnóstico e capturar se houve correções
    local DIAG_OUTPUT
    DIAG_OUTPUT=$(diagnostico_sistema_rapido)
    
    if echo "$DIAG_OUTPUT" | grep -q "ALL_OK"; then
        ok "Todos os domínios têm DNS válido! Nada a corrigir."
        info "A fila de certificados já está otimizada."
        return
    fi

    step "Backup do servers.yml..."
    cp "$SERVERS_FILE" "${SERVERS_FILE}.bak.fila.$(date +%Y%m%d_%H%M%S)"
    limpar_backups

    step "Regenerando tls.domains de todos os routers..."
    if python3 /tmp/traefik_sync_domains.py "$SERVERS_FILE"; then
        ok "tls.domains aplicado. Cada domínio passa a ter certificado próprio (fila)."
    else
        erro "Falha ao regenerar tls.domains."
        return
    fi

    read -p "  Reiniciar o Traefik agora p/ aplicar? (S/n): " R < /dev/tty
    if [[ ! "$R" =~ ^[Nn]$ ]]; then
        step "Reiniciando Traefik..."
        docker service update --force traefik-central_traefik-central
        ok "Reiniciado. Verifique os novos certificados na opção 7."
    else
        info "Aplicado. Reinicie depois com: docker service update --force traefik-central_traefik-central"
    fi
}

# ============================================================================
# MAIN
# ============================================================================
verificar_root

while true; do
    menu_principal
    case "$OPCAO_MENU" in
        1)
            diagnostico_sistema; pausar
            verificar_traefik_existente
            if [ "${TRAEFIK_ENCONTRADO:-false}" = true ]; then
                read -p "Traefik detectado. Continuar? (s/N): " CONT < /dev/tty
                [[ "$CONT" =~ ^[Ss]$ ]] || { warn "Cancelado."; pausar; continue; }
            fi
            pausar
            instalar_dependencias
            coletar_configuracoes
            criar_arquivos
            fazer_deploy
            verificar_pos_instalacao
            resumo_final
            echo
            read -p "  Instalar Painel Web (interface gráfica multiusuário)? (S/n): " INSTALL_PANEL < /dev/tty
            if [[ ! "$INSTALL_PANEL" =~ ^[Nn]$ ]]; then
                instalar_ou_atualizar_painel_web
            fi
            ;;
        2)
            diagnostico_sistema
            echo -e "\n  ${CYAN}1)${NC} Ver logs  ${CYAN}0)${NC} Voltar"
            read -p "Escolha: " OPT_LOG < /dev/tty
            [ "$OPT_LOG" = "1" ] && { verificar_logs_recentes 50; }
            pausar
            ;;
        3) verificar_traefik_existente; pausar ;;
        4) verificar_traefik_existente; menu_remocao; pausar ;;
        5) criar_script_auxiliar; menu_gerenciar_servidores; pausar ;;
        6) listar_servidores; pausar ;;
        7) verificar_certificados; pausar ;;
        8) diagnosticar_e_corrigir; pausar ;;
        9) limpar_backups 5 verbose; pausar ;;
        10) aplicar_fila_certificados; pausar ;;
        11) listar_dominios_sem_dns; pausar ;;
        12) gerenciar_painel_web; pausar ;;
        0) echo -e "\n${GREEN}Até mais!${NC}\n"; exit 0 ;;
        *) erro "Inválido."; sleep 2 ;;
    esac
done
