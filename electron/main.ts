import {
  app,
  BrowserWindow,
  ipcMain,
  net as electronNet,
  session as electronSession,
  shell,
  WebContentsView,
} from "electron";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeCcSwitchUrl } from "./ccswitch-url.js";
import { AccountHealthService, type AccountHealthSnapshotV1 } from "./account-health-service.js";
import { DiagnosticReportService, type DiagnosticSnapshot } from "./diagnostic-report.js";
import {
  createEnvironmentInstallPlan,
  isEnvironmentInstallActionId,
  type EnvironmentInstallPlan,
} from "./environment-installer.js";
import { OfficialReleaseService, compareStableVersions } from "./official-release.js";
import { IncidentGate, OpsMetricsService, type IncidentSnapshotV2 } from "./ops-metrics-service.js";
import { PreflightService } from "./preflight-service.js";
import { runDesktopSelfCheck } from "./self-check-orchestrator.js";
import { SettingsStore } from "./settings-store.js";
import type {
  ActionResult,
  BackupCleanupPreview,
  BackupInfo,
  DesktopSettings,
  EnvironmentActionResult,
  EnvironmentInstallActionId,
  ManagerEvent,
  PreflightResult,
  RequestQualityState,
  RuntimeStatus,
  SelfCheckDepth,
  SelfCheckRun,
  VerifiedUpstreamRelease,
} from "./types.js";
import { WslKeepalive } from "./wsl-keepalive.js";
import { WslManager } from "./wsl-manager.js";
import { UPSTREAM_COMPATIBILITY } from "./upstream-compatibility.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLBAR_HEIGHT = 54;
const SAFE_TEST_MODE = process.env.SUB2API_DESKTOP_SAFE_TEST === "1";
const RECOVERY_DELAYS_MS = [1_000, 3_000, 10_000];
const HEALTH_CHECK_INTERVAL_MS = 2 * 60_000;
const HEALTH_FAILURE_THRESHOLD = 3;
const OFFICIAL_TEMPLATE_FALLBACK = UPSTREAM_COMPATIBILITY.provision.tag;
const BLOCKED_CROSS_ORIGIN_RESOURCE_TYPES = new Set(["subFrame", "script", "xhr", "ping", "webSocket"]);

app.setName("Sub2API Desktop");
const testUserData = SAFE_TEST_MODE ? process.env.SUB2API_DESKTOP_TEST_USER_DATA?.trim() : "";
app.setPath("userData", testUserData ? path.resolve(testUserData) : path.join(app.getPath("appData"), "Sub2API Desktop"));

let window: BrowserWindow | null = null;
let serviceView: WebContentsView | null = null;
let overlayVisible = false;
let serviceLoaded = false;
let actionRunning = false;
let activeAction: ActionResult["action"] | null = null;
let currentStatus: RuntimeStatus;
let settingsStore: SettingsStore;
let manager: WslManager;
let keepalive: WslKeepalive;
let officialReleaseService: OfficialReleaseService;
let opsMetricsService: OpsMetricsService;
let accountHealthService: AccountHealthService;
let incidentGate: IncidentGate;
let preflightService: PreflightService;
let diagnosticReportService: DiagnosticReportService;
let availableDistros: string[] = [];
let recoveryTimer: NodeJS.Timeout | null = null;
let recoveryAttempt = 0;
let healthMonitorTimer: NodeJS.Timeout | null = null;
let healthCheckFailures = 0;
let healthRecoverySuppressed = false;
let lastObservedProxyCountry = "";
let lastOperationWarning = "";
let quitCleanupStarted = false;
let quitCleanupComplete = false;
let lastActionResult: ActionResult | null = null;
let lastPreflight: Awaited<ReturnType<PreflightService["run"]>> | null = null;
let lastAutomaticReport = "";
let lastAutomaticReportTask: Promise<string> | null = null;
let lastAutomaticReason = "";
let lastAutomaticAt = 0;
let lastIncidentSnapshot: IncidentSnapshotV2 | null = null;
let lastAccountHealth: AccountHealthSnapshotV1 | null = null;
let lastSelfCheck: SelfCheckRun | null = null;
let verifiedRelease: VerifiedUpstreamRelease | null = null;
let verifiedReleaseCheckedAt = 0;
let lastBlockedReleaseFingerprint = "";
let cachedCleanupPreview: { ids: string[]; generatedAt: number } | null = null;
let upstreamProxyPort = 0;
let upstreamProxyReady: Promise<void> | null = null;
let requestQualityState: RequestQualityState = {
  status: "idle",
  message: "尚未检测聚合请求质量",
  lastCheckedAt: "",
  incidentKind: "upstream-request-quality",
  window: "5m",
  requestCount: 0,
  healthScore: null,
  slaPercent: null,
  breaches: [],
  missingEvidence: [],
  latestReportAvailable: false,
};
const managerEventHistory: ManagerEvent[] = [];

function initialStatus(distro = ""): RuntimeStatus {
  return {
    phase: "checking",
    message: "正在检查 Sub2API",
    distro,
    projectFound: false,
    dockerReady: false,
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

function send(channel: string, payload: unknown): void {
  if (channel === "desktop:event" && payload && typeof payload === "object") {
    const candidate = payload as Partial<ManagerEvent>;
    if (["progress", "warning", "error", "log"].includes(String(candidate.type)) && typeof candidate.message === "string") {
      managerEventHistory.push({ type: candidate.type as ManagerEvent["type"], message: candidate.message });
      if (managerEventHistory.length > 200) managerEventHistory.splice(0, managerEventHistory.length - 200);
    }
  }
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function diagnosticSnapshot(reason: string, incident: IncidentSnapshotV2 | null = lastIncidentSnapshot): DiagnosticSnapshot {
  return {
    reason,
    appVersion: app.getVersion(),
    settings: settingsStore.get(),
    status: currentStatus,
    preflight: lastPreflight,
    events: [...managerEventHistory],
    lastAction: lastActionResult,
    activeAction,
    compatibility: UPSTREAM_COMPATIBILITY,
    incident,
    accountHealth: lastAccountHealth,
    selfCheck: lastSelfCheck,
    verifiedRelease,
  };
}

function writeAutomaticDiagnostic(reason: string, incident: IncidentSnapshotV2 | null = lastIncidentSnapshot): void {
  if (!diagnosticReportService) return;
  const now = Date.now();
  if (reason === lastAutomaticReason && now - lastAutomaticAt < 60_000) return;
  lastAutomaticReason = reason;
  lastAutomaticAt = now;
  lastAutomaticReport = "";
  const task = diagnosticReportService.writeAutomatic(diagnosticSnapshot(reason, incident));
  lastAutomaticReportTask = task;
  void task.then((target) => {
    if (lastAutomaticReportTask !== task) return;
    lastAutomaticReport = target;
    requestQualityState = { ...requestQualityState, latestReportAvailable: true };
    send("desktop:requestQuality", requestQualityState);
    send("desktop:event", { type: "warning", message: "已生成脱敏诊断报告，可在错误卡片中导出" } satisfies ManagerEvent);
  }).catch(() => {
    if (lastAutomaticReportTask === task) lastAutomaticReportTask = null;
  });
}

async function withAutomaticDiagnostic<T>(context: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeAutomaticDiagnostic(`${context}: ${message}`);
    throw error;
  }
}

function setStatus(status: RuntimeStatus): void {
  currentStatus = status;
  send("desktop:status", status);
}

function layoutServiceView(): void {
  if (!window || !serviceView) return;
  const [width, height] = window.getContentSize();
  serviceView.setBounds({
    x: 0,
    y: TOOLBAR_HEIGHT,
    width,
    height: Math.max(0, height - TOOLBAR_HEIGHT),
  });
}

function updateServiceVisibility(): void {
  const visible = Boolean(serviceView && serviceLoaded && currentStatus.serviceReady && !overlayVisible);
  serviceView?.setVisible(visible);
  send("desktop:viewState", visible);
}

function localServiceOrigin(): string {
  return new URL(settingsStore.get().serviceUrl).origin;
}

function isLocalServiceUrl(value: string): boolean {
  try {
    return new URL(value).origin === localServiceOrigin();
  } catch {
    return false;
  }
}

function localDevUrl(): string | undefined {
  if (app.isPackaged) return undefined;
  const value = process.env.VITE_DEV_SERVER_URL?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1"].includes(url.hostname) || url.port !== "5174") {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

function isTrustedShellUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  let trustedFile = false;
  if (parsed.protocol === "file:") {
    try {
      const expected = path.resolve(__dirname, "..", "dist-renderer", "index.html");
      trustedFile = path.resolve(fileURLToPath(parsed)) === expected;
    } catch {
      trustedFile = false;
    }
  }
  const devUrl = localDevUrl();
  return trustedFile || (!app.isPackaged && devUrl !== undefined && parsed.origin === new URL(devUrl).origin);
}

function assertTrustedRenderer(event: Electron.IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents) throw new Error("未授权的客户端调用方");
  if (!isTrustedShellUrl(event.senderFrame?.url || "")) throw new Error("未授权的客户端页面");
}

async function loadService(force = false): Promise<void> {
  if (!serviceView || !currentStatus.serviceReady) return;
  const url = settingsStore.get().serviceUrl;
  if (!serviceLoaded || force || serviceView.webContents.getURL() !== url) {
    serviceLoaded = false;
    updateServiceVisibility();
    await serviceView.webContents.loadURL(url);
  }
}

async function isPortOpen(port: number): Promise<boolean> {
  return (await isPortOpenAtHost("127.0.0.1", port)) || (await isPortOpenAtHost("::1", port));
}

async function isPortOpenAtHost(host: string, port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(800);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function upstreamFetch(input: URL | RequestInfo, init?: RequestInit): Promise<Response> {
  const target = input instanceof URL ? input.toString() : input;
  try {
    return await electronNet.fetch(target, init);
  } catch (systemError) {
    const settings = settingsStore.get();
    if (settings.networkMode !== "clash" || !(await isPortOpen(settings.proxyPort))) throw systemError;
    const proxySession = electronSession.fromPartition("sub2api-upstream-check", { cache: false });
    if (upstreamProxyPort !== settings.proxyPort || !upstreamProxyReady) {
      upstreamProxyPort = settings.proxyPort;
      upstreamProxyReady = proxySession.setProxy({
        mode: "fixed_servers",
        proxyRules: `http://127.0.0.1:${settings.proxyPort}`,
      });
    }
    await upstreamProxyReady;
    return proxySession.fetch(target, init);
  }
}

async function authenticatedServiceFetch(input: URL | RequestInfo, init?: RequestInit): Promise<Response> {
  if (!serviceView || serviceView.webContents.isDestroyed()) throw new Error("Sub2API 登录会话尚未创建");
  const target = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
  if (target.origin !== localServiceOrigin()) throw new Error("请求质量检测仅允许访问当前本机 Sub2API");
  if ((init?.method ?? "GET").toUpperCase() !== "GET") throw new Error("请求质量检测只允许 GET");
  const logicalPath = `${target.pathname}${target.search}`;
  const allowedPaths = new Set([
    "/admin/ops/dashboard/overview?time_range=5m",
    "/admin/ops/settings/metric-thresholds",
    "/admin/ops/dashboard/error-distribution?time_range=5m",
    "/admin/ops/dashboard/latency-histogram?time_range=5m",
  ]);
  if (!allowedPaths.has(logicalPath)) throw new Error("请求质量检测路径不在固定白名单中");
  const apiPath = `/api/v1${logicalPath}`;
  const script = `(() => {
    const apiPath = ${JSON.stringify(apiPath)};
    const token = globalThis.localStorage?.getItem("auth_token") || "";
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return fetch(apiPath, { method: "GET", headers, credentials: "same-origin", redirect: "error" })
      .then(async (response) => {
        const limit = 65536;
        const reader = response.body?.getReader();
        const chunks = [];
        let total = 0;
        if (reader) {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            total += part.value.byteLength;
            if (total > limit) {
              await reader.cancel();
              return { status: response.status, statusText: response.statusText, contentType: response.headers.get("content-type") || "", tooLarge: true, body: "" };
            }
            chunks.push(part.value);
          }
        }
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        return { status: response.status, statusText: response.statusText, contentType: response.headers.get("content-type") || "", tooLarge: false, body: new TextDecoder().decode(bytes) };
      });
  })()`;
  const result = await serviceView.webContents.executeJavaScript(script, true) as {
    status: number;
    statusText: string;
    contentType: string;
    tooLarge: boolean;
    body: string;
  };
  const headers = new Headers({ "content-type": result.contentType || "application/octet-stream" });
  if (result.tooLarge) headers.set("content-length", "65537");
  return new Response([204, 205, 304].includes(result.status) ? null : result.body, {
    status: result.status,
    statusText: result.statusText,
    headers,
  });
}

async function collectAccountHealthCounts(): Promise<unknown> {
  if (!serviceView || serviceView.webContents.isDestroyed()) throw new Error("Sub2API 登录会话尚未创建");
  if (!currentStatus.serviceReady) throw new Error("Sub2API 本机服务尚未就绪");
  return serviceView.webContents.executeJavaScript(`(async () => {
    const token = globalThis.localStorage?.getItem("auth_token") || "";
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const counts = {
      total: 0,
      active: 0,
      activeAndSchedulable: 0,
      error: 0,
      expired: 0,
      rateLimited: 0,
      overloaded: 0,
      tempUnschedulable: 0,
      quotaExhausted: 0,
      concurrencySaturated: 0,
    };
    const readJson = async (response) => {
      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (!response.ok || !contentType.includes("json")) throw new Error("account-evidence-unavailable");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("account-evidence-unavailable");
      const chunks = [];
      let totalBytes = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        totalBytes += part.value.byteLength;
        if (totalBytes > 1024 * 1024) {
          await reader.cancel();
          throw new Error("account-evidence-too-large");
        }
        chunks.push(part.value);
      }
      const bytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    };
    const timeActive = (value, nowMs) => {
      if (typeof value !== "string" || value.length > 64) return false;
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) && parsed > nowMs;
    };
    const quotaReached = (used, limit) =>
      typeof used === "number" && Number.isFinite(used) && used >= 0
      && typeof limit === "number" && Number.isFinite(limit) && limit > 0
      && used >= limit;
    const pageSize = 100;
    let expectedTotal = null;
    let seen = 0;
    for (let page = 1; page <= 200; page += 1) {
      const response = await fetch("/api/v1/admin/accounts?page=" + page + "&page_size=" + pageSize + "&lite=true", {
        method: "GET",
        headers,
        credentials: "same-origin",
        redirect: "error",
      });
      const envelope = await readJson(response);
      const data = envelope && envelope.code === 0 && envelope.data;
      if (!data || !Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < 0) {
        throw new Error("account-evidence-invalid");
      }
      if (expectedTotal === null) expectedTotal = data.total;
      if (data.total !== expectedTotal || data.items.length > pageSize) throw new Error("account-evidence-invalid");
      const nowMs = Date.now();
      const nowSeconds = Math.floor(nowMs / 1000);
      for (const raw of data.items) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("account-evidence-invalid");
        seen += 1;
        const active = raw.status === "active";
        const schedulable = raw.schedulable === true;
        if (active) counts.active += 1;
        if (active && schedulable) counts.activeAndSchedulable += 1;
        if (raw.status === "error") counts.error += 1;
        if (raw.auto_pause_on_expired === true && Number.isSafeInteger(raw.expires_at) && raw.expires_at <= nowSeconds) counts.expired += 1;
        if (timeActive(raw.rate_limit_reset_at, nowMs)) counts.rateLimited += 1;
        if (timeActive(raw.overload_until, nowMs)) counts.overloaded += 1;
        if (timeActive(raw.temp_unschedulable_until, nowMs)) counts.tempUnschedulable += 1;
        if (
          quotaReached(raw.quota_used, raw.quota_limit)
          || quotaReached(raw.quota_daily_used, raw.quota_daily_limit)
          || quotaReached(raw.quota_weekly_used, raw.quota_weekly_limit)
        ) counts.quotaExhausted += 1;
        if (
          Number.isSafeInteger(raw.concurrency) && raw.concurrency > 0
          && Number.isSafeInteger(raw.current_concurrency) && raw.current_concurrency >= raw.concurrency
        ) counts.concurrencySaturated += 1;
      }
      if (seen >= expectedTotal) break;
      if (data.items.length === 0) throw new Error("account-evidence-incomplete");
    }
    if (expectedTotal === null || seen !== expectedTotal) throw new Error("account-evidence-incomplete");
    counts.total = expectedTotal;
    return counts;
  })()`, true);
}

async function refreshOfficialRelease(force: boolean): Promise<VerifiedUpstreamRelease> {
  const release = await officialReleaseService.latest(force);
  verifiedRelease = release;
  verifiedReleaseCheckedAt = Date.now();
  if (release.installable) {
    lastBlockedReleaseFingerprint = "";
  } else {
    const fingerprint = [release.tag, release.commit, release.dockerTag, release.blockingReason].join("\n");
    if (fingerprint !== lastBlockedReleaseFingerprint) {
      lastBlockedReleaseFingerprint = fingerprint;
      writeAutomaticDiagnostic(
        `官方更新一致性校验已阻止 ${release.tag}: ${release.blockingReason}`,
        null,
      );
    }
  }
  return release;
}

function applyRequestQualitySnapshot(snapshot: IncidentSnapshotV2): RequestQualityState {
  const missingAll = snapshot.missingEvidence.length === 4;
  const insufficient = snapshot.sample.requestCount < 10;
  lastIncidentSnapshot = snapshot;
  requestQualityState = {
    status: missingAll ? "unavailable" : snapshot.triggered ? "degraded" : "healthy",
    message: missingAll
      ? "聚合指标证据不可用，可能是登录失效或当前 Sub2API 版本不支持"
      : snapshot.triggered
        ? "上游请求质量超过官方阈值；本机运行环境不会因此自动重启"
        : insufficient
          ? `5 分钟内仅 ${snapshot.sample.requestCount} 个请求，样本不足 10，未触发报告`
          : "聚合请求质量未触发报告阈值",
    lastCheckedAt: snapshot.observedAt,
    incidentKind: "upstream-request-quality",
    window: "5m",
    requestCount: snapshot.sample.requestCount,
    healthScore: snapshot.quality.healthScore,
    slaPercent: snapshot.quality.slaPercent,
    breaches: [...snapshot.breaches],
    missingEvidence: [...snapshot.missingEvidence],
    latestReportAvailable: Boolean(lastAutomaticReport || lastAutomaticReportTask),
  };
  send("desktop:requestQuality", requestQualityState);
  return requestQualityState;
}

async function monitorRequestQuality(): Promise<RequestQualityState> {
  const settings = settingsStore.get();
  if (!settings.aggregateRequestDiagnostics) {
    requestQualityState = {
      ...requestQualityState,
      status: "idle",
      message: "聚合请求质量诊断已关闭",
      lastCheckedAt: new Date().toISOString(),
    };
    send("desktop:requestQuality", requestQualityState);
    return requestQualityState;
  }
  if (!currentStatus.serviceReady) {
    requestQualityState = {
      ...requestQualityState,
      status: "unavailable",
      message: "Sub2API 本机服务未就绪，暂不读取请求指标",
      lastCheckedAt: new Date().toISOString(),
    };
    send("desktop:requestQuality", requestQualityState);
    return requestQualityState;
  }

  try {
    const snapshot = await opsMetricsService.collect(settings.serviceUrl);
    applyRequestQualitySnapshot(snapshot);
    if (incidentGate.shouldEmit(snapshot)) {
      writeAutomaticDiagnostic("上游请求质量超过官方阈值", snapshot);
    }
  } catch {
    requestQualityState = {
      ...requestQualityState,
      status: "unavailable",
      message: "聚合指标检测不可用；客户端与 Sub2API 服务继续运行",
      lastCheckedAt: new Date().toISOString(),
      missingEvidence: ["overview", "metric_thresholds", "error_distribution", "latency_histogram"],
    };
    send("desktop:requestQuality", requestQualityState);
  }
  return requestQualityState;
}

async function runSelfCheck(depth: SelfCheckDepth): Promise<SelfCheckRun> {
  if (actionRunning) throw new Error("请等待当前管理操作完成后再运行自检");
  actionRunning = true;
  activeAction = "self-check";
  const settings = settingsStore.get();
  send("desktop:event", {
    type: "progress",
    message: depth === "full" ? "正在运行完整自检" : "正在运行快速自检",
  } satisfies ManagerEvent);
  try {
    const artifacts = await runDesktopSelfCheck(depth, {
      settings,
      collectPreflight: () => preflightService.run(settings),
      collectRuntime: () => manager.run("status", settings),
      probeWindowsHealth: () => healthEndpointReady(new URL("/health", settings.serviceUrl)),
      collectOps: (selfCheckId) => opsMetricsService.collect(settings.serviceUrl, selfCheckId),
      collectAccountHealth: (selfCheckId) => accountHealthService.collect(selfCheckId),
      collectOfficialRelease: () => refreshOfficialRelease(true),
    }, (check, runId) => {
      send("desktop:selfCheckProgress", { runId, depth, check });
    });

    lastSelfCheck = artifacts.run;
    if (artifacts.preflight) lastPreflight = artifacts.preflight;
    if (artifacts.runtime) {
      lastActionResult = artifacts.runtime;
      setStatus(artifacts.runtime.status);
      observeOperationWarning(artifacts.runtime.status);
      if (artifacts.runtime.status.serviceReady) await loadService(false);
      else updateServiceVisibility();
    }
    lastAccountHealth = artifacts.accountHealth;
    if (artifacts.incident) applyRequestQualitySnapshot(artifacts.incident);
    if (artifacts.verifiedRelease) {
      verifiedRelease = artifacts.verifiedRelease;
      verifiedReleaseCheckedAt = Date.now();
    }
    send("desktop:selfCheckResult", artifacts.run);
    if (artifacts.run.status !== "healthy") {
      const fault = artifacts.run.primaryFault;
      writeAutomaticDiagnostic(
        fault
          ? `自检定位到 ${fault.faultLayer}: ${fault.code}`
          : `自检状态为 ${artifacts.run.status}`,
        artifacts.incident,
      );
    }
    return artifacts.run;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeAutomaticDiagnostic(`运行自检失败: ${message}`);
    throw error;
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

function runVisibleWslInstall(plan: Extract<EnvironmentInstallPlan, { kind: "visibleWslTool" }>): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(plan.executable, plan.arguments, {
      windowsHide: false,
      shell: false,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

async function executeEnvironmentAction(actionId: EnvironmentInstallActionId): Promise<EnvironmentActionResult> {
  if (actionRunning) throw new Error("请等待当前管理操作完成后再执行环境辅助步骤");
  if (SAFE_TEST_MODE) throw new Error("安全测试模式不允许执行环境安装动作");
  actionRunning = true;
  activeAction = "environment-action";
  const settings = settingsStore.get();
  try {
    lastPreflight = await preflightService.run(settings);
    const plan = createEnvironmentInstallPlan(actionId, {
      distro: settings.distro,
      distroId: lastPreflight.distroId,
    });
    send("desktop:event", {
      type: "progress",
      message: plan.kind === "openOfficialUrl" ? "正在打开官方安装说明" : "正在打开可见的 WSL 安装步骤",
    } satisfies ManagerEvent);
    if (plan.kind === "openOfficialUrl") {
      await shell.openExternal(plan.url);
      return {
        actionId: plan.actionId,
        kind: plan.kind,
        launched: true,
        exitCode: null,
        restart: plan.restart,
        message: "已打开经过白名单校验的官方说明；完成后请返回客户端重新检测",
        preflight: lastPreflight,
      };
    }

    const exitCode = await runVisibleWslInstall(plan);
    if (exitCode !== 0) throw new Error(`可见 WSL 安装步骤退出码 ${exitCode}`);
    lastPreflight = await preflightService.run(settings);
    return {
      actionId: plan.actionId,
      kind: plan.kind,
      launched: true,
      exitCode,
      restart: plan.restart,
      message: "固定软件包安装步骤已完成，并已重新检测环境",
      preflight: lastPreflight,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeAutomaticDiagnostic(`环境辅助步骤失败: ${message}`);
    throw error;
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

async function healthEndpointReady(url: URL): Promise<boolean> {
  try {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    return response.status === 200;
  } catch {
    return false;
  }
}

async function waitForWindowsService(settings: DesktopSettings, timeoutMs: number): Promise<boolean> {
  const directUrl = new URL("/health", settings.serviceUrl);
  const deadline = Date.now() + timeoutMs;
  do {
    if (await healthEndpointReady(directUrl)) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  return false;
}

async function verifyWindowsServiceAccess(
  result: ActionResult,
  settings: DesktopSettings,
  timeoutMs: number,
): Promise<void> {
  if (!result.status.serviceReady || await waitForWindowsService(settings, timeoutMs)) return;
  result.exitCode = result.exitCode || 43;
  result.status = {
    ...result.status,
    phase: "error",
    message: "Sub2API 已在 WSL 运行，但 Windows 本机 API 端口尚未就绪",
    serviceReady: false,
    updatedAt: new Date().toISOString(),
  };
  send("desktop:event", {
    type: "error",
    message: `Windows 无法访问 ${new URL(settings.serviceUrl).origin} 的 Sub2API 健康接口`,
  } satisfies ManagerEvent);
}

function observeOperationWarning(status: RuntimeStatus): void {
  if (!status.operationWarning) {
    lastOperationWarning = "";
    return;
  }
  if (status.operationWarning === lastOperationWarning) return;
  lastOperationWarning = status.operationWarning;
  send("desktop:event", { type: "warning", message: status.operationWarning } satisfies ManagerEvent);
  writeAutomaticDiagnostic(status.operationWarning);
}

function updateHealthRecoveryPolicy(action: string, result: ActionResult): void {
  if (result.exitCode !== 0) return;
  if (action === "stop") {
    healthRecoverySuppressed = true;
    healthCheckFailures = 0;
    return;
  }
  if (["startup", "ensure", "provision", "repair", "restart", "update", "restore"].includes(action)) {
    healthRecoverySuppressed = false;
    healthCheckFailures = 0;
  }
}

async function applyActionResult(
  result: ActionResult,
  settings: DesktopSettings,
  forceReload: boolean,
  windowsTimeoutMs: number,
): Promise<ActionResult> {
  lastActionResult = result;
  await verifyWindowsServiceAccess(result, settings, windowsTimeoutMs);
  setStatus(result.status);
  updateHealthRecoveryPolicy(result.action, result);
  observeOperationWarning(result.status);
  if (result.exitCode !== 0) writeAutomaticDiagnostic(`${result.action} 返回退出码 ${result.exitCode}`);
  if (result.action === "provision" && result.exitCode === 0 && result.status.serviceReady) {
    await settingsStore.completeSetup();
    startHealthMonitor();
  }
  if (result.status.serviceReady) await loadService(forceReload);
  else updateServiceVisibility();
  return result;
}

function openExternalUrl(value: string): void {
  let protocol = "";
  try {
    protocol = new URL(value).protocol;
  } catch {
    if (value.slice(0, 9).toLowerCase() === "ccswitch:") {
      send("desktop:event", {
        type: "warning",
        message: "CC Switch 导入链接格式无效，已阻止打开。请刷新 Sub2API 页面后重试。",
      } satisfies ManagerEvent);
    }
    return;
  }
  if (protocol === "ccswitch:") {
    let target = "";
    try {
      target = normalizeCcSwitchUrl(value);
    } catch {
      send("desktop:event", {
        type: "warning",
        message: "CC Switch 导入链接未通过安全校验，已阻止打开。请刷新 Sub2API 页面；若仍失败，请确认当前 Sub2API 版本受客户端支持。",
      } satisfies ManagerEvent);
      return;
    }
    void shell.openExternal(target).catch(() => {
      send("desktop:event", {
        type: "warning",
        message: "无法打开 CC Switch。请确认 CC Switch 已安装，并已注册 ccswitch:// 协议后重试。",
      } satisfies ManagerEvent);
    });
    return;
  }
  if (!["http:", "https:"].includes(protocol)) return;
  void shell.openExternal(value).catch(() => {
    send("desktop:event", { type: "error", message: "外部链接打开失败，请稍后重试。" } satisfies ManagerEvent);
  });
}

async function ensureClash(settings: DesktopSettings): Promise<void> {
  if (await isPortOpen(settings.proxyPort)) return;
  if (!settings.autoLaunchClash) throw new Error(`Clash 端口 ${settings.proxyPort} 未监听`);
  const stat = await fs.stat(settings.clashPath).catch(() => null);
  if (!stat?.isFile()) throw new Error(`未找到 Clash Verge: ${settings.clashPath}`);
  send("desktop:event", { type: "progress", message: "正在启动 Clash Verge" } satisfies ManagerEvent);
  const child = spawn(settings.clashPath, [], { detached: true, stdio: "ignore", windowsHide: false });
  child.unref();
  for (let index = 0; index < 20; index += 1) {
    if (await isPortOpen(settings.proxyPort)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Clash 已启动，但端口 ${settings.proxyPort} 尚未监听`);
}

async function runAction(action: ActionResult["action"]): Promise<ActionResult> {
  if (actionRunning) throw new Error("已有管理操作正在执行");
  const allowed = ["status", "startup", "ensure", "provision", "repair", "restart", "stop", "update", "logs"];
  if (!allowed.includes(action)) throw new Error("不支持的管理操作");
  if (SAFE_TEST_MODE && !["status", "logs"].includes(action)) {
    throw new Error("安全测试模式只允许运行状态检查和读取日志");
  }
  actionRunning = true;
  activeAction = action;
  const settings = settingsStore.get();
  const busyStatus: RuntimeStatus = {
    ...currentStatus,
    phase: action === "update" ? "updating" : action === "status" ? "checking" : "starting",
    message: action === "update" ? "正在检查并更新 Sub2API" : action === "status" ? "正在检查运行状态" : action === "startup" ? "正在自动恢复 Sub2API" : action === "provision" ? "正在创建官方 Sub2API 部署" : "正在管理 Sub2API",
  };
  setStatus(busyStatus);
  try {
    if (action === "provision") await keepalive.start(settings.distro);
    if (settings.networkMode === "clash" && ["startup", "ensure", "provision", "repair", "restart", "update"].includes(action)) {
      await ensureClash(settings);
    }
    let updateRelease: VerifiedUpstreamRelease | undefined;
    if (action === "update") {
      if (!verifiedRelease || Date.now() - verifiedReleaseCheckedAt > 6 * 60 * 60_000) {
        throw new Error("更新候选尚未检查或已过期，请先重新检查官方版本");
      }
      if (!verifiedRelease.installable) {
        throw new Error(verifiedRelease.blockingReason || "GitHub Release 与官方 Docker 镜像验证不一致");
      }
      const currentVersion = currentStatus.lockedVersion || currentStatus.imageVersion;
      if (!currentVersion) throw new Error("无法读取当前镜像版本，已阻止自动更新");
      if (compareStableVersions(verifiedRelease.version, currentVersion) <= 0) {
        throw new Error(`官方候选 ${verifiedRelease.version} 不高于当前版本 ${currentVersion}，不会重建容器`);
      }
      if (currentStatus.updateConsistency === "mismatch") {
        throw new Error("当前镜像与客户端镜像锁不一致，请先导出报告并核对后再更新");
      }
      updateRelease = verifiedRelease;
    }
    const officialRef = action === "provision" ? OFFICIAL_TEMPLATE_FALLBACK : undefined;
    const result = await manager.run(
      action as "status" | "startup" | "ensure" | "provision" | "repair" | "restart" | "stop" | "update" | "logs",
      settings,
      (event) => send("desktop:event", event),
      officialRef,
      "",
      updateRelease,
    );
    const timeoutMs = ["status", "logs"].includes(action) ? 4_000 : 30_000;
    return await applyActionResult(result, settings, action === "update", timeoutMs);
  } catch (error) {
    const status: RuntimeStatus = {
      ...currentStatus,
      phase: "error",
      message: (error as Error).message,
      updatedAt: new Date().toISOString(),
    };
    setStatus(status);
    lastActionResult = {
      action,
      exitCode: 1,
      status,
      events: [{ type: "error", message: (error as Error).message }],
      logs: [],
    };
    writeAutomaticDiagnostic(`${action} 抛出异常: ${(error as Error).message}`);
    throw error;
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

async function listBackups(): Promise<BackupInfo[]> {
  if (actionRunning) throw new Error("已有管理操作正在执行");
  actionRunning = true;
  activeAction = "list-backups";
  try {
    return await manager.listBackups(settingsStore.get());
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

async function previewBackupCleanup(): Promise<BackupCleanupPreview> {
  const backups = await listBackups();
  const removable = backups.filter((backup) => !backup.protected);
  cachedCleanupPreview = { ids: removable.map((backup) => backup.id), generatedAt: Date.now() };
  return {
    generatedAt: new Date().toISOString(),
    totalBytes: backups.reduce((sum, backup) => sum + backup.totalBytes, 0),
    removableBytes: removable.reduce((sum, backup) => sum + backup.totalBytes, 0),
    removable,
    protectedCount: backups.length - removable.length,
  };
}

async function runCleanupBackups(): Promise<ActionResult> {
  const preview = cachedCleanupPreview;
  cachedCleanupPreview = null;
  if (!preview || Date.now() - preview.generatedAt > 5 * 60_000) {
    throw new Error("清理预览不存在或已过期，请重新预览");
  }
  if (!preview.ids.length) throw new Error("没有可清理的非保护备份");
  if (actionRunning) throw new Error("已有管理操作正在执行");
  if (SAFE_TEST_MODE) throw new Error("安全测试模式不允许清理备份");
  actionRunning = true;
  activeAction = "cleanup-backups";
  const settings = settingsStore.get();
  try {
    const result = await manager.cleanupBackups(settings, preview.ids, (event) => send("desktop:event", event));
    return await applyActionResult(result, settings, false, 4_000);
  } catch (error) {
    writeAutomaticDiagnostic(`备份清理失败: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

async function runRestoreBackup(id: string): Promise<ActionResult> {
  if (actionRunning) throw new Error("已有管理操作正在执行");
  if (SAFE_TEST_MODE) throw new Error("安全测试模式不允许恢复备份");
  actionRunning = true;
  activeAction = "restore";
  const settings = settingsStore.get();
  setStatus({
    ...currentStatus,
    phase: "updating",
    message: "正在校验并恢复所选备份",
  });
  try {
    if (settings.networkMode === "clash") await ensureClash(settings);
    send("desktop:event", { type: "progress", message: "正在校验备份完整性和可恢复性" } satisfies ManagerEvent);
    await manager.verifyBackup(settings, id);
    const result = await manager.restoreBackup(settings, id, (event) => send("desktop:event", event));
    return await applyActionResult(result, settings, true, 30_000);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status: RuntimeStatus = {
      ...currentStatus,
      phase: "error",
      message,
      updatedAt: new Date().toISOString(),
    };
    setStatus(status);
    lastActionResult = {
      action: "restore",
      exitCode: 1,
      status,
      events: [{ type: "error", message }],
      logs: [],
    };
    writeAutomaticDiagnostic(`restore 抛出异常: ${message}`);
    throw error;
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

function clearRecoveryTimer(): void {
  if (!recoveryTimer) return;
  clearTimeout(recoveryTimer);
  recoveryTimer = null;
}

async function startManagedRuntime(): Promise<void> {
  const settings = settingsStore.get();
  if (SAFE_TEST_MODE || !settings.autoStart) return;
  await keepalive.start(settings.distro);
  await runAction("startup");
  if (currentStatus.serviceReady) await monitorRequestQuality();
  recoveryAttempt = 0;
}

function scheduleAutomaticRecovery(detail: string): void {
  if (SAFE_TEST_MODE || quitCleanupStarted || recoveryTimer || !settingsStore.get().autoStart) return;
  const delay = RECOVERY_DELAYS_MS[Math.min(recoveryAttempt, RECOVERY_DELAYS_MS.length - 1)];
  recoveryAttempt += 1;
  send("desktop:event", {
    type: "warning",
    message: `WSL 后台会话已中断，客户端将在后台自动恢复 (${detail})`,
  } satisfies ManagerEvent);
  recoveryTimer = setTimeout(() => {
    recoveryTimer = null;
    if (actionRunning) {
      scheduleAutomaticRecovery("正在等待当前管理操作完成");
      return;
    }
    void startManagedRuntime().catch((error) => {
      if (recoveryAttempt < RECOVERY_DELAYS_MS.length) {
        scheduleAutomaticRecovery((error as Error).message);
      }
    });
  }, delay);
}

function clearHealthMonitor(): void {
  if (!healthMonitorTimer) return;
  clearInterval(healthMonitorTimer);
  healthMonitorTimer = null;
}

function startHealthMonitor(): void {
  clearHealthMonitor();
  if (SAFE_TEST_MODE || quitCleanupStarted || settingsStore.isFirstRun()) return;
  healthMonitorTimer = setInterval(() => {
    void monitorRuntime();
  }, HEALTH_CHECK_INTERVAL_MS);
  healthMonitorTimer.unref();
}

async function monitorRuntime(): Promise<void> {
  if (actionRunning || quitCleanupStarted || settingsStore.isFirstRun()) return;
  const settings = settingsStore.get();
  let shouldRecover = false;
  let requestQualityEligible = false;
  actionRunning = true;
  activeAction = "status";
  try {
    const result = await manager.run("status", settings);
    if (result.status.serviceReady && !(await healthEndpointReady(new URL("/health", settings.serviceUrl)))) {
      result.exitCode = result.exitCode || 43;
      result.status = {
        ...result.status,
        phase: "error",
        message: "健康巡检发现 Windows 本机 API 端口不可达",
        serviceReady: false,
        updatedAt: new Date().toISOString(),
      };
    }

    const previousCountry = lastObservedProxyCountry || currentStatus.proxyCountry;
    if (result.status.proxyCountry) {
      lastObservedProxyCountry = result.status.proxyCountry;
      if (previousCountry && previousCountry !== result.status.proxyCountry) {
        send("desktop:event", {
          type: "progress",
          message: `代理出口已切换: ${previousCountry} -> ${result.status.proxyCountry}`,
        } satisfies ManagerEvent);
      }
    }

    setStatus(result.status);
    observeOperationWarning(result.status);
    if (result.status.serviceReady) await loadService(false);
    else updateServiceVisibility();

    const unhealthy = result.exitCode !== 0
      || !result.status.projectFound
      || !result.status.dockerReady
      || !result.status.containerRunning
      || !result.status.serviceReady;
    if (!unhealthy) {
      healthCheckFailures = 0;
      requestQualityEligible = true;
    } else if (settings.autoStart && !healthRecoverySuppressed) {
      healthCheckFailures += 1;
      shouldRecover = healthCheckFailures >= HEALTH_FAILURE_THRESHOLD;
    } else {
      healthCheckFailures = 0;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus({
      ...currentStatus,
      phase: currentStatus.serviceReady ? "degraded" : "error",
      message: `健康巡检失败: ${message}`,
      updatedAt: new Date().toISOString(),
    });
    if (settings.autoStart && !healthRecoverySuppressed) {
      healthCheckFailures += 1;
      shouldRecover = healthCheckFailures >= HEALTH_FAILURE_THRESHOLD;
    }
  } finally {
    actionRunning = false;
    activeAction = null;
  }

  if (requestQualityEligible) await monitorRequestQuality();
  if (!shouldRecover || quitCleanupStarted || actionRunning) return;
  healthCheckFailures = 0;
  send("desktop:event", {
    type: "warning",
    message: "连续健康巡检失败，正在执行不会重建容器的安全恢复",
  } satisfies ManagerEvent);
  writeAutomaticDiagnostic("连续健康巡检失败，开始安全恢复");
  await startManagedRuntime().catch(() => undefined);
}

async function createWindow(): Promise<void> {
  window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#f5f7fa",
    title: "Sub2API Desktop",
    icon: app.isPackaged ? undefined : path.join(app.getAppPath(), "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedShellUrl(url)) event.preventDefault();
  });

  serviceView = new WebContentsView({
    webPreferences: {
      partition: "persist:sub2api-web",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.contentView.addChildView(serviceView);
  serviceView.setVisible(false);
  layoutServiceView();
  window.on("resize", layoutServiceView);

  const serviceSession = serviceView.webContents.session;
  await serviceSession.setProxy({ mode: "direct" });
  serviceSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  serviceSession.setPermissionCheckHandler(() => false);
  serviceSession.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*"] },
    (details, callback) => {
      callback({
        cancel: BLOCKED_CROSS_ORIGIN_RESOURCE_TYPES.has(details.resourceType) && !isLocalServiceUrl(details.url),
      });
    },
  );
  serviceView.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocalServiceUrl(url)) void serviceView?.webContents.loadURL(url);
    else openExternalUrl(url);
    return { action: "deny" };
  });
  serviceView.webContents.on("will-navigate", (event, url) => {
    if (!isLocalServiceUrl(url)) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });
  serviceView.webContents.on("will-redirect", (event, url) => {
    if (!isLocalServiceUrl(url)) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });
  serviceView.webContents.on("did-finish-load", () => {
    serviceLoaded = true;
    updateServiceVisibility();
  });
  serviceView.webContents.on("did-fail-load", (_event, code, description) => {
    if (code === -3) return;
    serviceLoaded = false;
    updateServiceVisibility();
    send("desktop:event", { type: "error", message: `原网页加载失败: ${description}` } satisfies ManagerEvent);
    writeAutomaticDiagnostic(`原网页加载失败 (${code}): ${description}`);
  });

  const devUrl = localDevUrl();
  if (devUrl) await window.loadURL(devUrl);
  else await window.loadFile(path.join(__dirname, "..", "dist-renderer", "index.html"));
  window.once("ready-to-show", () => window?.show());
  window.on("close", (event) => {
    if (!activeAction || ["status", "logs"].includes(activeAction) || quitCleanupStarted) return;
    event.preventDefault();
    window?.show();
    send("desktop:event", {
      type: "warning",
      message: `正在执行 ${activeAction}，完成前不会退出客户端`,
    } satisfies ManagerEvent);
  });
  window.on("closed", () => {
    serviceView?.webContents.close();
    serviceView = null;
    window = null;
  });
}

function registerIpc(): void {
  ipcMain.handle("desktop:bootstrap", async (event) => {
    assertTrustedRenderer(event);
    const settings = settingsStore.get();
    return {
    appVersion: app.getVersion(),
    settings,
    status: currentStatus,
    serviceVisible: Boolean(serviceLoaded && currentStatus.serviceReady && !overlayVisible),
    safeTestMode: SAFE_TEST_MODE,
    firstRun: settingsStore.isFirstRun(),
    settingsRecovered: settingsStore.wasRecovered(),
    distros: availableDistros,
    clientUpdateConfigured: false,
    clientUpdateSource: "none" as const,
    clientSelfUpdateEnabled: false as const,
    requestQuality: requestQualityState,
    preflight: lastPreflight,
    lastSelfCheck,
    accountHealth: lastAccountHealth,
    };
  });
  ipcMain.handle("desktop:listDistros", (event) => {
    assertTrustedRenderer(event);
    return withAutomaticDiagnostic("读取 WSL 发行版失败", () => manager.listDistros());
  });
  ipcMain.handle("desktop:saveSettings", async (event, settings: DesktopSettings) => {
    assertTrustedRenderer(event);
    if (actionRunning) throw new Error("请等待当前管理操作完成后再保存设置");
    const wasFirstRun = settingsStore.isFirstRun();
    const previous = settingsStore.get();
    const validated = settingsStore.validate(settings);
    if (wasFirstRun) {
      lastPreflight = await withAutomaticDiagnostic("首次设置环境检测失败", () => preflightService.run(validated));
    }
    let saved = await withAutomaticDiagnostic(
      "保存客户端设置失败",
      () => wasFirstRun ? settingsStore.saveDraft(validated) : settingsStore.save(validated),
    );
    if (previous.proxyPort !== saved.proxyPort) {
      upstreamProxyPort = 0;
      upstreamProxyReady = null;
      send("desktop:event", {
        type: "warning",
        message: `Clash Mixed 端口已从 ${previous.proxyPort} 改为 ${saved.proxyPort}；请执行“启动 / 恢复链路”应用并复测，客户端不会自动重建容器`,
      } satisfies ManagerEvent);
    }
    if (previous.serviceUrl !== saved.serviceUrl || previous.distro !== saved.distro) {
      incidentGate.reset();
      lastIncidentSnapshot = null;
      lastAccountHealth = null;
      lastSelfCheck = null;
      requestQualityState = { ...requestQualityState, status: "idle", message: "等待新环境的聚合请求质量检测" };
    }
    let startup: ActionResult | null = null;
    serviceLoaded = false;
    updateServiceVisibility();
    const setupBlocked = wasFirstRun && !lastPreflight?.ready && !lastPreflight?.canProvision;
    const setupNeedsProvision = wasFirstRun && lastPreflight?.canProvision === true;
    if (!SAFE_TEST_MODE) {
      clearRecoveryTimer();
      recoveryAttempt = 0;
      if (setupBlocked || setupNeedsProvision) {
        await keepalive.stop();
      } else if (!saved.autoStart) {
        await keepalive.stop();
      } else if (wasFirstRun || !previous.autoStart || previous.distro !== saved.distro) {
        try {
          await keepalive.start(saved.distro);
          if (!actionRunning) startup = await runAction("startup");
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const failedStatus: RuntimeStatus = {
            ...currentStatus,
            phase: "error",
            message,
            updatedAt: new Date().toISOString(),
          };
          setStatus(failedStatus);
          startup = {
            action: "startup",
            exitCode: 1,
            status: failedStatus,
            events: [{ type: "error", message }],
            logs: [],
          };
          lastActionResult = startup;
          writeAutomaticDiagnostic(`保存设置后启动失败: ${message}`);
        }
      }
    }
    if (wasFirstRun && startup?.exitCode === 0 && startup.status.serviceReady) {
      saved = await settingsStore.completeSetup();
    }
    if (!saved.autoStart) healthRecoverySuppressed = true;
    else if (wasFirstRun || !previous.autoStart || previous.distro !== saved.distro) healthRecoverySuppressed = false;
    if (!settingsStore.isFirstRun()) startHealthMonitor();
    return { settings: saved, startup, preflight: lastPreflight };
  });
  ipcMain.handle("desktop:run", (event, action: ActionResult["action"]) => {
    assertTrustedRenderer(event);
    if (action === "startup") throw new Error("自动恢复只能由客户端启动流程调用");
    return runAction(action);
  });
  ipcMain.handle("desktop:setOverlay", (event, visible: boolean) => {
    assertTrustedRenderer(event);
    overlayVisible = Boolean(visible);
    updateServiceVisibility();
  });
  ipcMain.handle("desktop:reloadService", (event) => {
    assertTrustedRenderer(event);
    return loadService(true);
  });
  ipcMain.handle("desktop:officialRelease", (event, force: boolean) => {
    assertTrustedRenderer(event);
    return withAutomaticDiagnostic("Sub2API 官方版本检查失败", () => refreshOfficialRelease(Boolean(force)));
  });
  ipcMain.handle("desktop:preflight", async (event, candidate?: DesktopSettings) => {
    assertTrustedRenderer(event);
    if (actionRunning) throw new Error("请等待当前管理操作完成后再检测环境");
    const checkedSettings = candidate ? settingsStore.validate(candidate) : settingsStore.get();
    lastPreflight = await withAutomaticDiagnostic("环境预检失败", () => preflightService.run(checkedSettings));
    return lastPreflight;
  });
  ipcMain.handle("desktop:selfCheck", (event, depth: SelfCheckDepth) => {
    assertTrustedRenderer(event);
    if (!(["quick", "full"] as const).includes(depth)) throw new Error("不支持的自检模式");
    return runSelfCheck(depth);
  });
  ipcMain.handle("desktop:environmentAction", (event, actionId: string) => {
    assertTrustedRenderer(event);
    if (!isEnvironmentInstallActionId(actionId)) throw new Error("不支持的环境修复动作");
    return executeEnvironmentAction(actionId);
  });
  ipcMain.handle("desktop:listBackups", (event) => {
    assertTrustedRenderer(event);
    return withAutomaticDiagnostic("读取备份列表失败", () => listBackups());
  });
  ipcMain.handle("desktop:previewBackupCleanup", (event) => {
    assertTrustedRenderer(event);
    return withAutomaticDiagnostic("备份清理预览失败", () => previewBackupCleanup());
  });
  ipcMain.handle("desktop:cleanupBackups", (event) => {
    assertTrustedRenderer(event);
    return runCleanupBackups();
  });
  ipcMain.handle("desktop:restoreBackup", (event, id: string) => {
    assertTrustedRenderer(event);
    return runRestoreBackup(id);
  });
  ipcMain.handle("desktop:exportDiagnosticReport", async (event) => {
    assertTrustedRenderer(event);
    const pendingAutomaticReport = lastAutomaticReportTask;
    const automaticPath = pendingAutomaticReport
      ? await pendingAutomaticReport.catch(() => "")
      : lastAutomaticReport;
    let target = "";
    let source: "automatic" | "current" = "automatic";
    if (automaticPath) {
      target = await diagnosticReportService.exportAutomatic(automaticPath).catch(() => "");
    }
    if (!target) {
      source = "current";
      if (!actionRunning) {
        lastPreflight = await preflightService.run(settingsStore.get()).catch(() => lastPreflight);
      }
      target = await diagnosticReportService.export(diagnosticSnapshot("用户手动导出当前诊断状态（未找到原始错误报告）"));
    }
    shell.showItemInFolder(target);
    return { path: target, source };
  });
  ipcMain.handle("desktop:openDiagnosticDirectory", async (event) => {
    assertTrustedRenderer(event);
    const directory = path.join(settingsStore.dataDir, "diagnostics");
    await fs.mkdir(directory, { recursive: true });
    const error = await shell.openPath(directory);
    if (error) throw new Error(error);
  });
  ipcMain.handle("desktop:requestQuality", (event) => {
    assertTrustedRenderer(event);
    return monitorRequestQuality();
  });
  ipcMain.handle("desktop:openWslHelp", (event) => {
    assertTrustedRenderer(event);
    return shell.openExternal("https://learn.microsoft.com/windows/wsl/install");
  });
}

async function boot(): Promise<void> {
  settingsStore = new SettingsStore();
  await settingsStore.init();
  manager = new WslManager(SAFE_TEST_MODE);
  preflightService = new PreflightService(manager, SAFE_TEST_MODE);
  diagnosticReportService = new DiagnosticReportService(settingsStore.dataDir);
  keepalive = new WslKeepalive({
    onUnexpectedExit: (_distro, detail) => scheduleAutomaticRecovery(detail),
  });
  officialReleaseService = new OfficialReleaseService({ fetchImpl: upstreamFetch });
  opsMetricsService = new OpsMetricsService({ fetchImpl: authenticatedServiceFetch });
  accountHealthService = new AccountHealthService({ collector: collectAccountHealthCounts });
  incidentGate = new IncidentGate();
  availableDistros = await manager.listDistros().catch(() => []);
  currentStatus = initialStatus(settingsStore.get().distro);
  if (settingsStore.isFirstRun()) {
    currentStatus.phase = "idle";
    currentStatus.message = availableDistros.length ? "请完成首次设置" : "未检测到 WSL 发行版";
  }
  registerIpc();
  await createWindow();

  const settings = settingsStore.get();
  if (settingsStore.isFirstRun()) {
    return;
  }
  healthRecoverySuppressed = !settings.autoStart;
  startHealthMonitor();
  if (SAFE_TEST_MODE || !settings.autoStart) {
    void runAction("status").catch(() => undefined);
  } else {
    void startManagedRuntime().catch(() => undefined);
  }
}

app.on("before-quit", (event) => {
  if (activeAction && !["status", "logs"].includes(activeAction) && !quitCleanupStarted) {
    event.preventDefault();
    window?.show();
    return;
  }
  if (quitCleanupComplete || !keepalive) return;
  event.preventDefault();
  if (quitCleanupStarted) return;
  quitCleanupStarted = true;
  clearRecoveryTimer();
  clearHealthMonitor();
  void keepalive.stop().finally(() => {
    quitCleanupComplete = true;
    app.quit();
  });
});

// Safe integration runs use an isolated user-data directory and must coexist with the installed client.
const lock = SAFE_TEST_MODE || app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on("second-instance", () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.whenReady().then(boot).catch((error) => {
    console.error(error);
    app.quit();
  });
}

app.on("window-all-closed", () => app.quit());
