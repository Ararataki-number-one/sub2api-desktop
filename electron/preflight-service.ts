import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import net from "node:net";
import {
  ENVIRONMENT_POLICY,
  calculateEnvironmentCapabilities,
  environmentCheckPolicy,
  type EnvironmentCapabilities,
} from "./environment-policy.js";
import type {
  DesktopSettings,
  EnvironmentInstallActionId,
  PreflightCheck,
  PreflightResult,
} from "./types.js";
import { WslManager } from "./wsl-manager.js";

const PREFLIGHT_TIMEOUT_MS = 35_000;
const PREFLIGHT_MAX_BYTES = 2 * 1024 * 1024;
const WSL_CHECK_IDS = ENVIRONMENT_POLICY.checks
  .filter((check) => check.source === "wsl")
  .map((check) => check.id);

const PREFLIGHT_SCRIPT = String.raw`
set -u
project_input="$1"
network_mode="$2"
minimum_free_bytes="$3"

clean() { printf '%s' "$1" | tr '\t\r\n' '   '; }
check() { local remedy=""; if (( $# >= 4 )); then remedy="$4"; fi; printf '@@CHECK@@%s\t%s\t%s\t%s\n' "$1" "$2" "$(clean "$3")" "$(clean "$remedy")"; }
missing_commands() {
  local missing="" command_name
  for command_name in "$@"; do
    command -v "$command_name" >/dev/null 2>&1 || missing="$missing $command_name"
  done
  printf '%s' "$missing"
}

check wsl-runtime ready "WSL 发行版已完成初始化，bash 可执行"

kernel="$(uname -r 2>/dev/null || true)"
if printf '%s' "$kernel" | grep -Eqi 'microsoft.*(standard-)?wsl2|wsl2'; then
  check wsl2 ready "WSL2 内核: $kernel"
else
  check wsl2 error "当前内核无法确认为 WSL2: $kernel" "把所选发行版转换为 WSL2"
fi

distro_id="unknown"
distro_version="unknown"
if [[ -r /etc/os-release ]]; then
  distro_id="$(set +u; . /etc/os-release; printf '%s' "$ID")"
  distro_version="$(set +u; . /etc/os-release; printf '%s' "$VERSION_ID")"
fi
if [[ "$distro_id" == "ubuntu" || "$distro_id" == "debian" ]]; then
  printf '@@META@@distroId\t%s\n' "$distro_id"
  check distro-family ready "$distro_id $distro_version；支持可见 apt 辅助步骤"
else
  printf '@@META@@distroId\tunknown\n'
  check distro-family warning "$distro_id $distro_version；客户端不会自动安装系统包" "按该发行版官方文档安装缺少的命令"
fi

missing="$(missing_commands bash awk grep find tr cut head dirname timeout)"
if [[ -z "$missing" ]]; then
  check manager-tools ready "基础诊断命令齐全"
else
  check manager-tools error "缺少命令:$missing" "安装发行版基础工具后重新检测"
fi

missing="$(missing_commands flock sed sort paste od mkdir chmod mv cp rm realpath df stat du cmp date)"
if [[ -z "$missing" ]]; then
  check write-tools ready "安全写入与操作锁命令齐全"
else
  check write-tools error "缺少命令:$missing" "Ubuntu/Debian 可使用客户端提供的可见 apt 辅助步骤"
fi

missing="$(missing_commands curl sha256sum)"
if [[ -z "$missing" ]]; then
  check download-tools ready "HTTPS 下载与 SHA-256 校验命令齐全"
else
  check download-tools error "缺少命令:$missing" "Ubuntu/Debian 可使用客户端提供的可见 apt 辅助步骤"
fi

if [[ "$project_input" == ~/* ]]; then project_input="$HOME/$(printf '%s' "$project_input" | cut -c3-)"; fi

if command -v docker >/dev/null 2>&1; then
  docker_version="$(docker --version 2>/dev/null | head -n1 || true)"
  if [[ -z "$docker_version" ]]; then docker_version="Docker CLI 已安装"; fi
  check docker-cli ready "$docker_version"
else
  check docker-cli error "WSL 中未安装 Docker CLI" "按 Docker Engine 官方文档安装；客户端不支持代装 Docker Desktop"
fi

if command -v docker >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1 && timeout 8 docker info >/dev/null 2>&1; then
  check docker-daemon ready "Docker daemon 可访问，当前用户权限正常"
else
  check docker-daemon warning "Docker daemon 不可访问、未运行或当前用户无权限" "按 Docker 官方 Linux post-install 指导配置；客户端不会保存 sudo 密码"
fi

compose_version=""
if command -v docker >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
  compose_version="$(timeout 8 docker compose version --short 2>/dev/null | tr -d '\r' || true)"
fi
if [[ "$compose_version" =~ ^v?2\. ]]; then
  check compose ready "Docker Compose $compose_version"
elif [[ -n "$compose_version" ]]; then
  check compose error "检测到不受支持的 Docker Compose $compose_version" "安装 Docker Compose v2 插件"
else
  check compose error "Docker Compose v2 不可用" "按 Docker Compose 官方 Linux 文档安装 v2 插件"
fi

space_probe="$project_input"
if [[ ! -d "$space_probe" ]] && command -v dirname >/dev/null 2>&1; then space_probe="$(dirname "$space_probe")"; fi
available_kb=""
if [[ -d "$space_probe" ]] && command -v df >/dev/null 2>&1; then
  available_kb="$(df -Pk -- "$space_probe" 2>/dev/null | awk 'NR == 2 { print $4 }')"
fi
if [[ "$available_kb" =~ ^[0-9]+$ ]]; then
  available_bytes=$((available_kb * 1024))
  if (( available_bytes >= minimum_free_bytes )); then
    check disk-space ready "可用空间 $available_bytes 字节"
  else
    check disk-space warning "可用空间 $available_bytes 字节，低于安全下限 $minimum_free_bytes" "释放空间后再创建或更新部署"
  fi
else
  check disk-space error "无法读取项目所在文件系统的可用空间" "确认项目父目录存在且 df 可用"
fi

compose_file=""
if [[ -d "$project_input" ]]; then
  for candidate in docker-compose.yml docker-compose.yaml compose.yml compose.yaml docker-compose.local.yml; do
    if [[ -f "$project_input/$candidate" ]]; then compose_file="$project_input/$candidate"; break; fi
  done
  if [[ -n "$compose_file" ]]; then
    check project ready "检测到 Compose 项目: $compose_file"
  elif command -v find >/dev/null 2>&1 && [[ -z "$(find "$project_input" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then
    check project warning "项目目录为空，可从已验证的官方模板创建部署" "保存设置后选择从官方模板创建部署"
  else
    check project error "项目目录非空，但没有可识别的 Compose 文件" "选择正确目录；客户端不会覆盖非空目录"
  fi
else
  parent=""
  if command -v dirname >/dev/null 2>&1; then parent="$(dirname "$project_input")"; fi
  if [[ -n "$parent" && -d "$parent" ]]; then
    check project warning "项目目录尚不存在，可创建新部署" "保存设置后选择从官方模板创建部署"
  else
    check project error "项目目录及其父目录不存在" "修改 WSL 项目目录"
  fi
fi

if [[ -n "$compose_file" ]] && command -v docker >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
  services="$(timeout 10 docker compose -f "$compose_file" config --services 2>/dev/null || true)"
  if grep -Fxq sub2api <<<"$services"; then
    check compose-services ready "Compose 包含 sub2api 服务"
  else
    check compose-services error "Compose 中找不到 sub2api 服务" "确认项目目录和 Compose 文件"
  fi
else
  check compose-services skipped "创建部署后再检查 Compose 服务"
fi

if [[ -n "$compose_file" ]] && command -v docker >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
  container_id="$(timeout 8 docker compose -f "$compose_file" ps -q sub2api 2>/dev/null || true)"
  if [[ -n "$container_id" ]]; then
    host_ips="$(timeout 8 docker inspect --format '{{range $bindings := .NetworkSettings.Ports}}{{range $bindings}}{{println .HostIp}}{{end}}{{end}}' "$container_id" 2>/dev/null || true)"
    unsafe_bind=false
    binding_count=0
    while IFS= read -r host_ip; do
      [[ -z "$host_ip" ]] && continue
      binding_count=$((binding_count + 1))
      if [[ "$host_ip" != "127.0.0.1" && "$host_ip" != "::1" ]]; then unsafe_bind=true; fi
    done <<<"$host_ips"
    if (( binding_count == 0 )); then
      check service-bind warning "运行中的 Sub2API 容器没有可验证的已发布端口" "确认 Compose 只把管理/API 端口发布到 127.0.0.1"
    elif [[ "$unsafe_bind" == "true" ]]; then
      check service-bind warning "运行中的 Sub2API 端口包含非回环绑定，可能被局域网访问" "显式确认后把 BIND_HOST 改为 127.0.0.1，再只重建 sub2api 应用容器"
    else
      check service-bind ready "运行中的 Sub2API 端口仅绑定到本机回环地址"
    fi
  elif [[ -r "$project_input/.env" ]]; then
    bind_host="$(awk -F= '$1 == "BIND_HOST" { value=$2 } END { gsub(/^[[:space:]]+|[[:space:]]+$/, "", value); print value }' "$project_input/.env")"
    if [[ "$bind_host" == "127.0.0.1" || "$bind_host" == "::1" ]]; then
      check service-bind ready "部署配置把 Sub2API 端口限制到本机回环地址"
    else
      check service-bind warning "部署配置未明确限制 BIND_HOST=127.0.0.1" "显式确认后修改绑定；客户端不会静默改动旧部署"
    fi
  else
    check service-bind warning "容器未运行且无法验证部署端口绑定" "启动后重新检测，或确认 .env 中 BIND_HOST=127.0.0.1"
  fi
else
  check service-bind skipped "检测到 Compose 项目后再检查端口绑定"
fi

if [[ "$network_mode" == "clash" ]]; then
  if command -v ss >/dev/null 2>&1; then
    check network-tools ready "ss 网络诊断命令可用"
  else
    check network-tools error "WSL 中缺少 ss" "Ubuntu/Debian 可使用客户端提供的可见 apt 辅助步骤"
  fi
  if command -v socat >/dev/null 2>&1; then
    check socat ready "socat 已安装"
  else
    check socat error "WSL 中未安装 socat" "Ubuntu/Debian 可使用客户端提供的可见 apt 辅助步骤"
  fi
  if command -v systemctl >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1 && timeout 8 systemctl --user show-environment >/dev/null 2>&1; then
    check user-systemd ready "WSL 用户级 systemd 可用"
  else
    check user-systemd error "WSL 用户级 systemd 不可用" "按 Microsoft 指导启用 systemd，再终止并重新进入所选发行版"
  fi
else
  check network-tools skipped "直连模式不需要代理网络工具"
  check socat skipped "直连模式不需要 socat"
  check user-systemd skipped "直连模式不需要代理中转服务"
fi
`;

export interface EnvironmentPreflightResult extends PreflightResult {
  policyVersion: 1;
  distroId: "ubuntu" | "debian" | "unknown";
  capabilities: EnvironmentCapabilities;
}

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let finished = false;
    const finish = (value: boolean) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1_000);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export interface ParsedPreflightOutput {
  checks: PreflightCheck[];
  distroId: "ubuntu" | "debian" | "unknown";
  metadataValid: boolean;
}

export function parsePreflightOutput(output: string): ParsedPreflightOutput {
  const lines = output.split(/\r?\n/);
  const metadata = lines.filter((line) => line.startsWith("@@META@@"));
  const metadataMatch = metadata.length === 1
    ? /^@@META@@distroId\t(ubuntu|debian|unknown)$/.exec(metadata[0])
    : null;
  const checks = lines.flatMap((line) => {
    if (!line.startsWith("@@CHECK@@")) return [];
    const [id = "", state = "", detail = "", remedy = "", ...extra] = line.slice(9).split("\t");
    if (!id || !detail || extra.length) return [];
    const status = (["ready", "warning", "error", "skipped"].includes(state) ? state : "error") as PreflightCheck["status"];
    const policy = environmentCheckPolicy(id);
    return [{ id, label: policy?.label || id, status, detail, ...(remedy ? { remedy } : {}) }];
  });
  return {
    checks,
    distroId: (metadataMatch?.[1] || "unknown") as ParsedPreflightOutput["distroId"],
    metadataValid: Boolean(metadataMatch),
  };
}

export function parsePreflightChecks(output: string): PreflightCheck[] {
  return parsePreflightOutput(output).checks;
}

export function hasCompleteWslPreflightProtocol(
  checks: readonly Pick<PreflightCheck, "id">[],
  metadataValid = true,
): boolean {
  const ids = checks.map((check) => check.id);
  if (!metadataValid || ids.length !== WSL_CHECK_IDS.length || new Set(ids).size !== ids.length) return false;
  const expected = new Set(WSL_CHECK_IDS);
  return ids.every((id) => expected.has(id));
}

export function evaluateEnvironmentPreflight(
  checks: PreflightCheck[],
  networkMode: DesktopSettings["networkMode"],
  distroId: EnvironmentPreflightResult["distroId"] = "unknown",
): EnvironmentPreflightResult {
  const enrichedChecks = checks.map((check) => {
    const actionIds = environmentCheckPolicy(check.id)?.remediationActionIds ?? [];
    return {
      ...check,
      remediationActionIds: [...actionIds] as EnvironmentInstallActionId[],
    };
  });
  const capabilities = calculateEnvironmentCapabilities(enrichedChecks, networkMode);
  return {
    policyVersion: ENVIRONMENT_POLICY.schemaVersion,
    distroId,
    ready: capabilities.runExisting.available || capabilities.provision.available,
    canProvision: capabilities.provision.available,
    checks: enrichedChecks,
    capabilities,
  };
}

function runPreflightScript(settings: DesktopSettings): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "wsl.exe",
      [
        "-d",
        settings.distro,
        "--",
        "bash",
        "-s",
        "--",
        settings.projectDir,
        settings.networkMode,
        String(ENVIRONMENT_POLICY.supported.minimumFreeBytes),
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finishError = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(error);
    };
    const append = (current: string, chunk: Buffer, label: string): string => {
      const next = current + chunk.toString("utf8");
      if (Buffer.byteLength(next, "utf8") > PREFLIGHT_MAX_BYTES) {
        finishError(new Error(`${label} 超过大小限制`));
      }
      return next;
    };
    const timer = setTimeout(() => finishError(new Error("WSL 环境预检超时；发行版可能尚未完成首次初始化")), PREFLIGHT_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk, "预检输出"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk, "预检错误输出"); });
    child.once("error", finishError);
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `WSL 环境预检退出码 ${code ?? 1}`));
    });
    child.stdin.once("error", finishError);
    child.stdin.end(PREFLIGHT_SCRIPT);
  });
}

export class PreflightService {
  constructor(
    private readonly manager: WslManager,
    private readonly safeTestMode = false,
  ) {}

  async run(settings: DesktopSettings): Promise<EnvironmentPreflightResult> {
    if (this.safeTestMode) {
      return evaluateEnvironmentPreflight([{
        id: "safe-test",
        label: "隔离测试环境",
        status: "skipped",
        detail: `未访问 ${settings.distro}、Docker、Clash 或现有 Sub2API 部署`,
      }], settings.networkMode);
    }
    const checks: PreflightCheck[] = [];
    let distros: string[] = [];
    let distroId: EnvironmentPreflightResult["distroId"] = "unknown";
    try {
      distros = await this.manager.listDistros();
      checks.push({
        id: "wsl",
        label: environmentCheckPolicy("wsl")?.label || "WSL",
        status: "ready",
        detail: `WSL 可用，检测到 ${distros.length} 个发行版`,
      });
    } catch (error) {
      checks.push({
        id: "wsl",
        label: environmentCheckPolicy("wsl")?.label || "WSL",
        status: "error",
        detail: `无法读取 WSL 发行版: ${error instanceof Error ? error.message : String(error)}`,
        remedy: "按 Microsoft 官方指导安装或修复 Windows Subsystem for Linux",
      });
    }

    if (!distros.includes(settings.distro)) {
      checks.push({
        id: "distro",
        label: environmentCheckPolicy("distro")?.label || "WSL 发行版",
        status: "error",
        detail: `未检测到 ${settings.distro}`,
        remedy: "完成发行版首次初始化，再重新检测并选择实际存在的名称",
      });
    } else {
      checks.push({
        id: "distro",
        label: environmentCheckPolicy("distro")?.label || "WSL 发行版",
        status: "ready",
        detail: settings.distro,
      });
      try {
        const parsed = parsePreflightOutput(await runPreflightScript(settings));
        if (!hasCompleteWslPreflightProtocol(parsed.checks, parsed.metadataValid)) {
          checks.push({
            id: "wsl-preflight-protocol",
            label: "WSL 环境检查",
            status: "error",
            detail: "预检脚本返回了不完整或重复结果",
            remedy: "重新检测；若问题持续，请导出诊断报告",
          });
        } else {
          checks.push(...parsed.checks);
          distroId = parsed.distroId;
        }
      } catch (error) {
        checks.push({
          id: "wsl-preflight",
          label: "WSL 环境检查",
          status: "error",
          detail: error instanceof Error ? error.message : String(error),
          remedy: "确认发行版已完成首次初始化且可以正常进入，然后重新检测",
        });
      }
    }

    if (settings.networkMode === "clash") {
      const [clashFile, portReady] = await Promise.all([
        fs.stat(settings.clashPath).catch(() => null),
        isPortOpen(settings.proxyPort),
      ]);
      const fileReady = Boolean(clashFile?.isFile());
      checks.push({
        id: "clash-app",
        label: environmentCheckPolicy("clash-app")?.label || "Clash Verge",
        status: fileReady ? "ready" : portReady ? "warning" : "error",
        detail: fileReady
          ? settings.clashPath
          : portReady
            ? "代理端口已监听，但未找到设置中的 Clash 可执行文件"
            : "未找到设置中的 Clash 可执行文件",
        remedy: "从 Clash Verge Rev 官方发布页安装，并修正可执行文件路径",
      });
      checks.push({
        id: "clash-port",
        label: environmentCheckPolicy("clash-port")?.label || "Clash Mixed 端口",
        status: portReady ? "ready" : fileReady && settings.autoLaunchClash ? "warning" : "error",
        detail: portReady
          ? `127.0.0.1:${settings.proxyPort} 正在监听`
          : fileReady && settings.autoLaunchClash
            ? `127.0.0.1:${settings.proxyPort} 当前未监听，启动时将尝试打开 Clash`
            : `127.0.0.1:${settings.proxyPort} 当前未监听`,
        remedy: "启动 Clash 并确认 Mixed 端口；更换代理节点不需要修改此端口",
      });
    } else {
      checks.push({ id: "clash-app", label: environmentCheckPolicy("clash-app")?.label || "Clash Verge", status: "skipped", detail: "直连模式不需要 Clash" });
      checks.push({ id: "clash-port", label: environmentCheckPolicy("clash-port")?.label || "Clash Mixed 端口", status: "skipped", detail: "直连模式不检查代理端口" });
    }

    return evaluateEnvironmentPreflight(checks, settings.networkMode, distroId);
  }
}
