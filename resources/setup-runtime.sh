#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly ACTION="${1:-}"
readonly INSTALL_ID="${2:-}"
readonly NETWORK_MODE="${3:-}"
readonly PROXY_HOST="${4:-}"
readonly PROXY_PORT="${5:-}"
readonly DOCKER_FINGERPRINT="9DC858229FC7DD38854AE2D88D81803C0EBFCD88"
readonly MANAGED_USER="sub2api"
readonly OWNERSHIP_DIR="/etc/sub2api-desktop"
readonly OWNERSHIP_MARKER="$OWNERSHIP_DIR/managed-install-id"
readonly SETUP_LOCK_DIR="/run/lock/sub2api-desktop"
readonly SETUP_LOCK_FILE="$SETUP_LOCK_DIR/setup-runtime.lock"
readonly DOCKER_PROXY_DROPIN_DIR="/etc/systemd/system/docker.service.d"
readonly DOCKER_PROXY_DROPIN="$DOCKER_PROXY_DROPIN_DIR/90-sub2api-desktop-proxy.conf"
readonly DOCKER_PROXY_MARKER="# SUB2API_DESKTOP_DOCKER_PROXY_V1"
readonly BASE_PACKAGES=(
  bash ca-certificates coreutils curl diffutils findutils gawk gnupg grep
  iproute2 mawk sed socat util-linux
)
readonly DOCKER_PACKAGES=(
  containerd.io docker-buildx-plugin docker-ce docker-ce-cli docker-compose-plugin
)

TEMP_FILES=()

emit() {
  local key="$1"
  local value="$2"
  printf '@@SETUP@@%s\t%s\n' "$key" "$value"
}

cleanup() {
  local file
  for file in "${TEMP_FILES[@]:-}"; do
    [[ -n "$file" ]] && rm -f -- "$file"
  done
}
trap cleanup EXIT

fail() {
  emit result error
  emit code "$1"
  exit "${2:-1}"
}

trap 'fail unexpected-runtime-error 90' ERR

private_ipv4() {
  local first second third fourth
  IFS=. read -r first second third fourth <<<"$1"
  [[ "$first" =~ ^[0-9]{1,3}$ && "$second" =~ ^[0-9]{1,3}$ && "$third" =~ ^[0-9]{1,3}$ && "$fourth" =~ ^[0-9]{1,3}$ ]] || return 1
  first=$((10#$first))
  second=$((10#$second))
  third=$((10#$third))
  fourth=$((10#$fourth))
  (( first <= 255 && second <= 255 && third <= 255 && fourth <= 255 )) || return 1
  (( first == 10 )) \
    || (( first == 172 && second >= 16 && second <= 31 )) \
    || (( first == 192 && second == 168 ))
}

[[ $# -eq 5 ]] || fail invalid-arguments 64
case "$ACTION" in
  claim-ownership|verify-ownership|probe|initialize-distro|enable-systemd|install-base-tools|install-docker-engine|configure-docker-user|start-and-verify-docker|configure-docker-daemon-proxy|verify-network) ;;
  *) fail unsupported-action 64 ;;
esac
[[ "$INSTALL_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] \
  || fail invalid-managed-install-id 64
case "$NETWORK_MODE" in
  direct)
    [[ "$PROXY_HOST" == "none" && "$PROXY_PORT" == "0" ]] || fail invalid-network-context 64
    ;;
  clash)
    [[ "$PROXY_HOST" == "127.0.0.1" ]] || private_ipv4 "$PROXY_HOST" || fail invalid-network-context 64
    [[ "$PROXY_PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$PROXY_PORT >= 1 && 10#$PROXY_PORT <= 65535 )) \
      || fail invalid-network-context 64
    ;;
  *) fail invalid-network-context 64 ;;
esac

# Setup never inherits a stale proxy from the user's shell or WSL environment.
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy
PROXY_URL=""
CURL_NETWORK_ARGS=(--noproxy '*')
APT_NETWORK_ARGS=(
  -o "Acquire::http::Proxy=DIRECT"
  -o "Acquire::https::Proxy=DIRECT"
)
if [[ "$NETWORK_MODE" == "clash" ]]; then
  PROXY_URL="http://$PROXY_HOST:$((10#$PROXY_PORT))"
  CURL_NETWORK_ARGS=(--proxy "$PROXY_URL")
  APT_NETWORK_ARGS=(
    -o "Acquire::http::Proxy=$PROXY_URL"
    -o "Acquire::https::Proxy=$PROXY_URL"
  )
fi

[[ "$(id -u)" == "0" ]] || fail root-required 77
[[ -r /etc/os-release ]] || fail os-release-missing 65

# shellcheck disable=SC1091
. /etc/os-release
DISTRO_ID="${ID:-}"
DISTRO_VERSION="${VERSION_ID:-}"
DISTRO_CODENAME="${VERSION_CODENAME:-}"
ARCHITECTURE="$(dpkg --print-architecture 2>/dev/null || true)"

case "$DISTRO_ID:$DISTRO_VERSION" in
  ubuntu:24.04|debian:12|debian:13) ;;
  *) fail unsupported-distro 65 ;;
esac
[[ "$ARCHITECTURE" == "amd64" ]] || fail unsupported-architecture 65
[[ "$DISTRO_CODENAME" =~ ^[a-z][a-z0-9-]{1,31}$ ]] || fail invalid-distro-codename 65

emit distroId "$DISTRO_ID"
emit distroVersion "$DISTRO_VERSION"

command_ready() {
  command -v "$1" >/dev/null 2>&1
}

all_commands_ready() {
  local name
  for name in "$@"; do
    command_ready "$name" || return 1
  done
}

setup_lock_directory_safe() {
  [[ -d "$SETUP_LOCK_DIR" && ! -L "$SETUP_LOCK_DIR" ]] \
    && [[ "$(stat -c '%u:%g' -- "$SETUP_LOCK_DIR" 2>/dev/null || true)" == "0:0" ]] \
    && [[ "$(stat -c '%a' -- "$SETUP_LOCK_DIR" 2>/dev/null || true)" == "700" ]]
}

setup_lock_file_safe() {
  [[ -f "$SETUP_LOCK_FILE" && ! -L "$SETUP_LOCK_FILE" ]] \
    && [[ "$(stat -c '%u:%g' -- "$SETUP_LOCK_FILE" 2>/dev/null || true)" == "0:0" ]] \
    && [[ "$(stat -c '%a' -- "$SETUP_LOCK_FILE" 2>/dev/null || true)" == "600" ]]
}

acquire_setup_lock() {
  local candidate=""

  command_ready flock || fail setup-lock-unavailable 75
  if [[ -e "$SETUP_LOCK_DIR" || -L "$SETUP_LOCK_DIR" ]]; then
    setup_lock_directory_safe || fail setup-lock-unavailable 75
  else
    install -d -m 0700 -o root -g root -- "$SETUP_LOCK_DIR" \
      || fail setup-lock-unavailable 75
    setup_lock_directory_safe || fail setup-lock-unavailable 75
  fi

  if [[ ! -e "$SETUP_LOCK_FILE" && ! -L "$SETUP_LOCK_FILE" ]]; then
    candidate="$(mktemp "$SETUP_LOCK_DIR/.setup-runtime.lock.XXXXXX")" \
      || fail setup-lock-unavailable 75
    TEMP_FILES+=("$candidate")
    chown root:root "$candidate" && chmod 0600 "$candidate" \
      || fail setup-lock-unavailable 75
    # A hard-link create is atomic and never replaces a lock another process opened.
    if ln -- "$candidate" "$SETUP_LOCK_FILE" 2>/dev/null; then
      rm -f -- "$candidate"
    elif [[ ! -e "$SETUP_LOCK_FILE" && ! -L "$SETUP_LOCK_FILE" ]]; then
      fail setup-lock-unavailable 75
    fi
  fi
  setup_lock_file_safe || fail setup-lock-unavailable 75
  exec 9<>"$SETUP_LOCK_FILE" || fail setup-lock-unavailable 75
  setup_lock_file_safe || fail setup-lock-unavailable 75
  flock -n 9 || fail setup-action-busy 75
}

ownership_directory_safe() {
  [[ -d "$OWNERSHIP_DIR" && ! -L "$OWNERSHIP_DIR" ]] \
    && [[ "$(stat -c '%u' -- "$OWNERSHIP_DIR" 2>/dev/null || true)" == "0" ]] \
    && [[ "$(stat -c '%a' -- "$OWNERSHIP_DIR" 2>/dev/null || true)" == "700" ]]
}

ownership_marker_safe() {
  [[ -f "$OWNERSHIP_MARKER" && ! -L "$OWNERSHIP_MARKER" ]] \
    && [[ "$(stat -c '%u' -- "$OWNERSHIP_MARKER" 2>/dev/null || true)" == "0" ]] \
    && [[ "$(stat -c '%a' -- "$OWNERSHIP_MARKER" 2>/dev/null || true)" == "600" ]] \
    && [[ "$(stat -c '%s' -- "$OWNERSHIP_MARKER" 2>/dev/null || true)" =~ ^([1-9][0-9]?|100)$ ]]
}

ownership_marker_value() {
  ownership_marker_safe || return 1
  tr -d '\r\n' <"$OWNERSHIP_MARKER"
}

verify_ownership() {
  if [[ ! -e "$OWNERSHIP_DIR" && ! -L "$OWNERSHIP_DIR" ]]; then
    fail managed-distro-ownership-marker-missing 78
  fi
  ownership_directory_safe || fail managed-distro-ownership-marker-invalid 78
  if [[ ! -e "$OWNERSHIP_MARKER" && ! -L "$OWNERSHIP_MARKER" ]]; then
    fail managed-distro-ownership-marker-missing 78
  fi
  ownership_marker_safe || fail managed-distro-ownership-marker-invalid 78
  [[ "$(ownership_marker_value)" == "$INSTALL_ID" ]] \
    || fail managed-distro-ownership-marker-mismatch 78
  emit ownershipMatches true
}

claim_ownership() {
  local temp_file
  if [[ -e "$OWNERSHIP_DIR" || -L "$OWNERSHIP_DIR" ]]; then
    ownership_directory_safe || fail managed-distro-ownership-marker-conflict 78
  else
    install -d -m 0700 -o root -g root -- "$OWNERSHIP_DIR" \
      || fail managed-distro-ownership-marker-write-failed 78
  fi
  if [[ -e "$OWNERSHIP_MARKER" || -L "$OWNERSHIP_MARKER" ]]; then
    ownership_marker_safe || fail managed-distro-ownership-marker-conflict 78
    [[ "$(ownership_marker_value)" == "$INSTALL_ID" ]] \
      || fail managed-distro-ownership-marker-conflict 78
    emit ownershipMatches true
    return 0
  fi
  temp_file="$(mktemp "$OWNERSHIP_DIR/.managed-install-id.XXXXXX")" \
    || fail managed-distro-ownership-marker-write-failed 78
  TEMP_FILES+=("$temp_file")
  printf '%s\n' "$INSTALL_ID" >"$temp_file" \
    || fail managed-distro-ownership-marker-write-failed 78
  chown root:root "$temp_file" && chmod 0600 "$temp_file" \
    || fail managed-distro-ownership-marker-write-failed 78
  mv -f -- "$temp_file" "$OWNERSHIP_MARKER" \
    || fail managed-distro-ownership-marker-write-failed 78
  verify_ownership
}

read_ini_value() {
  local section="$1"
  local key="$2"
  [[ -r /etc/wsl.conf ]] || return 0
  awk -v wanted_section="$section" -v wanted_key="$key" '
    function trim(value) {
      sub(/^[[:space:]]+/, "", value)
      sub(/[[:space:]]+$/, "", value)
      return value
    }
    /^[[:space:]]*\[/ {
      current = $0
      gsub(/^[[:space:]]*\[|\][[:space:]]*$/, "", current)
      in_section = (tolower(current) == tolower(wanted_section))
      next
    }
    in_section && index($0, "=") {
      split($0, parts, "=")
      candidate = trim(parts[1])
      if (tolower(candidate) == tolower(wanted_key)) {
        value = substr($0, index($0, "=") + 1)
        print trim(value)
        exit
      }
    }
  ' /etc/wsl.conf
}

write_ini_value() {
  local section="$1"
  local key="$2"
  local value="$3"
  local source_file="/etc/wsl.conf"
  local temp_file
  temp_file="$(mktemp /etc/wsl.conf.sub2api.XXXXXX)"
  TEMP_FILES+=("$temp_file")
  [[ -e "$source_file" ]] || : >"$source_file"
  awk -v wanted_section="$section" -v wanted_key="$key" -v wanted_value="$value" '
    BEGIN { in_section = 0; section_seen = 0; key_written = 0 }
    function section_name(line, value) {
      value = line
      gsub(/^[[:space:]]*\[|\][[:space:]]*$/, "", value)
      return tolower(value)
    }
    function key_name(line, value) {
      value = line
      sub(/=.*/, "", value)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
      return tolower(value)
    }
    /^[[:space:]]*\[/ {
      if (in_section && !key_written) {
        print wanted_key "=" wanted_value
        key_written = 1
      }
      in_section = (section_name($0) == tolower(wanted_section))
      if (in_section) section_seen = 1
      print
      next
    }
    in_section && index($0, "=") && key_name($0) == tolower(wanted_key) {
      if (!key_written) print wanted_key "=" wanted_value
      key_written = 1
      next
    }
    { print }
    END {
      if (in_section && !key_written) {
        print wanted_key "=" wanted_value
        key_written = 1
      }
      if (!section_seen) {
        print ""
        print "[" wanted_section "]"
        print wanted_key "=" wanted_value
      }
    }
  ' "$source_file" >"$temp_file"
  chmod 0644 "$temp_file"
  mv -f -- "$temp_file" "$source_file"
}

normal_users() {
  awk -F: '$3 >= 1000 && $3 < 60000 && $1 != "nobody" { print $1 }' /etc/passwd
}

target_user() {
  local configured
  local candidates
  local count
  configured="$(read_ini_value user default || true)"
  if [[ -n "$configured" ]]; then
    id "$configured" >/dev/null 2>&1 || return 1
    [[ "$(id -u "$configured" 2>/dev/null || printf '0')" -ge 1000 && "$(id -u "$configured" 2>/dev/null || printf '0')" -lt 60000 ]] || return 1
    printf '%s\n' "$configured"
    return 0
  fi
  candidates="$(normal_users)"
  count="$(printf '%s\n' "$candidates" | awk 'NF { count++ } END { print count + 0 }')"
  [[ "$count" == "1" ]] || return 1
  printf '%s\n' "$candidates" | awk 'NF { print; exit }'
}

is_initialized() {
  target_user >/dev/null 2>&1
}

initialize_distro() {
  local candidates
  local count
  local user
  if is_initialized; then
    user="$(target_user)"
    [[ -n "$(read_ini_value user default || true)" ]] || write_ini_value user default "$user"
    return 0
  fi
  candidates="$(normal_users)"
  count="$(printf '%s\n' "$candidates" | awk 'NF { count++ } END { print count + 0 }')"
  [[ "$count" == "0" ]] || fail ambiguous-linux-users 66
  getent group "$MANAGED_USER" >/dev/null 2>&1 || groupadd --system "$MANAGED_USER"
  id "$MANAGED_USER" >/dev/null 2>&1 || useradd --create-home --gid "$MANAGED_USER" --shell /bin/bash "$MANAGED_USER"
  passwd --lock "$MANAGED_USER" >/dev/null 2>&1 || true
  write_ini_value user default "$MANAGED_USER"
}

systemd_configured() {
  [[ "$(read_ini_value boot systemd | tr '[:upper:]' '[:lower:]')" == "true" ]]
}

systemd_running() {
  [[ "$(ps -p 1 -o comm= 2>/dev/null | tr -d '[:space:]')" == "systemd" ]] \
    && timeout 8 systemctl is-system-running >/dev/null 2>&1
}

base_tools_ready() {
  all_commands_ready bash curl find flock gawk grep ip sed sha256sum socat timeout
}

docker_engine_ready() {
  command_ready docker \
    && dpkg-query -W -f='${Status}' docker-ce 2>/dev/null | grep -Fxq 'install ok installed' \
    && docker compose version --short 2>/dev/null | grep -Eq '^v?2\.'
}

docker_user_configured() {
  local user
  user="$(target_user 2>/dev/null || true)"
  [[ -n "$user" ]] && id -nG "$user" 2>/dev/null | tr ' ' '\n' | grep -Fxq docker
}

docker_ready() {
  systemd_running \
    && systemctl is-active --quiet docker \
    && timeout 12 docker info >/dev/null 2>&1 \
    && timeout 12 docker compose version >/dev/null 2>&1
}

docker_proxy_directory_safe() {
  local mode
  mode="$(stat -c '%a' -- "$DOCKER_PROXY_DROPIN_DIR" 2>/dev/null || true)"
  [[ -d "$DOCKER_PROXY_DROPIN_DIR" && ! -L "$DOCKER_PROXY_DROPIN_DIR" ]] \
    && [[ "$(stat -c '%u' -- "$DOCKER_PROXY_DROPIN_DIR" 2>/dev/null || true)" == "0" ]] \
    && [[ "$mode" =~ ^[0-7]{3,4}$ ]] \
    && (( (8#$mode & 0022) == 0 ))
}

docker_proxy_config_owned() {
  local mode proxy_url proxy_host proxy_port
  local -a lines=()
  mode="$(stat -c '%a' -- "$DOCKER_PROXY_DROPIN" 2>/dev/null || true)"
  [[ -f "$DOCKER_PROXY_DROPIN" && ! -L "$DOCKER_PROXY_DROPIN" ]] \
    && [[ "$(stat -c '%u' -- "$DOCKER_PROXY_DROPIN" 2>/dev/null || true)" == "0" ]] \
    && [[ "$mode" =~ ^0?[46][04][04]$ ]] || return 1
  mapfile -t lines <"$DOCKER_PROXY_DROPIN" || return 1
  [[ "${#lines[@]}" -eq 5 ]] \
    && [[ "${lines[0]}" == "$DOCKER_PROXY_MARKER" ]] \
    && [[ "${lines[1]}" == "[Service]" ]] \
    && [[ "${lines[4]}" == 'Environment="NO_PROXY=localhost,127.0.0.1,::1"' ]] \
    || return 1
  [[ "${lines[2]}" == 'Environment="HTTP_PROXY=http://'*'"' ]] || return 1
  proxy_url="${lines[2]#Environment=\"HTTP_PROXY=http://}"
  proxy_url="${proxy_url%\"}"
  [[ "${lines[2]}" == "Environment=\"HTTP_PROXY=http://$proxy_url\"" ]] || return 1
  [[ "${lines[3]}" == "Environment=\"HTTPS_PROXY=http://$proxy_url\"" ]] || return 1
  proxy_host="${proxy_url%:*}"
  proxy_port="${proxy_url##*:}"
  [[ "$proxy_host:$proxy_port" == "$proxy_url" ]] || return 1
  { [[ "$proxy_host" == "127.0.0.1" ]] || private_ipv4 "$proxy_host"; } \
    && valid_port "$proxy_port"
}

render_docker_proxy_config() {
  local target="$1"
  cat >"$target" <<EOF
$DOCKER_PROXY_MARKER
[Service]
Environment="HTTP_PROXY=$PROXY_URL"
Environment="HTTPS_PROXY=$PROXY_URL"
Environment="NO_PROXY=localhost,127.0.0.1,::1"
EOF
}

restore_docker_proxy_config() {
  local backup="$1" had_previous="$2" restore_temp=""
  if [[ "$had_previous" == true ]]; then
    [[ -f "$backup" ]] || return 1
    if [[ -e "$DOCKER_PROXY_DROPIN" || -L "$DOCKER_PROXY_DROPIN" ]]; then
      docker_proxy_config_owned || return 1
    fi
    restore_temp="$(mktemp "$DOCKER_PROXY_DROPIN_DIR/.sub2api-proxy-restore.XXXXXX")" || return 1
    TEMP_FILES+=("$restore_temp")
    cp -- "$backup" "$restore_temp" && chown root:root "$restore_temp" && chmod 0644 "$restore_temp" \
      && mv -f -- "$restore_temp" "$DOCKER_PROXY_DROPIN" || return 1
  elif [[ -e "$DOCKER_PROXY_DROPIN" || -L "$DOCKER_PROXY_DROPIN" ]]; then
    docker_proxy_config_owned || return 1
    rm -f -- "$DOCKER_PROXY_DROPIN" || return 1
  fi
  systemctl daemon-reload >/dev/null 2>&1 \
    && systemctl restart docker >/dev/null 2>&1 \
    && docker_ready
}

configure_docker_daemon_proxy() {
  local backup="" candidate="" had_previous=false changed=false
  docker_engine_ready || fail docker-engine-required 67
  if [[ -e "$DOCKER_PROXY_DROPIN_DIR" || -L "$DOCKER_PROXY_DROPIN_DIR" ]]; then
    docker_proxy_directory_safe || fail docker-proxy-config-conflict 78
  else
    install -d -m 0755 -o root -g root -- "$DOCKER_PROXY_DROPIN_DIR" \
      || fail docker-proxy-config-write-failed 78
  fi
  if [[ -e "$DOCKER_PROXY_DROPIN" || -L "$DOCKER_PROXY_DROPIN" ]]; then
    docker_proxy_config_owned || fail docker-proxy-config-conflict 78
    backup="$(mktemp /run/sub2api-docker-proxy-backup.XXXXXX)" \
      || fail docker-proxy-config-write-failed 78
    TEMP_FILES+=("$backup")
    cp -- "$DOCKER_PROXY_DROPIN" "$backup" || fail docker-proxy-config-write-failed 78
    had_previous=true
  fi

  if [[ "$NETWORK_MODE" == "direct" ]]; then
    if [[ "$had_previous" == true ]]; then
      rm -f -- "$DOCKER_PROXY_DROPIN" || fail docker-proxy-config-write-failed 78
      changed=true
    fi
  else
    candidate="$(mktemp "$DOCKER_PROXY_DROPIN_DIR/.sub2api-proxy.XXXXXX")" \
      || fail docker-proxy-config-write-failed 78
    TEMP_FILES+=("$candidate")
    render_docker_proxy_config "$candidate" || fail docker-proxy-config-write-failed 78
    chown root:root "$candidate" && chmod 0644 "$candidate" \
      || fail docker-proxy-config-write-failed 78
    if [[ "$had_previous" != true ]] || ! cmp -s -- "$candidate" "$DOCKER_PROXY_DROPIN"; then
      mv -f -- "$candidate" "$DOCKER_PROXY_DROPIN" || fail docker-proxy-config-write-failed 78
      changed=true
    fi
  fi

  if [[ "$changed" != true ]]; then
    docker_ready || fail docker-healthcheck-failed 71
    return 0
  fi
  if systemctl daemon-reload >/dev/null 2>&1 \
    && systemctl restart docker >/dev/null 2>&1 \
    && docker_ready; then
    return 0
  fi
  restore_docker_proxy_config "$backup" "$had_previous" \
    || fail docker-proxy-rollback-failed 78
  fail docker-proxy-apply-failed 71
}

NETWORK_ERROR=""
CURL_EXIT=0
CURL_STATUS=""

tcp_endpoint_ready() {
  timeout 6 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$1" "$2" >/dev/null 2>&1
}

curl_endpoint() {
  local url="$1"
  CURL_EXIT=0
  CURL_STATUS=""
  CURL_STATUS="$(curl "${CURL_NETWORK_ARGS[@]}" --proto '=https' --tlsv1.2 \
    --connect-timeout 8 --max-time 20 --silent --show-error --location \
    --output /dev/null --write-out '%{http_code}' "$url" 2>/dev/null)" || CURL_EXIT=$?
}

curl_failure_code() {
  local endpoint_code="$1"
  case "$CURL_EXIT" in
    35|51|58|60|77|80|82|83|90|91)
      NETWORK_ERROR=network-tls-failed
      ;;
    5|7|56|97)
      if [[ "$NETWORK_MODE" == "clash" ]]; then
        NETWORK_ERROR=network-proxy-handshake-failed
      else
        NETWORK_ERROR=network-tcp-failed
      fi
      ;;
    *) NETWORK_ERROR="$endpoint_code" ;;
  esac
}

network_check() {
  NETWORK_ERROR=""
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    tcp_endpoint_ready "$PROXY_HOST" "$PROXY_PORT" || {
      NETWORK_ERROR=network-proxy-port-unreachable
      return 1
    }
  else
    command_ready getent || {
      NETWORK_ERROR=network-dns-failed
      return 1
    }
    getent ahostsv4 download.docker.com >/dev/null 2>&1 \
      && getent ahostsv4 registry-1.docker.io >/dev/null 2>&1 \
      && getent ahostsv4 github.com >/dev/null 2>&1 || {
        NETWORK_ERROR=network-dns-failed
        return 1
      }
    tcp_endpoint_ready download.docker.com 443 \
      && tcp_endpoint_ready registry-1.docker.io 443 \
      && tcp_endpoint_ready github.com 443 || {
        NETWORK_ERROR=network-tcp-failed
        return 1
      }
  fi

  # Fresh distro images may not contain curl yet. DNS/TCP or proxy-port checks above
  # still run before apt; full TLS and endpoint checks begin as soon as curl exists.
  command_ready curl || return 0
  curl_endpoint https://download.docker.com/linux/
  if (( CURL_EXIT != 0 )) || [[ ! "$CURL_STATUS" =~ ^(200|301|302)$ ]]; then
    curl_failure_code network-docker-registry-unreachable
    return 1
  fi
  curl_endpoint https://registry-1.docker.io/v2/
  if (( CURL_EXIT != 0 )) || [[ ! "$CURL_STATUS" =~ ^(200|401)$ ]]; then
    curl_failure_code network-docker-registry-unreachable
    return 1
  fi
  curl_endpoint https://github.com/Wei-Shaw/sub2api
  if (( CURL_EXIT != 0 )) || [[ ! "$CURL_STATUS" =~ ^(200|301|302)$ ]]; then
    curl_failure_code network-github-unreachable
    return 1
  fi
  return 0
}

network_ready() {
  network_check
}

require_network() {
  network_check || fail "${NETWORK_ERROR:-official-network-unreachable}" 69
}

emit_probe() {
  if is_initialized; then emit initialized true; else emit initialized false; fi
  if systemd_configured; then emit systemdConfigured true; else emit systemdConfigured false; fi
  if systemd_running; then emit systemdRunning true; else emit systemdRunning false; fi
  if base_tools_ready; then emit baseToolsReady true; else emit baseToolsReady false; fi
  if docker_engine_ready; then emit dockerEngineReady true; else emit dockerEngineReady false; fi
  if docker_user_configured; then emit dockerUserConfigured true; else emit dockerUserConfigured false; fi
  if docker_ready; then emit dockerReady true; else emit dockerReady false; fi
  if base_tools_ready && network_ready; then emit networkReady true; else emit networkReady false; fi
}

install_base_tools() {
  export DEBIAN_FRONTEND=noninteractive
  require_network
  apt-get "${APT_NETWORK_ARGS[@]}" -qq update >/dev/null 2>&1 || fail apt-update-failed 69
  apt-get "${APT_NETWORK_ARGS[@]}" -qq install -y --no-install-recommends "${BASE_PACKAGES[@]}" >/dev/null 2>&1 \
    || fail base-package-install-failed 69
}

install_docker_engine() {
  local key_url
  local repo_url
  local key_file
  local key_temp
  local source_temp
  local fingerprints
  base_tools_ready || fail base-tools-required 67
  if docker_engine_ready; then return 0; fi
  require_network
  case "$DISTRO_ID" in
    ubuntu)
      key_url="https://download.docker.com/linux/ubuntu/gpg"
      repo_url="https://download.docker.com/linux/ubuntu"
      ;;
    debian)
      key_url="https://download.docker.com/linux/debian/gpg"
      repo_url="https://download.docker.com/linux/debian"
      ;;
    *) fail unsupported-distro 65 ;;
  esac
  install -m 0755 -d /etc/apt/keyrings
  key_file="/etc/apt/keyrings/docker.asc"
  key_temp="$(mktemp /etc/apt/keyrings/docker.asc.sub2api.XXXXXX)"
  TEMP_FILES+=("$key_temp")
  curl "${CURL_NETWORK_ARGS[@]}" --proto '=https' --tlsv1.2 --fail --show-error --location "$key_url" --output "$key_temp" >/dev/null 2>&1 \
    || fail docker-key-download-failed 69
  fingerprints="$(gpg --batch --show-keys --with-colons "$key_temp" 2>/dev/null | awk -F: '$1 == "fpr" { print $10 }')"
  grep -Fxq "$DOCKER_FINGERPRINT" <<<"$fingerprints" || fail docker-key-fingerprint-mismatch 70
  chmod 0644 "$key_temp"
  mv -f -- "$key_temp" "$key_file"

  source_temp="$(mktemp /etc/apt/sources.list.d/docker.sources.sub2api.XXXXXX)"
  TEMP_FILES+=("$source_temp")
  printf 'Types: deb\nURIs: %s\nSuites: %s\nComponents: stable\nArchitectures: amd64\nSigned-By: %s\n' \
    "$repo_url" "$DISTRO_CODENAME" "$key_file" >"$source_temp"
  chmod 0644 "$source_temp"
  mv -f -- "$source_temp" /etc/apt/sources.list.d/docker.sources

  export DEBIAN_FRONTEND=noninteractive
  apt-get "${APT_NETWORK_ARGS[@]}" -qq update >/dev/null 2>&1 || fail docker-repo-update-failed 69
  apt-get "${APT_NETWORK_ARGS[@]}" -qq install -y --no-install-recommends "${DOCKER_PACKAGES[@]}" >/dev/null 2>&1 \
    || fail docker-package-install-failed 69
  docker_engine_ready || fail docker-postcondition-failed 70
}

configure_docker_user() {
  local user
  getent group docker >/dev/null 2>&1 || fail docker-group-missing 67
  user="$(target_user 2>/dev/null || true)"
  [[ -n "$user" ]] || fail linux-user-unavailable 66
  usermod --append --groups docker "$user"
  docker_user_configured || fail docker-user-postcondition-failed 70
}

start_and_verify_docker() {
  systemd_running || fail distro-restart-required 20
  systemctl enable --now docker >/dev/null 2>&1 || fail docker-start-failed 71
  docker_ready || fail docker-healthcheck-failed 71
}

case "$ACTION" in
  verify-ownership|probe)
    ;;
  *)
    acquire_setup_lock
    ;;
esac

if [[ "$ACTION" == "claim-ownership" ]]; then
  claim_ownership
else
  verify_ownership
fi

case "$ACTION" in
  claim-ownership|verify-ownership)
    ;;
  probe)
    emit_probe
    ;;
  initialize-distro)
    initialize_distro
    is_initialized || fail distro-initialization-postcondition-failed 70
    emit initialized true
    ;;
  enable-systemd)
    systemd_configured || write_ini_value boot systemd true
    systemd_configured || fail systemd-config-postcondition-failed 70
    emit systemdConfigured true
    emit restartRequired true
    ;;
  install-base-tools)
    base_tools_ready || install_base_tools
    base_tools_ready || fail base-tools-postcondition-failed 70
    emit baseToolsReady true
    ;;
  install-docker-engine)
    install_docker_engine
    emit dockerEngineReady true
    ;;
  configure-docker-user)
    configure_docker_user
    emit dockerUserConfigured true
    emit restartRequired true
    ;;
  start-and-verify-docker)
    start_and_verify_docker
    emit dockerReady true
    ;;
  configure-docker-daemon-proxy)
    configure_docker_daemon_proxy
    emit dockerReady true
    ;;
  verify-network)
    base_tools_ready || fail base-tools-required 67
    configure_docker_daemon_proxy
    require_network
    docker_ready || fail docker-healthcheck-failed 71
    emit dockerReady true
    emit networkReady true
    ;;
esac

emit result ok
