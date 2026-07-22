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
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeCcSwitchUrl } from "./ccswitch-url.js";
import { AccountHealthService, type AccountHealthSnapshotV1 } from "./account-health-service.js";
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
  DiagnosticReportResult,
  DiagnosticReportScope,
  EnvironmentActionResult,
  EnvironmentInstallActionId,
  ManagerEvent,
  PreflightResult,
  RequestQualityState,
  RuntimeStatus,
  SelfCheckDepth,
  SelfCheckRun,
  SetupJournalV1,
  SetupProgress,
  ConversationFailureDiagnosis,
  BuildProvenance,
  VerifiedUpstreamRelease,
} from "./types.js";
import { WslKeepalive } from "./wsl-keepalive.js";
import { WslManager } from "./wsl-manager.js";
import { UPSTREAM_COMPATIBILITY } from "./upstream-compatibility.js";
import { ApiObservationGateway, type ApiFailureObservation } from "./api-observation-gateway.js";
import { ConversationClassifier, type ConversationDiagnosisEvidence, type ConversationDiagnosis } from "./conversation-classifier.js";
import { createRemediationPolicy } from "./remediation-policy.js";
import { SetupJournalCorruptError, SetupJournalStore, type SetupJournal, type SetupJournalTarget } from "./setup-journal.js";
import { resolveSetupFailure, setupFailureFromError, type SetupFailurePresentation } from "./setup-failure-codebook.js";
import { loadSetupJournalWithRecovery } from "./setup-journal-recovery.js";
import { SetupOrchestrator, ManagedSetupEnvironment, type SetupActionResult as SetupActionResultNative, type SetupProjectInventory } from "./setup-orchestrator.js";
import { SetupNetworkController } from "./setup-network.js";
import { WindowsPrerequisites, type WindowsPrerequisiteInventory } from "./windows-prerequisites.js";
import { ManagedWslInstaller, readManagedRuntimeScript } from "./managed-wsl-installer.js";
import type { ManagedDistroClaim } from "./desktop-settings-schema.js";
import { BUILD_REPOSITORY_URL, readBuildProvenance, type BuildProvenance as VerifiedBuildProvenance } from "./build-provenance.js";
import {
  ALLOWED_REPAIR_ACTION_IDS,
  classifyVerifiedUpdateBlockingReason,
  diagnosticTrigger,
  exportAutomaticDiagnosticBundleV4,
  selectDiagnosticConversationBinding,
  writeSupportBundle,
  type DiagnosticConversationBinding,
  type DiagnosticTriggerCode,
} from "./diagnostic-bundle-v4.js";
import { createSupportArchive } from "./support-archive.js";
import { LatestFailureCoordinator, type SequencedFailure } from "./latest-failure-coordinator.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLBAR_HEIGHT = 54;
const SAFE_TEST_MODE = process.env.SUB2API_DESKTOP_SAFE_TEST === "1";
const RECOVERY_DELAYS_MS = [1_000, 3_000, 10_000];
const HEALTH_CHECK_INTERVAL_MS = 2 * 60_000;
const HEALTH_FAILURE_THRESHOLD = 3;
const API_OBSERVATION_FRESHNESS_MS = 10 * 60_000;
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
let setupCloseRequested = false;
let lastPreflight: Awaited<ReturnType<PreflightService["run"]>> | null = null;
let lastPreflightSelfCheckId: string | null = null;
let lastRuntimeSelfCheckEvidence: { selfCheckId: string; status: RuntimeStatus; networkMode: "direct" | "clash" } | null = null;
let lastAutomaticReport = "";
let lastAutomaticReportTask: Promise<string> | null = null;
let lastAutomaticAt = 0;
let lastAutomaticFingerprint = "";
const automaticDiagnosticSlots = new Map<DiagnosticReportScope, { path: string; task: Promise<string> | null }>();
let lastIncidentSnapshot: IncidentSnapshotV2 | null = null;
let lastAccountHealth: AccountHealthSnapshotV1 | null = null;
let lastSelfCheck: SelfCheckRun | null = null;
let verifiedRelease: VerifiedUpstreamRelease | null = null;
let setupJournal: SetupJournalV1 | null = null;
let conversationDiagnosis: ConversationFailureDiagnosis | null = null;
let conversationDiagnosisBinding: DiagnosticConversationBinding<ConversationFailureDiagnosis> | null = null;
let conversationFailureCoordinator: LatestFailureCoordinator<ApiFailureObservation, ConversationCheckComputation> | null = null;
let observationGateway: ApiObservationGateway | null = null;
let observationGatewayEpoch = 0;
let setupJournalStore: SetupJournalStore | null = null;
let setupOrchestrator: SetupOrchestrator | null = null;
let setupEnvironment: ManagedSetupEnvironment | null = null;
let setupNetworkController: SetupNetworkController | null = null;
let nativeSetupJournal: SetupJournal | null = null;
let lastWindowsPrerequisiteInventory: WindowsPrerequisiteInventory | null = null;
let lastWindowsPrerequisiteObservedAt = 0;
let lastWindowsPrerequisiteSelfCheckId: string | null = null;
let lastSetupRecoveryInventorySucceeded: boolean | null = null;
let lastSetupDiagnosticFailure: SetupFailurePresentation | null = null;
let setupAccountTimer: NodeJS.Timeout | null = null;
let setupAccountCheckRunning = false;
let buildProvenance: BuildProvenance = {
  appVersion: app.getVersion(),
  repository: BUILD_REPOSITORY_URL,
  sourceCommit: "",
  releaseTag: "",
  sourceUrl: BUILD_REPOSITORY_URL,
  releaseUrl: `${BUILD_REPOSITORY_URL}/releases`,
  channel: "development",
  signed: false,
};
let verifiedBuildProvenance: VerifiedBuildProvenance | null = null;
let verifiedReleaseCheckedAt = 0;
let lastBlockedReleaseFingerprint = "";
let cachedCleanupPreview: { ids: string[]; generatedAt: number } | null = null;
let upstreamProxyPort = 0;
let upstreamProxyReady: Promise<void> | null = null;

class EvidenceWindowsPrerequisites extends WindowsPrerequisites {
  constructor() {
    super(undefined, undefined, () => ({
      systemPath: process.env.SystemRoot || path.parse(app.getPath("userData")).root,
      userDataPath: app.getPath("userData"),
    }));
  }

  override async inventory(distro: SetupJournalTarget["distro"]): Promise<WindowsPrerequisiteInventory> {
    const inventory = await super.inventory(distro);
    lastWindowsPrerequisiteInventory = inventory;
    lastWindowsPrerequisiteObservedAt = Date.now();
    lastWindowsPrerequisiteSelfCheckId = null;
    return inventory;
  }
}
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
const SETUP_STEP_MESSAGES: Readonly<Record<SetupJournalV1["currentStep"], string>> = Object.freeze({
  inventory: "正在检查电脑",
  "check-windows": "正在确认 Windows 支持情况",
  "enable-wsl": "正在启用 WSL2",
  "waiting-reboot": "等待 Windows 重启",
  "update-wsl": "正在更新 WSL 运行时",
  "install-managed-distro": "正在安装 Ubuntu 24.04",
  "initialize-distro": "正在初始化 Ubuntu",
  "enable-systemd": "正在配置 systemd",
  "restart-distro": "正在重新载入 WSL",
  "install-base-tools": "正在安装基础工具",
  "install-docker-engine": "正在安装 Docker Engine",
  "configure-docker-user": "正在配置 Docker 权限",
  "start-and-verify-docker": "正在启动并验证 Docker",
  "verify-network": "正在验证官方网络来源",
  "provision-sub2api": "正在部署 Sub2API",
  "verify-services": "正在验证数据库、Redis 与 Sub2API",
  "waiting-account": "等待添加可用账号",
  ready: "自动配置完成",
});

function initialStatus(distro = ""): RuntimeStatus {
  return {
    phase: "checking",
    message: "正在检查 Sub2API",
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

function rendererSetupJournal(value: SetupJournal | null): SetupJournalV1 | null {
  if (!value) return null;
  const settings = settingsStore?.get();
  const failureMessage = (failure: SetupFailurePresentation): string =>
    `${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`;
  const lastFailure = value.lastFailure
    ? resolveSetupFailure(value.lastFailure.code, {
      retryable: value.lastFailure.retryable,
      requiresReboot: value.rebootRequired,
    })
    : null;
  return {
    schemaVersion: 1,
    id: value.setupId,
    mode: settings?.setupMode === "existing-wsl" ? "existing-wsl" : "managed-wsl",
    distro: value.target.distro,
    projectDir: settings?.projectDir || "",
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    currentStep: value.currentStep,
    status: value.state === "ready" ? "succeeded"
      : value.state === "waiting-reboot" ? "waiting-reboot"
        : value.state === "waiting-account" ? "waiting-user"
          : value.state === "blocked" ? "failed" : "running",
    steps: value.steps.map((step) => {
      const stepFailure = step.failureCode
        ? resolveSetupFailure(step.failureCode, {
          retryable: value.lastFailure?.code === step.failureCode ? value.lastFailure.retryable : undefined,
          requiresReboot: step.waitReason === "windows-restart",
        })
        : null;
      return {
        id: step.id,
        status: step.status === "waiting"
          ? (step.waitReason === "windows-restart" ? "waiting-reboot" : "waiting-user")
          : step.status,
        attempt: step.attempt,
        startedAt: step.startedAt || null,
        finishedAt: step.completedAt || null,
        message: stepFailure
          ? failureMessage(stepFailure)
          : step.waitReason === "windows-restart"
            ? "等待 Windows 重启后继续"
            : step.waitReason === "account-required" ? "等待添加至少一个可用账号" : "",
        failure: stepFailure ? {
          code: stepFailure.code,
          layer: stepFailure.layer,
          message: failureMessage(stepFailure),
          retryable: stepFailure.retryable,
          requiresReboot: stepFailure.requiresReboot,
          remediationActionIds: [...stepFailure.remediationActionIds],
        } : null,
      };
    }),
    lastFailure: lastFailure ? {
      code: lastFailure.code,
      layer: lastFailure.layer,
      message: failureMessage(lastFailure),
      retryable: lastFailure.retryable,
      requiresReboot: lastFailure.requiresReboot,
      remediationActionIds: [...lastFailure.remediationActionIds],
    } : null,
    ownershipMarker: "sub2api-desktop-managed-setup-v1",
  };
}

function send(channel: string, payload: unknown): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

async function trimAutomaticSupportBundles(directory: string): Promise<void> {
  const root = path.resolve(directory);
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter((entry) => entry.isDirectory() && /^Sub2API-Desktop-Support-\d{8}-\d{6}Z-[0-9a-f]{6}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const name of names.slice(10)) {
    const target = path.resolve(root, name);
    if (path.dirname(target) === root) await fs.rm(target, { recursive: true, force: true });
  }
}

function writeAutomaticDiagnostic(
  triggerCode: DiagnosticTriggerCode,
  incident: IncidentSnapshotV2 | null = lastIncidentSnapshot,
  deduplicationKey = "",
): void {
  if (!settingsStore) return;
  diagnosticTrigger(triggerCode);
  const now = Date.now();
  const fingerprint = `${triggerCode}:${deduplicationKey}`;
  if (fingerprint === lastAutomaticFingerprint && now - lastAutomaticAt < 60_000) return;
  lastAutomaticFingerprint = fingerprint;
  lastAutomaticAt = now;
  lastAutomaticReport = "";
  const automaticDirectory = path.join(settingsStore.dataDir, "diagnostics");
  const task = writeSupportBundle(automaticDirectory, supportBundleInput(triggerCode, incident), {
    appVersion: app.getVersion(),
    packaged: app.isPackaged,
    buildProvenance: verifiedBuildProvenance,
  }).then(async (bundle) => {
    await trimAutomaticSupportBundles(automaticDirectory);
    return bundle.directory;
  });
  lastAutomaticReportTask = task;
  const scopes: DiagnosticReportScope[] = ["latest"];
  if (triggerCode === "conversation.failure-observed" || triggerCode === "conversation.check-unobserved") scopes.push("conversation");
  if (
    triggerCode === "setup.blocked"
    || triggerCode === "setup.journal-corrupt"
    || triggerCode === "setup.runtime-error"
    || triggerCode === "settings.startup-failed"
  ) scopes.push("setup");
  if (triggerCode === "request-quality.threshold-breached") scopes.push("request-quality");
  for (const scope of scopes) {
    const previous = automaticDiagnosticSlots.get(scope);
    automaticDiagnosticSlots.set(scope, { path: previous?.path ?? "", task });
  }
  void task.then((target) => {
    for (const scope of scopes) {
      const slot = automaticDiagnosticSlots.get(scope);
      if (slot?.task === task) automaticDiagnosticSlots.set(scope, { path: target, task: null });
    }
    if (lastAutomaticReportTask !== task) return;
    lastAutomaticReport = target;
    requestQualityState = { ...requestQualityState, latestReportAvailable: true };
    send("desktop:requestQuality", requestQualityState);
    send("desktop:event", { type: "warning", message: "已生成脱敏诊断报告，可在错误卡片中导出" } satisfies ManagerEvent);
  }).catch(() => {
    for (const scope of scopes) {
      const slot = automaticDiagnosticSlots.get(scope);
      if (slot?.task === task) automaticDiagnosticSlots.set(scope, { path: slot.path, task: null });
    }
    if (lastAutomaticReportTask === task) lastAutomaticReportTask = null;
  });
}

function assertManagedMutationsAllowed(): void {
  try {
    settingsStore.assertMutationsAllowed();
  } catch {
    const failure = resolveSetupFailure("settings-generations-unavailable");
    lastSetupDiagnosticFailure = failure;
    writeAutomaticDiagnostic("settings.startup-failed", null, failure.code);
    throw new Error(`${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`);
  }
}

async function withAutomaticDiagnostic<T>(
  triggerCode: DiagnosticTriggerCode,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    writeAutomaticDiagnostic(triggerCode);
    throw error;
  }
}

async function persistSetupDiagnostic(
  triggerCode: "setup.blocked" | "setup.journal-corrupt" | "setup.runtime-error" | "settings.startup-failed",
  failure?: SetupFailurePresentation,
): Promise<boolean> {
  try {
    if (failure) lastSetupDiagnosticFailure = failure;
    writeAutomaticDiagnostic(triggerCode);
    const pending = lastAutomaticReportTask;
    if (!pending) return Boolean(lastAutomaticReport);
    await pending;
    return true;
  } catch {
    return false;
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
        const contentType = response.headers.get("content-type") || "";
        // Failed and non-JSON responses may contain upstream error text, account
        // details, or echoed request data. Diagnostics need only the status and
        // media type, so never move those bodies into the main process.
        if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
          return { status: response.status, statusText: "", contentType, tooLarge: false, body: "" };
        }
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
              return { status: response.status, statusText: "", contentType, tooLarge: true, body: "" };
            }
            chunks.push(part.value);
          }
        }
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        return { status: response.status, statusText: "", contentType, tooLarge: false, body: new TextDecoder().decode(bytes) };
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
        "update.release-integrity-blocked",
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
      writeAutomaticDiagnostic("request-quality.threshold-breached", snapshot);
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

function observationStatus(observation: ApiFailureObservation): number | null {
  const match = /^http\.(\d{3})$/.exec(observation.code);
  return match ? Number(match[1]) : null;
}

function freshApiFailureObservation(now = Date.now()): SequencedFailure<ApiFailureObservation> | null {
  const current = conversationFailureCoordinator?.current(now, API_OBSERVATION_FRESHNESS_MS) ?? null;
  if (!current) {
    if (conversationDiagnosis?.observation?.availability === "observed") {
      clearConversationDiagnosis();
    }
    return null;
  }
  return current;
}

function clearConversationDiagnosis(): void {
  conversationDiagnosis = null;
  conversationDiagnosisBinding = null;
  send("desktop:conversationDiagnosis", null);
}

function freshEvidenceSelfCheckId(now = Date.now()): string | null {
  if (!lastSelfCheck?.finishedAt) return null;
  const finishedAt = Date.parse(lastSelfCheck.finishedAt);
  return Number.isFinite(finishedAt)
    && now >= finishedAt
    && now - finishedAt <= API_OBSERVATION_FRESHNESS_MS
    ? lastSelfCheck.id
    : null;
}

function conversationEvidence(selfCheckId: string | null): ConversationDiagnosisEvidence {
  const localEvidenceFresh = Boolean(selfCheckId && lastSelfCheck?.id === selfCheckId);
  const preflight = selfCheckId && lastPreflightSelfCheckId === selfCheckId ? lastPreflight : null;
  const runtime = selfCheckId && lastRuntimeSelfCheckEvidence?.selfCheckId === selfCheckId
    ? lastRuntimeSelfCheckEvidence
    : null;
  const checks = preflight?.checks ?? [];
  const checkReady = (id: string): boolean | null => {
    if (!localEvidenceFresh) return null;
    const check = checks.find((item) => item.id === id);
    return check ? check.status === "ready" : null;
  };
  const account = selfCheckId && lastAccountHealth?.selfCheckId === selfCheckId ? lastAccountHealth : null;
  const incident = selfCheckId && lastIncidentSnapshot?.selfCheckId === selfCheckId ? lastIncidentSnapshot : null;
  const opsSessionCheck = localEvidenceFresh
    ? lastSelfCheck?.checks.find((check) => check.id === "ops-session")
    : null;
  const adminSession: ConversationDiagnosisEvidence["adminSession"] = !opsSessionCheck
    ? "not-checked"
    : opsSessionCheck.code === "ops.admin-session-invalid" || opsSessionCheck.code === "ops.admin-session-forbidden"
      ? "invalid"
      : opsSessionCheck.status === "pass" || opsSessionCheck.status === "warning"
        ? "valid"
        : "unavailable";
  return {
    environment: {
      wslInstalled: checkReady("wsl"),
      wslRunning: checkReady("wsl-runtime"),
      dockerDaemonReady: checkReady("docker-daemon"),
      composeAvailable: checkReady("compose"),
      containerRunning: localEvidenceFresh ? runtime?.status.containerRunning ?? null : null,
      serviceHealthy: localEvidenceFresh ? runtime?.status.serviceReady ?? null : null,
    },
    adminSession,
    accountPool: account ? {
      total: account.total,
      active: account.active,
      activeAndSchedulable: account.activeAndSchedulable,
      rateLimited: account.rateLimited,
      quotaExhausted: account.quotaExhausted,
      overloaded: account.overloaded,
    } : undefined,
    proxy: {
      mode: runtime?.networkMode ?? null,
      localReady: localEvidenceFresh && runtime
        ? runtime.networkMode === "direct" || runtime.status.relayReady === true
        : null,
      egressReady: localEvidenceFresh ? runtime?.status.networkReachable ?? null : null,
    },
    upstream: incident ? {
      sampleSize: incident.sample.requestCount,
      errorCount: incident.errorCounts.requestErrors,
      status429Count: incident.errorCounts.upstream429,
      status503Count: incident.statusCodeDistribution?.find((item) => item.statusCode === 503)?.count ?? 0,
      healthScore: incident.quality.healthScore,
      thresholdBreached: incident.triggered,
    } : undefined,
  };
}

function toConversationDiagnosis(
  result: ConversationDiagnosis,
  observation: ApiFailureObservation | null,
  observedAt: number | null,
): ConversationFailureDiagnosis {
  const statusCode = observation ? observationStatus(observation) : null;
  const faultLayer = result.faultLayer;
  const firstAction = result.recommendedActionIds[0];
  const nextStep = firstAction
    ? createRemediationPolicy().action(firstAction).title
    : "导出 AI 维修包";
  return {
    schemaVersion: 1,
    incidentId: randomUUID(),
    incidentKind: result.incidentKind,
    privacyLevel: result.privacyLevel,
    faultLayer,
    primaryLayer: faultLayer,
    faultCode: result.faultCode,
    code: result.faultCode,
    confidence: result.confidence,
    httpStatus: statusCode,
    http503Kind: result.http503Kind,
    summary: result.summary,
    noviceTitle: result.summary,
    noviceExplanation: observation
      ? `依据：${result.reasonCodes.join("、") || "当前证据不足"}`
      : "本机链路检查结果，但未捕获该次状态码；客户端不会猜测 HTTP 或传输错误。",
    nextStep: `建议：${nextStep}`,
    recoveryPolicy: "report-only",
    observation: {
      availability: observation ? "observed" : "unavailable",
      transport: observation ? "observation-gateway" : "unknown",
      method: observation ? "POST" : "unknown",
      routeClass: observation ? "responses" : "unknown",
      statusCode,
      safeErrorCode: observation?.code ?? null,
      durationMs: null,
      ttftMs: null,
      streamingStarted: null,
      retryAfterBucket: "unknown",
      requestIdHmac: observation?.requestIdHmac ?? null,
      observedAt: observation && observedAt ? new Date(observedAt).toISOString() : null,
    },
    evidenceRefs: [...result.reasonCodes],
    ruledOutRefs: [],
    remediationActionIds: [...result.recommendedActionIds],
    reasonCodes: result.reasonCodes,
    recommendedActionIds: result.recommendedActionIds,
  };
}

interface ConversationCheckComputation {
  diagnosis: ConversationFailureDiagnosis;
  selfCheckId: string | null;
}

function classifyConversationFailure(
  observation: ApiFailureObservation | null,
  observedAt: number | null,
  selfCheckId: string | null,
): ConversationFailureDiagnosis {
  const classifier = new ConversationClassifier(createRemediationPolicy());
  const evidence = conversationEvidence(selfCheckId);
  const result = observation
    ? classifier.classify({ observation, evidence })
    : classifier.classifyWithoutObservation({ evidence });
  return toConversationDiagnosis(result, observation, observedAt);
}

async function computeConversationFailureCheck(
  captured: SequencedFailure<ApiFailureObservation> | null,
): Promise<ConversationCheckComputation> {
  const observation = captured?.value ?? null;
  let evidenceSelfCheckId = freshEvidenceSelfCheckId();
  if (!actionRunning) {
    try {
      evidenceSelfCheckId = (await runSelfCheck("quick")).id;
    } catch (error) {
      if (!observation) throw error;
    }
  } else if (!observation) {
    throw new Error("请等待当前管理操作完成后再运行对话失败自检");
  }
  return {
    diagnosis: classifyConversationFailure(observation, captured?.observedAt ?? null, evidenceSelfCheckId),
    selfCheckId: evidenceSelfCheckId,
  };
}

function commitConversationFailureCheck(
  computation: ConversationCheckComputation,
  captured: SequencedFailure<ApiFailureObservation> | null,
): ConversationFailureDiagnosis {
  conversationDiagnosis = computation.diagnosis;
  conversationDiagnosisBinding = {
    value: conversationDiagnosis,
    createdAt: Date.now(),
    selfCheckId: computation.selfCheckId,
    observationAvailability: captured ? "observed" : "unavailable",
    requestIdHmac: captured?.value.requestIdHmac ?? null,
    observationSequence: captured?.sequence ?? null,
  };
  send("desktop:conversationDiagnosis", conversationDiagnosis);
  writeAutomaticDiagnostic(
    captured ? "conversation.failure-observed" : "conversation.check-unobserved",
    lastIncidentSnapshot,
    captured ? String(captured.sequence) : computation.selfCheckId ?? "unobserved",
  );
  return conversationDiagnosis;
}

async function runConversationFailureCheck(): Promise<ConversationFailureDiagnosis> {
  const coordinator = ensureConversationFailureCoordinator();
  const startingGeneration = coordinator.generation();
  let captured = freshApiFailureObservation();
  let computation = await computeConversationFailureCheck(captured);
  const current = freshApiFailureObservation();
  const observationChanged = coordinator.generation() !== startingGeneration
    || Boolean(captured && !coordinator.isCurrent(captured))
    || Boolean(captured && !current);
  if (observationChanged) {
    if (!current) {
      throw new Error("自检期间已观察到成功对话，本次旧失败已失效；如再次失败请重新运行自检");
    }
    captured = current;
    computation = {
      ...computation,
      diagnosis: classifyConversationFailure(
        captured?.value ?? null,
        captured?.observedAt ?? null,
        computation.selfCheckId,
      ),
    };
  }
  return commitConversationFailureCheck(computation, captured);
}

function handleApiFailureObservation(observation: ApiFailureObservation): void {
  conversationFailureCoordinator?.observeFailure(observation, Date.now());
}

function handleApiSuccessObservation(): void {
  conversationFailureCoordinator?.observeSuccess();
  clearConversationDiagnosis();
}

function ensureConversationFailureCoordinator(): LatestFailureCoordinator<ApiFailureObservation, ConversationCheckComputation> {
  conversationFailureCoordinator ??= new LatestFailureCoordinator({
    diagnose: (ticket) => computeConversationFailureCheck(ticket),
    commit: (ticket, result) => {
      commitConversationFailureCheck(result, ticket);
    },
  });
  return conversationFailureCoordinator;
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
      collectWindowsPrerequisites: () => new EvidenceWindowsPrerequisites().inventory(setupTargetForSettings(settings).distro),
    }, (check, runId) => {
      send("desktop:selfCheckProgress", { runId, depth, check });
    });

    lastSelfCheck = artifacts.run;
    if (artifacts.preflight) {
      lastPreflight = artifacts.preflight;
      lastPreflightSelfCheckId = artifacts.run.id;
    }
    const selfCheckStartedAt = Date.parse(artifacts.run.startedAt);
    const selfCheckFinishedAt = Date.parse(artifacts.run.finishedAt);
    if (
      lastWindowsPrerequisiteInventory
      && Number.isFinite(selfCheckStartedAt)
      && Number.isFinite(selfCheckFinishedAt)
      && lastWindowsPrerequisiteObservedAt >= selfCheckStartedAt
      && lastWindowsPrerequisiteObservedAt <= selfCheckFinishedAt
    ) {
      lastWindowsPrerequisiteSelfCheckId = artifacts.run.id;
    }
    if (artifacts.runtime) {
      lastRuntimeSelfCheckEvidence = {
        selfCheckId: artifacts.run.id,
        status: { ...artifacts.runtime.status },
        networkMode: settings.networkMode,
      };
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
      writeAutomaticDiagnostic(
        "self-check.degraded",
        artifacts.incident,
      );
    }
    return artifacts.run;
  } catch (error) {
    writeAutomaticDiagnostic("self-check.execution-failed");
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
  assertManagedMutationsAllowed();
  actionRunning = true;
  activeAction = "environment-action";
  const settings = settingsStore.get();
  try {
    lastPreflightSelfCheckId = null;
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
    lastPreflightSelfCheckId = null;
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
    writeAutomaticDiagnostic("environment.action-failed");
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
  writeAutomaticDiagnostic("runtime.operation-warning");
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
  await verifyWindowsServiceAccess(result, settings, windowsTimeoutMs);
  setStatus(result.status);
  updateHealthRecoveryPolicy(result.action, result);
  observeOperationWarning(result.status);
  if (result.exitCode !== 0) {
    writeAutomaticDiagnostic(result.action === "update" ? "runtime.update-failed" : "runtime.action-failed");
  }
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
    const gatewayOrigin = observationGateway?.address()?.origin;
    try {
      target = normalizeCcSwitchUrl(value, gatewayOrigin ? {
        serviceOrigin: localServiceOrigin(),
        codexGatewayOrigin: gatewayOrigin,
      } : {});
    } catch {
      send("desktop:event", {
        type: "warning",
        message: "CC Switch 导入链接未通过安全校验，已阻止打开。请刷新 Sub2API 页面；若仍失败，请确认当前 Sub2API 版本受客户端支持。",
      } satisfies ManagerEvent);
      return;
    }
    void shell.openExternal(target).then(() => {
      send("desktop:event", {
        type: "progress",
        message: gatewayOrigin
          ? "Codex API 已通过本机诊断入口交给 CC Switch 导入"
          : "配置已交给 CC Switch 导入；当前未启用单次对话观察入口",
      } satisfies ManagerEvent);
    }).catch(() => {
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

async function restartObservationGateway(): Promise<void> {
  const epoch = observationGatewayEpoch + 1;
  observationGatewayEpoch = epoch;
  const previous = observationGateway;
  observationGateway = null;
  ensureConversationFailureCoordinator().observeSuccess();
  clearConversationDiagnosis();
  if (previous) await previous.stop().catch(() => undefined);
  const settings = settingsStore.get();
  if (SAFE_TEST_MODE || !settings.apiGatewayEnabled) return;
  const targetOrigin = new URL(settings.serviceUrl).origin;
  const gateway = new ApiObservationGateway({
    targetOrigin,
    hmacKey: randomBytes(32),
    listenPort: settings.apiGatewayPort,
    onFailure: (observation) => {
      if (epoch === observationGatewayEpoch) handleApiFailureObservation(observation);
    },
    onSuccess: () => {
      if (epoch === observationGatewayEpoch) handleApiSuccessObservation();
    },
  });
  try {
    const address = await gateway.start();
    observationGateway = gateway;
    send("desktop:event", { type: "progress", message: `对话观察入口已就绪：${address.origin}` } satisfies ManagerEvent);
  } catch (error) {
    await gateway.stop().catch(() => undefined);
    send("desktop:event", { type: "warning", message: `对话观察入口未启动：${error instanceof Error ? error.message : String(error)}` } satisfies ManagerEvent);
  }
}

async function reconcileManagedDockerProxy(settings: DesktopSettings): Promise<void> {
  if (settings.setupMode !== "managed-wsl" || settings.managedDistroClaimState !== "owned") return;
  assertManagedMutationsAllowed();
  if (!setupEnvironment) {
    const failure = resolveSetupFailure("setup-component-unavailable");
    await persistSetupDiagnostic("setup.runtime-error", failure);
    throw new Error(`${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`);
  }
  let result: SetupActionResultNative;
  try {
    result = await setupEnvironment.execute(
      "configure-docker-daemon-proxy",
      setupTargetForSettings(settings),
    );
  } catch (error) {
    const failure = setupFailureFromError(error);
    await persistSetupDiagnostic("setup.runtime-error", failure);
    throw new Error(`${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`);
  }
  if (result.accepted) return;
  const failure = resolveSetupFailure(result.failureCode || "docker-proxy-apply-failed");
  await persistSetupDiagnostic("setup.runtime-error", failure);
  throw new Error(`${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`);
}

async function runAction(action: ActionResult["action"]): Promise<ActionResult> {
  if (actionRunning) throw new Error("已有管理操作正在执行");
  const allowed = ["status", "startup", "ensure", "provision", "repair", "restart", "stop", "update", "logs"];
  if (!allowed.includes(action)) throw new Error("不支持的管理操作");
  if (SAFE_TEST_MODE && !["status", "logs"].includes(action)) {
    throw new Error("安全测试模式只允许运行状态检查和读取日志");
  }
  if (!["status", "logs"].includes(action)) assertManagedMutationsAllowed();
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
    if (action === "provision") await keepalive.start(settings.distro);
    if (settings.networkMode === "clash" && ["startup", "ensure", "provision", "repair", "restart", "update"].includes(action)) {
      await ensureClash(settings);
    }
    if (["startup", "ensure", "provision", "repair", "restart", "update"].includes(action)) {
      await reconcileManagedDockerProxy(settings);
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
    writeAutomaticDiagnostic(action === "update" ? "runtime.update-failed" : "runtime.action-failed");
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
  assertManagedMutationsAllowed();
  actionRunning = true;
  activeAction = "cleanup-backups";
  const settings = settingsStore.get();
  try {
    const result = await manager.cleanupBackups(settings, preview.ids, (event) => send("desktop:event", event));
    return await applyActionResult(result, settings, false, 4_000);
  } catch (error) {
    writeAutomaticDiagnostic("backup.cleanup-failed");
    throw error;
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

async function runRestoreBackup(id: string): Promise<ActionResult> {
  if (actionRunning) throw new Error("已有管理操作正在执行");
  if (SAFE_TEST_MODE) throw new Error("安全测试模式不允许恢复备份");
  assertManagedMutationsAllowed();
  actionRunning = true;
  activeAction = "restore";
  const settings = settingsStore.get();
  setStatus({
    ...currentStatus,
    phase: "updating",
    message: "正在校验并恢复所选备份",
  });
  try {
    send("desktop:event", { type: "progress", message: "正在校验备份完整性和可恢复性" } satisfies ManagerEvent);
    await manager.verifyBackup(settings, id);
    if (settings.networkMode === "clash") await ensureClash(settings);
    await reconcileManagedDockerProxy(settings);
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
    writeAutomaticDiagnostic("backup.restore-failed");
    throw error;
  } finally {
    actionRunning = false;
    activeAction = null;
  }
}

function setupTargetForSettings(settings: DesktopSettings): SetupJournalTarget {
  if (settings.setupMode === "existing-wsl") {
    const normalized = settings.distro.toLowerCase();
    if (normalized.includes("debian")) return { distro: "debian", networkMode: settings.networkMode };
  }
  return { distro: "ubuntu-24.04", networkMode: settings.networkMode };
}

async function collectSetupProjectInventory(): Promise<SetupProjectInventory> {
  const settings = settingsStore.get();
  let preflight: PreflightResult | null = null;
  try { preflight = await preflightService.run(settings); } catch { /* inventory remains unknown */ }
  const projectCheck = preflight?.checks.find((check) => check.id === "project");
  const projectState: SetupProjectInventory["projectState"] = projectCheck?.status === "ready"
    ? "managed"
    : projectCheck?.status === "warning" && /空|尚不存在|创建/i.test(projectCheck.detail)
      ? (settings.projectDir ? "empty" : "missing")
      : projectCheck?.status === "error" ? "foreign-nonempty" : "unknown";
  let runtime: ActionResult | null = null;
  try { runtime = await manager.run("status", settings); } catch { /* WSL may not exist yet */ }
  let accountReady = false;
  if (runtime?.status.serviceReady) {
    try {
      const account = await accountHealthService.collect(randomUUID());
      accountReady = account.activeAndSchedulable > 0;
      lastAccountHealth = account;
    } catch { accountReady = false; }
  }
  return {
    projectState,
    servicesReady: runtime?.status.serviceReady === true,
    accountReady,
  };
}

async function verifySetupServices(): Promise<SetupProjectInventory> {
  const value = await collectSetupProjectInventory();
  if (value.servicesReady) {
    send("desktop:event", { type: "progress", message: "Sub2API 健康接口已通过验证" } satisfies ManagerEvent);
  }
  return value;
}

async function provisionSetupSub2Api(): Promise<SetupActionResultNative> {
  assertManagedMutationsAllowed();
  const settings = settingsStore.get();
  await keepalive.start(settings.distro);
  await reconcileManagedDockerProxy(settings);
  const result = await manager.run("provision", settings, (event) => send("desktop:event", event), OFFICIAL_TEMPLATE_FALLBACK);
  setStatus(result.status);
  return {
    accepted: result.exitCode === 0 && result.status.serviceReady,
    ...(result.exitCode === 0 ? {} : { failureCode: "sub2api-provision-failed" }),
  };
}

function publishSetupProgress(journal: Readonly<SetupJournal>): void {
  nativeSetupJournal = journal as SetupJournal;
  setupJournal = rendererSetupJournal(nativeSetupJournal);
  if (!setupJournal) return;
  const currentStep = setupJournal.steps.find((item) => item.id === setupJournal?.currentStep) || setupJournal.steps[0];
  send("desktop:setupProgress", { journal: setupJournal, step: currentStep } satisfies SetupProgress);
  if (journal.state === "running") {
    setStatus({
      ...currentStatus,
      phase: "starting",
      setupPhase: journal.currentStep,
      setupMessage: SETUP_STEP_MESSAGES[journal.currentStep],
      message: SETUP_STEP_MESSAGES[journal.currentStep],
      updatedAt: new Date().toISOString(),
    });
  }
}

function clearSetupAccountMonitor(): void {
  if (!setupAccountTimer) return;
  clearInterval(setupAccountTimer);
  setupAccountTimer = null;
}

async function pollSetupAccount(): Promise<void> {
  if (
    setupAccountCheckRunning
    || actionRunning
    || quitCleanupStarted
    || nativeSetupJournal?.state !== "waiting-account"
    || !currentStatus.serviceReady
  ) return;
  setupAccountCheckRunning = true;
  try {
    const account = await accountHealthService.collect(randomUUID());
    lastAccountHealth = account;
    if (account.activeAndSchedulable > 0 && !actionRunning) await runSetupAssistant();
  } catch {
    // The user may still be signing in. Keep the service page open and retry later.
  } finally {
    setupAccountCheckRunning = false;
  }
}

function startSetupAccountMonitor(): void {
  clearSetupAccountMonitor();
  if (SAFE_TEST_MODE || nativeSetupJournal?.state !== "waiting-account") return;
  setupAccountTimer = setInterval(() => void pollSetupAccount(), 10_000);
  setupAccountTimer.unref();
}

async function loadSetupJournalState(
  target: SetupJournalTarget,
  inspectReadOnly: (target: SetupJournalTarget) => Promise<unknown>,
): Promise<SetupJournal | null> {
  if (!setupJournalStore) throw new Error("setup-component-unavailable");
  const recovery = await loadSetupJournalWithRecovery({
    store: setupJournalStore,
    target,
    inspectReadOnly,
  });
  nativeSetupJournal = recovery.journal;
  setupJournal = rendererSetupJournal(nativeSetupJournal);
  if (recovery.recovered) {
    lastSetupRecoveryInventorySucceeded = recovery.readOnlyInventorySucceeded;
    const persisted = await persistSetupDiagnostic(
      "setup.journal-corrupt",
      resolveSetupFailure("setup-journal-corrupt"),
    );
    send("desktop:event", {
      type: persisted ? "warning" : "error",
      message: persisted
        ? "检测到损坏的自动配置进度记录，已安全隔离并重新盘点环境。"
        : "检测到损坏的自动配置进度记录，已安全隔离，但维修包写入失败。",
    } satisfies ManagerEvent);
  }
  return nativeSetupJournal;
}

async function initializeSetupOrchestrator(): Promise<void> {
  setupJournalStore = new SetupJournalStore(path.join(settingsStore.dataDir, "setup"));
  setupOrchestrator = null;
  setupEnvironment = null;
  setupNetworkController = new SetupNetworkController();
  const resourceDirectory = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "resources");
  const windows = new EvidenceWindowsPrerequisites();
  try {
    const target = setupTargetForSettings(settingsStore.get());
    await loadSetupJournalState(target, (candidate) => windows.inventory(candidate.distro));
    const runtimeScript = await readManagedRuntimeScript(resourceDirectory);
    const wsl = new ManagedWslInstaller({
      runtimeScript,
      networkContextProvider: async (distro, request) => {
        const current = settingsStore.get();
        const configuration = {
          mode: current.networkMode,
          proxyPort: current.proxyPort,
          relayPort: current.relayPort,
        };
        if (request.reason === "direct-fallback") {
          await ensureClash(current);
          return setupNetworkController!.fallbackAfterDirectFailure(distro, configuration);
        }
        return setupNetworkController!.resolve(distro, configuration);
      },
    });
    const environment = new ManagedSetupEnvironment({
      windows,
      wsl,
      getManagedDistroClaim: () => {
        const current = settingsStore.get();
        return {
          state: current.managedDistroClaimState,
          installId: current.managedDistroInstallId,
          registrationId: current.managedDistroRegistrationId,
        };
      },
      beginManagedDistroClaim: async (): Promise<ManagedDistroClaim> => {
        const current = settingsStore.get();
        if (current.setupMode !== "managed-wsl" || current.distro !== "Ubuntu-24.04") {
          throw new Error("managed-distro-ownership-target-invalid");
        }
        if (current.managedDistroClaimState === "pending" && current.managedDistroInstallId) {
          return { state: "pending", installId: current.managedDistroInstallId, registrationId: "" };
        }
        if (current.managedDistroClaimState !== "unclaimed" || current.managedDistroInstallId || current.managedDistroRegistrationId) {
          throw new Error("managed-distro-ownership-state-invalid");
        }
        const installId = randomUUID();
        const next = {
          ...current,
          managedDistroClaimState: "pending" as const,
          managedDistroInstallId: installId,
          managedDistroRegistrationId: "",
        };
        if (current.setupComplete) await settingsStore.save(next);
        else await settingsStore.saveDraft(next);
        return { state: "pending", installId, registrationId: "" };
      },
      completeManagedDistroClaim: async (installId, registrationId) => {
        const current = settingsStore.get();
        if (current.managedDistroClaimState !== "pending" || current.managedDistroInstallId !== installId) {
          throw new Error("managed-distro-pending-claim-mismatch");
        }
        const next = {
          ...current,
          managedDistroClaimState: "owned" as const,
          managedDistroRegistrationId: registrationId,
        };
        if (current.setupComplete) await settingsStore.save(next);
        else await settingsStore.saveDraft(next);
      },
      clearManagedDistroClaim: async (installId) => {
        const current = settingsStore.get();
        if (current.managedDistroClaimState === "unclaimed" && !current.managedDistroInstallId) return;
        if (current.managedDistroClaimState !== "pending" || current.managedDistroInstallId !== installId) {
          throw new Error("managed-distro-pending-claim-mismatch");
        }
        const next = {
          ...current,
          managedDistroClaimState: "unclaimed" as const,
          managedDistroInstallId: "",
          managedDistroRegistrationId: "",
        };
        if (current.setupComplete) await settingsStore.save(next);
        else await settingsStore.saveDraft(next);
      },
      inspectProject: collectSetupProjectInventory,
      provisionSub2Api: provisionSetupSub2Api,
      verifyServices: verifySetupServices,
    });
    setupEnvironment = environment;
    setupOrchestrator = new SetupOrchestrator({
      journalStore: setupJournalStore,
      environment,
      onProgress: publishSetupProgress,
      shouldPause: () => setupCloseRequested,
      onNetworkModeChanged: async (mode) => {
        if (mode !== "clash") throw new Error("setup-network-mode-persist-failed");
        const current = settingsStore.get();
        if (current.networkMode === "clash") return;
        const next = { ...current, networkMode: "clash" as const };
        if (current.setupComplete) await settingsStore.save(next);
        else await settingsStore.saveDraft(next);
      },
    });
  } catch (error) {
    setupOrchestrator = null;
    setupEnvironment = null;
    const failure = setupFailureFromError(error);
    await persistSetupDiagnostic("setup.runtime-error", failure);
    send("desktop:event", {
      type: "warning",
      message: `${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`,
    } satisfies ManagerEvent);
  }
}

async function initializeBuildProvenance(): Promise<void> {
  const resourceDirectory = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "resources");
  verifiedBuildProvenance = await readBuildProvenance(path.join(resourceDirectory, "build-info.json"), {
    expectedVersion: app.getVersion(),
    packaged: app.isPackaged,
  });
  buildProvenance = {
    appVersion: verifiedBuildProvenance.appVersion,
    repository: verifiedBuildProvenance.repositoryUrl,
    sourceCommit: verifiedBuildProvenance.commit || "",
    releaseTag: verifiedBuildProvenance.tag || "",
    sourceUrl: verifiedBuildProvenance.sourceUrl || verifiedBuildProvenance.repositoryUrl,
    releaseUrl: verifiedBuildProvenance.releaseUrl || `${verifiedBuildProvenance.repositoryUrl}/releases`,
    channel: verifiedBuildProvenance.channel === "release" ? "prerelease" : "development",
    signed: false,
  };
}

async function runSetupAssistant(): Promise<SetupJournalV1> {
  const failureText = (failure: SetupFailurePresentation): string =>
    `${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`;
  if (!setupOrchestrator || !setupEnvironment || !setupNetworkController || !setupJournalStore) {
    const failure = resolveSetupFailure("setup-component-unavailable");
    await persistSetupDiagnostic("setup.runtime-error", failure);
    throw new Error(failureText(failure));
  }
  if (actionRunning) {
    const failure = resolveSetupFailure("setup-operation-busy");
    await persistSetupDiagnostic("setup.runtime-error", failure);
    throw new Error(failureText(failure));
  }
  if (SAFE_TEST_MODE) {
    const failure = resolveSetupFailure("setup-safe-mode-blocked");
    await persistSetupDiagnostic("setup.runtime-error", failure);
    throw new Error(failureText(failure));
  }
  try {
    assertManagedMutationsAllowed();
  } catch (error) {
    const failure = resolveSetupFailure("settings-generations-unavailable");
    await persistSetupDiagnostic("settings.startup-failed", failure);
    throw error;
  }
  actionRunning = true;
  activeAction = "setup";
  lastSetupDiagnosticFailure = null;
  try {
    let setupSettings = settingsStore.get();
    if (setupSettings.setupMode === "managed-wsl" && setupSettings.distro !== "Ubuntu-24.04") {
      setupSettings = await settingsStore.saveDraft({
        ...setupSettings,
        distro: "Ubuntu-24.04",
        managedDistroClaimState: "unclaimed",
        managedDistroInstallId: "",
        managedDistroRegistrationId: "",
      });
    }

    if (nativeSetupJournal?.target.networkMode === "clash" && setupSettings.networkMode === "direct") {
      setupSettings = await settingsStore.saveDraft({ ...setupSettings, networkMode: "clash" });
    } else if (!nativeSetupJournal && setupSettings.networkMode === "direct") {
      const selection = await setupNetworkController.selectInitialMode({
        mode: setupSettings.networkMode,
        proxyPort: setupSettings.proxyPort,
        relayPort: setupSettings.relayPort,
      });
      if (selection.automaticFallback) {
        setupSettings = await settingsStore.saveDraft({ ...setupSettings, networkMode: "clash" });
        send("desktop:event", {
          type: "warning",
          message: "直连官方服务不可用，已检测到本机 Clash，自动改用 Clash 完成首次配置。",
        } satisfies ManagerEvent);
      }
    }

    if (setupSettings.networkMode === "clash") {
      try {
        await ensureClash(setupSettings);
      } catch {
        const failure = resolveSetupFailure("network-proxy-port-unreachable");
        await persistSetupDiagnostic("setup.runtime-error", failure);
        throw new Error(failureText(failure));
      }
    }

    const target = setupTargetForSettings(setupSettings);
    send("desktop:event", { type: "progress", message: "正在自动配置 Windows、WSL、Docker 与 Sub2API" } satisfies ManagerEvent);
    let result: Awaited<ReturnType<SetupOrchestrator["run"]>>;
    try {
      result = await setupOrchestrator.run(target);
    } catch (error) {
      if (!(error instanceof SetupJournalCorruptError)) throw error;
      try {
        await loadSetupJournalState(target, (candidate) => setupEnvironment!.inspect(candidate));
      } catch (recoveryError) {
        await persistSetupDiagnostic("setup.journal-corrupt", setupFailureFromError(recoveryError));
        throw recoveryError;
      }
      result = await setupOrchestrator.run(target);
    }
    nativeSetupJournal = result.journal;
    if (result.journal.target.networkMode === "clash" && settingsStore.get().networkMode === "direct") {
      try {
        await settingsStore.saveDraft({ ...settingsStore.get(), networkMode: "clash" });
      } catch (error) {
        if (result.outcome !== "blocked") throw error;
      }
    }
    setupJournal = rendererSetupJournal(nativeSetupJournal);
    if (setupJournal) {
      const renderedJournal = setupJournal;
      send("desktop:setupProgress", { journal: renderedJournal, step: renderedJournal.steps.find((item) => item.id === renderedJournal.currentStep) || renderedJournal.steps[0] } satisfies SetupProgress);
    }
    if (result.outcome === "ready") {
      clearSetupAccountMonitor();
      const current = settingsStore.get();
      const completed = await settingsStore.save({ ...current, setupComplete: true, setupMode: "managed-wsl", distro: "Ubuntu-24.04" });
      publishSetupProgress(result.journal);
      currentStatus = { ...currentStatus, distro: completed.distro, setupPhase: "ready", setupMessage: "自动配置完成", message: "Sub2API 已就绪", phase: "starting", updatedAt: new Date().toISOString() };
      setStatus(currentStatus);
      await loadService(false).catch(() => undefined);
      setTimeout(() => void runAction("status").catch(() => undefined), 0);
    } else if (result.outcome === "waiting-reboot") {
      clearSetupAccountMonitor();
      setStatus({ ...currentStatus, phase: "degraded", setupPhase: "waiting-reboot", setupMessage: "请重启 Windows，客户端会自动继续", message: "等待 Windows 重启后继续", updatedAt: new Date().toISOString() });
    } else if (result.outcome === "waiting-account") {
      setStatus({ ...currentStatus, phase: "degraded", setupPhase: "waiting-account", setupMessage: "请在 Sub2API 网页添加可用账号", message: "等待添加账号", updatedAt: new Date().toISOString() });
      await loadService(true).catch((error) => {
        send("desktop:event", { type: "warning", message: `Sub2API 页面暂时未打开：${error instanceof Error ? error.message : String(error)}` } satisfies ManagerEvent);
      });
      startSetupAccountMonitor();
    } else if (result.outcome === "paused") {
      clearSetupAccountMonitor();
      setStatus({
        ...currentStatus,
        phase: "degraded",
        setupPhase: result.journal.currentStep,
        setupMessage: "当前配置步骤已安全保存，下次打开会继续",
        message: "自动配置进度已安全保存",
        updatedAt: new Date().toISOString(),
      });
    } else {
      clearSetupAccountMonitor();
      const failure = resolveSetupFailure(result.journal.lastFailure?.code, {
        retryable: result.journal.lastFailure?.retryable,
        requiresReboot: result.journal.rebootRequired,
      });
      const message = failureText(failure);
      setStatus({ ...currentStatus, phase: "error", setupPhase: result.journal.currentStep, setupMessage: message, message, updatedAt: new Date().toISOString() });
      await persistSetupDiagnostic("setup.blocked", failure);
    }
    return setupJournal!;
  } catch (error) {
    const failure = setupFailureFromError(error);
    const message = failureText(failure);
    setStatus({
      ...currentStatus,
      phase: "error",
      setupPhase: nativeSetupJournal?.currentStep || "inventory",
      setupMessage: message,
      message,
      updatedAt: new Date().toISOString(),
    });
    await persistSetupDiagnostic("setup.runtime-error", failure);
    throw new Error(message);
  } finally {
    actionRunning = false;
    activeAction = null;
    if (setupCloseRequested) {
      setupCloseRequested = false;
      setTimeout(() => app.quit(), 0);
    }
  }
}

function supportSetupSummary(): Record<string, unknown> {
  if (!nativeSetupJournal) return { schemaVersion: 1, state: "not-started", currentStep: null, completedSteps: [], failedStep: null, resumeCount: 0, interruptionReason: "none", blockerCode: null, lastTransitionAt: null };
  const state = nativeSetupJournal.state === "ready" ? "completed"
    : nativeSetupJournal.state === "blocked" ? "failed"
      : nativeSetupJournal.state === "waiting-account" || nativeSetupJournal.state === "waiting-reboot" ? "paused" : "running";
  return {
    schemaVersion: 1,
    state,
    currentStep: nativeSetupJournal.currentStep,
    completedSteps: nativeSetupJournal.steps.filter((step) => step.status === "succeeded").map((step) => step.id),
    failedStep: nativeSetupJournal.lastFailure?.step || null,
    resumeCount: nativeSetupJournal.steps.reduce((sum, step) => sum + Math.max(0, step.attempt - 1), 0),
    interruptionReason: nativeSetupJournal.state === "waiting-reboot" ? "windows-restart" : nativeSetupJournal.state === "waiting-account" ? "user" : "none",
    blockerCode: nativeSetupJournal.lastFailure?.code || null,
    lastTransitionAt: nativeSetupJournal.updatedAt,
  };
}

function supportBundleInput(
  triggerCode: DiagnosticTriggerCode,
  incidentOverride: IncidentSnapshotV2 | null = lastIncidentSnapshot,
): Record<string, unknown> {
  const now = Date.now();
  const trigger = diagnosticTrigger(triggerCode);
  const capturedConversationFailure = freshApiFailureObservation(now);
  const evidenceSelfCheckId = freshEvidenceSelfCheckId(now);
  const evidenceSelfCheck = evidenceSelfCheckId && lastSelfCheck?.id === evidenceSelfCheckId ? lastSelfCheck : null;
  const evidenceAccountHealth = evidenceSelfCheckId && lastAccountHealth?.selfCheckId === evidenceSelfCheckId
    ? lastAccountHealth
    : null;
  const evidenceIncident = triggerCode === "request-quality.threshold-breached"
    ? incidentOverride
    : evidenceSelfCheckId && incidentOverride?.selfCheckId === evidenceSelfCheckId
      ? incidentOverride
      : null;
  const reportConversationDiagnosis = selectDiagnosticConversationBinding(
    conversationDiagnosisBinding,
    triggerCode,
    {
      now,
      freshnessMs: API_OBSERVATION_FRESHNESS_MS,
      selfCheckId: evidenceSelfCheckId,
      requestIdHmac: capturedConversationFailure?.value.requestIdHmac ?? null,
      observationSequence: capturedConversationFailure?.sequence ?? null,
    },
  );
  const conversationTriggered = triggerCode === "conversation.failure-observed"
    || triggerCode === "conversation.check-unobserved";
  const setupTriggered = triggerCode === "setup.blocked"
    || triggerCode === "setup.journal-corrupt"
    || triggerCode === "setup.runtime-error"
    || triggerCode === "settings.startup-failed";
  const setupFailure = setupTriggered
    ? lastSetupDiagnosticFailure ?? (nativeSetupJournal?.lastFailure
      ? resolveSetupFailure(nativeSetupJournal.lastFailure.code, {
        retryable: nativeSetupJournal.lastFailure.retryable,
        requiresReboot: nativeSetupJournal.rebootRequired,
      })
      : null)
    : null;
  const selfCheckPreflight = evidenceSelfCheckId && lastPreflightSelfCheckId === evidenceSelfCheckId
    ? lastPreflight
    : null;
  const preflightReady = (id: string): boolean | null => {
    const check = selfCheckPreflight?.checks.find((item) => item.id === id);
    return check ? check.status === "ready" : null;
  };
  const selfCheckRuntime = evidenceSelfCheckId && lastRuntimeSelfCheckEvidence?.selfCheckId === evidenceSelfCheckId
    ? lastRuntimeSelfCheckEvidence
    : null;
  const setupRuntimeUpdatedAt = Date.parse(currentStatus.updatedAt);
  const setupRuntime = setupTriggered
    && Number.isFinite(setupRuntimeUpdatedAt)
    && now >= setupRuntimeUpdatedAt
    && now - setupRuntimeUpdatedAt <= API_OBSERVATION_FRESHNESS_MS
    ? { status: currentStatus, networkMode: settingsStore.get().networkMode }
    : null;
  const runtimeEvidence = selfCheckRuntime ?? setupRuntime;
  const selfCheckWindows = evidenceSelfCheckId && lastWindowsPrerequisiteSelfCheckId === evidenceSelfCheckId
    ? lastWindowsPrerequisiteInventory
    : null;
  const setupWindows = setupTriggered
    && lastWindowsPrerequisiteInventory
    && lastWindowsPrerequisiteObservedAt > 0
    && now >= lastWindowsPrerequisiteObservedAt
    && now - lastWindowsPrerequisiteObservedAt <= API_OBSERVATION_FRESHNESS_MS
    ? lastWindowsPrerequisiteInventory
    : null;
  const windowsEvidence = selfCheckWindows ?? setupWindows;
  const runtimeObservedAt = selfCheckRuntime
    ? evidenceSelfCheck?.finishedAt ?? selfCheckRuntime.status.updatedAt
    : setupRuntime
      ? setupRuntime.status.updatedAt
      : selfCheckPreflight
        ? evidenceSelfCheck?.finishedAt ?? null
        : selfCheckWindows || setupWindows
          ? new Date(lastWindowsPrerequisiteObservedAt).toISOString()
          : null;
  const capturedForReport = reportConversationDiagnosis?.observation?.availability === "observed"
    ? capturedConversationFailure
    : null;
  const useSelfCheckFault = triggerCode === "self-check.degraded"
    || triggerCode === "diagnostic.manual-export";
  const fault = reportConversationDiagnosis ? {
    faultLayer: reportConversationDiagnosis.faultLayer || reportConversationDiagnosis.primaryLayer,
    code: reportConversationDiagnosis.faultCode || reportConversationDiagnosis.code,
    confidence: reportConversationDiagnosis.confidence,
  } : useSelfCheckFault && evidenceSelfCheck?.primaryFault ? {
    faultLayer: evidenceSelfCheck.primaryFault.faultLayer,
    code: evidenceSelfCheck.primaryFault.code,
    confidence: evidenceSelfCheck.primaryFault.confidence,
  } : setupFailure ? {
    faultLayer: setupFailure.layer,
    code: setupFailure.code,
    confidence: "high",
  } : {
    faultLayer: trigger.layer,
    code: trigger.code,
    confidence: triggerCode === "diagnostic.manual-export" ? "none" : "medium",
  };
  const missingEvidence = [
    ...(!evidenceSelfCheck ? ["self-check.summary"] : []),
    ...(!runtimeEvidence ? ["runtime.status-snapshot"] : []),
    ...(evidenceSelfCheck && !selfCheckPreflight ? ["runtime.preflight-snapshot"] : []),
    ...(!evidenceAccountHealth ? ["account-pool.counts"] : []),
    ...(!evidenceIncident ? ["request-quality.metrics"] : []),
    ...(!windowsEvidence ? ["windows-prerequisites.inventory"] : []),
    ...(triggerCode === "setup.journal-corrupt" && lastSetupRecoveryInventorySucceeded === false
      ? ["setup-journal.recovery-inventory"]
      : []),
    ...(setupTriggered && !setupFailure ? ["setup.failure-code"] : []),
    ...(conversationTriggered && !capturedForReport ? ["conversation.observation", "conversation.http-status.not-captured"] : []),
    ...(verifiedBuildProvenance?.missingEvidence ?? ["build-info.unavailable"]),
  ];
  const policy = createRemediationPolicy();
  const classifiedActions = reportConversationDiagnosis?.remediationActionIds
    ?? setupFailure?.remediationActionIds
    ?? policy.actionsForFault(String(fault.code || ""));
  const repairActions = [...new Set([
    ...classifiedActions,
    "run-full-self-check",
    ...(fault.faultLayer === "wsl" || fault.faultLayer === "windows-wsl" ? ["repair-wsl"] : []),
    ...(fault.faultLayer === "docker" || fault.faultLayer === "docker-compose" || fault.faultLayer === "containers" ? ["restart-docker-engine"] : []),
    ...(fault.faultLayer === "service-http" || fault.faultLayer === "sub2api-service" ? ["restart-sub2api"] : []),
    ...(fault.faultLayer === "proxy-local" || fault.faultLayer === "proxy-egress" || fault.faultLayer === "proxy-network" ? ["retest-proxy"] : []),
    ...(fault.faultLayer === "auth-ops" || fault.faultLayer === "authentication" ? ["sign-in-admin"] : []),
    ...(fault.faultLayer === "account-pool" ? ["review-account-pool"] : []),
    ...(fault.faultLayer === "upstream" || fault.faultLayer === "upstream-provider" ? ["retry-upstream"] : []),
    "export-support-bundle",
  ])].filter((action): action is (typeof ALLOWED_REPAIR_ACTION_IDS)[number] => ALLOWED_REPAIR_ACTION_IDS.includes(action as (typeof ALLOWED_REPAIR_ACTION_IDS)[number]));
  return {
    generatedAt: new Date().toISOString(),
    triggerCode: trigger.code,
    triggerLayer: trigger.layer,
    incidentKind: reportConversationDiagnosis?.incidentKind || (setupFailure ? "setup-failure" : trigger.code),
    reasonCode: setupFailure?.code || trigger.code,
    fault,
    diagnosis: reportConversationDiagnosis,
    selfCheck: evidenceSelfCheck,
    setupJournal: supportSetupSummary(),
    runtime: {
      ...(runtimeEvidence?.status ?? {}),
      observedAt: runtimeObservedAt,
      windowsSupported: windowsEvidence?.windowsSupported ?? null,
      rebootRequired: windowsEvidence?.windowsRebootPending ?? null,
      firmwareVirtualizationEnabled: windowsEvidence?.firmwareVirtualizationEnabled ?? null,
      slatSupported: windowsEvidence?.slatSupported ?? null,
      hypervisorPresent: windowsEvidence?.hypervisorPresent ?? null,
      wslInstalled: windowsEvidence?.wslInstalled ?? null,
      wslRuntimeReady: windowsEvidence?.wslRuntimeReady ?? null,
      wslVersionSupported: windowsEvidence?.wslVersionSupported ?? null,
      wslVersion: windowsEvidence?.wslVersion ?? null,
      systemDriveFreeBytes: windowsEvidence?.systemDriveFreeBytes ?? null,
      userDataDriveFreeBytes: windowsEvidence?.userDataDriveFreeBytes ?? null,
      distroReady: preflightReady("wsl-runtime"),
      dockerCliReady: preflightReady("docker-cli"),
      composeReady: preflightReady("compose"),
      networkMode: runtimeEvidence?.networkMode ?? "unknown",
      clashPortReachable: runtimeEvidence?.networkMode === "clash" ? runtimeEvidence.status.relayReady : null,
      imageDigest: runtimeEvidence?.status.lockedDigest || null,
    },
    conversationFailure: capturedForReport ? {
      ...capturedForReport.value,
      observedAt: new Date(capturedForReport.observedAt).toISOString(),
      endpointClass: "responses",
    } : null,
    accountHealth: evidenceAccountHealth,
    incident: evidenceIncident,
    verifiedUpdateCandidate: verifiedRelease ? {
      tag: verifiedRelease.tag,
      commit: verifiedRelease.commit,
      dockerTag: verifiedRelease.dockerTag,
      indexDigest: verifiedRelease.indexDigest,
      platformDigest: verifiedRelease.platformDigest,
      configDigest: verifiedRelease.configDigest,
      ociVersion: verifiedRelease.ociVersion,
      ociRevision: verifiedRelease.ociRevision,
      ociSource: verifiedRelease.ociSource,
      installable: verifiedRelease.installable,
      blockingReasons: verifiedRelease.installable
        ? []
        : [classifyVerifiedUpdateBlockingReason(verifiedRelease.blockingReason) ?? "candidate.verification-failed"],
      checkedAt: verifiedReleaseCheckedAt > 0
        ? new Date(verifiedReleaseCheckedAt).toISOString()
        : null,
    } : null,
    missingEvidence,
    allowedRepairActions: repairActions,
  };
}

async function automaticDiagnosticPath(scope: DiagnosticReportScope): Promise<string> {
  const slot = automaticDiagnosticSlots.get(scope);
  const candidate = await slot?.task?.catch(() => slot.path) || slot?.path
    || (scope === "latest" ? lastAutomaticReport || await lastAutomaticReportTask?.catch(() => "") || "" : "");
  if (!candidate) return "";
  const stats = await fs.stat(candidate).catch(() => null);
  return stats?.isDirectory() ? candidate : "";
}

async function exportSupportBundle(scope: DiagnosticReportScope = "latest"): Promise<DiagnosticReportResult> {
  const automaticPath = await automaticDiagnosticPath(scope);
  if (!automaticPath && !lastSelfCheck && !actionRunning) {
    await runSelfCheck("full").catch(() => undefined);
  }
  const stagingRoot = await fs.mkdtemp(path.join(app.getPath("temp"), "sub2api-support-export-"));
  try {
    const source = automaticPath ? "automatic" : "current";
    const result = automaticPath
      ? await exportAutomaticDiagnosticBundleV4(
        automaticPath,
        path.join(settingsStore.dataDir, "diagnostics"),
        stagingRoot,
      )
      : await writeSupportBundle(stagingRoot, supportBundleInput(
        scope === "conversation" && conversationDiagnosis
          ? conversationDiagnosis.observation?.availability === "observed"
            ? "conversation.failure-observed"
            : "conversation.check-unobserved"
          : "diagnostic.manual-export",
      ), {
        appVersion: app.getVersion(),
        packaged: app.isPackaged,
        buildProvenance: verifiedBuildProvenance,
      });
    const archive = await createSupportArchive(result.directory, app.getPath("downloads"));
    shell.showItemInFolder(archive.path);
    return {
      path: archive.path,
      source,
      format: "support-bundle-v4",
      reportId: path.basename(result.directory),
      sha256: result.sha256["snapshot.json"],
      archiveSha256: archive.sha256,
      bytes: archive.bytes,
    };
  } finally {
    await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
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
  assertManagedMutationsAllowed();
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
  writeAutomaticDiagnostic("runtime.health-recovery-started");
  await startManagedRuntime().catch(() => undefined);
}

function requestSetupCloseAfterCurrentStep(): void {
  if (setupCloseRequested) return;
  setupCloseRequested = true;
  window?.show();
  send("desktop:event", {
    type: "warning",
    message: "正在安全完成当前自动配置步骤；进度保存后客户端会自动退出，下次打开会继续",
  } satisfies ManagerEvent);
}

async function createWindow(): Promise<void> {
  window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 800,
    minHeight: 600,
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
    writeAutomaticDiagnostic("desktop.webview-load-failed");
  });

  const devUrl = localDevUrl();
  if (devUrl) await window.loadURL(devUrl);
  else await window.loadFile(path.join(__dirname, "..", "dist-renderer", "index.html"));
  window.once("ready-to-show", () => window?.show());
  window.on("close", (event) => {
    if (!activeAction || ["status", "logs"].includes(activeAction) || quitCleanupStarted) return;
    event.preventDefault();
    if (activeAction === "setup") {
      requestSetupCloseAfterCurrentStep();
      return;
    }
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
    settingsIntegrityState: settingsStore.getIntegrityState(),
    distros: availableDistros,
    clientUpdateConfigured: false,
    clientUpdateSource: "none" as const,
    clientSelfUpdateEnabled: false as const,
    requestQuality: requestQualityState,
    preflight: lastPreflight,
    lastSelfCheck,
    accountHealth: lastAccountHealth,
    setupJournal: rendererSetupJournal(nativeSetupJournal),
    conversationDiagnosis,
    buildProvenance,
    };
  });
  ipcMain.handle("desktop:listDistros", (event) => {
    assertTrustedRenderer(event);
    return withAutomaticDiagnostic("environment.distro-list-failed", () => manager.listDistros());
  });
  ipcMain.handle("desktop:saveSettings", async (event, settings: DesktopSettings) => {
    assertTrustedRenderer(event);
    if (actionRunning) throw new Error("请等待当前管理操作完成后再保存设置");
    assertManagedMutationsAllowed();
    const wasFirstRun = settingsStore.isFirstRun();
    const previous = settingsStore.get();
    const sameManagedTarget = settings.setupMode === previous.setupMode && settings.distro === previous.distro;
    const validated = settingsStore.validate({
      ...settings,
      managedDistroClaimState: sameManagedTarget ? previous.managedDistroClaimState : "unclaimed",
      managedDistroInstallId: sameManagedTarget ? previous.managedDistroInstallId : "",
      managedDistroRegistrationId: sameManagedTarget ? previous.managedDistroRegistrationId : "",
    });
    if (wasFirstRun) {
      lastPreflightSelfCheckId = null;
      lastPreflight = await withAutomaticDiagnostic("environment.preflight-failed", () => preflightService.run(validated));
    }
    let saved = await withAutomaticDiagnostic(
      "settings.save-failed",
      () => wasFirstRun ? settingsStore.saveDraft(validated) : settingsStore.save(validated),
    );
    if (
      previous.networkMode !== saved.networkMode
      || previous.proxyPort !== saved.proxyPort
      || previous.relayPort !== saved.relayPort
    ) {
      await setupNetworkController?.stop().catch(() => undefined);
    }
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
    if (
      previous.serviceUrl !== saved.serviceUrl
      || previous.apiGatewayEnabled !== saved.apiGatewayEnabled
      || previous.apiGatewayPort !== saved.apiGatewayPort
    ) {
      await restartObservationGateway();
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
          writeAutomaticDiagnostic("settings.startup-failed");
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
    return withAutomaticDiagnostic("update.release-check-failed", () => refreshOfficialRelease(Boolean(force)));
  });
  ipcMain.handle("desktop:preflight", async (event, candidate?: DesktopSettings) => {
    assertTrustedRenderer(event);
    if (actionRunning) throw new Error("请等待当前管理操作完成后再检测环境");
    const checkedSettings = candidate ? settingsStore.validate(candidate) : settingsStore.get();
    lastPreflightSelfCheckId = null;
    lastPreflight = await withAutomaticDiagnostic("environment.preflight-failed", () => preflightService.run(checkedSettings));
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
  ipcMain.handle("desktop:setupStatus", async (event) => {
    assertTrustedRenderer(event);
    if (setupJournalStore && setupEnvironment) {
      try {
        await loadSetupJournalState(
          setupTargetForSettings(settingsStore.get()),
          (candidate) => setupEnvironment!.inspect(candidate),
        );
      } catch (error) {
        const failure = setupFailureFromError(error);
        await persistSetupDiagnostic(
          error instanceof SetupJournalCorruptError ? "setup.journal-corrupt" : "setup.runtime-error",
          failure,
        );
        throw new Error(`${failure.titleZh}：${failure.messageZh} ${failure.nextStepZh}`);
      }
    }
    return rendererSetupJournal(nativeSetupJournal);
  });
  ipcMain.handle("desktop:setupStart", (event) => {
    assertTrustedRenderer(event);
    return runSetupAssistant();
  });
  ipcMain.handle("desktop:setupResume", (event) => {
    assertTrustedRenderer(event);
    return runSetupAssistant();
  });
  ipcMain.handle("desktop:conversationCheck", (event) => {
    assertTrustedRenderer(event);
    return runConversationFailureCheck();
  });
  ipcMain.handle("desktop:listBackups", (event) => {
    assertTrustedRenderer(event);
    return withAutomaticDiagnostic("backup.list-failed", () => listBackups());
  });
  ipcMain.handle("desktop:previewBackupCleanup", (event) => {
    assertTrustedRenderer(event);
    return withAutomaticDiagnostic("backup.cleanup-preview-failed", () => previewBackupCleanup());
  });
  ipcMain.handle("desktop:cleanupBackups", (event) => {
    assertTrustedRenderer(event);
    return runCleanupBackups();
  });
  ipcMain.handle("desktop:restoreBackup", (event, id: string) => {
    assertTrustedRenderer(event);
    return runRestoreBackup(id);
  });
  ipcMain.handle("desktop:exportDiagnosticReport", async (event, scope: unknown = "latest") => {
    assertTrustedRenderer(event);
    if (scope !== "latest" && scope !== "conversation" && scope !== "setup" && scope !== "request-quality") {
      throw new Error("不支持的维修包范围");
    }
    return exportSupportBundle(scope);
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
  currentStatus = initialStatus(settingsStore.get().distro);
  manager = new WslManager(SAFE_TEST_MODE, async (managedSettings) => {
    if (managedSettings.networkMode === "direct") {
      await setupNetworkController?.stop().catch(() => undefined);
      return { mode: "direct" } as const;
    }
    if (!setupNetworkController) throw new Error("setup-network-controller-unavailable");
    return setupNetworkController.resolveDistroName(managedSettings.distro, {
      mode: managedSettings.networkMode,
      proxyPort: managedSettings.proxyPort,
      relayPort: managedSettings.relayPort,
    });
  });
  preflightService = new PreflightService(manager, SAFE_TEST_MODE);
  keepalive = new WslKeepalive({
    onUnexpectedExit: (_distro, detail) => scheduleAutomaticRecovery(detail),
  });
  officialReleaseService = new OfficialReleaseService({ fetchImpl: upstreamFetch });
  opsMetricsService = new OpsMetricsService({ fetchImpl: authenticatedServiceFetch });
  accountHealthService = new AccountHealthService({ collector: collectAccountHealthCounts });
  incidentGate = new IncidentGate();
  await initializeBuildProvenance();
  await initializeSetupOrchestrator();
  availableDistros = await manager.listDistros().catch(() => []);
  currentStatus = initialStatus(settingsStore.get().distro);
  if (settingsStore.isFirstRun()) {
    currentStatus.phase = "idle";
    currentStatus.message = availableDistros.length ? "请完成首次设置" : "未检测到 WSL 发行版";
  }
  registerIpc();
  await createWindow();
  await restartObservationGateway();

  const settings = settingsStore.get();
  if (settingsStore.getIntegrityState() === "generations-unavailable") {
    const failure = resolveSetupFailure("settings-generations-unavailable");
    lastSetupDiagnosticFailure = failure;
    writeAutomaticDiagnostic("settings.startup-failed", null, failure.code);
    return;
  }
  if (settingsStore.isFirstRun()) {
    const shouldResume = nativeSetupJournal && (
      nativeSetupJournal.state === "running"
      || nativeSetupJournal.state === "waiting-reboot"
      || nativeSetupJournal.state === "waiting-account"
      || (nativeSetupJournal.state === "blocked" && nativeSetupJournal.lastFailure?.retryable === true)
    );
    if (shouldResume && !SAFE_TEST_MODE) {
      void runSetupAssistant().catch(() => persistSetupDiagnostic("setup.runtime-error").then(() => undefined));
    }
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
  // Setup close is deferred until the current action, real-state observation,
  // and atomic journal transition have completed. Other mutations remain
  // non-interruptible until their own rollback or verification has finished.
  if (activeAction && !["status", "logs"].includes(activeAction) && !quitCleanupStarted) {
    event.preventDefault();
    if (activeAction === "setup") {
      requestSetupCloseAfterCurrentStep();
      return;
    }
    window?.show();
    return;
  }
  if (quitCleanupComplete || !keepalive) return;
  event.preventDefault();
  if (quitCleanupStarted) return;
  quitCleanupStarted = true;
  clearRecoveryTimer();
  clearHealthMonitor();
  clearSetupAccountMonitor();
  void Promise.all([
    keepalive.stop(),
    observationGateway?.stop().catch(() => undefined) ?? Promise.resolve(),
    setupNetworkController?.stop().catch(() => undefined) ?? Promise.resolve(),
  ]).finally(() => {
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
