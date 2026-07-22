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

export interface DesktopSelfCheckDependencies {
  settings: DesktopSettings;
  collectPreflight(): Promise<PreflightResult>;
  collectRuntime(): Promise<ActionResult>;
  probeWindowsHealth(): Promise<boolean>;
  collectOps(selfCheckId: string): Promise<IncidentSnapshotV2>;
  collectAccountHealth(selfCheckId: string): Promise<AccountHealthSnapshotV1>;
  collectOfficialRelease(): Promise<VerifiedUpstreamRelease>;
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
      probe: async () => preflightResult(
        await ensurePreflight(),
        ["wsl", "distro", "wsl-runtime", "wsl2"],
        "WSL2 和所选发行版已就绪",
      ),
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
      id: "sub2api-container",
      capability: "sub2api-container",
      faultLayer: "containers",
      source: "manager-status",
      dependsOn: ["compose-project"],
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
          return {
            status: "unavailable",
            code: "ops.session-or-api-unavailable",
            summary: "管理指标不可用，可能是登录失效或当前 Sub2API 版本不支持",
          };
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
