import { app } from "electron";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type {
  ActionResult,
  BackupInfo,
  DesktopSettings,
  ManagerEvent,
  RuntimeStatus,
  VerifiedUpstreamRelease,
} from "./types.js";
import { UPSTREAM_COMPATIBILITY } from "./upstream-compatibility.js";
import {
  managerProxyEndpoint,
  type ManagedWslNetworkContext,
  type ManagerProxyEndpoint,
} from "./setup-network.js";

const execFileAsync = promisify(execFile);
const DEFAULT_PROVISION_REF = UPSTREAM_COMPATIBILITY.provision.tag;
const BACKUP_ID = /^[0-9]{8}-[0-9]{6}(?:-[0-9]{1,10})?$/;
const MANAGER_SCRIPT_SHA256 = "b22f61273701052709f37df6d4c68c6157e672092c6017e9315b8a0c670b58e3";
const LOCAL_CONTEXT_OPTIONAL_ACTIONS = new Set<ManagerAction>([
  "status", "logs", "list-backups", "cleanup-backups", "verify-backup", "stop",
]);
const LOCAL_CONTEXT_WARNING = "Clash 当前不可用；本次仅执行不需要外网的本地操作，未修改网络设置。";

type ManagerAction = "status" | "startup" | "ensure" | "repair" | "restart" | "stop"
  | "provision" | "update" | "logs" | "list-backups" | "cleanup-backups" | "verify-backup" | "restore";

type ManagerRunResult = ActionResult & { backups: BackupInfo[] };

export type WslManagerNetworkContextProvider = (
  settings: Readonly<DesktopSettings>,
) => ManagedWslNetworkContext | Promise<ManagedWslNetworkContext>;

function emptyStatus(distro: string): RuntimeStatus {
  return {
    phase: "idle",
    message: "尚未检查",
    distro,
    projectFound: false,
    dockerReady: false,
    postgresRunning: false,
    postgresHealth: "unknown",
    redisRunning: false,
    redisHealth: "unknown",
    containerRunning: false,
    containerHealth: "unknown",
    gateway: "",
    relayReady: false,
    proxyCountry: "",
    networkReachable: false,
    serviceReady: false,
    image: "",
    imageVersion: "",
    imageRevision: "",
    lockedVersion: "",
    lockedReference: "",
    lockedDigest: "",
    lockedRevision: "",
    updateConsistency: "unknown",
    operationWarning: "",
    operationJournalOperation: "",
    operationJournalPhase: "",
    operationJournalBackupPath: "",
    operationJournalSafetyBackupPath: "",
    updatedAt: new Date().toISOString(),
  };
}

function asBoolean(value: string | undefined): boolean {
  return value === "true";
}

function redact(value: string): string {
  return value
    .replace(/(Authorization:\s*Bearer\s+)[^\s]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:code|token)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\b(?:sk|ac)_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]");
}

export class WslManager {
  private readonly scriptPath: string;

  constructor(
    private readonly safeTestMode = false,
    private readonly networkContextProvider?: WslManagerNetworkContextProvider,
  ) {
    this.scriptPath = app.isPackaged
      ? path.join(process.resourcesPath, "sub2api-manager.sh")
      : path.join(app.getAppPath(), "resources", "sub2api-manager.sh");
  }

  async listDistros(): Promise<string[]> {
    if (this.safeTestMode) {
      return [process.env.SUB2API_TEST_DISTRO?.trim() || "Ubuntu-Test"];
    }
    const { stdout } = await execFileAsync("wsl.exe", ["--list", "--quiet"], {
      windowsHide: true,
      encoding: "buffer",
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    });
    const buffer = stdout as unknown as Buffer;
    const text = buffer.includes(0) ? buffer.toString("utf16le") : buffer.toString("utf8");
    return text
      .replace(/\0/g, "")
      .split(/\r?\n/)
      .map((entry) => entry.trim().replace(/^\*\s*/, ""))
      .filter(Boolean);
  }

  async listBackups(settings: DesktopSettings): Promise<BackupInfo[]> {
    const result = await this.run("list-backups", settings);
    if (result.exitCode !== 0) {
      throw new Error(result.events.at(-1)?.message || result.logs.at(-1) || "读取备份列表失败");
    }
    return result.backups;
  }

  async verifyBackup(settings: DesktopSettings, id: string): Promise<BackupInfo> {
    this.assertBackupId(id);
    const result = await this.run("verify-backup", settings, undefined, DEFAULT_PROVISION_REF, id);
    if (result.exitCode !== 0 || result.backups.length !== 1 || !result.backups[0].restorable) {
      throw new Error(result.events.at(-1)?.message || result.logs.at(-1) || "备份校验失败");
    }
    return result.backups[0];
  }

  async cleanupBackups(
    settings: DesktopSettings,
    ids: string[],
    onEvent?: (event: ManagerEvent) => void,
  ): Promise<ActionResult> {
    if (!ids.length || ids.length > 100) throw new Error("备份清理候选数量无效");
    ids.forEach((id) => this.assertBackupId(id));
    const unique = [...new Set(ids)];
    if (unique.length !== ids.length) throw new Error("备份清理候选包含重复 ID");
    return this.run("cleanup-backups", settings, onEvent, DEFAULT_PROVISION_REF, unique.join(","));
  }

  async restoreBackup(
    settings: DesktopSettings,
    id: string,
    onEvent?: (event: ManagerEvent) => void,
  ): Promise<ActionResult> {
    this.assertBackupId(id);
    return this.run("restore", settings, onEvent, DEFAULT_PROVISION_REF, id);
  }

  async run(
    action: ManagerAction,
    settings: DesktopSettings,
    onEvent?: (event: ManagerEvent) => void,
    provisionRef = DEFAULT_PROVISION_REF,
    operationInput = "",
    verifiedRelease?: VerifiedUpstreamRelease,
  ): Promise<ManagerRunResult> {
    if (this.safeTestMode) {
      if (
        action === "status"
        && process.env.SUB2API_DESKTOP_SAFE_TEST_SERVICE_READY === "1"
      ) {
        const status: RuntimeStatus = {
          ...emptyStatus(settings.distro),
          phase: "ready",
          message: "安全测试本机服务已就绪",
          projectFound: true,
          dockerReady: true,
          postgresRunning: true,
          postgresHealth: "healthy",
          redisRunning: true,
          redisHealth: "healthy",
          containerRunning: true,
          containerHealth: "healthy",
          networkReachable: true,
          serviceReady: true,
          updatedAt: new Date().toISOString(),
        };
        const event: ManagerEvent = { type: "progress", message: status.message };
        onEvent?.(event);
        return { action, exitCode: 0, status, events: [event], logs: [], backups: [] };
      }
      const status: RuntimeStatus = {
        ...emptyStatus(settings.distro),
        phase: "error",
        message: "安全测试模式未连接 WSL、Docker 或 Sub2API",
        updatedAt: new Date().toISOString(),
      };
      const event: ManagerEvent = { type: "error", message: status.message };
      onEvent?.(event);
      return { action, exitCode: 1, status, events: [event], logs: [], backups: [] };
    }
    const networkExecution = await this.resolveNetworkExecution(action, settings);
    const proxyEndpoint = networkExecution.proxyEndpoint;
    const scriptBytes = await fs.readFile(this.scriptPath);
    const scriptDigest = createHash("sha256").update(scriptBytes).digest("hex");
    if (scriptDigest !== MANAGER_SCRIPT_SHA256) {
      throw new Error("客户端管理脚本完整性校验失败，已阻止执行；请重新安装可信发布包并导出诊断报告");
    }
    const script = scriptBytes.toString("utf8");
    if (action === "update") this.assertVerifiedRelease(verifiedRelease);
    const timeoutMs = ["provision", "restore"].includes(action)
      ? 30 * 60_000
      : action === "update"
        ? 20 * 60_000
        : ["list-backups", "cleanup-backups", "verify-backup"].includes(action)
          ? 10 * 60_000
          : action === "repair"
            ? 3 * 60_000
            : 90_000;
    const healthUrl = new URL("/health", settings.serviceUrl).toString();
    const networkMode = networkExecution.networkMode;
    const events: ManagerEvent[] = [];
    const logs: string[] = [];
    const backups: BackupInfo[] = [];
    const values = new Map<string, string>();
    if (networkExecution.contextUnavailable) {
      const event: ManagerEvent = { type: "warning", message: LOCAL_CONTEXT_WARNING };
      events.push(event);
      onEvent?.(event);
    }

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
          action,
          settings.projectDir,
          String(settings.proxyPort),
          String(settings.relayPort),
          healthUrl,
          networkMode,
          provisionRef,
          action === "update" ? verifiedRelease?.version ?? "" : operationInput,
          verifiedRelease?.dockerTag ?? "",
          verifiedRelease?.dockerReference ?? "",
          verifiedRelease?.indexDigest ?? "",
          verifiedRelease?.platformDigest ?? "",
          verifiedRelease?.configDigest ?? "",
          verifiedRelease?.commit ?? "",
          verifiedRelease?.ociSource ?? "",
          settings.serviceUrl,
          proxyEndpoint.host,
          String(proxyEndpoint.port),
        ],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      let settled = false;
      let criticalPhase = "";
      let timeoutExpired = false;
      let timeoutWarningSent = false;
      let childExited = false;
      let observedExitCode: number | null = null;
      let timer: NodeJS.Timeout;
      let drainTimer: NodeJS.Timeout | null = null;

      const terminateForTimeout = () => {
        if (settled) return;
        if (["update", "restore"].includes(action) && criticalPhase) {
          timeoutExpired = true;
          if (!timeoutWarningSent) {
            timeoutWarningSent = true;
            const event: ManagerEvent = {
              type: "warning",
              message: `更新已超时，但正在执行关键阶段 ${criticalPhase}；客户端不会强制终止该阶段`,
            };
            events.push(event);
            onEvent?.(event);
          }
          timer = setTimeout(terminateForTimeout, 30_000);
          return;
        }
        settled = true;
        child.kill();
        const terminateTree = child.pid
          ? execFileAsync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
              windowsHide: true,
              timeout: 5_000,
            }).catch(() => undefined)
          : Promise.resolve();
        void terminateTree.finally(() => reject(new Error(`${action} 操作超时，相关进程已终止`)));
      };
      timer = setTimeout(terminateForTimeout, timeoutMs);

      const consumeLine = (line: string) => {
        if (line.startsWith("@@CONTROL@@")) {
          const [command, ...rest] = line.slice(11).split("\t");
          if (command === "critical-begin") criticalPhase = rest.join("\t") || "unknown";
          if (command === "critical-end") {
            criticalPhase = "";
            if (timeoutExpired && !settled) {
              clearTimeout(timer);
              timer = setTimeout(terminateForTimeout, 5_000);
            }
          }
          return;
        }
        if (line.startsWith("@@KV@@")) {
          const [key, ...rest] = line.slice(6).split("\t");
          values.set(key, rest.join("\t"));
          return;
        }
        if (line.startsWith("@@BACKUP@@")) {
          const [
            id,
            createdAt,
            backupPath,
            image,
            bytes,
            restorable,
            total,
            associatedDigest,
            protectedValue,
            protectionReason,
            ...extra
          ] = line.slice(10).split("\t");
          const databaseBytes = Number(bytes);
          const totalBytes = Number(total);
          if (
            BACKUP_ID.test(id || "")
            && createdAt
            && backupPath
            && Number.isSafeInteger(databaseBytes)
            && databaseBytes >= 0
            && ["true", "false"].includes(restorable)
            && Number.isSafeInteger(totalBytes)
            && totalBytes >= 0
            && ["true", "false"].includes(protectedValue)
            && extra.length === 0
          ) {
            backups.push({
              id,
              createdAt,
              path: backupPath,
              image: image || "",
              databaseBytes,
              restorable: restorable === "true",
              totalBytes,
              associatedDigest: associatedDigest || "",
              protected: protectedValue === "true",
              protectionReason: protectionReason || "",
            });
          }
          return;
        }
        if (line.startsWith("@@EVENT@@")) {
          const [kind, ...rest] = line.slice(9).split("\t");
          const event: ManagerEvent = {
            type: (["progress", "warning", "error"].includes(kind) ? kind : "log") as ManagerEvent["type"],
            message: redact(rest.join("\t")),
          };
          events.push(event);
          onEvent?.(event);
          return;
        }
        if (line.startsWith("@@LOG@@")) {
          logs.push(redact(line.slice(7)));
          return;
        }
        if (line.trim()) logs.push(redact(line.trim()));
      };

      const finalize = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (drainTimer) clearTimeout(drainTimer);
        if (stdout.trim()) consumeLine(stdout);
        stderr.split(/\r?\n/).filter(Boolean).forEach((line) => logs.push(redact(line)));
        const failureMessage = [...events].reverse().find((event) => event.type === "error")?.message;
        const exitCode = observedExitCode ?? code ?? 1;
        const status = this.toStatus(settings.distro, networkMode, values, exitCode, failureMessage);
        if (networkExecution.contextUnavailable) {
          status.networkReachable = false;
          status.proxyCountry = "";
          if (!status.operationWarning) status.operationWarning = LOCAL_CONTEXT_WARNING;
          if (exitCode === 0) {
            status.phase = "degraded";
            status.message = LOCAL_CONTEXT_WARNING;
          }
        }
        resolve({ action, exitCode, status, events, logs: logs.slice(-300), backups });
      };

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        const lines = stdout.split(/\r?\n/);
        stdout = lines.pop() ?? "";
        lines.forEach(consumeLine);
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      const rejectStreamError = (error: Error & { code?: string }) => {
        if (settled || childExited || error.code === "EPIPE") return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      child.stdin.on("error", rejectStreamError);
      child.stdout.on("error", rejectStreamError);
      child.stderr.on("error", rejectStreamError);
      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.on("exit", (code) => {
        childExited = true;
        observedExitCode = code;
        clearTimeout(timer);
        drainTimer = setTimeout(() => finalize(code), 5_000);
      });
      child.on("close", (code) => {
        finalize(code);
      });
      child.stdin.end(script);
    });
  }

  private async resolveProxyEndpoint(settings: DesktopSettings): Promise<Readonly<ManagerProxyEndpoint>> {
    if (settings.networkMode === "direct" && !this.networkContextProvider) {
      return managerProxyEndpoint("direct", { mode: "direct" });
    }
    if (!this.networkContextProvider) throw new Error("validated WSL network context is required");
    const context = await this.networkContextProvider(Object.freeze({ ...settings }));
    return managerProxyEndpoint(settings.networkMode, context);
  }

  private async resolveNetworkExecution(
    action: ManagerAction,
    settings: DesktopSettings,
  ): Promise<Readonly<{
    networkMode: "direct" | "clash";
    proxyEndpoint: Readonly<ManagerProxyEndpoint>;
    contextUnavailable: boolean;
  }>> {
    const requestedMode = settings.networkMode ?? "clash";
    try {
      return Object.freeze({
        networkMode: requestedMode,
        proxyEndpoint: await this.resolveProxyEndpoint(settings),
        contextUnavailable: false,
      });
    } catch (error) {
      if (requestedMode !== "clash" || !LOCAL_CONTEXT_OPTIONAL_ACTIONS.has(action)) throw error;
      return Object.freeze({
        networkMode: "direct",
        proxyEndpoint: managerProxyEndpoint("direct", { mode: "direct" }),
        contextUnavailable: true,
      });
    }
  }

  private assertBackupId(id: string): void {
    if (!BACKUP_ID.test(id)) throw new Error("备份 ID 格式无效");
  }

  private assertVerifiedRelease(release: VerifiedUpstreamRelease | undefined): asserts release is VerifiedUpstreamRelease {
    const digest = /^sha256:[a-f0-9]{64}$/;
    if (
      !release?.installable
      || !/^v\d+\.\d+\.\d+$/.test(release.tag)
      || release.version !== release.tag.slice(1)
      || release.dockerTag !== `weishaw/sub2api:${release.version}`
      || release.dockerReference !== `${release.dockerTag}@${release.indexDigest}`
      || !digest.test(release.indexDigest)
      || !digest.test(release.platformDigest)
      || !digest.test(release.configDigest)
      || !/^[a-f0-9]{40}$/.test(release.commit)
      || release.ociVersion !== release.version
      || release.ociRevision !== release.commit
      || release.ociSource !== "https://github.com/Wei-Shaw/sub2api"
    ) {
      throw new Error("没有可用且完整验证的 Sub2API 更新候选");
    }
  }

  private toStatus(
    distro: string,
    networkMode: "direct" | "clash",
    values: Map<string, string>,
    exitCode: number,
    failureMessage?: string,
  ): RuntimeStatus {
    const status = emptyStatus(distro);
    status.projectFound = asBoolean(values.get("projectFound"));
    status.dockerReady = asBoolean(values.get("dockerReady"));
    status.postgresRunning = asBoolean(values.get("postgresRunning"));
    status.postgresHealth = values.get("postgresHealth") || "unknown";
    status.redisRunning = asBoolean(values.get("redisRunning"));
    status.redisHealth = values.get("redisHealth") || "unknown";
    status.containerRunning = asBoolean(values.get("containerRunning"));
    status.containerHealth = values.get("containerHealth") || "unknown";
    status.gateway = values.get("gateway") || "";
    status.relayReady = asBoolean(values.get("relayReady"));
    status.proxyCountry = values.get("proxyCountry") || "";
    status.networkReachable = asBoolean(values.get("networkReachable"));
    status.serviceReady = asBoolean(values.get("serviceReady"));
    status.image = values.get("image") || "";
    status.imageVersion = values.get("imageVersion") || "";
    status.imageRevision = values.get("imageRevision") || "";
    status.lockedVersion = values.get("lockedVersion") || "";
    status.lockedReference = values.get("lockedReference") || "";
    status.lockedDigest = values.get("lockedDigest") || "";
    status.lockedRevision = values.get("lockedRevision") || "";
    const consistency = values.get("updateConsistency");
    status.updateConsistency = (["unknown", "unlocked", "consistent", "mismatch"] as const).includes(
      consistency as RuntimeStatus["updateConsistency"],
    ) ? consistency as RuntimeStatus["updateConsistency"] : "unknown";
    status.operationWarning = values.get("operationWarning") || "";
    status.operationJournalOperation = values.get("operationJournalOperation") || "";
    status.operationJournalPhase = values.get("operationJournalPhase") || "";
    status.operationJournalBackupPath = values.get("operationJournalBackupPath") || "";
    status.operationJournalSafetyBackupPath = values.get("operationJournalSafetyBackupPath") || "";
    status.updatedAt = new Date().toISOString();

    if (exitCode !== 0) {
      status.phase = "error";
      status.message = failureMessage || status.operationWarning || "Sub2API 启动或检查失败";
    } else if (status.operationWarning) {
      status.phase = "degraded";
      status.message = status.operationWarning;
    } else if (status.serviceReady && status.containerRunning && status.relayReady && status.networkReachable) {
      status.phase = "ready";
      status.message = status.containerHealth === "healthy" || status.containerHealth === "none"
        ? "Sub2API 已就绪"
        : "Sub2API 已就绪，容器自带健康检查报告异常";
    } else if (status.serviceReady && status.containerRunning && status.relayReady) {
      status.phase = "degraded";
      status.message = networkMode === "clash"
        ? "Sub2API 网页可用，但代理出口暂不可达"
        : "Sub2API 网页可用，但直连网络暂不可达";
    } else if (status.containerRunning) {
      status.phase = "degraded";
      status.message = status.relayReady
        ? "Sub2API 健康接口不可用"
        : networkMode === "direct"
          ? "容器仍包含代理配置，尚未切换为直连"
          : "代理中转未运行或容器代理配置不匹配";
    } else {
      status.phase = "idle";
      status.message = "Sub2API 未运行";
    }
    return status;
  }
}
