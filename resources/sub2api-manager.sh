#!/usr/bin/env bash
set -uo pipefail
umask 077

ACTION="${1:-status}"
PROJECT_INPUT="${2:-~/sub2api-deploy}"
PROXY_PORT="${3:-7897}"
RELAY_PORT="${4:-17897}"
HEALTH_URL="${5:-http://127.0.0.1:8080/health}"
NETWORK_MODE="${6:-clash}"
PROVISION_REF="${7:-v0.1.162}"
BACKUP_SELECTOR="${8:-}"
UPDATE_VERSION="${8:-}"
UPDATE_DOCKER_TAG="${9:-}"
UPDATE_DOCKER_REFERENCE="${10:-}"
UPDATE_INDEX_DIGEST="${11:-}"
UPDATE_PLATFORM_DIGEST="${12:-}"
UPDATE_CONFIG_DIGEST="${13:-}"
UPDATE_COMMIT="${14:-}"
UPDATE_SOURCE="${15:-}"
MANAGEMENT_URL="${16:-http://127.0.0.1:8080/admin/ops}"
UPSTREAM_PROXY_HOST="${17:-none}"
UPSTREAM_PROXY_PORT="${18:-0}"
UPSTREAM_PROXY_URL="http://$UPSTREAM_PROXY_HOST:$UPSTREAM_PROXY_PORT"
MANAGED_DIR="$HOME/.local/share/sub2api-desktop"
OVERRIDE_FILE="$MANAGED_DIR/compose.override.yml"
IMAGE_LOCK_FILE="$MANAGED_DIR/image-lock.tsv"
PREVIOUS_IMAGE_LOCK_FILE="$MANAGED_DIR/image-lock.previous.tsv"
LAST_SUCCESSFUL_UPDATE_BACKUP_FILE="$MANAGED_DIR/last-successful-update-backup"
RELAY_PID_FILE="$MANAGED_DIR/relay.pid"
RELAY_LOG_FILE="$MANAGED_DIR/relay.log"
RELAY_UNIT="sub2api-desktop-relay.service"
RELAY_UNIT_DIR="$HOME/.config/systemd/user"
RELAY_UNIT_FILE="$RELAY_UNIT_DIR/$RELAY_UNIT"
OPERATION_LOCK_FILE="$MANAGED_DIR/operation.lock"
OPERATION_JOURNAL_FILE="$MANAGED_DIR/operation-journal.tsv"
VERIFIED_PROVISION_REF="v0.1.162"
VERIFIED_COMPOSE_SHA256="de4ebebfc0741fff384ed09ac5f6b4b220c53a2d576d6e2ac66d872487e610bf"
VERIFIED_ENV_SHA256="a41b610afb242ee85892bf90d9a1e3f50cdda3560804bca45ea12e71bacedb30"
VERIFIED_PROVISION_VERSION="0.1.162"
VERIFIED_PROVISION_INDEX_DIGEST="sha256:469790e0389bf31379978687149280a4e135393ad98a9a401951b6be9b1df444"
VERIFIED_PROVISION_PLATFORM_DIGEST="sha256:7d395fb37ae209712e025850899d280f7774b57e8b5e20a3d5e1ad7e2c7dcb9b"
VERIFIED_PROVISION_CONFIG_DIGEST="sha256:22af723f5052ec5f3463fa2474599ceecad85d0f28a9de1c2ceaf86567f47d41"
VERIFIED_PROVISION_COMMIT="27f094e0960ebd8e52de7ff7e763c6fec2ff4057"
VERIFIED_PROVISION_SOURCE="https://github.com/Wei-Shaw/sub2api"
COMPOSE_FILE=""
GATEWAY=""
CONTAINER_ID=""
ACTIVE_STAGE=""
JOURNAL_OPERATION=""
JOURNAL_PHASE=""
JOURNAL_BACKUP_PATH=""
JOURNAL_SAFETY_BACKUP_PATH=""
JOURNAL_OLD_IMAGE=""
JOURNAL_NEW_IMAGE=""
JOURNAL_OLD_LOCK_PATH=""
JOURNAL_PRIOR_BACKUP_PATH=""
JOURNAL_PRIOR_SAFETY_BACKUP_PATH=""
CREATED_BACKUP_ID=""
CREATED_BACKUP_DIR=""
RESOLVED_BACKUP_DIR=""
PROXY_CHECK_URL="https://www.gstatic.com/generate_204"
LOCK_VERSION=""
LOCK_DOCKER_TAG=""
LOCK_REFERENCE=""
LOCK_INDEX_DIGEST=""
LOCK_PLATFORM_DIGEST=""
LOCK_CONFIG_DIGEST=""
LOCK_REVISION=""
LOCK_SOURCE=""
LOCK_PROJECT_PATH=""

sanitize() {
  printf '%s' "$1" | tr '\t\r\n' '   '
}

private_ipv4() {
  local first second third fourth
  IFS=. read -r first second third fourth <<<"$1"
  [[ "$first" =~ ^[0-9]{1,3}$ && "$second" =~ ^[0-9]{1,3}$ && "$third" =~ ^[0-9]{1,3}$ && "$fourth" =~ ^[0-9]{1,3}$ ]] || return 1
  first=$((10#$first)); second=$((10#$second)); third=$((10#$third)); fourth=$((10#$fourth))
  (( first <= 255 && second <= 255 && third <= 255 && fourth <= 255 )) || return 1
  (( first == 10 )) || (( first == 172 && second >= 16 && second <= 31 )) || (( first == 192 && second == 168 ))
}

valid_port() {
  [[ "$1" =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 ))
}

event() {
  printf '@@EVENT@@%s\t%s\n' "$1" "$(sanitize "$2")"
}

control() {
  printf '@@CONTROL@@%s\t%s\n' "$1" "$(sanitize "${2:-}")"
}

kv() {
  printf '@@KV@@%s\t%s\n' "$1" "$(sanitize "$2")"
}

backup_record() {
  printf '@@BACKUP@@%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$(sanitize "$1")" "$(sanitize "$2")" "$(sanitize "$3")" \
    "$(sanitize "$4")" "$(sanitize "$5")" "$(sanitize "$6")" \
    "$(sanitize "${7:-0}")" "$(sanitize "${8:-}")" \
    "$(sanitize "${9:-false}")" "$(sanitize "${10:-}")"
}

journal_field() {
  local key="$1" file="${2:-$OPERATION_JOURNAL_FILE}"
  [[ -f "$file" ]] || return 1
  awk -F '\t' -v key="$key" '$1 == key { sub(/^[^\t]*\t/, ""); print; exit }' "$file"
}

prepare_operation_journal() {
  local requested="$1" existing_operation="" existing_phase=""
  JOURNAL_PRIOR_BACKUP_PATH=""
  JOURNAL_PRIOR_SAFETY_BACKUP_PATH=""
  [[ -f "$OPERATION_JOURNAL_FILE" ]] || return 0
  existing_operation="$(journal_field operation 2>/dev/null || true)"
  existing_phase="$(journal_field phase 2>/dev/null || true)"
  [[ -z "$existing_operation" || "$existing_phase" == "complete" ]] && return 0
  if [[ "$requested" != "restore" ]]; then
    event error "检测到未完成的 $existing_operation journal（阶段: $existing_phase）；请先使用已验证快照恢复"
    return 1
  fi
  JOURNAL_PRIOR_BACKUP_PATH="$(journal_field backupPath 2>/dev/null || true)"
  JOURNAL_PRIOR_SAFETY_BACKUP_PATH="$(journal_field safetyBackupPath 2>/dev/null || true)"
}

journal_write() {
  local message="${1:-}" temp="$OPERATION_JOURNAL_FILE.tmp"
  mkdir -p "$MANAGED_DIR" || return 1
  {
    printf 'formatVersion\t1\n'
    printf 'operation\t%s\n' "$(sanitize "$JOURNAL_OPERATION")"
    printf 'phase\t%s\n' "$(sanitize "$JOURNAL_PHASE")"
    printf 'updatedAt\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'projectPath\t%s\n' "$(sanitize "${PWD:-}")"
    printf 'backupPath\t%s\n' "$(sanitize "$JOURNAL_BACKUP_PATH")"
    printf 'safetyBackupPath\t%s\n' "$(sanitize "$JOURNAL_SAFETY_BACKUP_PATH")"
    printf 'oldImage\t%s\n' "$(sanitize "$JOURNAL_OLD_IMAGE")"
    printf 'newImage\t%s\n' "$(sanitize "$JOURNAL_NEW_IMAGE")"
    printf 'oldLockPath\t%s\n' "$(sanitize "$JOURNAL_OLD_LOCK_PATH")"
    printf 'priorBackupPath\t%s\n' "$(sanitize "$JOURNAL_PRIOR_BACKUP_PATH")"
    printf 'priorSafetyBackupPath\t%s\n' "$(sanitize "$JOURNAL_PRIOR_SAFETY_BACKUP_PATH")"
    printf 'message\t%s\n' "$(sanitize "$message")"
  } >"$temp" || return 1
  chmod 600 "$temp" || return 1
  mv "$temp" "$OPERATION_JOURNAL_FILE"
}

journal_begin() {
  JOURNAL_OPERATION="$1"
  JOURNAL_PHASE="$2"
  JOURNAL_BACKUP_PATH="${3:-}"
  JOURNAL_SAFETY_BACKUP_PATH="${4:-}"
  JOURNAL_OLD_IMAGE="${5:-}"
  JOURNAL_NEW_IMAGE="${6:-}"
  JOURNAL_OLD_LOCK_PATH="${8:-}"
  journal_write "${7:-}" || {
    event error "无法持久化操作 journal，已在修改服务前中止"
    JOURNAL_OPERATION=""
    exit 79
  }
}

journal_stage() {
  JOURNAL_PHASE="$1"
  [[ -z "${2:-}" ]] || JOURNAL_BACKUP_PATH="$2"
  [[ -z "${3:-}" ]] || JOURNAL_SAFETY_BACKUP_PATH="$3"
  [[ -z "${4:-}" ]] || JOURNAL_NEW_IMAGE="$4"
  journal_write "${5:-}" || {
    event error "无法更新操作 journal，已中止当前操作"
    exit 79
  }
}

journal_complete() {
  JOURNAL_PHASE="complete"
  journal_write "${1:-}" || {
    event error "操作已完成，但无法写入 journal 完成状态，请人工核对"
    exit 79
  }
  JOURNAL_OPERATION=""
}

journal_fail() {
  [[ -n "$JOURNAL_OPERATION" ]] || return 0
  if [[ "$JOURNAL_OPERATION" == "update" && "$JOURNAL_PHASE" =~ ^(pulling|comparing|backing-up)$ ]]; then
    JOURNAL_PHASE="complete"
    journal_write "更新在切换服务前安全取消: $1" || true
    JOURNAL_OPERATION=""
    return 0
  fi
  JOURNAL_PHASE="failed:$JOURNAL_PHASE"
  journal_write "$1" || true
  JOURNAL_OPERATION=""
}

fail() {
  event error "$2"
  journal_fail "$2"
  collect_status
  exit "$1"
}

cleanup_active_stage() {
  [[ -n "$ACTIVE_STAGE" && -d "$ACTIVE_STAGE" ]] || return 0
  case "$(basename "$ACTIVE_STAGE")" in
    .sub2api-desktop-stage-*|.sub2api-desktop-backup-*)
      rm -rf -- "$ACTIVE_STAGE"
      ;;
  esac
}

trap cleanup_active_stage EXIT

resolve_project() {
  if [[ "$PROJECT_INPUT" == ~/* ]]; then
    PROJECT_INPUT="$HOME/${PROJECT_INPUT#~/}"
  fi
  if [[ ! -d "$PROJECT_INPUT" ]]; then
    return 1
  fi
  cd "$PROJECT_INPUT" || return 1
  local candidate
  for candidate in docker-compose.yml docker-compose.yaml compose.yml compose.yaml docker-compose.local.yml; do
    if [[ -f "$candidate" ]]; then
      COMPOSE_FILE="$PWD/$candidate"
      return 0
    fi
  done
  return 1
}

expand_project_input() {
  if [[ "$PROJECT_INPUT" == ~/* ]]; then
    PROJECT_INPUT="$HOME/${PROJECT_INPUT#~/}"
  fi
}

acquire_operation_lock() {
  command -v flock >/dev/null 2>&1 || fail 60 "WSL 中未安装 flock，无法安全执行写操作"
  mkdir -p "$MANAGED_DIR" || fail 60 "无法创建客户端操作锁目录"
  exec 9>"$OPERATION_LOCK_FILE"
  flock -n 9 || fail 61 "已有 Sub2API 配置或更新操作正在执行"
}

require_bounded_commands() {
  command -v timeout >/dev/null 2>&1 || fail 60 "WSL 中未安装 timeout，无法安全执行有状态操作"
}

docker_timed() {
  local seconds="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout --foreground "${seconds}s" docker "$@"
  else
    docker "$@"
  fi
}

compose_base_timed() {
  local seconds="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout --foreground "${seconds}s" docker compose -f "$COMPOSE_FILE" "$@"
  else
    docker compose -f "$COMPOSE_FILE" "$@"
  fi
}

compose_managed_timed() {
  local seconds="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    DOCKER_HOST_GW="$GATEWAY" SUB2API_RELAY_PORT="$RELAY_PORT" \
      timeout --foreground "${seconds}s" docker compose -f "$COMPOSE_FILE" -f "$OVERRIDE_FILE" "$@"
  else
    DOCKER_HOST_GW="$GATEWAY" SUB2API_RELAY_PORT="$RELAY_PORT" \
      docker compose -f "$COMPOSE_FILE" -f "$OVERRIDE_FILE" "$@"
  fi
}

compose_base() {
  docker compose -f "$COMPOSE_FILE" "$@"
}

refresh_container_id() {
  CONTAINER_ID="$(compose_base_timed 30 ps -aq sub2api 2>/dev/null | head -n1 | tr -d '\r')"
}

compose_managed() {
  DOCKER_HOST_GW="$GATEWAY" SUB2API_RELAY_PORT="$RELAY_PORT" \
    docker compose -f "$COMPOSE_FILE" -f "$OVERRIDE_FILE" "$@"
}

docker_ready() {
  docker_timed 15 info >/dev/null 2>&1
}

ensure_docker() {
  if docker_ready; then
    return 0
  fi
  event progress "正在启动 WSL Docker 服务"
  sudo -n systemctl start docker >/dev/null 2>&1 \
    || sudo -n service docker start >/dev/null 2>&1 \
    || return 1
  local index
  for index in {1..20}; do
    docker_ready && return 0
    sleep 1
  done
  return 1
}

get_gateway() {
  refresh_container_id
  [[ -n "$CONTAINER_ID" ]] || return 1
  GATEWAY="$(docker_timed 30 inspect "$CONTAINER_ID" --format '{{range .NetworkSettings.Networks}}{{println .Gateway}}{{end}}' 2>/dev/null | head -n1 | tr -d '\r')"
  [[ "$GATEWAY" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]
}

write_override() {
  local locked_reference=""
  mkdir -p "$MANAGED_DIR" || return 1
  if [[ -e "$IMAGE_LOCK_FILE" ]]; then
    load_image_lock "$IMAGE_LOCK_FILE" || return 1
    locked_reference="$LOCK_REFERENCE"
  fi
  {
    printf 'services:\n'
    printf '  sub2api:\n'
    if [[ -n "$locked_reference" ]]; then
      printf '    image: %s\n' "$locked_reference"
    fi
  if [[ "$NETWORK_MODE" == "direct" ]]; then
    cat <<'YAML'
    environment:
      - HTTP_PROXY=
      - HTTPS_PROXY=
      - ALL_PROXY=
      - http_proxy=
      - https_proxy=
      - all_proxy=
      - NO_PROXY=localhost,127.0.0.1,::1,postgres,redis,sub2api-postgres,sub2api-redis
      - no_proxy=localhost,127.0.0.1,::1,postgres,redis,sub2api-postgres,sub2api-redis
    healthcheck:
      test:
        - CMD-SHELL
        - >-
          unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy;
          wget -q -T 5 -O /dev/null http://127.0.0.1:8080/health
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 30s
YAML
  else
    cat <<'YAML'
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      - HTTP_PROXY=http://${DOCKER_HOST_GW}:${SUB2API_RELAY_PORT}
      - HTTPS_PROXY=http://${DOCKER_HOST_GW}:${SUB2API_RELAY_PORT}
      - ALL_PROXY=http://${DOCKER_HOST_GW}:${SUB2API_RELAY_PORT}
      - http_proxy=http://${DOCKER_HOST_GW}:${SUB2API_RELAY_PORT}
      - https_proxy=http://${DOCKER_HOST_GW}:${SUB2API_RELAY_PORT}
      - all_proxy=http://${DOCKER_HOST_GW}:${SUB2API_RELAY_PORT}
      - NO_PROXY=localhost,127.0.0.1,::1,postgres,redis,sub2api-postgres,sub2api-redis
      - no_proxy=localhost,127.0.0.1,::1,postgres,redis,sub2api-postgres,sub2api-redis
    healthcheck:
      test:
        - CMD-SHELL
        - >-
          unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy;
          wget -q -T 5 -O /dev/null http://127.0.0.1:8080/health
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 30s
YAML
  fi
  } >"$OVERRIDE_FILE.tmp" || return 1
  chmod 600 "$OVERRIDE_FILE.tmp" || return 1
  mv "$OVERRIDE_FILE.tmp" "$OVERRIDE_FILE" || return 1
}

relay_ready() {
  [[ -n "$GATEWAY" ]] && ss -lnt 2>/dev/null | grep -Fq "$GATEWAY:$RELAY_PORT"
}

relay_unit_matches() {
  [[ -f "$RELAY_UNIT_FILE" ]] || return 1
  local socat_path
  socat_path="$(command -v socat 2>/dev/null || true)"
  [[ -n "$socat_path" ]] || return 1
  grep -Fxq \
    "ExecStart=$socat_path TCP-LISTEN:$RELAY_PORT,bind=$GATEWAY,reuseaddr,fork TCP:$UPSTREAM_PROXY_HOST:$UPSTREAM_PROXY_PORT" \
    "$RELAY_UNIT_FILE"
}

stop_owned_relay() {
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user stop "$RELAY_UNIT" >/dev/null 2>&1 || true
    systemctl --user reset-failed "$RELAY_UNIT" >/dev/null 2>&1 || true
  fi
  if [[ -f "$RELAY_PID_FILE" ]]; then
    local pid
    pid="$(cat "$RELAY_PID_FILE" 2>/dev/null || true)"
    if [[ "$pid" =~ ^[0-9]+$ ]] && [[ -r "/proc/$pid/cmdline" ]]; then
      local command_line
      command_line="$(tr '\0' ' ' <"/proc/$pid/cmdline")"
      if [[ "$command_line" == *socat* ]] && [[ "$command_line" == *"$RELAY_PORT"* ]]; then
        kill "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$RELAY_PID_FILE"
  fi
}

write_relay_unit() {
  local socat_path
  socat_path="$(command -v socat 2>/dev/null || true)"
  [[ -n "$socat_path" ]] || return 1
  mkdir -p "$MANAGED_DIR" "$RELAY_UNIT_DIR" || return 1
  touch "$RELAY_LOG_FILE" || return 1
  cat >"$RELAY_UNIT_FILE.tmp" <<EOF || return 1
[Unit]
Description=Sub2API Desktop Docker-to-Clash relay

[Service]
Type=simple
ExecStart=$socat_path TCP-LISTEN:$RELAY_PORT,bind=$GATEWAY,reuseaddr,fork TCP:$UPSTREAM_PROXY_HOST:$UPSTREAM_PROXY_PORT
Restart=always
RestartSec=1s
KillMode=control-group
NoNewPrivileges=true
StandardOutput=append:$RELAY_LOG_FILE
StandardError=append:$RELAY_LOG_FILE
EOF
  mv "$RELAY_UNIT_FILE.tmp" "$RELAY_UNIT_FILE" || return 1
  systemctl --user daemon-reload >/dev/null 2>&1
}

ensure_relay() {
  if relay_ready && relay_unit_matches \
    && systemctl --user is-active --quiet "$RELAY_UNIT" 2>/dev/null; then
    event progress "WSL 代理中转已经由客户端后台托管"
    return 0
  fi
  command -v socat >/dev/null 2>&1 || return 2
  systemctl --user show-environment >/dev/null 2>&1 || return 3
  stop_owned_relay
  write_relay_unit || return 3
  event progress "正在启动由 systemd 托管的 Docker 到 Clash 代理中转"
  systemctl --user start "$RELAY_UNIT" >/dev/null 2>&1 || return 1
  local index
  for index in {1..15}; do
    if relay_ready; then
      systemctl --user show "$RELAY_UNIT" --property=MainPID --value \
        >"$RELAY_PID_FILE" 2>/dev/null || true
      return 0
    fi
    sleep 0.2
  done
  return 1
}

container_exists() {
  refresh_container_id
  [[ -n "$CONTAINER_ID" ]] && docker_timed 30 inspect "$CONTAINER_ID" >/dev/null 2>&1
}

container_running() {
  [[ -n "$CONTAINER_ID" ]] || refresh_container_id
  [[ "$(docker_timed 30 inspect "$CONTAINER_ID" --format '{{.State.Running}}' 2>/dev/null)" == "true" ]]
}

container_proxy_matches() {
  local expected="http://$GATEWAY:$RELAY_PORT"
  local environment variable value
  [[ -n "$CONTAINER_ID" ]] || refresh_container_id
  environment="$(docker inspect "$CONTAINER_ID" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null)" \
    || return 1
  if [[ "$NETWORK_MODE" == "direct" ]]; then
    for variable in HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy; do
      value="$(grep -E "^${variable}=" <<<"$environment" | tail -n1 || true)"
      [[ -z "$value" || "$value" == "$variable=" ]] || return 1
    done
  else
    for variable in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy; do
      grep -Fxq "$variable=$expected" <<<"$environment" || return 1
    done
    for variable in ALL_PROXY all_proxy; do
      value="$(grep -E "^${variable}=" <<<"$environment" | tail -n1 || true)"
      [[ -z "$value" || "$value" == "$variable=$expected" ]] || return 1
    done
  fi
}

network_path_ready() {
  if [[ "$NETWORK_MODE" == "direct" ]]; then
    container_proxy_matches
  else
    relay_ready && container_proxy_matches
  fi
}

service_container_ids() {
  compose_base_timed 30 ps -aq "$1" 2>/dev/null | tr -d '\r'
}

existing_service_container() {
  local ids
  ids="$(service_container_ids "$1")" || return 1
  [[ -n "$ids" ]] || return 1
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    docker_timed 30 inspect "$id" >/dev/null 2>&1 || return 1
  done <<<"$ids"
}

start_existing_service() {
  local service="$1" ids id running
  ids="$(service_container_ids "$service")" || return 1
  [[ -n "$ids" ]] || return 1
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    running="$(docker_timed 30 inspect "$id" --format '{{.State.Running}}' 2>/dev/null)" || return 1
    if [[ "$running" != "true" ]]; then
      event progress "正在启动已有的 $service 容器"
      if command -v timeout >/dev/null 2>&1; then
        docker_timed 60 start "$id" >/dev/null || return 1
      else
        docker start "$id" >/dev/null || return 1
      fi
    fi
  done <<<"$ids"
}

random_hex() {
  local bytes="${1:-32}"
  od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
}

set_env_value() {
  local file="$1" key="$2" value="$3"
  if grep -Eq "^${key}=" "$file"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$file"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}

metadata_field() {
  local file="$1" key="$2"
  [[ -f "$file" ]] || return 1
  awk -F '\t' -v key="$key" '$1 == key { sub(/^[^\t]*\t/, ""); print; exit }' "$file"
}

valid_digest() {
  [[ "$1" =~ ^sha256:[a-f0-9]{64}$ ]]
}

clear_image_lock_values() {
  LOCK_VERSION=""
  LOCK_DOCKER_TAG=""
  LOCK_REFERENCE=""
  LOCK_INDEX_DIGEST=""
  LOCK_PLATFORM_DIGEST=""
  LOCK_CONFIG_DIGEST=""
  LOCK_REVISION=""
  LOCK_SOURCE=""
  LOCK_PROJECT_PATH=""
}

load_image_lock() {
  local file="${1:-$IMAGE_LOCK_FILE}" format oci_version
  clear_image_lock_values
  [[ -f "$file" && ! -L "$file" ]] || return 1
  format="$(metadata_field "$file" formatVersion 2>/dev/null || true)"
  LOCK_VERSION="$(metadata_field "$file" version 2>/dev/null || true)"
  LOCK_DOCKER_TAG="$(metadata_field "$file" dockerTag 2>/dev/null || true)"
  LOCK_REFERENCE="$(metadata_field "$file" dockerReference 2>/dev/null || true)"
  LOCK_INDEX_DIGEST="$(metadata_field "$file" indexDigest 2>/dev/null || true)"
  LOCK_PLATFORM_DIGEST="$(metadata_field "$file" platformDigest 2>/dev/null || true)"
  LOCK_CONFIG_DIGEST="$(metadata_field "$file" configDigest 2>/dev/null || true)"
  LOCK_REVISION="$(metadata_field "$file" revision 2>/dev/null || true)"
  LOCK_SOURCE="$(metadata_field "$file" source 2>/dev/null || true)"
  LOCK_PROJECT_PATH="$(metadata_field "$file" projectPath 2>/dev/null || true)"
  oci_version="$(metadata_field "$file" ociVersion 2>/dev/null || true)"
  [[ "$format" == "1" ]] || return 2
  [[ "$LOCK_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 2
  [[ "$LOCK_DOCKER_TAG" == "weishaw/sub2api:$LOCK_VERSION" ]] || return 2
  valid_digest "$LOCK_INDEX_DIGEST" || return 2
  valid_digest "$LOCK_PLATFORM_DIGEST" || return 2
  valid_digest "$LOCK_CONFIG_DIGEST" || return 2
  [[ "$LOCK_REFERENCE" == "$LOCK_DOCKER_TAG@$LOCK_INDEX_DIGEST" ]] || return 2
  [[ "$LOCK_REVISION" =~ ^[a-f0-9]{40}$ ]] || return 2
  [[ "$LOCK_SOURCE" == "https://github.com/Wei-Shaw/sub2api" ]] || return 2
  [[ "$oci_version" == "$LOCK_VERSION" ]] || return 2
  [[ -n "$COMPOSE_FILE" && "$LOCK_PROJECT_PATH" == "$(pwd -P)" ]] || return 2
}

validate_update_candidate() {
  [[ "$UPDATE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  [[ "$UPDATE_DOCKER_TAG" == "weishaw/sub2api:$UPDATE_VERSION" ]] || return 1
  valid_digest "$UPDATE_INDEX_DIGEST" || return 1
  valid_digest "$UPDATE_PLATFORM_DIGEST" || return 1
  valid_digest "$UPDATE_CONFIG_DIGEST" || return 1
  [[ "$UPDATE_DOCKER_REFERENCE" == "$UPDATE_DOCKER_TAG@$UPDATE_INDEX_DIGEST" ]] || return 1
  [[ "$UPDATE_COMMIT" =~ ^[a-f0-9]{40}$ ]] || return 1
  [[ "$UPDATE_SOURCE" == "https://github.com/Wei-Shaw/sub2api" ]] || return 1
}

write_update_image_lock() {
  local temp="$IMAGE_LOCK_FILE.tmp"
  validate_update_candidate || return 1
  mkdir -p "$MANAGED_DIR" || return 1
  {
    printf 'formatVersion\t1\n'
    printf 'version\t%s\n' "$UPDATE_VERSION"
    printf 'dockerTag\t%s\n' "$UPDATE_DOCKER_TAG"
    printf 'dockerReference\t%s\n' "$UPDATE_DOCKER_REFERENCE"
    printf 'indexDigest\t%s\n' "$UPDATE_INDEX_DIGEST"
    printf 'platformDigest\t%s\n' "$UPDATE_PLATFORM_DIGEST"
    printf 'configDigest\t%s\n' "$UPDATE_CONFIG_DIGEST"
    printf 'ociVersion\t%s\n' "$UPDATE_VERSION"
    printf 'revision\t%s\n' "$UPDATE_COMMIT"
    printf 'source\t%s\n' "$UPDATE_SOURCE"
    printf 'projectPath\t%s\n' "$(pwd -P)"
    printf 'verifiedAt\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$temp" || return 1
  chmod 600 "$temp" || return 1
  load_image_lock "$temp" || return 1
  mv "$temp" "$IMAGE_LOCK_FILE"
}

write_provision_image_lock() {
  UPDATE_VERSION="$VERIFIED_PROVISION_VERSION"
  UPDATE_DOCKER_TAG="weishaw/sub2api:$VERIFIED_PROVISION_VERSION"
  UPDATE_INDEX_DIGEST="$VERIFIED_PROVISION_INDEX_DIGEST"
  UPDATE_PLATFORM_DIGEST="$VERIFIED_PROVISION_PLATFORM_DIGEST"
  UPDATE_CONFIG_DIGEST="$VERIFIED_PROVISION_CONFIG_DIGEST"
  UPDATE_COMMIT="$VERIFIED_PROVISION_COMMIT"
  UPDATE_SOURCE="$VERIFIED_PROVISION_SOURCE"
  UPDATE_DOCKER_REFERENCE="$UPDATE_DOCKER_TAG@$UPDATE_INDEX_DIGEST"
  write_update_image_lock
}

snapshot_current_image_lock() {
  rm -f -- "$PREVIOUS_IMAGE_LOCK_FILE"
  if [[ -e "$IMAGE_LOCK_FILE" ]]; then
    load_image_lock "$IMAGE_LOCK_FILE" || return 1
    cp -- "$IMAGE_LOCK_FILE" "$PREVIOUS_IMAGE_LOCK_FILE" || return 1
    chmod 600 "$PREVIOUS_IMAGE_LOCK_FILE" || return 1
  fi
}

restore_previous_image_lock() {
  if [[ -f "$PREVIOUS_IMAGE_LOCK_FILE" && ! -L "$PREVIOUS_IMAGE_LOCK_FILE" ]]; then
    load_image_lock "$PREVIOUS_IMAGE_LOCK_FILE" || return 1
    cp -- "$PREVIOUS_IMAGE_LOCK_FILE" "$IMAGE_LOCK_FILE.tmp" || return 1
    chmod 600 "$IMAGE_LOCK_FILE.tmp" || return 1
    mv "$IMAGE_LOCK_FILE.tmp" "$IMAGE_LOCK_FILE" || return 1
  else
    rm -f -- "$IMAGE_LOCK_FILE" || return 1
  fi
  write_override
}

image_matches_loaded_lock() {
  local image_id="$1" container_reference="$2" version revision source repo_digest expected_repo_digest matched=false
  [[ "$image_id" == "$LOCK_CONFIG_DIGEST" && "$container_reference" == "$LOCK_REFERENCE" ]] || return 1
  version="$(docker_timed 30 image inspect "$image_id" --format '{{index .Config.Labels "org.opencontainers.image.version"}}' 2>/dev/null || true)"
  revision="$(docker_timed 30 image inspect "$image_id" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
  source="$(docker_timed 30 image inspect "$image_id" --format '{{index .Config.Labels "org.opencontainers.image.source"}}' 2>/dev/null || true)"
  [[ "$version" == "$LOCK_VERSION" && "$revision" == "$LOCK_REVISION" && "$source" == "$LOCK_SOURCE" ]] || return 1
  expected_repo_digest="weishaw/sub2api@$LOCK_INDEX_DIGEST"
  while IFS= read -r repo_digest; do
    [[ "$repo_digest" == "$expected_repo_digest" ]] && matched=true
  done < <(docker_timed 30 image inspect "$image_id" --format '{{range .RepoDigests}}{{println .}}{{end}}' 2>/dev/null)
  [[ "$matched" == true ]]
}

valid_backup_id() {
  [[ "$1" =~ ^[0-9]{8}-[0-9]{6}(-[0-9]{1,10})?$ ]]
}

ensure_backup_root() {
  local project_path requested resolved
  command -v realpath >/dev/null 2>&1 || return 1
  project_path="$(pwd -P)" || return 1
  requested="$project_path/backups"
  mkdir -p -- "$requested" || return 1
  [[ ! -L "$requested" ]] || return 1
  resolved="$(realpath -e -- "$requested")" || return 1
  [[ "$resolved" == "$requested" ]] || return 1
  printf '%s\n' "$resolved"
}

resolve_backup_dir() {
  local root candidate resolved
  RESOLVED_BACKUP_DIR=""
  valid_backup_id "$BACKUP_SELECTOR" || return 1
  [[ -d "$PWD/backups" && ! -L "$PWD/backups" ]] || return 1
  root="$(realpath -e -- "$PWD/backups")" || return 1
  candidate="$root/$BACKUP_SELECTOR"
  [[ -d "$candidate" && ! -L "$candidate" ]] || return 1
  resolved="$(realpath -e -- "$candidate")" || return 1
  [[ "$(dirname -- "$resolved")" == "$root" && "$(basename -- "$resolved")" == "$BACKUP_SELECTOR" ]] || return 1
  RESOLVED_BACKUP_DIR="$resolved"
}

manifest_name_allowed() {
  case "$1" in
    metadata.tsv|image-before-update.txt|sub2api.dump|.env|desktop-compose.override.yml|desktop-image-lock.tsv|docker-compose.yml|docker-compose.yaml|compose.yml|compose.yaml|docker-compose.local.yml)
      return 0
      ;;
    *) return 1 ;;
  esac
}

write_backup_manifest() {
  local directory="$1" compose_name="$2" file hash
  local files=(metadata.tsv image-before-update.txt sub2api.dump "$compose_name")
  [[ ! -f "$directory/.env" ]] || files+=(.env)
  [[ ! -f "$directory/desktop-compose.override.yml" ]] || files+=(desktop-compose.override.yml)
  [[ ! -f "$directory/desktop-image-lock.tsv" ]] || files+=(desktop-image-lock.tsv)
  : >"$directory/SHA256SUMS" || return 1
  for file in "${files[@]}"; do
    [[ -f "$directory/$file" && ! -L "$directory/$file" ]] || return 1
    hash="$(sha256sum -- "$directory/$file" | awk '{print $1}')" || return 1
    printf '%s\t%s\n' "$hash" "$file" >>"$directory/SHA256SUMS" || return 1
  done
}

verify_backup_static() {
  local directory="$1" manifest="$directory/SHA256SUMS" metadata="$directory/metadata.tsv"
  local expected name extra actual compose_name backup_id project_path image_id declared_bytes actual_bytes created_at
  local seen_metadata=false seen_image=false seen_dump=false seen_compose=false
  [[ -d "$directory" && ! -L "$directory" && -f "$manifest" && ! -L "$manifest" ]] || return 1
  [[ -f "$metadata" && ! -L "$metadata" ]] || return 1
  local format_version
  format_version="$(metadata_field "$metadata" formatVersion)" || return 1
  [[ "$format_version" == "1" || "$format_version" == "2" ]] || return 1
  backup_id="$(metadata_field "$metadata" backupId)" || return 1
  local directory_name
  directory_name="$(basename -- "$directory")"
  [[ "$directory_name" == "$backup_id" || "$directory_name" == ".sub2api-desktop-backup-$backup_id" ]] || return 1
  project_path="$(metadata_field "$metadata" projectPath)" || return 1
  [[ "$project_path" == "$(pwd -P)" ]] || return 1
  created_at="$(metadata_field "$metadata" createdAt)" || return 1
  [[ "$created_at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || return 1
  image_id="$(metadata_field "$metadata" imageId)" || return 1
  [[ "$image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  [[ "$(head -n1 "$directory/image-before-update.txt" 2>/dev/null)" == "$image_id" ]] || return 1
  declared_bytes="$(metadata_field "$metadata" databaseBytes)" || return 1
  [[ "$declared_bytes" =~ ^[0-9]+$ ]] || return 1
  actual_bytes="$(stat -c '%s' -- "$directory/sub2api.dump" 2>/dev/null)" || return 1
  [[ "$declared_bytes" == "$actual_bytes" && "$actual_bytes" != "0" ]] || return 1
  compose_name="$(metadata_field "$metadata" composeFile)" || return 1
  case "$compose_name" in
    docker-compose.yml|docker-compose.yaml|compose.yml|compose.yaml|docker-compose.local.yml) ;;
    *) return 1 ;;
  esac
  [[ -n "$COMPOSE_FILE" && -f "$COMPOSE_FILE" ]] || return 1
  cmp -s -- "$COMPOSE_FILE" "$directory/$compose_name" || return 1
  if [[ -f "$directory/.env" || -f .env ]]; then
    [[ -f "$directory/.env" && -f .env ]] || return 1
    cmp -s -- .env "$directory/.env" || return 1
  fi
  if [[ -f "$directory/desktop-image-lock.tsv" ]]; then
    load_image_lock "$directory/desktop-image-lock.tsv" || return 1
  fi

  while IFS=$'\t' read -r expected name extra || [[ -n "$expected$name$extra" ]]; do
    [[ "$expected" =~ ^[a-f0-9]{64}$ && -n "$name" && -z "$extra" ]] || return 1
    manifest_name_allowed "$name" || return 1
    [[ -f "$directory/$name" && ! -L "$directory/$name" ]] || return 1
    actual="$(sha256sum -- "$directory/$name" | awk '{print $1}')" || return 1
    [[ "$actual" == "$expected" ]] || return 1
    case "$name" in
      metadata.tsv) [[ "$seen_metadata" == false ]] || return 1; seen_metadata=true ;;
      image-before-update.txt) [[ "$seen_image" == false ]] || return 1; seen_image=true ;;
      sub2api.dump) [[ "$seen_dump" == false ]] || return 1; seen_dump=true ;;
      "$compose_name") [[ "$seen_compose" == false ]] || return 1; seen_compose=true ;;
    esac
  done <"$manifest"
  [[ "$seen_metadata" == true && "$seen_image" == true && "$seen_dump" == true && "$seen_compose" == true ]]
}

verify_backup_archive() {
  local directory="$1"
  compose_base_timed 120 exec -T postgres pg_restore --list <"$directory/sub2api.dump" >/dev/null 2>&1
}

create_backup() {
  local reason="$1" backup_root stamp backup_id backup_stage backup_dir dump_file
  local old_image_id old_image_ref configured_image_ref postgres_image_id database_name compose_name created_at database_bytes image_digest=""
  CREATED_BACKUP_ID=""
  CREATED_BACKUP_DIR=""
  refresh_container_id
  old_image_id="$(docker_timed 30 inspect "$CONTAINER_ID" --format '{{.Image}}' 2>/dev/null || true)"
  old_image_ref="$(docker_timed 30 inspect "$CONTAINER_ID" --format '{{.Config.Image}}' 2>/dev/null || true)"
  configured_image_ref="$(compose_managed_timed 30 config --images sub2api 2>/dev/null | head -n1 | tr -d '\r')"
  [[ -n "$old_image_id" && -n "$old_image_ref" && -n "$configured_image_ref" ]] || return 1
  postgres_image_id="$(compose_base ps -q postgres 2>/dev/null | head -n1 | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null || true)"
  database_name="$(compose_base_timed 30 exec -T postgres sh -lc 'printf %s "${POSTGRES_DB:-sub2api}"' 2>/dev/null)" || return 1
  [[ -n "$database_name" && ! "$database_name" =~ [[:space:]] ]] || return 1

  backup_root="$(ensure_backup_root)" || return 1
  stamp="$(date +%Y%m%d-%H%M%S)"
  backup_id="$stamp-$$"
  backup_stage="$backup_root/.sub2api-desktop-backup-$backup_id"
  backup_dir="$backup_root/$backup_id"
  dump_file="$backup_stage/sub2api.dump"
  [[ ! -e "$backup_stage" && ! -e "$backup_dir" ]] || return 1
  mkdir -m 700 "$backup_stage" || return 1
  ACTIVE_STAGE="$backup_stage"
  compose_name="$(basename -- "$COMPOSE_FILE")"
  cp -- "$COMPOSE_FILE" "$backup_stage/$compose_name" || return 1
  [[ ! -f .env ]] || cp -- .env "$backup_stage/.env" || return 1
  [[ ! -f "$OVERRIDE_FILE" ]] || cp -- "$OVERRIDE_FILE" "$backup_stage/desktop-compose.override.yml" || return 1
  if [[ -f "$IMAGE_LOCK_FILE" ]]; then
    load_image_lock "$IMAGE_LOCK_FILE" || return 1
    cp -- "$IMAGE_LOCK_FILE" "$backup_stage/desktop-image-lock.tsv" || return 1
    image_digest="$LOCK_INDEX_DIGEST"
  fi
  printf '%s\n' "$old_image_id" >"$backup_stage/image-before-update.txt" || return 1

  event progress "正在创建 PostgreSQL 可恢复归档"
  compose_base_timed 600 exec -T postgres sh -lc \
    'pg_dump --format=custom --no-owner --no-privileges -U "${POSTGRES_USER:-sub2api}" -d "${POSTGRES_DB:-sub2api}"' \
    >"$dump_file.download" || return 1
  mv "$dump_file.download" "$dump_file" || return 1
  [[ -s "$dump_file" ]] || return 1
  verify_backup_archive "$backup_stage" || return 1
  database_bytes="$(stat -c '%s' -- "$dump_file")" || return 1
  created_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  {
    printf 'formatVersion\t2\n'
    printf 'backupId\t%s\n' "$backup_id"
    printf 'createdAt\t%s\n' "$created_at"
    printf 'reason\t%s\n' "$(sanitize "$reason")"
    printf 'projectPath\t%s\n' "$(pwd -P)"
    printf 'composeFile\t%s\n' "$compose_name"
    printf 'imageId\t%s\n' "$old_image_id"
    printf 'imageDigest\t%s\n' "$image_digest"
    printf 'imageRef\t%s\n' "$(sanitize "$old_image_ref")"
    printf 'configuredImageRef\t%s\n' "$(sanitize "$configured_image_ref")"
    printf 'postgresImageId\t%s\n' "$(sanitize "$postgres_image_id")"
    printf 'retainedImageRef\t%s\n' "sub2api-desktop-backup:$backup_id"
    printf 'databaseName\t%s\n' "$database_name"
    printf 'databaseBytes\t%s\n' "$database_bytes"
  } >"$backup_stage/metadata.tsv" || return 1
  write_backup_manifest "$backup_stage" "$compose_name" || return 1
  verify_backup_static "$backup_stage" || return 1
  docker_timed 60 tag "$old_image_id" "sub2api-desktop-backup:$backup_id" || return 1
  mv "$backup_stage" "$backup_dir" || return 1
  ACTIVE_STAGE=""
  CREATED_BACKUP_ID="$backup_id"
  CREATED_BACKUP_DIR="$backup_dir"
}

download_verified() {
  local url="$1" target="$2" expected_sha="$3" actual_sha
  local proxy_args=()
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    proxy_args=(-x "$UPSTREAM_PROXY_URL")
  fi
  curl "${proxy_args[@]}" --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --fail --location --silent --show-error --max-filesize 1048576 \
    --connect-timeout 15 --max-time 120 --retry 3 \
    --output "$target.download" "$url" || return 1
  actual_sha="$(sha256sum "$target.download" | awk '{print $1}')" || return 1
  [[ "$actual_sha" == "$expected_sha" ]] || return 2
  mv "$target.download" "$target"
}

direct_health() {
  curl --noproxy '*' -fsS --connect-timeout 3 --max-time 5 \
    "$HEALTH_URL" >/dev/null 2>&1
}

direct_management_page() {
  local status
  status="$(curl --noproxy '*' -sS --connect-timeout 3 --max-time 8 \
    -o /dev/null -w '%{http_code}' "$MANAGEMENT_URL" 2>/dev/null)" || return 1
  [[ "$status" =~ ^[23][0-9][0-9]$ ]]
}

proxy_country() {
  local country
  country="$(curl -fsS --connect-timeout 4 --max-time 12 \
    -x "$UPSTREAM_PROXY_URL" \
    https://ipinfo.io/country 2>/dev/null | tr -d '\r\n ' | head -c 16)" || return 1
  [[ "$country" =~ ^[A-Za-z]{2}$ ]] || return 1
  printf '%s\n' "${country^^}"
}

proxy_outbound_ready() {
  local status
  status="$(curl -sS --connect-timeout 5 --max-time 15 \
    -x "$UPSTREAM_PROXY_URL" -o /dev/null -w '%{http_code}' \
    "$PROXY_CHECK_URL" 2>/dev/null)" || return 1
  [[ "$status" == "204" ]]
}

container_country() {
  local country
  if ! container_running; then
    return 1
  fi
  country="$(compose_base exec -T sub2api sh -lc \
    'curl -fsS --connect-timeout 4 --max-time 12 https://ipinfo.io/country 2>/dev/null' \
    2>/dev/null | tr -d '\r\n ' | head -c 16)" || return 1
  [[ "$country" =~ ^[A-Za-z]{2}$ ]] || return 1
  printf '%s\n' "${country^^}"
}

container_outbound_ready() {
  container_running || return 1
  if command -v timeout >/dev/null 2>&1; then
    compose_base_timed 25 exec -T sub2api sh -lc \
      'code="$(curl -sS --connect-timeout 5 --max-time 15 -o /dev/null -w "%{http_code}" "$1" 2>/dev/null)" && [ "$code" = 204 ]' \
      _ "$PROXY_CHECK_URL" >/dev/null 2>&1
  else
    compose_base exec -T sub2api sh -lc \
      'code="$(curl -sS --connect-timeout 5 --max-time 15 -o /dev/null -w "%{http_code}" "$1" 2>/dev/null)" && [ "$code" = 204 ]' \
      _ "$PROXY_CHECK_URL" >/dev/null 2>&1
  fi
}

prepare_container_network() {
  if container_exists; then
    get_gateway
    return $?
  fi
  event progress "正在创建 Sub2API 容器网络"
  local services network_container=""
  services="$(compose_base config --services 2>/dev/null || true)"
  if grep -Fxq postgres <<<"$services"; then
    compose_base_timed 300 up -d postgres >/dev/null || return 1
  fi
  if grep -Fxq redis <<<"$services"; then
    compose_base_timed 300 up -d redis >/dev/null || return 1
  fi
  if grep -Fxq postgres <<<"$services"; then
    network_container="$(compose_base_timed 30 ps -q postgres 2>/dev/null | head -n1 | tr -d '\r')"
  elif grep -Fxq redis <<<"$services"; then
    network_container="$(compose_base_timed 30 ps -q redis 2>/dev/null | head -n1 | tr -d '\r')"
  fi
  [[ -n "$network_container" ]] || return 1
  GATEWAY="$(docker_timed 30 inspect "$network_container" --format '{{range .NetworkSettings.Networks}}{{println .Gateway}}{{end}}' 2>/dev/null | head -n1 | tr -d '\r')"
  [[ "$GATEWAY" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  write_override || return 1
  compose_managed_timed 300 create --no-deps sub2api >/dev/null || return 1
  refresh_container_id
  get_gateway
}

ensure_runtime() {
  resolve_project || fail 20 "找不到 Sub2API 项目或 Compose 文件"
  command -v docker >/dev/null 2>&1 || fail 21 "WSL 中未安装 Docker"
  ensure_docker || fail 22 "Docker 未运行，且客户端无法免密启动 Docker 服务"
  prepare_container_network || fail 23 "无法创建或读取 Sub2API Docker 网络"

  local country=""
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    proxy_outbound_ready || fail 24 "WSL 无法通过客户端验证的 Clash 代理桥访问 HTTPS"
    country="$(proxy_country || true)"
    if [[ -n "$country" ]]; then
      event progress "Clash HTTPS 出口检查通过 ($country)"
    else
      event progress "Clash HTTPS 出口检查通过（国家信息暂不可用）"
    fi

    ensure_relay
    case "$?" in
      0) ;;
      2) fail 25 "WSL 中未安装 socat" ;;
      3) fail 25 "WSL 用户级 systemd 不可用，无法持久托管 socat" ;;
      *) fail 26 "socat 中转启动失败，请查看客户端日志" ;;
    esac
  else
    stop_owned_relay
    event progress "已选择直连模式，不启动 Clash 或 socat"
  fi

  write_override || fail 27 "无法写入客户端托管的 Compose override"
  if ! container_running; then
    event progress "正在启动 Sub2API"
    compose_managed_timed 300 up -d --pull never >/dev/null || fail 27 "Sub2API Compose 启动失败或超时"
  elif ! container_proxy_matches; then
    event progress "Docker 网关已变化，正在刷新 Sub2API 代理配置"
    compose_managed_timed 300 up -d --pull never --no-deps --force-recreate sub2api >/dev/null \
      || fail 28 "Sub2API 代理配置刷新失败或超时"
  fi

  local index
  for index in {1..30}; do
    direct_health && break
    sleep 1
  done
  direct_health || fail 29 "Sub2API 已启动，但健康接口尚未就绪"
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    container_outbound_ready || fail 24 "Sub2API 容器代理已配置，但 HTTPS 出口不可用"
  fi
}

collect_status() {
  local project_found=false docker_ok=false running=false health="missing"
  local postgres_running=false postgres_health="missing" redis_running=false redis_health="missing"
  local gateway="" relay=false country="" service=false network_reachable=false image="" image_id=""
  local image_version="" image_revision="" operation="" operation_phase="" operation_warning=""
  local locked_version="" locked_reference="" locked_digest="" locked_revision="" update_consistency="unlocked"
  if resolve_project; then
    project_found=true
    if [[ -e "$IMAGE_LOCK_FILE" ]]; then
      if load_image_lock "$IMAGE_LOCK_FILE"; then
        locked_version="$LOCK_VERSION"
        locked_reference="$LOCK_REFERENCE"
        locked_digest="$LOCK_INDEX_DIGEST"
        locked_revision="$LOCK_REVISION"
        update_consistency="unknown"
      else
        update_consistency="mismatch"
        operation_warning="客户端托管的镜像锁无效；当前服务保持不变，更新与重建已阻止"
      fi
    fi
    if docker_ready; then
      docker_ok=true
      local dependency_id
      dependency_id="$(compose_base_timed 8 ps -q postgres 2>/dev/null | head -n1 | tr -d '\r' || true)"
      if [[ -n "$dependency_id" ]]; then
        postgres_running="$(docker inspect "$dependency_id" --format '{{.State.Running}}' 2>/dev/null || printf false)"
        postgres_health="$(docker inspect "$dependency_id" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' 2>/dev/null || printf missing)"
      fi
      dependency_id="$(compose_base_timed 8 ps -q redis 2>/dev/null | head -n1 | tr -d '\r' || true)"
      if [[ -n "$dependency_id" ]]; then
        redis_running="$(docker inspect "$dependency_id" --format '{{.State.Running}}' 2>/dev/null || printf false)"
        redis_health="$(docker inspect "$dependency_id" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' 2>/dev/null || printf missing)"
      fi
      if container_exists; then
        get_gateway || true
        gateway="$GATEWAY"
        running="$(docker inspect "$CONTAINER_ID" --format '{{.State.Running}}' 2>/dev/null || printf false)"
        health="$(docker inspect "$CONTAINER_ID" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' 2>/dev/null || printf missing)"
        image="$(docker inspect "$CONTAINER_ID" --format '{{.Config.Image}}' 2>/dev/null || true)"
        image_id="$(docker inspect "$CONTAINER_ID" --format '{{.Image}}' 2>/dev/null || true)"
        if [[ -n "$image_id" ]]; then
          image_version="$(docker image inspect "$image_id" --format '{{index .Config.Labels "org.opencontainers.image.version"}}' 2>/dev/null || true)"
          image_revision="$(docker image inspect "$image_id" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
          if [[ -n "$locked_version" ]]; then
            if image_matches_loaded_lock "$image_id" "$image"; then
              update_consistency="consistent"
            else
              update_consistency="mismatch"
            fi
          fi
        fi
        if network_path_ready; then
          relay=true
        fi
        if [[ "$NETWORK_MODE" == "clash" ]]; then
          if [[ "$relay" == true ]] && container_outbound_ready; then
            network_reachable=true
            country="$(container_country || true)"
          fi
        fi
      fi
    fi
  fi
  direct_health && service=true
  if [[ "$NETWORK_MODE" == "direct" && "$service" == true ]]; then
    network_reachable=true
  fi
  if [[ -f "$OPERATION_JOURNAL_FILE" ]]; then
    operation="$(journal_field operation || true)"
    operation_phase="$(journal_field phase || true)"
    if [[ -n "$operation" && "$operation_phase" != "complete" ]]; then
      operation_warning="检测到未完成的 $operation 操作（阶段: $operation_phase），请先核对服务和备份状态"
    fi
  fi
  kv projectFound "$project_found"
  kv dockerReady "$docker_ok"
  kv postgresRunning "$postgres_running"
  kv postgresHealth "$postgres_health"
  kv redisRunning "$redis_running"
  kv redisHealth "$redis_health"
  kv containerRunning "$running"
  kv containerHealth "$health"
  kv gateway "$gateway"
  kv relayReady "$relay"
  kv proxyCountry "$country"
  kv networkReachable "$network_reachable"
  kv serviceReady "$service"
  kv image "$image"
  kv imageVersion "$image_version"
  kv imageRevision "$image_revision"
  kv lockedVersion "$locked_version"
  kv lockedReference "$locked_reference"
  kv lockedDigest "$locked_digest"
  kv lockedRevision "$locked_revision"
  kv updateConsistency "$update_consistency"
  kv operationWarning "$operation_warning"
  kv operationJournalOperation "$operation"
  kv operationJournalPhase "$operation_phase"
  kv operationJournalBackupPath "$(journal_field backupPath 2>/dev/null || true)"
  kv operationJournalSafetyBackupPath "$(journal_field safetyBackupPath 2>/dev/null || true)"
}

action_status() {
  collect_status
}

action_startup() {
  event progress "正在安全恢复已有的 Sub2API 运行环境"
  require_bounded_commands
  resolve_project || fail 20 "找不到 Sub2API 项目或 Compose 文件"
  command -v docker >/dev/null 2>&1 || fail 21 "WSL 中未安装 Docker"
  ensure_docker || fail 22 "Docker 未运行，且客户端无法免密启动 Docker 服务"

  local services service country="" proxy_matches=true
  services="$(compose_base config --services 2>/dev/null)" \
    || fail 30 "无法读取 Sub2API Compose 服务列表"
  grep -Fxq sub2api <<<"$services" || fail 30 "Compose 中找不到 sub2api 服务"

  for service in postgres redis sub2api; do
    if [[ "$service" == "sub2api" ]] || grep -Fxq "$service" <<<"$services"; then
      existing_service_container "$service" \
        || fail 31 "未找到已有的 $service 容器；自动启动不会创建容器，请手动执行“启动 / 恢复链路”"
    fi
  done

  get_gateway || fail 23 "无法读取已有 Sub2API 容器的 Docker 网关"
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    proxy_outbound_ready || fail 24 "WSL 无法通过客户端验证的 Clash 代理桥访问 HTTPS"
    country="$(proxy_country || true)"
    if [[ -n "$country" ]]; then
      event progress "Clash HTTPS 出口检查通过 ($country)"
    else
      event progress "Clash HTTPS 出口检查通过（国家信息暂不可用）"
    fi

    ensure_relay
    case "$?" in
      0) ;;
      2) fail 25 "WSL 中未安装 socat" ;;
      3) fail 25 "WSL 用户级 systemd 不可用，无法持久托管 socat" ;;
      *) fail 26 "socat 中转启动失败，请查看客户端日志" ;;
    esac
  else
    stop_owned_relay
    event progress "直连模式无需 Clash 或 socat"
  fi

  if ! container_proxy_matches; then
    proxy_matches=false
    if [[ "$NETWORK_MODE" == "direct" ]]; then
      event warning "已有 sub2api 容器仍包含代理配置；自动启动不会重建容器，请手动执行“启动 / 恢复链路”以切换直连"
    else
      event warning "已有 sub2api 容器的代理配置与当前 Docker 网关不匹配；自动启动不会重建容器，请手动执行“启动 / 恢复链路”以修复"
    fi
  fi

  for service in postgres redis sub2api; do
    if [[ "$service" == "sub2api" ]] || grep -Fxq "$service" <<<"$services"; then
      start_existing_service "$service" || fail 32 "无法启动已有的 $service 容器"
    fi
  done

  local index
  for index in {1..30}; do
    direct_health && break
    sleep 1
  done
  direct_health || fail 29 "Sub2API 已启动，但健康接口尚未就绪"
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    container_outbound_ready || fail 24 "Sub2API 容器代理已配置，但 HTTPS 出口不可用"
  fi
  if [[ "$proxy_matches" == "true" ]]; then
    event progress "Sub2API 已安全恢复"
  else
    event warning "Sub2API 服务已启动，但代理配置需要手动确认修复"
  fi
  collect_status
}

action_ensure() {
  event progress "正在检查 WSL、Docker 和代理链路"
  require_bounded_commands
  ensure_runtime
  event progress "Sub2API 已就绪"
  collect_status
}

action_repair() {
  event progress "正在应用客户端托管的健康检查配置"
  require_bounded_commands
  ensure_runtime
  write_override || fail 40 "无法写入客户端托管的 Compose override"
  compose_managed_timed 300 up -d --pull never --no-deps --force-recreate sub2api >/dev/null \
    || fail 40 "修复配置应用失败或超时"
  local index
  for index in {1..70}; do
    refresh_container_id
    [[ "$(docker inspect "$CONTAINER_ID" --format '{{.State.Health.Status}}' 2>/dev/null)" == "healthy" ]] && break
    sleep 1
  done
  local health_state
  health_state="$(docker inspect "$CONTAINER_ID" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' 2>/dev/null)"
  if [[ "$health_state" != "healthy" ]] && [[ "$health_state" != "none" ]]; then
    fail 42 "健康检查修复后仍未达到可用状态"
  fi
  direct_health || fail 42 "健康检查修复后 Sub2API 接口仍未就绪"
  event progress "健康检查修复完成"
  collect_status
}

action_restart() {
  require_bounded_commands
  ensure_runtime
  event progress "正在重启 Sub2API 应用容器"
  compose_managed_timed 180 restart sub2api >/dev/null || fail 41 "Sub2API 重启失败或超时"
  local index
  for index in {1..30}; do
    direct_health && break
    sleep 1
  done
  direct_health || fail 42 "重启后 Sub2API 健康接口未就绪"
  collect_status
}

action_stop() {
  require_bounded_commands
  resolve_project || fail 20 "找不到 Sub2API 项目"
  if docker_ready; then
    event progress "正在停止 Sub2API 应用容器"
    compose_base_timed 120 stop sub2api >/dev/null 2>&1 || true
  fi
  stop_owned_relay
  collect_status
}

action_provision() {
  event progress "正在准备全新的 Sub2API 官方部署"
  acquire_operation_lock
  require_bounded_commands
  [[ "$PROVISION_REF" == "$VERIFIED_PROVISION_REF" ]] \
    || fail 62 "客户端尚未验证 Sub2API 发布版本 $PROVISION_REF"
  expand_project_input
  [[ -n "$PROJECT_INPUT" && "$PROJECT_INPUT" != "/" && "$PROJECT_INPUT" != "$HOME" ]] \
    || fail 64 "不允许把 Sub2API 项目部署到 WSL 根目录或用户主目录"
  local target="$PROJECT_INPUT" parent base stage base_url services images marker resume=false
  parent="$(dirname "$target")"
  base="$(basename "$target")"
  marker="$target/.sub2api-desktop-provision-v1"
  [[ "$base" != "." && "$base" != ".." ]] || fail 64 "Sub2API 项目目录无效"
  mkdir -p "$parent" || fail 65 "无法创建 Sub2API 项目父目录"
  if [[ -e "$target" ]]; then
    [[ -d "$target" ]] || fail 65 "Sub2API 项目路径已存在且不是目录"
    if [[ -n "$(find "$target" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then
      if [[ -f "$marker" && ! -L "$marker" ]] \
        && grep -Fxq 'SUB2API_DESKTOP_PROVISION_V1' "$marker" \
        && grep -Fxq "ref=$VERIFIED_PROVISION_REF" "$marker" \
        && grep -Fxq "target=$target" "$marker"; then
        resume=true
      else
        fail 65 "Sub2API 项目目录非空，且不是可继续的客户端部署"
      fi
    fi
  fi

  command -v curl >/dev/null 2>&1 || fail 63 "WSL 中未安装 curl"
  command -v sha256sum >/dev/null 2>&1 || fail 63 "WSL 中未安装 sha256sum"
  command -v docker >/dev/null 2>&1 || fail 21 "WSL 中未安装 Docker"
  ensure_docker || fail 22 "Docker 未运行，且客户端无法免密启动 Docker 服务"

  if [[ "$resume" == true ]]; then
    event progress "检测到客户端上次中断的新建部署，正在校验并继续"
    [[ -f "$target/docker-compose.local.yml" && ! -L "$target/docker-compose.local.yml" ]] \
      || fail 69 "待继续部署的 Compose 文件不存在或不安全"
    [[ "$(sha256sum -- "$target/docker-compose.local.yml" | awk '{print $1}')" == "$VERIFIED_COMPOSE_SHA256" ]] \
      || fail 69 "待继续部署的 Compose 文件与已验证官方模板不一致"
    [[ -f "$target/.env" && ! -L "$target/.env" ]] || fail 69 "待继续部署的环境配置不存在或不安全"
    [[ -d "$target/data" && -d "$target/postgres_data" && -d "$target/redis_data" ]] \
      || fail 69 "待继续部署的数据目录不完整"
    PROJECT_INPUT="$target"
    resolve_project || fail 69 "待继续部署的 Sub2API Compose 文件不可读"
    write_provision_image_lock || fail 69 "无法恢复已验证的初始镜像锁"
    event progress "部署文件校验通过，正在继续拉取镜像并启动服务"
    ensure_runtime
    rm -f -- "$marker" || fail 69 "部署成功，但无法清除客户端继续标记"
    event progress "Sub2API $PROVISION_REF 首次部署已继续完成"
    collect_status
    return
  fi

  stage="$parent/.sub2api-desktop-stage-$$"
  [[ ! -e "$stage" ]] || fail 65 "Sub2API 临时部署目录已存在"
  mkdir -m 700 "$stage" || fail 65 "无法创建 Sub2API 临时部署目录"
  ACTIVE_STAGE="$stage"
  base_url="https://raw.githubusercontent.com/Wei-Shaw/sub2api/$PROVISION_REF/deploy"

  event progress "正在下载并校验 Sub2API $PROVISION_REF 官方部署文件"
  download_verified "$base_url/docker-compose.local.yml" \
    "$stage/docker-compose.local.yml" "$VERIFIED_COMPOSE_SHA256"
  case "$?" in
    0) ;;
    2) fail 66 "官方 Compose 文件 SHA-256 校验失败" ;;
    *) fail 66 "官方 Compose 文件下载失败" ;;
  esac
  download_verified "$base_url/.env.example" "$stage/.env.example" "$VERIFIED_ENV_SHA256"
  case "$?" in
    0) ;;
    2) fail 66 "官方环境变量示例 SHA-256 校验失败" ;;
    *) fail 66 "官方环境变量示例下载失败" ;;
  esac

  cp "$stage/.env.example" "$stage/.env" || fail 67 "无法生成 Sub2API 环境配置"
  set_env_value "$stage/.env" BIND_HOST 127.0.0.1 || fail 67 "无法限制 Sub2API 监听地址"
  set_env_value "$stage/.env" POSTGRES_PASSWORD "$(random_hex 32)" || fail 67 "无法生成 PostgreSQL 密码"
  set_env_value "$stage/.env" REDIS_PASSWORD "$(random_hex 32)" || fail 67 "无法生成 Redis 密码"
  set_env_value "$stage/.env" ADMIN_PASSWORD "$(random_hex 24)" || fail 67 "无法生成管理员密码"
  set_env_value "$stage/.env" JWT_SECRET "$(random_hex 32)" || fail 67 "无法生成 JWT 密钥"
  set_env_value "$stage/.env" TOTP_ENCRYPTION_KEY "$(random_hex 32)" || fail 67 "无法生成 TOTP 密钥"
  chmod 600 "$stage/.env" || fail 67 "无法保护 Sub2API 环境配置权限"
  mkdir -m 700 "$stage/data" "$stage/postgres_data" "$stage/redis_data" \
    || fail 67 "无法创建 Sub2API 数据目录"

  services="$(cd "$stage" && timeout --foreground 60s docker compose --env-file .env -f docker-compose.local.yml config --services 2>/dev/null)" \
    || fail 68 "官方 Compose 配置验证失败"
  [[ "$(sort <<<"$services" | paste -sd, -)" == "postgres,redis,sub2api" ]] \
    || fail 68 "官方 Compose 服务名不符合客户端约定"
  images="$(cd "$stage" && timeout --foreground 60s docker compose --env-file .env -f docker-compose.local.yml config --images 2>/dev/null)" \
    || fail 68 "无法读取官方 Compose 镜像列表"
  [[ "$(sort <<<"$images" | paste -sd, -)" == "postgres:18-alpine,redis:8-alpine,weishaw/sub2api:latest" ]] \
    || fail 68 "官方 Compose 镜像不符合已验证版本"

  printf 'SUB2API_DESKTOP_PROVISION_V1\nref=%s\ntarget=%s\n' \
    "$VERIFIED_PROVISION_REF" "$target" >"$stage/.sub2api-desktop-provision-v1" \
    || fail 69 "无法写入客户端部署继续标记"
  chmod 600 "$stage/.sub2api-desktop-provision-v1" || fail 69 "无法保护客户端部署继续标记"

  if [[ -d "$target" ]]; then
    rmdir "$target" || fail 69 "Sub2API 项目目录在部署期间发生了变化"
  fi
  mv "$stage" "$target" || fail 69 "无法原子安装 Sub2API 项目文件"
  ACTIVE_STAGE=""
  PROJECT_INPUT="$target"
  resolve_project || fail 69 "新部署的 Sub2API Compose 文件不可读"
  write_provision_image_lock || fail 69 "无法写入已验证的初始镜像锁"
  event progress "官方部署文件已安装，正在拉取镜像并启动服务"
  ensure_runtime
  rm -f -- "$marker" || fail 69 "部署成功，但无法清除客户端继续标记"
  event progress "Sub2API $PROVISION_REF 首次部署完成；管理员凭据保存在项目 .env 文件中"
  collect_status
}

backup_info() {
  local directory="$1" protected="${2:-false}" protection_reason="${3:-}"
  local id created_at image database_bytes restorable=false total_bytes=0 associated_digest=""
  id="$(basename -- "$directory")"
  created_at="$(metadata_field "$directory/metadata.tsv" createdAt 2>/dev/null || printf '%s' "$id")"
  image="$(metadata_field "$directory/metadata.tsv" imageId 2>/dev/null || true)"
  [[ -n "$image" ]] || image="$(head -n1 "$directory/image-before-update.txt" 2>/dev/null || true)"
  if [[ -f "$directory/sub2api.dump" ]]; then
    database_bytes="$(stat -c '%s' -- "$directory/sub2api.dump" 2>/dev/null || printf 0)"
  elif [[ -f "$directory/sub2api.sql" ]]; then
    database_bytes="$(stat -c '%s' -- "$directory/sub2api.sql" 2>/dev/null || printf 0)"
  else
    database_bytes=0
  fi
  total_bytes="$(du -sb -- "$directory" 2>/dev/null | awk '{print $1}' || printf 0)"
  [[ "$total_bytes" =~ ^[0-9]+$ ]] || total_bytes=0
  associated_digest="$(metadata_field "$directory/metadata.tsv" imageDigest 2>/dev/null || true)"
  if verify_backup_static "$directory"; then
    if [[ -n "$image" ]] && docker_timed 15 image inspect "$image" >/dev/null 2>&1; then
      restorable=true
      if [[ -f "$directory/desktop-image-lock.tsv" ]]; then
        load_image_lock "$directory/desktop-image-lock.tsv" || restorable=false
        if [[ "$restorable" == true ]]; then
          [[ "$(docker_timed 15 image inspect "$LOCK_REFERENCE" --format '{{.Id}}' 2>/dev/null || true)" == "$image" ]] \
            || restorable=false
        fi
      fi
    fi
  fi
  backup_record "$id" "$created_at" "$directory" "$image" "$database_bytes" "$restorable" \
    "$total_bytes" "$associated_digest" "$protected" "$protection_reason"
}

backup_protection_reason() {
  local directory="$1" position="$2" id reason journal_phase journal_backup journal_safety journal_prior_backup journal_prior_safety last_success=""
  id="$(basename -- "$directory")"
  if (( position < 5 )); then
    printf '%s\n' "最近 5 份备份"
    return 0
  fi
  if [[ -f "$LAST_SUCCESSFUL_UPDATE_BACKUP_FILE" && ! -L "$LAST_SUCCESSFUL_UPDATE_BACKUP_FILE" ]]; then
    last_success="$(head -n1 "$LAST_SUCCESSFUL_UPDATE_BACKUP_FILE" 2>/dev/null || true)"
  fi
  if [[ "$id" == "$last_success" ]]; then
    printf '%s\n' "最后一次成功更新快照"
    return 0
  fi
  reason="$(metadata_field "$directory/metadata.tsv" reason 2>/dev/null || true)"
  if [[ "$reason" == "pre-restore" ]]; then
    printf '%s\n' "恢复前安全快照"
    return 0
  fi
  journal_phase="$(journal_field phase 2>/dev/null || true)"
  if [[ -n "$journal_phase" && "$journal_phase" != "complete" ]]; then
    journal_backup="$(journal_field backupPath 2>/dev/null || true)"
    journal_safety="$(journal_field safetyBackupPath 2>/dev/null || true)"
    journal_prior_backup="$(journal_field priorBackupPath 2>/dev/null || true)"
    journal_prior_safety="$(journal_field priorSafetyBackupPath 2>/dev/null || true)"
    if [[ "$directory" == "$journal_backup" || "$directory" == "$journal_safety" || "$directory" == "$journal_prior_backup" || "$directory" == "$journal_prior_safety" ]]; then
      printf '%s\n' "活动操作 journal 引用"
      return 0
    fi
  fi
  return 1
}

action_list_backups() {
  resolve_project || fail 20 "找不到 Sub2API 项目或 Compose 文件"
  local root directories=() directory count=0 position=0 protection_reason=""
  if [[ ! -e "$PWD/backups" ]]; then
    kv backupCount 0
    collect_status
    return 0
  fi
  [[ -d "$PWD/backups" && ! -L "$PWD/backups" ]] || fail 70 "备份根目录无效或是符号链接"
  root="$(realpath -e -- "$PWD/backups")" || fail 70 "无法解析备份根目录"
  mapfile -t directories < <(find "$root" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' 2>/dev/null | sort -r)
  for directory in "${directories[@]}"; do
    directory="$root/$directory"
    [[ -d "$directory" && ! -L "$directory" ]] || continue
    valid_backup_id "$(basename -- "$directory")" || continue
    protection_reason="$(backup_protection_reason "$directory" "$position" || true)"
    if [[ -n "$protection_reason" ]]; then
      backup_info "$directory" true "$protection_reason"
    else
      backup_info "$directory" false ""
    fi
    count=$((count + 1))
    position=$((position + 1))
  done
  kv backupCount "$count"
  collect_status
}

action_cleanup_backups() {
  event progress "正在复验备份清理范围"
  acquire_operation_lock
  prepare_operation_journal cleanup || fail 88 "存在未完成操作，备份清理已阻止"
  resolve_project || fail 20 "找不到 Sub2API 项目或 Compose 文件"
  [[ -n "$BACKUP_SELECTOR" && ${#BACKUP_SELECTOR} -le 4096 ]] || fail 85 "清理候选为空或超出限制"
  local root id directory resolved position reason retained_tag
  local ids=() names=() targets=() tags=()
  [[ -d "$PWD/backups" && ! -L "$PWD/backups" ]] || fail 70 "备份根目录无效或是符号链接"
  root="$(realpath -e -- "$PWD/backups")" || fail 70 "无法解析备份根目录"
  IFS=',' read -r -a ids <<<"$BACKUP_SELECTOR"
  (( ${#ids[@]} > 0 && ${#ids[@]} <= 100 )) || fail 85 "清理候选数量无效"
  while IFS= read -r id; do
    valid_backup_id "$id" || continue
    [[ -d "$root/$id" && ! -L "$root/$id" ]] || continue
    names+=("$id")
  done < <(find "$root" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' 2>/dev/null | sort -r)
  for id in "${ids[@]}"; do
    valid_backup_id "$id" || fail 85 "清理候选包含无效备份 ID"
    directory="$root/$id"
    [[ -d "$directory" && ! -L "$directory" ]] || fail 85 "清理候选不存在或不是普通目录"
    resolved="$(realpath -e -- "$directory")" || fail 85 "无法解析清理候选"
    [[ "$(dirname -- "$resolved")" == "$root" && "$(basename -- "$resolved")" == "$id" ]] \
      || fail 85 "清理候选路径逃逸"
    position=-1
    local index
    for index in "${!names[@]}"; do
      if [[ "${names[$index]}" == "$id" ]]; then position="$index"; break; fi
    done
    (( position >= 0 )) || fail 85 "无法确认清理候选顺序"
    reason="$(backup_protection_reason "$resolved" "$position" || true)"
    [[ -z "$reason" ]] || fail 86 "备份 $id 受保护，原因: $reason"
    retained_tag="$(metadata_field "$resolved/metadata.tsv" retainedImageRef 2>/dev/null || true)"
    targets+=("$resolved")
    tags+=("$retained_tag")
  done
  for position in "${!targets[@]}"; do
    directory="${targets[$position]}"
    id="$(basename -- "$directory")"
    rm -rf -- "$directory" || fail 87 "删除备份 $id 失败"
    retained_tag="${tags[$position]}"
    if [[ "$retained_tag" == "sub2api-desktop-backup:$id" ]]; then
      docker_timed 60 image rm "$retained_tag" >/dev/null 2>&1 || true
    fi
    event progress "已清理备份 $id"
  done
  event progress "已清理 ${#targets[@]} 份非保护备份"
  collect_status
}

prepare_backup_verification() {
  resolve_project || fail 20 "找不到 Sub2API 项目或 Compose 文件"
  command -v docker >/dev/null 2>&1 || fail 21 "WSL 中未安装 Docker"
  command -v realpath >/dev/null 2>&1 || fail 63 "WSL 中未安装 realpath"
  command -v sha256sum >/dev/null 2>&1 || fail 63 "WSL 中未安装 sha256sum"
  require_bounded_commands
  ensure_docker || fail 22 "Docker 未运行，且客户端无法免密启动 Docker 服务"
  existing_service_container postgres || fail 31 "未找到已有的 postgres 容器"
  start_existing_service postgres || fail 32 "无法启动已有的 postgres 容器"
  resolve_backup_dir || fail 70 "备份 ID 无效、备份不存在或路径逃逸"
  verify_backup_static "$RESOLVED_BACKUP_DIR" \
    || fail 71 "备份文件、元数据、SHA-256 或当前 Compose/.env 兼容性校验失败"
  local backup_database current_database
  backup_database="$(metadata_field "$RESOLVED_BACKUP_DIR/metadata.tsv" databaseName)" || fail 71 "备份缺少数据库名称"
  current_database="$(compose_base_timed 30 exec -T postgres sh -lc 'printf %s "${POSTGRES_DB:-sub2api}"' 2>/dev/null)" \
    || fail 72 "无法读取当前 PostgreSQL 数据库名称"
  [[ -n "$backup_database" && "$backup_database" == "$current_database" ]] \
    || fail 72 "备份数据库与当前 Compose 数据库不匹配"
  verify_backup_archive "$RESOLVED_BACKUP_DIR" || fail 72 "PostgreSQL 归档无法通过 pg_restore 校验"
  if [[ -f "$RESOLVED_BACKUP_DIR/desktop-image-lock.tsv" ]]; then
    local locked_image_id expected_image_id
    load_image_lock "$RESOLVED_BACKUP_DIR/desktop-image-lock.tsv" || fail 73 "备份中的镜像锁无效"
    expected_image_id="$(metadata_field "$RESOLVED_BACKUP_DIR/metadata.tsv" imageId)"
    locked_image_id="$(docker_timed 30 image inspect "$LOCK_REFERENCE" --format '{{.Id}}' 2>/dev/null || true)"
    [[ "$locked_image_id" == "$expected_image_id" && "$LOCK_CONFIG_DIGEST" == "$expected_image_id" ]] \
      || fail 73 "备份镜像与固定 digest 已不在本机，不能完整恢复"
  fi
}

action_verify_backup() {
  acquire_operation_lock
  prepare_backup_verification
  local image_id
  image_id="$(metadata_field "$RESOLVED_BACKUP_DIR/metadata.tsv" imageId)"
  docker_timed 30 image inspect "$image_id" >/dev/null 2>&1 || fail 73 "备份对应的 Docker 镜像已不在本机，不能完整恢复"
  backup_info "$RESOLVED_BACKUP_DIR"
  event progress "备份 $BACKUP_SELECTOR 已通过完整性与可恢复性校验"
  collect_status
}

restore_database_archive() {
  local directory="$1"
  compose_base_timed 180 exec -T postgres sh -lc '
    set -eu
    db="${POSTGRES_DB:-sub2api}"
    user="${POSTGRES_USER:-sub2api}"
    dropdb --if-exists --force --maintenance-db=template1 -U "$user" "$db"
    createdb --maintenance-db=template1 --owner="$user" -U "$user" "$db"
  ' || return 1
  compose_base_timed 900 exec -T postgres sh -lc \
    'pg_restore --exit-on-error --no-owner --no-privileges -U "${POSTGRES_USER:-sub2api}" -d "${POSTGRES_DB:-sub2api}"' \
    <"$directory/sub2api.dump"
}

rollback_image() {
  local image_id="$1" base_image_ref="$2" index previous_lock=false
  [[ -n "$image_id" && -n "$base_image_ref" ]] || return 1
  docker_timed 30 image inspect "$image_id" >/dev/null 2>&1 || return 1
  if [[ -f "$PREVIOUS_IMAGE_LOCK_FILE" ]]; then
    previous_lock=true
  fi
  restore_previous_image_lock || return 1
  if [[ "$previous_lock" == false ]]; then
    [[ "$base_image_ref" != *@* ]] || return 1
    docker_timed 60 tag "$image_id" "$base_image_ref" || return 1
  fi
  compose_managed_timed 300 up -d --pull never --no-deps --force-recreate sub2api >/dev/null || return 1
  for index in {1..60}; do
    direct_health && return 0
    sleep 1
  done
  return 1
}

version_greater_than() {
  local left_major left_minor left_patch right_major right_minor right_patch
  IFS=. read -r left_major left_minor left_patch <<<"$1"
  IFS=. read -r right_major right_minor right_patch <<<"$2"
  (( left_major > right_major )) && return 0
  (( left_major < right_major )) && return 1
  (( left_minor > right_minor )) && return 0
  (( left_minor < right_minor )) && return 1
  (( left_patch > right_patch ))
}

verify_local_update_candidate() {
  local image_id version revision source os architecture repo_digest expected_repo_digest
  validate_update_candidate || return 1
  image_id="$(docker_timed 30 image inspect "$UPDATE_DOCKER_REFERENCE" --format '{{.Id}}' 2>/dev/null || true)"
  [[ "$image_id" == "$UPDATE_CONFIG_DIGEST" ]] || return 2
  version="$(docker_timed 30 image inspect "$UPDATE_DOCKER_REFERENCE" --format '{{index .Config.Labels "org.opencontainers.image.version"}}' 2>/dev/null || true)"
  revision="$(docker_timed 30 image inspect "$UPDATE_DOCKER_REFERENCE" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
  source="$(docker_timed 30 image inspect "$UPDATE_DOCKER_REFERENCE" --format '{{index .Config.Labels "org.opencontainers.image.source"}}' 2>/dev/null || true)"
  os="$(docker_timed 30 image inspect "$UPDATE_DOCKER_REFERENCE" --format '{{.Os}}' 2>/dev/null || true)"
  architecture="$(docker_timed 30 image inspect "$UPDATE_DOCKER_REFERENCE" --format '{{.Architecture}}' 2>/dev/null || true)"
  [[ "$version" == "$UPDATE_VERSION" && "$revision" == "$UPDATE_COMMIT" && "$source" == "$UPDATE_SOURCE" ]] || return 3
  [[ "$os" == "linux" && "$architecture" == "amd64" ]] || return 4
  expected_repo_digest="weishaw/sub2api@$UPDATE_INDEX_DIGEST"
  while IFS= read -r repo_digest; do
    [[ "$repo_digest" == "$expected_repo_digest" ]] && return 0
  done < <(docker_timed 30 image inspect "$UPDATE_DOCKER_REFERENCE" --format '{{range .RepoDigests}}{{println .}}{{end}}' 2>/dev/null)
  return 5
}

pull_and_verify_update_candidate() {
  validate_update_candidate || return 1
  event progress "正在拉取已验证候选镜像 $UPDATE_DOCKER_TAG"
  docker_timed 900 pull "$UPDATE_DOCKER_REFERENCE" >/dev/null || return 6
  verify_local_update_candidate
}

ensure_update_disk_space() {
  local available_kb available_bytes database_bytes required_bytes minimum_bytes=$((2 * 1024 * 1024 * 1024))
  available_kb="$(df -Pk -- "$PWD" 2>/dev/null | awk 'NR == 2 { print $4 }')" || return 1
  [[ "$available_kb" =~ ^[0-9]+$ ]] || return 1
  available_bytes=$((available_kb * 1024))
  database_bytes="$(compose_base_timed 30 exec -T postgres sh -lc \
    'psql -At -U "${POSTGRES_USER:-sub2api}" -d "${POSTGRES_DB:-sub2api}" -c "select pg_database_size(current_database())"' \
    2>/dev/null | tr -d '\r[:space:]')" || return 1
  [[ "$database_bytes" =~ ^[0-9]+$ ]] || return 1
  required_bytes=$((database_bytes * 3 + 1024 * 1024 * 1024))
  (( required_bytes < minimum_bytes )) && required_bytes=$minimum_bytes
  kv updateDiskAvailableBytes "$available_bytes"
  kv updateDiskRequiredBytes "$required_bytes"
  (( available_bytes >= required_bytes ))
}

action_restore() {
  event progress "正在校验显式选择的恢复备份"
  acquire_operation_lock
  prepare_operation_journal restore || fail 88 "无法保留现有恢复 journal"
  prepare_backup_verification
  local target_dir="$RESOLVED_BACKUP_DIR" target_image current_image base_image_ref services service index target_has_lock=false
  target_image="$(metadata_field "$target_dir/metadata.tsv" imageId)"
  [[ "$target_image" =~ ^sha256:[a-f0-9]{64}$ ]] || fail 73 "备份镜像 ID 格式无效"
  [[ "$(head -n1 "$target_dir/image-before-update.txt")" == "$target_image" ]] || fail 73 "备份镜像元数据不一致"
  docker_timed 30 image inspect "$target_image" >/dev/null 2>&1 || fail 73 "备份对应的 Docker 镜像已不在本机"
  base_image_ref="$(compose_base config --images sub2api 2>/dev/null | head -n1 | tr -d '\r')"
  [[ -n "$base_image_ref" && "$base_image_ref" != *@* ]] || fail 73 "官方 Compose 基础镜像引用无效"
  [[ ! -f "$target_dir/desktop-image-lock.tsv" ]] || target_has_lock=true
  services="$(compose_base config --services 2>/dev/null)" || fail 30 "无法读取 Compose 服务列表"
  for service in postgres redis; do
    if grep -Fxq "$service" <<<"$services"; then
      existing_service_container "$service" || fail 31 "未找到已有的 $service 容器"
      start_existing_service "$service" || fail 32 "无法启动已有的 $service 容器"
    fi
  done
  existing_service_container sub2api || fail 31 "未找到已有的 sub2api 容器"
  get_gateway || fail 23 "无法读取 Sub2API Docker 网关"
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    proxy_outbound_ready || fail 24 "WSL 无法通过 Clash 访问 HTTPS"
    ensure_relay || fail 26 "socat 中转启动失败"
  else
    stop_owned_relay
  fi
  write_override || fail 49 "无法写入恢复所需的 Compose override"
  current_image="$(docker inspect "$CONTAINER_ID" --format '{{.Image}}' 2>/dev/null || true)"
  journal_begin restore verifying "$target_dir" "" "$current_image" "$target_image" "恢复目标已通过校验"

  event progress "恢复前正在创建当前状态安全备份"
  journal_stage safety-backup "$target_dir" "" "$target_image" "正在创建恢复前安全备份"
  create_backup pre-restore || fail 74 "恢复前安全备份失败，数据库未修改"
  JOURNAL_SAFETY_BACKUP_PATH="$CREATED_BACKUP_DIR"
  journal_stage safety-ready "$target_dir" "$CREATED_BACKUP_DIR" "$target_image" "恢复前安全备份已完成"
  event progress "恢复前安全备份已保存到 $CREATED_BACKUP_DIR"

  resolve_backup_dir || fail 70 "安全备份期间恢复目标发生变化，数据库未修改"
  [[ "$RESOLVED_BACKUP_DIR" == "$target_dir" ]] || fail 70 "恢复目标路径发生变化，数据库未修改"
  verify_backup_static "$target_dir" || fail 71 "恢复目标在安全备份期间发生变化，数据库未修改"
  verify_backup_archive "$target_dir" || fail 72 "恢复目标归档复验失败，数据库未修改"
  docker_timed 30 image inspect "$target_image" >/dev/null 2>&1 || fail 73 "恢复目标镜像在安全备份期间被移除"
  journal_stage target-reverified "$target_dir" "$CREATED_BACKUP_DIR" "$target_image" "恢复目标已在修改数据库前复验"

  control critical-begin database-restore
  journal_stage stopping-service "$target_dir" "$CREATED_BACKUP_DIR" "$target_image" "正在停止应用容器"
  compose_base_timed 120 stop sub2api >/dev/null || fail 75 "恢复前无法停止 Sub2API 应用容器"
  journal_stage restoring-database "$target_dir" "$CREATED_BACKUP_DIR" "$target_image" "正在恢复 PostgreSQL"
  restore_database_archive "$target_dir" || fail 76 "PostgreSQL 恢复失败；应用保持停止，请使用恢复前安全备份"
  journal_stage restoring-image "$target_dir" "$CREATED_BACKUP_DIR" "$target_image" "正在恢复应用镜像"
  if [[ "$target_has_lock" == true ]]; then
    load_image_lock "$target_dir/desktop-image-lock.tsv" || fail 77 "数据库已恢复，但备份镜像锁复验失败"
    [[ "$LOCK_CONFIG_DIGEST" == "$target_image" ]] || fail 77 "数据库已恢复，但备份镜像锁与镜像 ID 不一致"
    cp -- "$target_dir/desktop-image-lock.tsv" "$IMAGE_LOCK_FILE.tmp" || fail 77 "数据库已恢复，但无法暂存备份镜像锁"
    chmod 600 "$IMAGE_LOCK_FILE.tmp" || fail 77 "数据库已恢复，但无法保护备份镜像锁"
    mv "$IMAGE_LOCK_FILE.tmp" "$IMAGE_LOCK_FILE" || fail 77 "数据库已恢复，但无法安装备份镜像锁"
  else
    rm -f -- "$IMAGE_LOCK_FILE" || fail 77 "数据库已恢复，但无法恢复旧版未锁定镜像配置"
    docker_timed 60 tag "$target_image" "$base_image_ref" || fail 77 "数据库已恢复，但无法恢复应用镜像标签"
  fi
  write_override || fail 77 "数据库已恢复，但无法恢复客户端托管配置"
  compose_managed_timed 300 up -d --pull never --no-deps --force-recreate sub2api >/dev/null \
    || fail 77 "数据库已恢复，但 Sub2API 应用容器启动失败"
  journal_stage health-check "$target_dir" "$CREATED_BACKUP_DIR" "$target_image" "正在验证恢复后的健康状态"
  for index in {1..90}; do
    direct_health && break
    sleep 1
  done
  direct_health || fail 78 "备份已恢复，但 Sub2API 健康接口未就绪"
  if [[ "$NETWORK_MODE" == "clash" ]]; then
    container_outbound_ready || fail 78 "备份已恢复，但 Sub2API 容器 HTTPS 出口不可用"
  fi
  control critical-end database-restore
  journal_complete "备份 $BACKUP_SELECTOR 恢复完成；恢复前安全备份为 $CREATED_BACKUP_ID"
  event progress "备份 $BACKUP_SELECTOR 已恢复；恢复前安全备份为 $CREATED_BACKUP_ID"
  collect_status
}

action_update() {
  event progress "更新前检查运行环境"
  acquire_operation_lock
  prepare_operation_journal update || fail 88 "存在未完成操作，更新已阻止"
  require_bounded_commands
  command -v realpath >/dev/null 2>&1 || fail 63 "WSL 中未安装 realpath"
  command -v sha256sum >/dev/null 2>&1 || fail 63 "WSL 中未安装 sha256sum"
  validate_update_candidate || fail 80 "主进程未提供完整、固定且已验证的官方更新候选"
  action_startup
  local old_image_id old_image_ref base_image_ref old_version new_image_id index verify_result old_lock_path=""
  refresh_container_id
  old_image_id="$(docker inspect "$CONTAINER_ID" --format '{{.Image}}' 2>/dev/null || true)"
  old_image_ref="$(docker inspect "$CONTAINER_ID" --format '{{.Config.Image}}' 2>/dev/null || true)"
  [[ -n "$old_image_id" && -n "$old_image_ref" ]] || fail 48 "无法确定更新前 Sub2API 镜像"
  old_version="$(docker image inspect "$old_image_id" --format '{{index .Config.Labels "org.opencontainers.image.version"}}' 2>/dev/null || true)"
  [[ "$old_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 48 "当前镜像缺少可验证版本标签，已阻止自动更新"
  version_greater_than "$UPDATE_VERSION" "$old_version" \
    || fail 51 "候选版本 $UPDATE_VERSION 不高于当前版本 $old_version，已阻止重复更新或降级"
  base_image_ref="$(compose_base config --images sub2api 2>/dev/null | head -n1 | tr -d '\r')"
  [[ -n "$base_image_ref" ]] || fail 48 "无法读取官方 Compose 中的 Sub2API 镜像"
  snapshot_current_image_lock || fail 81 "当前镜像锁无效，已在拉取候选前中止"
  if [[ -f "$PREVIOUS_IMAGE_LOCK_FILE" ]]; then
    old_lock_path="$PREVIOUS_IMAGE_LOCK_FILE"
    load_image_lock "$PREVIOUS_IMAGE_LOCK_FILE" || fail 81 "更新前镜像锁复验失败"
    image_matches_loaded_lock "$old_image_id" "$old_image_ref" \
      || fail 81 "当前容器与更新前镜像锁不一致，已在拉取候选前中止"
  fi
  journal_begin update pulling "" "" "$old_image_id" "" "正在拉取并复验固定候选镜像" "$old_lock_path"

  pull_and_verify_update_candidate
  verify_result=$?
  case "$verify_result" in
    0) ;;
    1) fail 80 "更新候选字段不完整或不一致" ;;
    2) fail 82 "候选镜像 config digest 与 Docker Registry 验证结果不一致" ;;
    3) fail 82 "候选镜像 OCI version、revision 或 source 不一致" ;;
    4) fail 82 "候选镜像不是已验证的 linux/amd64 平台" ;;
    5) fail 82 "候选镜像 RepoDigest 与固定 index digest 不一致" ;;
    6) fail 52 "固定候选镜像拉取失败或超时；当前服务未切换" ;;
    *) fail 82 "候选镜像复验失败" ;;
  esac
  ensure_update_disk_space || fail 83 "更新所需磁盘空间不足或无法安全估算；当前服务未切换"
  new_image_id="$UPDATE_CONFIG_DIGEST"
  JOURNAL_NEW_IMAGE="$new_image_id"
  journal_stage comparing "" "" "$new_image_id" "候选镜像的 digest 与 OCI 标签已复验"

  journal_stage backing-up "" "" "$new_image_id" "正在创建更新前备份"
  create_backup pre-update || fail 50 "PostgreSQL 可恢复备份或校验失败，已取消更新"
  JOURNAL_BACKUP_PATH="$CREATED_BACKUP_DIR"
  journal_stage backup-ready "$CREATED_BACKUP_DIR" "" "$new_image_id" "更新前备份已验证"
  event progress "数据库备份已保存并校验: $CREATED_BACKUP_DIR"

  if ! verify_local_update_candidate; then
    journal_complete "候选镜像在备份期间发生变化，服务未切换"
    fail 82 "候选镜像在备份期间发生变化，已在切换前中止"
  fi
  if ! write_update_image_lock; then
    journal_complete "无法写入候选镜像锁，服务未切换"
    fail 49 "无法原子写入已验证镜像锁"
  fi
  if ! write_override; then
    if restore_previous_image_lock; then
      journal_complete "Compose override 写入失败，旧镜像锁已恢复，服务未切换"
      fail 49 "无法写入更新所需的 Compose override；旧镜像锁已恢复"
    fi
    journal_stage lock-recovery-failed "$CREATED_BACKUP_DIR" "" "$new_image_id" "候选 override 与旧镜像锁均无法写入"
    fail 55 "无法写入更新所需的 Compose override，且旧镜像锁恢复失败；请保留 journal 与安全快照"
  fi
  control critical-begin update-switch
  journal_stage switching "$CREATED_BACKUP_DIR" "" "$new_image_id" "正在切换应用镜像"
  event progress "正在切换到新镜像"
  if ! compose_managed_timed 300 up -d --pull never --no-deps --force-recreate sub2api >/dev/null; then
    event warning "新镜像启动失败，正在自动回滚应用镜像"
    journal_stage rolling-back "$CREATED_BACKUP_DIR" "" "$new_image_id" "新镜像启动失败"
    if rollback_image "$old_image_id" "$base_image_ref"; then
      control critical-end update-switch
      fail 53 "新镜像启动失败，已回滚应用镜像；数据库若已迁移请使用已验证备份恢复"
    fi
    fail 55 "新镜像启动和应用镜像回滚均失败，请使用已验证备份恢复"
  fi

  journal_stage health-check "$CREATED_BACKUP_DIR" "" "$new_image_id" "正在验证新镜像健康状态"
  for index in {1..90}; do
    direct_health && break
    sleep 1
  done
  if ! direct_health; then
    event warning "新镜像未就绪，正在自动回滚应用镜像"
    journal_stage rolling-back "$CREATED_BACKUP_DIR" "" "$new_image_id" "新镜像健康检查失败"
    if rollback_image "$old_image_id" "$base_image_ref"; then
      control critical-end update-switch
      fail 54 "新镜像未通过健康检查，已回滚应用镜像；数据库若已迁移请使用已验证备份恢复"
    fi
    fail 55 "更新和应用镜像回滚均未恢复健康接口，请使用已验证备份"
  fi
  if [[ "$NETWORK_MODE" == "clash" ]] && ! container_outbound_ready; then
    event warning "新镜像的 HTTPS 出口不可用，正在自动回滚应用镜像"
    journal_stage rolling-back "$CREATED_BACKUP_DIR" "" "$new_image_id" "新镜像网络复验失败"
    if rollback_image "$old_image_id" "$base_image_ref"; then
      control critical-end update-switch
      fail 54 "新镜像网络复验失败，已恢复旧镜像锁与应用镜像"
    fi
    fail 55 "新镜像网络复验失败且旧应用镜像未恢复，请使用安全快照"
  fi
  if ! direct_management_page; then
    event warning "新镜像管理页不可用，正在自动回滚应用镜像"
    journal_stage rolling-back "$CREATED_BACKUP_DIR" "" "$new_image_id" "新镜像管理页复验失败"
    if rollback_image "$old_image_id" "$base_image_ref"; then
      control critical-end update-switch
      fail 54 "新镜像管理页复验失败，已恢复旧镜像锁与应用镜像"
    fi
    fail 55 "新镜像管理页复验失败且旧应用镜像未恢复，请使用安全快照"
  fi
  control critical-end update-switch
  printf '%s\n' "$CREATED_BACKUP_ID" >"$LAST_SUCCESSFUL_UPDATE_BACKUP_FILE.tmp" \
    || fail 84 "更新已完成，但无法记录受保护的最后成功更新快照"
  chmod 600 "$LAST_SUCCESSFUL_UPDATE_BACKUP_FILE.tmp" || fail 84 "无法保护最后成功更新快照记录"
  mv "$LAST_SUCCESSFUL_UPDATE_BACKUP_FILE.tmp" "$LAST_SUCCESSFUL_UPDATE_BACKUP_FILE" \
    || fail 84 "无法保存最后成功更新快照记录"
  journal_complete "Sub2API 更新完成"
  rm -f -- "$PREVIOUS_IMAGE_LOCK_FILE"
  event progress "Sub2API 更新完成"
  collect_status
}

action_logs() {
  resolve_project || fail 20 "找不到 Sub2API 项目"
  docker_ready || fail 22 "Docker 未运行"
  compose_base logs --no-color --tail=200 sub2api 2>&1 \
    | while IFS= read -r line; do
        printf '@@LOG@@%s\n' "$(sanitize "$line")"
      done
  collect_status
}

if [[ "$NETWORK_MODE" != "direct" && "$NETWORK_MODE" != "clash" ]]; then
  event error "网络模式必须是 direct 或 clash"
  exit 64
fi
if [[ "$NETWORK_MODE" == "clash" ]]; then
  if ! [[ "$PROXY_PORT" =~ ^[0-9]+$ ]] || ! (( PROXY_PORT >= 1 && PROXY_PORT <= 65535 )); then
    event error "Clash 端口无效"
    exit 64
  fi
  if ! [[ "$RELAY_PORT" =~ ^[0-9]+$ ]] || ! (( RELAY_PORT >= 1 && RELAY_PORT <= 65535 )); then
    event error "中转端口无效"
    exit 64
  fi
  if ! { [[ "$UPSTREAM_PROXY_HOST" == "127.0.0.1" ]] || private_ipv4 "$UPSTREAM_PROXY_HOST"; } \
    || ! valid_port "$UPSTREAM_PROXY_PORT"; then
    event error "客户端验证的 WSL 代理端点无效"
    exit 64
  fi
else
  if [[ "$UPSTREAM_PROXY_HOST" != "none" || "$UPSTREAM_PROXY_PORT" != "0" ]]; then
    event error "直连模式不允许代理端点"
    exit 64
  fi
fi
if ! [[ "$PROVISION_REF" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  event error "Sub2API provision 版本标签无效"
  exit 64
fi
if ! [[ "$HEALTH_URL" =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/health$ ]]; then
  event error "Sub2API 健康检查地址无效"
  exit 64
fi
if ! [[ "$MANAGEMENT_URL" =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/[^[:space:]]*$ ]]; then
  event error "Sub2API 管理页地址无效"
  exit 64
fi

case "$ACTION" in
  status) action_status ;;
  list-backups) action_list_backups ;;
  cleanup-backups) action_cleanup_backups ;;
  verify-backup) action_verify_backup ;;
  restore) action_restore ;;
  startup) action_startup ;;
  ensure) action_ensure ;;
  repair) action_repair ;;
  restart) action_restart ;;
  stop) action_stop ;;
  provision) action_provision ;;
  update) action_update ;;
  logs) action_logs ;;
  *) fail 64 "不支持的管理操作: $ACTION" ;;
esac
