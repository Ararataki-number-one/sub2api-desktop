import type { PreflightCheck } from "./types.js";

export type EnvironmentCapabilityName = "runExisting" | "provision" | "clash" | "update" | "diagnose";
export type EnvironmentCheckStatus = PreflightCheck["status"];
export type EnvironmentActionKind = "openOfficialUrl" | "visibleWslTool";
export type EnvironmentRestartRequirement =
  | "none"
  | "windows-may-be-required"
  | "distro-may-be-required"
  | "selected-distro-required";

export interface EnvironmentRequirement {
  checkId: string;
  acceptedStatuses: EnvironmentCheckStatus[];
}

export interface EnvironmentCapabilityPolicy {
  requirements: EnvironmentRequirement[];
  appliesWhen?: "clash";
  includeClashWhenSelected?: boolean;
}

export interface EnvironmentCheckPolicy {
  id: string;
  label: string;
  source: "windows" | "wsl";
  remediationActionIds: string[];
}

export interface OpenOfficialUrlActionPolicy {
  id: string;
  kind: "openOfficialUrl";
  url: string;
  requiresWindowsAdmin: boolean;
  restart: EnvironmentRestartRequirement;
}

export interface VisibleWslToolActionPolicy {
  id: string;
  kind: "visibleWslTool";
  distroIds: string[];
  packages: string[];
  requiresSudo: true;
  restart: EnvironmentRestartRequirement;
}

export type EnvironmentActionPolicy = OpenOfficialUrlActionPolicy | VisibleWslToolActionPolicy;

export interface EnvironmentPolicy {
  schemaVersion: 1;
  supported: {
    windowsArchitectures: string[];
    wslVersion: 2;
    composeMajor: 2;
    linuxInstallerDistroIds: string[];
    minimumFreeBytes: number;
  };
  capabilities: Record<EnvironmentCapabilityName, EnvironmentCapabilityPolicy>;
  checks: EnvironmentCheckPolicy[];
  actions: EnvironmentActionPolicy[];
}

const RAW_ENVIRONMENT_POLICY: EnvironmentPolicy = {
  schemaVersion: 1,
  supported: {
    windowsArchitectures: ["x64"],
    wslVersion: 2,
    composeMajor: 2,
    linuxInstallerDistroIds: ["ubuntu", "debian"],
    minimumFreeBytes: 5368709120,
  },
  capabilities: {
    diagnose: {
      requirements: [
        { checkId: "wsl", acceptedStatuses: ["ready"] },
        { checkId: "distro", acceptedStatuses: ["ready"] },
        { checkId: "wsl-runtime", acceptedStatuses: ["ready"] },
        { checkId: "manager-tools", acceptedStatuses: ["ready"] },
      ],
    },
    runExisting: {
      includeClashWhenSelected: true,
      requirements: [
        { checkId: "wsl", acceptedStatuses: ["ready"] },
        { checkId: "distro", acceptedStatuses: ["ready"] },
        { checkId: "wsl-runtime", acceptedStatuses: ["ready"] },
        { checkId: "wsl2", acceptedStatuses: ["ready"] },
        { checkId: "manager-tools", acceptedStatuses: ["ready"] },
        { checkId: "write-tools", acceptedStatuses: ["ready"] },
        { checkId: "docker-cli", acceptedStatuses: ["ready"] },
        { checkId: "docker-daemon", acceptedStatuses: ["ready"] },
        { checkId: "compose", acceptedStatuses: ["ready"] },
        { checkId: "project", acceptedStatuses: ["ready"] },
        { checkId: "compose-services", acceptedStatuses: ["ready"] },
      ],
    },
    provision: {
      includeClashWhenSelected: true,
      requirements: [
        { checkId: "wsl", acceptedStatuses: ["ready"] },
        { checkId: "distro", acceptedStatuses: ["ready"] },
        { checkId: "wsl-runtime", acceptedStatuses: ["ready"] },
        { checkId: "wsl2", acceptedStatuses: ["ready"] },
        { checkId: "manager-tools", acceptedStatuses: ["ready"] },
        { checkId: "write-tools", acceptedStatuses: ["ready"] },
        { checkId: "download-tools", acceptedStatuses: ["ready"] },
        { checkId: "docker-cli", acceptedStatuses: ["ready"] },
        { checkId: "docker-daemon", acceptedStatuses: ["ready"] },
        { checkId: "compose", acceptedStatuses: ["ready"] },
        { checkId: "disk-space", acceptedStatuses: ["ready"] },
        { checkId: "project", acceptedStatuses: ["warning"] },
      ],
    },
    clash: {
      appliesWhen: "clash",
      requirements: [
        { checkId: "wsl", acceptedStatuses: ["ready"] },
        { checkId: "distro", acceptedStatuses: ["ready"] },
        { checkId: "wsl-runtime", acceptedStatuses: ["ready"] },
        { checkId: "wsl2", acceptedStatuses: ["ready"] },
        { checkId: "network-tools", acceptedStatuses: ["ready"] },
        { checkId: "socat", acceptedStatuses: ["ready"] },
        { checkId: "user-systemd", acceptedStatuses: ["ready"] },
        { checkId: "clash-app", acceptedStatuses: ["ready", "warning"] },
        { checkId: "clash-port", acceptedStatuses: ["ready", "warning"] },
      ],
    },
    update: {
      includeClashWhenSelected: true,
      requirements: [
        { checkId: "wsl", acceptedStatuses: ["ready"] },
        { checkId: "distro", acceptedStatuses: ["ready"] },
        { checkId: "wsl-runtime", acceptedStatuses: ["ready"] },
        { checkId: "wsl2", acceptedStatuses: ["ready"] },
        { checkId: "manager-tools", acceptedStatuses: ["ready"] },
        { checkId: "write-tools", acceptedStatuses: ["ready"] },
        { checkId: "download-tools", acceptedStatuses: ["ready"] },
        { checkId: "docker-cli", acceptedStatuses: ["ready"] },
        { checkId: "docker-daemon", acceptedStatuses: ["ready"] },
        { checkId: "compose", acceptedStatuses: ["ready"] },
        { checkId: "disk-space", acceptedStatuses: ["ready"] },
        { checkId: "project", acceptedStatuses: ["ready"] },
        { checkId: "compose-services", acceptedStatuses: ["ready"] },
      ],
    },
  },
  checks: [
    { id: "wsl", label: "WSL", source: "windows", remediationActionIds: ["open-wsl-install"] },
    { id: "distro", label: "WSL 发行版", source: "windows", remediationActionIds: ["open-wsl-install"] },
    { id: "wsl-runtime", label: "WSL 初始化", source: "wsl", remediationActionIds: ["open-wsl-install"] },
    { id: "wsl2", label: "WSL 版本", source: "wsl", remediationActionIds: ["open-wsl-install"] },
    { id: "distro-family", label: "Linux 发行版", source: "wsl", remediationActionIds: [] },
    { id: "manager-tools", label: "基础诊断工具", source: "wsl", remediationActionIds: ["install-apt-runtime-tools"] },
    { id: "write-tools", label: "安全写入工具", source: "wsl", remediationActionIds: ["install-apt-runtime-tools"] },
    { id: "download-tools", label: "下载与校验工具", source: "wsl", remediationActionIds: ["install-apt-runtime-tools"] },
    { id: "docker-cli", label: "Docker CLI", source: "wsl", remediationActionIds: ["open-docker-engine-install"] },
    { id: "docker-daemon", label: "Docker daemon", source: "wsl", remediationActionIds: ["open-docker-postinstall"] },
    { id: "compose", label: "Docker Compose", source: "wsl", remediationActionIds: ["open-docker-compose-install"] },
    { id: "disk-space", label: "可用磁盘空间", source: "wsl", remediationActionIds: [] },
    { id: "project", label: "Sub2API 项目", source: "wsl", remediationActionIds: [] },
    { id: "compose-services", label: "Compose 服务", source: "wsl", remediationActionIds: [] },
    { id: "service-bind", label: "Sub2API 端口绑定", source: "wsl", remediationActionIds: [] },
    { id: "network-tools", label: "网络诊断工具", source: "wsl", remediationActionIds: ["install-apt-clash-tools"] },
    { id: "socat", label: "socat", source: "wsl", remediationActionIds: ["install-apt-clash-tools"] },
    { id: "user-systemd", label: "WSL 用户级 systemd", source: "wsl", remediationActionIds: ["open-wsl-systemd-guide"] },
    { id: "clash-app", label: "Clash Verge", source: "windows", remediationActionIds: ["open-clash-install"] },
    { id: "clash-port", label: "Clash Mixed 端口", source: "windows", remediationActionIds: [] },
  ],
  actions: [
    {
      id: "open-wsl-install",
      kind: "openOfficialUrl",
      url: "https://learn.microsoft.com/windows/wsl/install",
      requiresWindowsAdmin: true,
      restart: "windows-may-be-required",
    },
    {
      id: "open-docker-engine-install",
      kind: "openOfficialUrl",
      url: "https://docs.docker.com/engine/install/",
      requiresWindowsAdmin: false,
      restart: "distro-may-be-required",
    },
    {
      id: "open-docker-compose-install",
      kind: "openOfficialUrl",
      url: "https://docs.docker.com/compose/install/linux/",
      requiresWindowsAdmin: false,
      restart: "none",
    },
    {
      id: "open-docker-postinstall",
      kind: "openOfficialUrl",
      url: "https://docs.docker.com/engine/install/linux-postinstall/",
      requiresWindowsAdmin: false,
      restart: "distro-may-be-required",
    },
    {
      id: "open-clash-install",
      kind: "openOfficialUrl",
      url: "https://github.com/clash-verge-rev/clash-verge-rev/releases",
      requiresWindowsAdmin: false,
      restart: "none",
    },
    {
      id: "open-wsl-systemd-guide",
      kind: "openOfficialUrl",
      url: "https://learn.microsoft.com/windows/wsl/systemd",
      requiresWindowsAdmin: false,
      restart: "selected-distro-required",
    },
    {
      id: "install-apt-runtime-tools",
      kind: "visibleWslTool",
      distroIds: ["ubuntu", "debian"],
      packages: ["bash", "ca-certificates", "coreutils", "curl", "diffutils", "findutils", "grep", "iproute2", "mawk", "sed", "util-linux"],
      requiresSudo: true,
      restart: "none",
    },
    {
      id: "install-apt-clash-tools",
      kind: "visibleWslTool",
      distroIds: ["ubuntu", "debian"],
      packages: ["iproute2", "socat"],
      requiresSudo: true,
      restart: "none",
    },
  ],
};

function assertUnique(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length) throw new Error(`${label} 包含重复值`);
}

const FIXED_OFFICIAL_URLS: Readonly<Record<string, string>> = Object.freeze({
  "open-wsl-install": "https://learn.microsoft.com/windows/wsl/install",
  "open-docker-engine-install": "https://docs.docker.com/engine/install/",
  "open-docker-compose-install": "https://docs.docker.com/compose/install/linux/",
  "open-docker-postinstall": "https://docs.docker.com/engine/install/linux-postinstall/",
  "open-clash-install": "https://github.com/clash-verge-rev/clash-verge-rev/releases",
  "open-wsl-systemd-guide": "https://learn.microsoft.com/windows/wsl/systemd",
});

export function validateEnvironmentPolicy(policy: EnvironmentPolicy): void {
  if (policy.schemaVersion !== 1) throw new Error("环境策略版本不受支持");
  if (policy.supported.wslVersion !== 2 || policy.supported.composeMajor !== 2) {
    throw new Error("环境策略必须要求 WSL2 与 Docker Compose v2");
  }
  if (!Number.isSafeInteger(policy.supported.minimumFreeBytes) || policy.supported.minimumFreeBytes < 5 * 1024 ** 3) {
    throw new Error("环境策略的磁盘空间下限不得低于 5 GiB");
  }

  const checkIds = policy.checks.map((check) => check.id);
  const actionIds = policy.actions.map((action) => action.id);
  assertUnique(checkIds, "环境检查");
  assertUnique(actionIds, "环境安装动作");
  const knownChecks = new Set(checkIds);
  const knownActions = new Set(actionIds);

  for (const check of policy.checks) {
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(check.id) || !check.label.trim()) {
      throw new Error(`环境检查定义无效: ${check.id}`);
    }
    for (const actionId of check.remediationActionIds) {
      if (!knownActions.has(actionId)) throw new Error(`环境检查引用未知动作: ${actionId}`);
    }
  }

  for (const [name, capability] of Object.entries(policy.capabilities)) {
    for (const requirement of capability.requirements) {
      if (!knownChecks.has(requirement.checkId)) throw new Error(`${name} 引用未知检查: ${requirement.checkId}`);
      if (!requirement.acceptedStatuses.length) throw new Error(`${name} 的检查状态约束为空`);
    }
  }

  for (const action of policy.actions) {
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(action.id)) throw new Error(`环境动作 ID 无效: ${action.id}`);
    if (action.kind === "openOfficialUrl") {
      const url = new URL(action.url);
      const trustedHost = url.hostname === "learn.microsoft.com"
        || url.hostname === "docs.docker.com"
        || url.hostname === "github.com";
      if (url.protocol !== "https:" || !trustedHost || url.username || url.password || url.hash) {
        throw new Error(`环境动作包含非官方或不安全 URL: ${action.id}`);
      }
      if (FIXED_OFFICIAL_URLS[action.id] !== action.url) {
        throw new Error(`环境动作 URL 不在固定官方清单中: ${action.id}`);
      }
    } else {
      if (!action.distroIds.length || !action.packages.length) throw new Error(`WSL 工具动作为空: ${action.id}`);
      for (const distroId of action.distroIds) {
        if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(distroId)) throw new Error(`WSL 发行版 ID 无效: ${distroId}`);
      }
      for (const packageName of action.packages) {
        if (!/^[a-z0-9][a-z0-9+.-]{0,63}$/.test(packageName)) throw new Error(`系统包名无效: ${packageName}`);
      }
    }
  }
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

validateEnvironmentPolicy(RAW_ENVIRONMENT_POLICY);
export const ENVIRONMENT_POLICY = deepFreeze(RAW_ENVIRONMENT_POLICY);

export interface EnvironmentCapabilityAssessment {
  state: "ready" | "blocked" | "not-required";
  available: boolean;
  required: boolean;
  blockingCheckIds: string[];
}

export type EnvironmentCapabilities = Record<EnvironmentCapabilityName, EnvironmentCapabilityAssessment>;

const CAPABILITY_NAMES: EnvironmentCapabilityName[] = ["runExisting", "provision", "clash", "update", "diagnose"];

export function calculateEnvironmentCapabilities(
  checks: readonly Pick<PreflightCheck, "id" | "status">[],
  networkMode: "direct" | "clash",
): EnvironmentCapabilities {
  const statusById = new Map(checks.map((check) => [check.id, check.status]));
  const clashRequirements = ENVIRONMENT_POLICY.capabilities.clash.requirements;

  return Object.fromEntries(CAPABILITY_NAMES.map((name) => {
    const policy = ENVIRONMENT_POLICY.capabilities[name];
    const required = policy.appliesWhen !== "clash" || networkMode === "clash";
    if (!required) {
      return [name, { state: "not-required", available: false, required: false, blockingCheckIds: [] }];
    }
    const requirements = policy.includeClashWhenSelected && networkMode === "clash"
      ? [...policy.requirements, ...clashRequirements]
      : policy.requirements;
    const blockingCheckIds = [...new Set(requirements.flatMap((requirement) => {
      const status = statusById.get(requirement.checkId);
      return status && requirement.acceptedStatuses.includes(status) ? [] : [requirement.checkId];
    }))];
    return [name, {
      state: blockingCheckIds.length ? "blocked" : "ready",
      available: blockingCheckIds.length === 0,
      required: true,
      blockingCheckIds,
    }];
  })) as EnvironmentCapabilities;
}

export function environmentCheckPolicy(id: string): Readonly<EnvironmentCheckPolicy> | undefined {
  return ENVIRONMENT_POLICY.checks.find((check) => check.id === id);
}

export function environmentActionPolicy(id: string): Readonly<EnvironmentActionPolicy> | undefined {
  return ENVIRONMENT_POLICY.actions.find((action) => action.id === id);
}
