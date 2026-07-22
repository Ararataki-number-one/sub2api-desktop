import {
  ENVIRONMENT_POLICY,
  environmentActionPolicy,
  type EnvironmentRestartRequirement,
  type OpenOfficialUrlActionPolicy,
  type VisibleWslToolActionPolicy,
} from "./environment-policy.js";

export type EnvironmentInstallActionId =
  | "open-wsl-install"
  | "open-docker-engine-install"
  | "open-docker-compose-install"
  | "open-docker-postinstall"
  | "open-clash-install"
  | "open-wsl-systemd-guide"
  | "install-apt-runtime-tools"
  | "install-apt-clash-tools";

interface EnvironmentInstallPlanBase {
  actionId: EnvironmentInstallActionId;
  restart: EnvironmentRestartRequirement;
  capturesCredentials: false;
  automaticRollback: false;
}

export interface OpenOfficialUrlInstallPlan extends EnvironmentInstallPlanBase {
  kind: "openOfficialUrl";
  url: string;
  requiresWindowsAdmin: boolean;
}

export interface VisibleWslToolInstallPlan extends EnvironmentInstallPlanBase {
  kind: "visibleWslTool";
  executable: "wsl.exe";
  arguments: string[];
  windowMode: "visible";
  requiresUserInteraction: true;
  requiresSudo: true;
  distro: string;
  distroId: string;
  packages: string[];
}

export type EnvironmentInstallPlan = OpenOfficialUrlInstallPlan | VisibleWslToolInstallPlan;

export interface VisibleWslToolContext {
  distro: string;
  distroId: string;
}

const ACTION_IDS = new Set<EnvironmentInstallActionId>([
  "open-wsl-install",
  "open-docker-engine-install",
  "open-docker-compose-install",
  "open-docker-postinstall",
  "open-clash-install",
  "open-wsl-systemd-guide",
  "install-apt-runtime-tools",
  "install-apt-clash-tools",
]);

export function isEnvironmentInstallActionId(value: string): value is EnvironmentInstallActionId {
  return ACTION_IDS.has(value as EnvironmentInstallActionId);
}

function officialUrlPlan(
  actionId: EnvironmentInstallActionId,
  action: Readonly<OpenOfficialUrlActionPolicy>,
): OpenOfficialUrlInstallPlan {
  return {
    actionId,
    kind: "openOfficialUrl",
    url: action.url,
    requiresWindowsAdmin: action.requiresWindowsAdmin,
    restart: action.restart,
    capturesCredentials: false,
    automaticRollback: false,
  };
}

function validateVisibleContext(context: VisibleWslToolContext | undefined): VisibleWslToolContext {
  if (!context) throw new Error("该环境修复动作需要已检测的 WSL 发行版信息");
  const distro = context.distro.trim();
  const distroId = context.distroId.trim().toLowerCase();
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(distro)) throw new Error("WSL 发行版名称无效");
  if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(distroId)) throw new Error("Linux 发行版 ID 无效");
  return { distro, distroId };
}

function visibleWslToolPlan(
  actionId: EnvironmentInstallActionId,
  action: Readonly<VisibleWslToolActionPolicy>,
  rawContext: VisibleWslToolContext | undefined,
): VisibleWslToolInstallPlan {
  const context = validateVisibleContext(rawContext);
  if (!action.distroIds.includes(context.distroId)) {
    throw new Error(`该固定安装步骤不支持 Linux 发行版 ${context.distroId}`);
  }
  const packages = [...action.packages];
  const installScript = [
    "set -eu",
    "sudo -- apt-get update",
    `exec sudo -- apt-get install -y --no-install-recommends ${packages.join(" ")}`,
  ].join("; ");
  return {
    actionId,
    kind: "visibleWslTool",
    executable: "wsl.exe",
    arguments: ["-d", context.distro, "--", "bash", "-lc", installScript],
    windowMode: "visible",
    requiresUserInteraction: true,
    requiresSudo: true,
    restart: action.restart,
    capturesCredentials: false,
    automaticRollback: false,
    distro: context.distro,
    distroId: context.distroId,
    packages,
  };
}

export function createEnvironmentInstallPlan(
  actionId: string,
  context?: VisibleWslToolContext,
): EnvironmentInstallPlan {
  if (!isEnvironmentInstallActionId(actionId)) throw new Error("不支持的环境修复动作");
  const action = environmentActionPolicy(actionId);
  if (!action) throw new Error("环境策略缺少修复动作");
  return action.kind === "openOfficialUrl"
    ? officialUrlPlan(actionId, action)
    : visibleWslToolPlan(actionId, action, context);
}

export function listEnvironmentInstallActionIds(): EnvironmentInstallActionId[] {
  return ENVIRONMENT_POLICY.actions.map((action) => action.id).filter(isEnvironmentInstallActionId);
}
