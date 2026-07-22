import { randomUUID } from "node:crypto";
import type { AccountHealthSnapshotV1 } from "./account-health-service.js";
import type { IncidentSnapshotV2 } from "./ops-metrics-service.js";
import {
  SelfCheckService,
  type SelfCheckProbeDefinition,
  type SelfCheckProbeResult,
} from "./self-check-service.js";
import type {
  ActionResult,
  DesktopSettings,
  PreflightCheck,
  PreflightResult,
  SelfCheckCheck,
  SelfCheckDepth,
  SelfCheckRun,
  VerifiedUpstreamRelease,
} from "./types.js";
import type { WindowsPrerequisiteInventory } from "./windows-prerequisites.js";

export interface DesktopSelfCheckDependencies {
  settings: DesktopSettings;
  collectPreflight(): Promise<PreflightResult>;
  collectRuntime(): Promise<ActionResult>;
  probeWindowsHealth(): Promise<boolean>;
  collectOps(selfCheckId: string): Promise<IncidentSnapshotV2>;
  collectAccountHealth(selfCheckId: string): Promise<AccountHealthSnapshotV1>;
  collectOfficialRelease(): Promise<VerifiedUpstreamRelease>;
  collectWindowsPrerequisites?(): Promise<WindowsPrerequisiteInventory>;
}

export interface DesktopSelfCheckArtifacts {
  run: SelfCheckRun;
  preflight: PreflightResult | null;
  runtime: ActionResult | null;
  incident: IncidentSnapshotV2 | null;
  accountHealth: AccountHealthSnapshotV1 | null;
  verifiedRelease: VerifiedUpstreamRelease | null;
}

const checkStatusRank: Record<PreflightCheck["status"], number> = {
  error: 0,
  warning: 1,
  ready: 2,
  skipped: 3,
};

function concise(value: string, maximum = 360): string {
  const normalized = value.replace(/[\0\r\n\t]/g, " ").replace(/\s+/g, " ").trim();
  return normalized.length > maximum ? `${normalized.slice(0, maximum - 3)}...` : normalized;
}

function preflightResult(
  preflight: PreflightResult,
  ids: readonly string[],
  successSummary: string,
): SelfCheckProbeResult {
  const selected = ids
    .map((id) => preflight.checks.find((check) => check.id === id))
    .filter((check): check is PreflightCheck => Boolean(check));
  if (!selected.length || selected.length !== ids.length) {
    return {
      status: "unavailable",
      code: "environment.evidence-incomplete",
      summary: "环境预检没有返回完整的结构化证据",
      blocksDependents: true,
    };
  }
  const problem = [...selected].sort((left, right) => checkStatusRank[left.status] - checkStatusRank[right.status])[0];
  if (problem.status === "error") {
    return {
      status: "fail",
      code: `environment.${problem.id}.failed`,
      summary: concise(`${problem.label}: ${problem.detail}`),
      blocksDependents: true,
    };
  }
  if (problem.status === "warning") {
    return {
      status: "warning",
      code: `environment.${problem.id}.warning`,
      summary: concise(`${problem.label}: ${problem.detail}`),
      blocksDependents: false,
    };
  }
  return { status: "pass", code: "ok", summary: successSummary, blocksDependents: false };
}

function countAccountProblems(snapshot: AccountHealthSnapshotV1): number {
  return snapshot.error
    + snapshot.expired
    + snapshot.rateLimited
    + snapshot.overloaded
    + snapshot.tempUnschedulable
    + snapshot.quotaExhausted
    + snapshot.concurrencySaturated;
}

const WINDOWS_BLOCKER_SUMMARIES: Readonly<Record<string, string>> = Object.freeze({
  "unsupported-windows": "当前 Windows 版本不支持自动配置所需的 WSL2",
  "unsupported-windows-architecture": "当前电脑架构不在此客户端支持范围内",
  "firmware-virtualization-disabled": "BIOS/UEFI 硬件虚拟化未开启",
  "slat-not-supported": "处理器不支持 WSL2 所需的二级地址转换",
  "windows-virtualization-status-unavailable": "Windows 未能提供可靠的硬件虚拟化检测结果",
  "windows-hypervisor-not-running": "Windows Hypervisor 尚未运行",
  "system-drive-space-unavailable": "无法读取 Windows 系统盘剩余空间",
  "system-drive-space-insufficient": "Windows 系统盘剩余空间不足 5 GiB",
  "userdata-drive-space-unavailable": "无法读取客户端数据目录所在盘的剩余空间",
  "userdata-drive-space-insufficient": "客户端数据目录所在盘剩余空间不足 5 GiB",
});

function windowsPrerequisiteResult(
  inventory: WindowsPrerequisiteInventory,
  setupComplete: boolean,
): SelfCheckProbeResult | null {
  const blocker = inventory.blockingCodes.find((code) => setupComplete
    ? !code.includes("drive-space")
    : true);
  if (blocker) {
    return {
      status: blocker.endsWith("-unavailable") ? "unavailable" : "fail",
      code: `windows.${blocker}`,
      summary: WINDOWS_BLOCKER_SUMMARIES[blocker] || "Windows 前提检查发现阻断项",
      blocksDependents: true,
    };
  }
  if (inventory.windowsRebootPending) {
    return { status: "fail", code: "windows.restart-required", summary: "Windows 需要重启后才能继续使用 WSL2", blocksDependents: true };
  }
  if (!inventory.wslFeaturesReady) {
    return { status: "fail", code: "windows.wsl-features-disabled", summary: "WSL 和虚拟机平台功能尚未完整启用", blocksDependents: true };
  }
  if (inventory.wslRuntimeReady !== true) {
    return {
      status: inventory.wslRuntimeReady === null ? "unavailable" : "fail",
      code: inventory.wslRuntimeReady === null ? "windows.wsl-runtime-evidence-unavailable" : "windows.wsl-runtime-not-ready",
      summary: inventory.wslRuntimeReady === null ? "无法确认 WSL 运行时状态" : "WSL 系统功能已启用，但运行时尚未就绪",
      blocksDependents: true,
    };
  }
  if (inventory.wslVersionSupported !== true || inventory.wslVersion === null) {
    return {
      status: inventory.wslVersionSupported === null ? "unavailable" : "fail",
      code: inventory.wslVersionSupported === null ? "windows.wsl-version-evidence-unavailable" : "windows.wsl-update-required",
      summary: inventory.wslVersionSupported === null ? "无法读取真实的 WSL 运行时版本" : "WSL 运行时需要更新后才能继续",
      blocksDependents: true,
    };
  }
  return null;
}

function unavailableOpsSessionResult(snapshot: IncidentSnapshotV2): SelfCheckProbeResult {
  const issues = snapshot.collectionIssues;
  const allIssuesAre = (predicate: (issue: IncidentSnapshotV2["collectionIssues"][number]) => boolean): boolean =>
    issues.length === snapshot.missingEvidence.length
    && issues.length > 0
    && issues.every(predicate);
  if (allIssuesAre((issue) => issue.kind === "http_status" && issue.httpStatus === 401)) {
    return {
      status: "unavailable",
      code: "ops.admin-session-invalid",
      summary: "Sub2API 管理登录已失效，请重新登录后再检测账号与请求质量",
      blocksDependents: true,
    };
  }
  if (allIssuesAre((issue) => issue.kind === "http_status" && issue.httpStatus === 403)) {
    return {
      status: "unavailable",
      code: "ops.admin-session-forbidden",
      summary: "当前 Sub2API 管理账号没有读取运维指标的权限",
      blocksDependents: true,
    };
  }
  if (allIssuesAre((issue) => issue.kind === "http_status" && (issue.httpStatus === 404 || issue.httpStatus === 405))) {
    return {
      status: "unavailable",
      code: "ops.api-unsupported",
      summary: "当前 Sub2API 版本不支持客户端需要的只读运维接口",
      blocksDependents: true,
    };
  }
  if (allIssuesAre((issue) => issue.kind === "timeout" || issue.kind === "network_error")) {
    return {
      status: "unavailable",
      code: "ops.network-unavailable",
      summary: "客户端无法稳定读取本机 Sub2API 运维接口",
      blocksDependents: true,
    };
  }
  if (allIssuesAre((issue) => [
    "invalid_content_type", "response_too_large", "malformed_json", "invalid_shape",
  ].includes(issue.kind))) {
    return {
      status: "unavailable",
      code: "ops.api-incompatible",
      summary: "Sub2API 运维接口返回了客户端无法安全识别的结构",
      blocksDependents: true,
    };
  }
  if (allIssuesAre((issue) => issue.kind === "redirected" || issue.kind === "cross_origin")) {
    return {
      status: "unavailable",
      code: "ops.response-rejected",
      summary: "运维接口响应发生重定向或跨来源，客户端已按安全策略拒绝读取",
      blocksDependents: true,
    };
  }
  return {
    status: "unavailable",
    code: "ops.session-or-api-unavailable",
    summary: "管理指标不可用，现有证据无法区分登录、接口兼容性或网络原因",
    blocksDependents: true,
  };
}

export async function runDesktopSelfCheck(
  depth: SelfCheckDepth,
  dependencies: DesktopSelfCheckDependencies,
  onProgress?: (check: Readonly<SelfCheckCheck>, selfCheckId: string) => void,
): Promise<DesktopSelfCheckArtifacts> {
  const selfCheckId = randomUUID();
  let preflight: PreflightResult | null = null;
  let runtime: ActionResult | null = null;
  let incident: IncidentSnapshotV2 | null = null;
  let accountHealth: AccountHealthSnapshotV1 | null = null;
  let verifiedRelease: VerifiedUpstreamRelease | null = null;
  let preflightTask: Promise<PreflightResult> | null = null;
  let runtimeTask: Promise<ActionResult> | null = null;
  let windowsPrerequisitesTask: Promise<WindowsPrerequisiteInventory> | null = null;

  const ensurePreflight = async (): Promise<PreflightResult> => {
    preflightTask ??= dependencies.collectPreflight();
    preflight = await preflightTask;
    return preflight;
  };
  const ensureRuntime = async (): Promise<ActionResult> => {
    runtimeTask ??= dependencies.collectRuntime();
    runtime = await runtimeTask;
    return runtime;
  };
  const ensureWindowsPrerequisites = async (): Promise<WindowsPrerequisiteInventory | null> => {
    if (!dependencies.collectWindowsPrerequisites) return null;
    windowsPrerequisitesTask ??= dependencies.collectWindowsPrerequisites();
    return windowsPrerequisitesTask;
  };

  const definitions: SelfCheckProbeDefinition[] = [
    {
      id: "desktop-runtime",
      capability: "desktop-runtime",
      faultLayer: "desktop",
      source: "electron-main",
      recoveryPolicy: "manual-recovery",
      probe: () => process.arch === "x64"
        ? { status: "pass", code: "ok", summary: "桌面主进程和受支持的 x64 运行时正常" }
        : { status: "fail", code: "desktop.unsupported-architecture", summary: `当前架构 ${process.arch} 不受此发布包支持` },
    },
    {
      id: "wsl-runtime",
      capability: "wsl-distribution",
      faultLayer: "wsl",
      source: "environment-preflight",
      dependsOn: ["desktop-runtime"],
      recoveryPolicy: "manual-recovery",
      probe: async () => {
        const windows = await ensureWindowsPrerequisites();
        const windowsResult = windows ? windowsPrerequisiteResult(windows, dependencies.settings.setupComplete) : null;
        return windowsResult ?? preflightResult(
          await ensurePreflight(),
          ["wsl", "distro", "wsl-runtime", "wsl2"],
          "WSL2 和所选发行版已就绪",
        );
      },
    },
    {
      id: "wsl-tools",
      capability: "wsl-command",
      faultLayer: "wsl",
      source: "environment-preflight",
      dependsOn: ["wsl-runtime"],
      recoveryPolicy: "manual-recovery",
      probe: async () => preflightResult(
        await ensurePreflight(),
        ["manager-tools", "write-tools"],
        "WSL 基础诊断和安全写入工具齐全",
      ),
    },
    {
      id: "docker-cli",
      capability: "docker-cli",
      faultLayer: "docker",
      source: "environment-preflight",
      dependsOn: ["wsl-tools"],
      recoveryPolicy: "manual-recovery",
      probe: async () => preflightResult(await ensurePreflight(), ["docker-cli"], "Docker CLI 已安装"),
    },
    {
      id: "docker-daemon",
      capability: "docker-daemon",
      faultLayer: "docker",
      source: "environment-preflight",
      dependsOn: ["docker-cli"],
      recoveryPolicy: "safe-local-recovery",
      probe: async () => preflightResult(await ensurePreflight(), ["docker-daemon"], "Docker daemon 可访问"),
    },
    {
      id: "docker-compose",
      capability: "docker-compose",
      faultLayer: "compose",
      source: "environment-preflight",
      dependsOn: ["docker-daemon"],
      recoveryPolicy: "manual-recovery",
      probe: async () => preflightResult(await ensurePreflight(), ["compose"], "Docker Compose v2 可用"),
    },
    {
      id: "compose-project",
      capability: "compose-project",
      faultLayer: "compose",
      source: "environment-preflight",
      dependsOn: ["docker-compose"],
      recoveryPolicy: "manual-recovery",
      probe: async () => preflightResult(
        await ensurePreflight(),
        ["project", "compose-services", "service-bind"],
        "Sub2API Compose 项目结构正常",
      ),
    },
    {
      id: "postgres-container",
      capability: "postgres-container",
      faultLayer: "containers",
      source: "manager-status",
      dependsOn: ["compose-project"],
      recoveryPolicy: "safe-local-recovery",
      probe: async () => {
        const result = await ensureRuntime();
        if (!result.status.postgresRunning) {
          return { status: "fail", code: "containers.postgres-not-running", summary: "PostgreSQL 容器未运行" };
        }
        if (result.status.postgresHealth === "unhealthy") {
          return { status: "fail", code: "containers.postgres-unhealthy", summary: "PostgreSQL 容器健康检查失败" };
        }
        return { status: "pass", code: "ok", summary: "PostgreSQL 数据库容器正在运行" };
      },
    },
    {
      id: "redis-container",
      capability: "redis-container",
      faultLayer: "containers",
      source: "manager-status",
      dependsOn: ["compose-project"],
      recoveryPolicy: "safe-local-recovery",
      probe: async () => {
        const result = await ensureRuntime();
        if (!result.status.redisRunning) {
          return { status: "fail", code: "containers.redis-not-running", summary: "Redis 容器未运行" };
        }
        if (result.status.redisHealth === "unhealthy") {
          return { status: "fail", code: "containers.redis-unhealthy", summary: "Redis 容器健康检查失败" };
        }
        return { status: "pass", code: "ok", summary: "Redis 缓存容器正在运行" };
      },
    },
    {
      id: "sub2api-container",
      capability: "sub2api-container",
      faultLayer: "containers",
      source: "manager-status",
      dependsOn: ["postgres-container", "redis-container"],
      recoveryPolicy: "safe-local-recovery",
      probe: async () => {
        const result = await ensureRuntime();
        if (!result.status.containerRunning) {
          return { status: "fail", code: "containers.sub2api-not-running", summary: "Sub2API 应用容器未运行" };
        }
        return { status: "pass", code: "ok", summary: "Sub2API 应用容器正在运行" };
      },
    },
    {
      id: "sub2api-health",
      capability: "sub2api-health",
      faultLayer: "service-http",
      source: "manager-status",
      dependsOn: ["sub2api-container"],
      recoveryPolicy: "safe-local-recovery",
      probe: async () => {
        const result = await ensureRuntime();
        if (!result.status.serviceReady) {
          return {
            status: "fail",
            code: "service.health-not-ready",
            summary: concise(result.status.message || `容器健康状态为 ${result.status.containerHealth}`),
          };
        }
        return { status: "pass", code: "ok", summary: "Sub2API 容器内健康检查正常" };
      },
    },
    {
      id: "windows-service-port",
      capability: "windows-service-port",
      faultLayer: "windows-network",
      source: "windows-health-endpoint",
      dependsOn: ["sub2api-health"],
      recoveryPolicy: "manual-recovery",
      probe: async () => await dependencies.probeWindowsHealth()
        ? { status: "pass", code: "ok", summary: "Windows 可以访问 Sub2API 健康接口" }
        : { status: "fail", code: "windows.service-port-unreachable", summary: "Windows 无法访问本机 Sub2API 健康接口" },
    },
    {
      id: "proxy-local",
      capability: "clash-port",
      faultLayer: "proxy-local",
      source: "environment-and-manager",
      dependsOn: ["wsl-tools"],
      recoveryPolicy: "manual-recovery",
      probe: async () => {
        if (dependencies.settings.networkMode === "direct") {
          return { status: "pass", code: "proxy.not-required", summary: "当前使用直连模式，不需要 Clash 中转" };
        }
        const local = preflightResult(
          await ensurePreflight(),
          ["network-tools", "socat", "user-systemd", "clash-app", "clash-port"],
          "Clash 本机端口和 WSL 中转依赖已就绪",
        );
        if (["fail", "unavailable"].includes(local.status)) return local;
        const result = await ensureRuntime();
        if (!result.status.relayReady) {
          return { status: "fail", code: "proxy.relay-not-ready", summary: "Clash 模式已启用，但 WSL 代理中转未就绪" };
        }
        return local;
      },
    },
    {
      id: "proxy-egress",
      capability: "proxy-egress",
      faultLayer: "proxy-egress",
      source: "manager-network-probe",
      dependsOn: ["proxy-local"],
      recoveryPolicy: "report-only",
      probe: async () => {
        const result = await ensureRuntime();
        return result.status.networkReachable
          ? { status: "pass", code: "ok", summary: result.status.proxyCountry ? `外部网络可达，出口 ${result.status.proxyCountry}` : "外部网络可达" }
          : { status: "fail", code: "proxy.egress-unreachable", summary: "外部网络探测失败；不会因此重启 WSL、Docker 或容器" };
      },
    },
    {
      id: "ops-session",
      capability: "ops-api",
      faultLayer: "auth-ops",
      source: "authenticated-ops-api",
      dependsOn: ["windows-service-port"],
      recoveryPolicy: "report-only",
      probe: async () => {
        incident = await dependencies.collectOps(selfCheckId);
        if (incident.missingEvidence.length === 4) {
          return unavailableOpsSessionResult(incident);
        }
        if (incident.missingEvidence.length) {
          return {
            status: "warning",
            code: "ops.partial-evidence",
            summary: `管理指标缺少 ${incident.missingEvidence.length} 类聚合证据`,
            blocksDependents: false,
          };
        }
        return { status: "pass", code: "ok", summary: "当前登录会话可以只读访问管理指标" };
      },
    },
    {
      id: "account-pool",
      capability: "account-pool",
      faultLayer: "account-pool",
      source: "authenticated-account-counts",
      dependsOn: ["windows-service-port"],
      recoveryPolicy: "report-only",
      probe: async () => {
        accountHealth = await dependencies.collectAccountHealth(selfCheckId);
        if (accountHealth.total === 0) {
          return { status: "warning", code: "account-pool.empty", summary: "账号池中没有账号", blocksDependents: false };
        }
        if (accountHealth.activeAndSchedulable === 0) {
          return { status: "fail", code: "account-pool.no-schedulable", summary: `账号池有 ${accountHealth.total} 个账号，但没有可调度账号` };
        }
        const problemCount = countAccountProblems(accountHealth);
        if (problemCount > 0) {
          return {
            status: "warning",
            code: "account-pool.degraded",
            summary: `账号池共 ${accountHealth.total} 个，可调度 ${accountHealth.activeAndSchedulable} 个；检测到 ${problemCount} 项受限状态计数`,
            blocksDependents: false,
          };
        }
        return {
          status: "pass",
          code: "ok",
          summary: `账号池共 ${accountHealth.total} 个，可调度 ${accountHealth.activeAndSchedulable} 个`,
        };
      },
    },
    {
      id: "upstream-quality",
      capability: "upstream-quality",
      faultLayer: "upstream",
      source: "authenticated-ops-api",
      dependsOn: ["ops-session"],
      recoveryPolicy: "report-only",
      probe: () => {
        if (!incident) {
          return { status: "unavailable", code: "upstream.evidence-unavailable", summary: "没有可用的上游请求质量证据" };
        }
        if (incident.triggered) {
          return {
            status: "fail",
            code: "upstream.threshold-breached",
            summary: `5 分钟聚合指标超过阈值：${incident.breaches.join(", ")}`,
          };
        }
        return {
          status: "pass",
          code: incident.sample.requestCount < 10 ? "upstream.sample-small" : "ok",
          summary: incident.sample.requestCount < 10
            ? `5 分钟内仅 ${incident.sample.requestCount} 个请求，样本不足，不判定为故障`
            : "上游请求质量未超过官方阈值",
        };
      },
    },
    {
      id: "github-release",
      capability: "github-release",
      faultLayer: "update-integrity",
      source: "github-release-api",
      depth: "full",
      recoveryPolicy: "report-only",
      probe: async () => {
        verifiedRelease = await dependencies.collectOfficialRelease();
        return { status: "pass", code: "ok", summary: `已读取官方稳定版 ${verifiedRelease.tag}` };
      },
    },
    {
      id: "docker-image",
      capability: "docker-image",
      faultLayer: "update-integrity",
      source: "docker-registry-and-oci",
      depth: "full",
      dependsOn: ["github-release"],
      recoveryPolicy: "report-only",
      probe: () => verifiedRelease?.installable
        ? { status: "pass", code: "ok", summary: "GitHub 版本、Docker 标签、digest 和 OCI revision 完全一致" }
        : {
            status: "fail",
            code: "update.release-image-mismatch",
            summary: concise(verifiedRelease?.blockingReason || "官方发行版与 Docker 镜像无法建立一致性"),
          },
    },
    {
      id: "update-lock",
      capability: "update-lock",
      faultLayer: "update-integrity",
      source: "manager-status",
      depth: "full",
      dependsOn: ["sub2api-container"],
      recoveryPolicy: "report-only",
      probe: async () => {
        const result = await ensureRuntime();
        if (result.status.updateConsistency === "mismatch") {
          return { status: "fail", code: "update.lock-mismatch", summary: "当前容器镜像与客户端镜像锁不一致" };
        }
        if (result.status.updateConsistency !== "consistent") {
          return { status: "warning", code: "update.lock-not-established", summary: "当前部署尚未建立完整的不可变镜像锁", blocksDependents: false };
        }
        return { status: "pass", code: "ok", summary: "当前容器与不可变镜像锁一致" };
      },
    },
  ];

  const run = await new SelfCheckService(definitions, { createId: () => selfCheckId }).run({
    depth,
    onProgress: (check) => onProgress?.(check, selfCheckId),
  });
  return { run, preflight, runtime, incident, accountHealth, verifiedRelease };
}
