import {
  Activity,
  ArchiveRestore,
  Check,
  CircleAlert,
  ClipboardList,
  Database,
  DatabaseBackup,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Gauge,
  Globe2,
  HardDrive,
  KeyRound,
  LoaderCircle,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  Settings,
  ShieldCheck,
  Square,
  Wrench,
  X,
  createIcons,
} from "lucide";
import type {
  BackupInfo,
  BackupCleanupPreview,
  AccountHealthSnapshot,
  BootstrapData,
  DiagnosticReportScope,
  DesktopSettings,
  EnvironmentInstallActionId,
  ManagerEvent,
  RequestQualityState,
  SelfCheckCheck,
  SelfCheckDepth,
  SelfCheckProgress,
  SelfCheckRun,
  SetupJournalV1,
  SetupProgress,
  ConversationFailureDiagnosis,
  VerifiedUpstreamRelease,
  PreflightResult,
  RuntimeStatus,
  WebSurfaceUiState,
} from "./types";
import { readSetupCompletionWithRetry } from "./setup-completion-refresh";
import "./styles.css";

const bridge = window.sub2apiDesktop;
let bootstrap: BootstrapData;
let settings: DesktopSettings;
let status: RuntimeStatus;
let serviceVisible = false;
let overlayVisible = false;
let activeTab: "status" | "selfcheck" | "logs" | "update" | "settings" = "status";
let busy = false;
let logs: string[] = [];
let progress: ManagerEvent[] = [];
let officialRelease: VerifiedUpstreamRelease | null = null;
let officialReleaseError = "";
let requestQuality: RequestQualityState;
let settingsDirty = false;
let preflightResult: PreflightResult | null = null;
let preflightBusy = false;
let preflightError = "";
let selfCheck: SelfCheckRun | null = null;
let selfCheckBusy = false;
let selfCheckLiveChecks: SelfCheckCheck[] = [];
let selfCheckRunId = "";
let accountHealth: AccountHealthSnapshot | null = null;
let backups: BackupInfo[] = [];
let backupsLoaded = false;
let backupsBusy = false;
let backupsError = "";
let cleanupPreview: BackupCleanupPreview | null = null;
let cleanupBusy = false;
let provisionCredentialPath = "";
let setupJournal: SetupJournalV1 | null = null;
let setupBusy = false;
let setupCompletionRefreshRunning = false;
let conversationDiagnosis: ConversationFailureDiagnosis | null = null;
let conversationBusy = false;
let webSurface: WebSurfaceUiState = {
  surface: "service-view",
  state: "idle",
  failureCode: null,
  recoveryAttempt: 0,
  canRecover: false,
  updatedAt: new Date(0).toISOString(),
};
let webSurfaceRecoveryBusy = false;

function applyBootstrapSnapshot(next: BootstrapData): void {
  bootstrap = next;
  settings = next.settings;
  status = next.status;
  requestQuality = next.requestQuality;
  preflightResult = next.preflight;
  selfCheck = next.lastSelfCheck;
  accountHealth = next.accountHealth;
  setupJournal = next.setupJournal;
  conversationDiagnosis = next.conversationDiagnosis;
  webSurface = next.webSurface;
  serviceVisible = next.serviceVisible && next.webSurface.state === "ready";
}

interface RecoveryIssue {
  message: string;
  reason: string;
}

let lastError: RecoveryIssue | null = null;

const app = document.querySelector<HTMLDivElement>("#app")!;

function icon(name: string, size = 17): string {
  return `<i data-lucide="${name}" width="${size}" height="${size}"></i>`;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function installIcons(): void {
  createIcons({
    icons: {
      Activity,
      ArchiveRestore,
      Check,
      CircleAlert,
      ClipboardList,
      Database,
      DatabaseBackup,
      Download,
      ExternalLink,
      FileText,
      FolderOpen,
      Gauge,
      Globe2,
      HardDrive,
      KeyRound,
      LoaderCircle,
      Play,
      RefreshCw,
      RotateCw,
      Server,
      Settings,
      ShieldCheck,
      Square,
      Wrench,
      X,
    },
  });
}

function statusTone(value: RuntimeStatus): "success" | "warning" | "error" | "working" | "idle" {
  if (["checking", "starting", "updating"].includes(value.phase)) return "working";
  if (value.phase === "ready") return "success";
  if (value.phase === "degraded") return "warning";
  if (value.phase === "error") return "error";
  return "idle";
}

function yesNo(value: boolean): { label: string; tone: string } {
  return value ? { label: "正常", tone: "ok" } : { label: "未就绪", tone: "bad" };
}

function compareVersions(leftValue: string, rightValue: string): number {
  const parse = (value: string) => {
    const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
    return match ? match.slice(1).map((part) => Number.parseInt(part, 10)) : null;
  };
  const left = parse(leftValue);
  const right = parse(rightValue);
  if (!left || !right) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] > right[index]) return 1;
    if (left[index] < right[index]) return -1;
  }
  return 0;
}

function officialUpdateAvailable(): boolean {
  const current = status.lockedVersion || status.imageVersion;
  return Boolean(
    officialRelease?.installable
    && current
    && status.updateConsistency !== "mismatch"
    && compareVersions(officialRelease.version, current) > 0,
  );
}

function normalizeServiceUrl(value: string): string {
  const trimmed = value.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname === "localhost" || parsed.hostname === "[::1]") parsed.hostname = "127.0.0.1";
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function recoveryReason(message: string): string {
  if (/WSL.*(未检测|发行版|找不到|不存在)|wsl\.exe/i.test(message)) return "WSL 尚未安装、发行版未初始化，或设置中的发行版名称不匹配。";
  if (/未安装 Docker/i.test(message)) return "所选 WSL 发行版中没有可用的 Docker 命令。";
  if (/Docker 未运行|无法免密启动 Docker/i.test(message)) return "Docker daemon 未运行，客户端也无法在后台免密启动它。";
  if (/Compose|项目.*(找不到|不存在)|找不到 Sub2API 项目/i.test(message)) return "项目目录、Compose 文件或服务名称与当前设置不一致。";
  if (/socat/i.test(message)) return "Clash 模式需要 WSL 中的 socat 与可用的用户级 systemd。";
  if (/Clash|代理.*(未运行|不匹配)|端口.*未监听/i.test(message)) return "Clash 未运行、Mixed 端口不一致，或容器仍保留旧代理配置。";
  if (/健康接口|Windows.*无法访问|本机 API 端口/i.test(message)) return "容器可能已启动，但 Windows 暂时无法访问设置中的本机服务地址。";
  if (/备份|恢复|回滚/i.test(message)) return "备份或恢复流程未完整结束，请先查看日志并保留现有文件。";
  return "环境检查或管理操作未完整结束，详细输出已保留在日志中。";
}

function rememberError(message: string): void {
  const normalized = message.trim() || "操作失败";
  lastError = { message: normalized, reason: recoveryReason(normalized) };
}

const environmentActionLabels: Record<EnvironmentInstallActionId, string> = {
  "auto-setup": "自动配置全部环境",
  "resume-setup": "继续自动配置",
  "install-wsl": "自动安装 WSL",
  "install-managed-distro": "自动安装托管发行版",
  "install-docker-engine": "自动安装 Docker Engine",
  "repair-docker": "自动修复 Docker",
  "open-wsl-install": "WSL 官方安装",
  "open-docker-engine-install": "Docker Engine 官方安装",
  "open-docker-compose-install": "Compose 官方安装",
  "open-docker-postinstall": "Docker 权限配置",
  "open-clash-install": "Clash Verge 官方发布页",
  "open-wsl-systemd-guide": "WSL systemd 配置",
  "install-apt-runtime-tools": "安装基础工具",
  "install-apt-clash-tools": "安装代理工具",
};

function canRunEnvironmentAction(actionId: EnvironmentInstallActionId): boolean {
  return !actionId.startsWith("install-apt-") || ["ubuntu", "debian"].includes(preflightResult?.distroId || "");
}

function renderEnvironmentActions(check: PreflightResult["checks"][number]): string {
  if (["ready", "skipped"].includes(check.status)) return "";
  const actions = (check.remediationActionIds ?? []).filter(canRunEnvironmentAction);
  if (!actions.length) return "";
  return `<div class="preflight-actions">${actions.map((actionId) => `
    <button class="text-action" type="button" data-environment-action="${actionId}">
      ${icon(actionId.startsWith("open-") ? "external-link" : "wrench", 13)}${escapeHtml(environmentActionLabels[actionId])}
    </button>
  `).join("")}</div>`;
}

function renderPreflightPanel(): string {
  const body = preflightBusy
    ? `<div class="preflight-empty is-loading">${icon("loader-circle")}正在检查 WSL、Docker 与项目环境</div>`
    : preflightError
      ? `<div class="preflight-empty error-text">${icon("circle-alert")}${escapeHtml(preflightError)}</div>`
      : preflightResult
        ? `<div class="preflight-list">${preflightResult.checks.map((check) => `
            <div class="preflight-item tone-${check.status}">
              <span class="preflight-icon">${check.status === "ready" ? icon("check", 15) : check.status === "error" ? icon("circle-alert", 15) : icon("activity", 15)}</span>
              <div><strong>${escapeHtml(check.label)}</strong><span>${escapeHtml(check.detail)}</span>${check.remedy ? `<small>${escapeHtml(check.remedy)}</small>` : ""}${renderEnvironmentActions(check)}</div>
              <em>${check.status === "ready" ? "就绪" : check.status === "warning" ? "需确认" : check.status === "error" ? "未就绪" : "已跳过"}</em>
            </div>
          `).join("")}</div>`
        : `<div class="preflight-empty">尚未检查本机环境</div>`;
  const summary = preflightResult
    ? preflightResult.ready ? "环境已就绪" : preflightResult.canProvision ? "可创建新的 Sub2API 部署" : "请先处理未就绪项目"
    : "只读检查，不会修改 WSL 或 Docker";
  return `
    <section class="preflight-panel" id="preflight-panel" aria-live="polite">
      <header><div><strong>运行环境</strong><span>${escapeHtml(summary)}</span></div><button class="button secondary small" id="preflight-refresh" type="button" ${preflightBusy ? "disabled" : ""}>${icon("refresh-cw")}重新检测</button></header>
      ${body}
    </section>
  `;
}

function renderRecoveryCard(): string {
  if (!lastError) return "";
  const recoverySnapshotPath = status.operationJournalSafetyBackupPath || status.operationJournalBackupPath;
  const safetyId = recoverySnapshotPath.split(/[\\/]/).pop() || "";
  const hasSafetySnapshot = /^\d{8}-\d{6}(?:-\d{1,10})?$/.test(safetyId);
  return `
    <section class="recovery-card" aria-live="assertive">
      <span class="recovery-icon">${icon("circle-alert", 18)}</span>
      <div class="recovery-copy"><strong>${escapeHtml(lastError.message)}</strong><span><b>原因：</b>${escapeHtml(lastError.reason)}</span></div>
      <div class="recovery-actions">
        <button class="button secondary small" type="button" data-recovery-action="report">${icon("clipboard-list")}导出报告</button>
        <button class="button secondary small" type="button" data-recovery-action="report-directory">${icon("hard-drive")}打开报告目录</button>
        <button class="button secondary small" type="button" data-recovery-action="recheck">${icon("refresh-cw")}重新只读检测</button>
        ${hasSafetySnapshot ? `<button class="button primary small" type="button" data-safety-backup-id="${escapeHtml(safetyId)}">${icon("archive-restore")}恢复安全快照</button>` : ""}
      </div>
    </section>
  `;
}

function webSurfaceNeedsRecovery(): boolean {
  return ["recovering", "blank", "failed"].includes(webSurface.state);
}

function renderWebSurfaceRecoveryCard(): string {
  if (!webSurfaceNeedsRecovery()) return "";
  const recovering = webSurface.state === "recovering" || webSurfaceRecoveryBusy;
  const title = recovering
    ? "正在安全恢复 Sub2API 页面"
    : webSurface.state === "blank"
      ? "Sub2API 网页没有显示内容"
      : "Sub2API 网页加载失败";
  const reason = recovering
    ? "客户端正在按安全顺序唤醒网页前端、刷新并重建显示区域，完成前请保持客户端打开。"
    : webSurface.state === "blank"
      ? "服务可能仍在正常运行，但网页前端没有成功渲染。可以先恢复页面，不需要重启运行环境。"
      : "网页显示区域未能完成加载。客户端壳仍可用于恢复、自检和导出维修证据。";
  const attempt = webSurface.recoveryAttempt > 0 ? ` 已执行 ${webSurface.recoveryAttempt} 次恢复尝试。` : "";
  const canRecover = webSurface.canRecover && !recovering;
  return `
    <section class="web-surface-recovery-card" aria-live="assertive" aria-atomic="true">
      <span class="web-surface-recovery-icon">${icon(recovering ? "loader-circle" : "circle-alert", 20)}</span>
      <div class="web-surface-recovery-copy">
        <strong>${escapeHtml(title)}</strong>
        <span>${escapeHtml(reason + attempt)}</span>
        <small>恢复只处理客户端网页显示并保留登录，不会改动数据库、账号、WSL、Docker 或容器。</small>
      </div>
      <div class="web-surface-recovery-actions">
        <button class="button primary small" type="button" data-web-surface-action="recover" ${canRecover ? "" : "disabled"}>${icon(recovering ? "loader-circle" : "refresh-cw")}一键恢复页面（保留登录）</button>
        <button class="button secondary small" type="button" data-web-surface-action="selfcheck">${icon("shield-check")}只读自检</button>
        <button class="button secondary small" type="button" data-web-surface-action="report">${icon("clipboard-list")}导出 AI 维修包</button>
        <button class="button secondary small" type="button" data-web-surface-action="directory">${icon("folder-open")}打开维修包目录</button>
      </div>
    </section>
  `;
}

function renderRequestQualityCard(): string {
  const score = requestQuality.healthScore === null ? "不可用" : `${requestQuality.healthScore.toFixed(0)}`;
  const sla = requestQuality.slaPercent === null ? "不可用" : `${requestQuality.slaPercent.toFixed(2)}%`;
  const tone = requestQuality.status === "degraded" ? "warning" : requestQuality.status === "unavailable" ? "idle" : "success";
  return `
    <section class="panel-section request-quality tone-${tone}">
      <div class="summary-icon">${icon(requestQuality.status === "degraded" ? "circle-alert" : "gauge", 20)}</div>
      <div><strong>请求质量：${escapeHtml(requestQuality.message)}</strong><span>5 分钟 · ${requestQuality.requestCount} 次请求 · 健康分 ${escapeHtml(score)} · SLA ${escapeHtml(sla)}</span></div>
      <button class="button secondary small" id="quality-recheck">${icon("refresh-cw")}只读检测</button>
    </section>
  `;
}

function renderConversationCard(): string {
  const layerLabels: Record<string, string> = {
    "windows-wsl": "Windows 或 WSL",
    "docker-compose": "Docker 或容器",
    "sub2api-service": "Sub2API 本机服务",
    authentication: "API 凭据或权限",
    "client-request": "Codex 请求配置",
    "account-pool": "Sub2API 账号池",
    "proxy-network": "代理或网络",
    "upstream-provider": "上游供应商",
    ambiguous: "证据不足",
  };
  const title = conversationDiagnosis
    ? `对话失败原因：${layerLabels[conversationDiagnosis.faultLayer || conversationDiagnosis.primaryLayer || ""] || "需要进一步检查"}`
    : "Codex 对话失败？";
  const detail = conversationDiagnosis?.summary
    || conversationDiagnosis?.noviceExplanation
    || "客户端不会发送付费模型请求；它会检查本机服务、账号池、代理和最近的上游聚合指标。";
  const code = conversationDiagnosis?.faultCode || conversationDiagnosis?.code;
  const nextStep = conversationDiagnosis?.nextStep;
  const gatewayState = settings.apiGatewayEnabled
    ? `Codex API 诊断入口：http://127.0.0.1:${settings.apiGatewayPort}`
    : "Codex API 诊断入口未启用";
  return `
    <section class="panel-section conversation-card ${conversationDiagnosis ? "tone-warning" : ""}">
      <div class="summary-icon">${icon(conversationBusy ? "loader-circle" : "shield-check", 20)}</div>
      <div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}${code ? ` · ${escapeHtml(code)} · 置信度 ${escapeHtml(conversationDiagnosis?.confidence)}` : ""}</span><small>${escapeHtml(nextStep || gatewayState)}</small></div>
      <div class="action-buttons">
        <button class="button primary small" id="conversation-check" ${conversationBusy ? "disabled" : ""}>${icon("activity")}对话失败自检</button>
        ${conversationDiagnosis ? `<button class="button secondary small" id="conversation-report">${icon("clipboard-list")}导出 AI 维修包</button>` : ""}
      </div>
    </section>
  `;
}

function renderCredentialNotice(): string {
  if (!provisionCredentialPath) return "";
  return `
    <section class="credential-notice">
      <span>${icon("key-round", 18)}</span>
      <div><strong>新部署已创建</strong><span>管理员凭据保存在 ${escapeHtml(settings.distro)} 的 <code>${escapeHtml(provisionCredentialPath)}</code>。客户端不会读取或显示密码。</span></div>
    </section>
  `;
}

function renderDistroOptions(): string {
  const values = bootstrap.distros.length ? bootstrap.distros : [settings.distro].filter(Boolean);
  if (!values.length) return `<option value="">未检测到 WSL 发行版</option>`;
  return values.map((distro) => `<option ${distro === settings.distro ? "selected" : ""}>${escapeHtml(distro)}</option>`).join("");
}

function renderFirstRun(): string {
  const stepGroups: Array<{ label: string; steps: Array<SetupJournalV1["currentStep"]> }> = [
    { label: "检查电脑", steps: ["inventory", "check-windows", "enable-wsl", "waiting-reboot", "update-wsl"] },
    { label: "准备 WSL", steps: ["install-managed-distro", "initialize-distro", "enable-systemd", "restart-distro"] },
    { label: "安装 Docker", steps: ["install-base-tools", "install-docker-engine", "configure-docker-user", "start-and-verify-docker"] },
    { label: "部署 Sub2API", steps: ["verify-network", "provision-sub2api", "verify-services"] },
    { label: "添加账号", steps: ["waiting-account"] },
    { label: "可以使用", steps: ["ready"] },
  ];
  const finished = new Set(setupJournal?.steps.filter((step) => ["succeeded", "skipped"].includes(step.status)).map((step) => step.id) ?? []);
  const current = setupJournal?.currentStep || "inventory";
  const currentRecord = setupJournal?.steps.find((step) => step.id === current);
  const currentIndex = stepGroups.findIndex((group) => group.steps.includes(current));
  const progressPercent = Math.max(4, Math.round((finished.size / 18) * 100));
  const stateMessage = !setupJournal
    ? "点击一次，客户端会自动准备所需环境"
    : setupJournal.status === "waiting-reboot"
      ? "Windows 需要重启；重启后打开客户端会从这里继续"
      : setupJournal.status === "waiting-user"
        ? "运行环境已完成，请在原 Sub2API 页面添加至少一个可用账号"
        : setupJournal.status === "failed"
          ? `配置停在“${currentRecord?.message || current}”，可以安全重试`
          : setupJournal.status === "succeeded" ? "全部配置完成" : `正在执行：${stepGroups[currentIndex]?.label || current}`;
  const actionLabel = setupJournal?.status === "waiting-user" ? "打开 Sub2API 添加账号" : setupJournal ? "继续自动配置" : "开始自动配置";
  return `
    <section class="first-run-form setup-assistant" id="setup-assistant">
      <div class="first-run-heading">
        <img src="./logo.svg" alt="Sub2API" />
        <div><h1>一键准备 Sub2API</h1><span>客户端自动配置，完成前可随时关闭并继续</span></div>
      </div>
      ${bootstrap.settingsIntegrityState === "backup-recovered"
        ? `<div class="inline-warning">主设置文件异常，客户端已从安全备份恢复，可以继续使用；建议稍后导出一次 AI 维修包。</div>`
        : bootstrap.settingsIntegrityState === "generations-unavailable"
          ? `<div class="inline-warning">主设置和安全备份都无法验证。客户端已锁定安装、接管和部署操作；请先运行只读检测并导出 AI 维修包。</div>`
          : ""}
      <div class="web-surface-recovery-host">${renderWebSurfaceRecoveryCard()}</div>
      <div class="recovery-host">${renderRecoveryCard()}</div>
      <div class="setup-progress-track" aria-label="配置进度"><span style="width:${progressPercent}%"></span></div>
      <div class="setup-state" aria-live="polite">
        <span class="summary-icon">${icon(setupBusy || setupJournal?.status === "running" ? "loader-circle" : setupJournal?.status === "failed" ? "circle-alert" : "wrench", 20)}</span>
        <div><strong>${escapeHtml(stateMessage)}</strong><span>${setupJournal?.status === "waiting-user" ? "检测到可调度账号后会自动完成。" : "进度会保存到本机，不会覆盖已有非空项目，也不会删除 Docker 数据。"}</span></div>
      </div>
      <div class="setup-steps">
        ${stepGroups.map((group, index) => {
          const done = group.steps.every((step) => finished.has(step));
          const active = index === currentIndex && !done;
          return `<div class="setup-step ${done ? "done" : active ? "active" : ""}"><span>${done ? icon("check", 15) : index + 1}</span><strong>${escapeHtml(group.label)}</strong></div>`;
        }).join("")}
      </div>
      <div class="first-run-actions">
        <button class="button primary" id="setup-start" type="button" ${bootstrap.settingsIntegrityState === "generations-unavailable" || setupBusy || setupJournal?.status === "running" || setupJournal?.status === "waiting-reboot" || setupJournal?.status === "succeeded" ? "disabled" : ""}>${icon(setupBusy || setupJournal?.status === "running" ? "loader-circle" : setupJournal ? "rotate-cw" : "download")}${escapeHtml(setupJournal?.status === "running" ? "正在自动配置" : actionLabel)}</button>
        <button class="button secondary" id="setup-diagnose" type="button" ${setupBusy ? "disabled" : ""}>${icon("shield-check")}只读检测</button>
      </div>
        <details class="setup-details"><summary>高级选项</summary><span>默认优先直连；直连失败且本机 Clash Mixed 端口可用时会自动安全切换。端口或 TLS 校验异常会保留进度并暂停。已有部署不会被自动接管。</span></details>
    </section>
  `;
}

function renderStartup(): string {
  const canProvision = !status.projectFound && ["idle", "error", "degraded"].includes(status.phase);
  return `
    <img class="startup-logo" src="./logo.svg" alt="Sub2API" />
    <h1 id="startup-title">${escapeHtml(status.message)}</h1>
    <div class="startup-progress" id="startup-progress">${renderProgress()}</div>
    <div class="web-surface-recovery-host">${renderWebSurfaceRecoveryCard()}</div>
    <div class="recovery-host">${renderRecoveryCard()}</div>
    <div class="credential-host">${renderCredentialNotice()}</div>
    <div class="startup-actions">
      ${canProvision ? `<button class="button primary" id="provision-button">${icon("download")}从官方模板创建部署</button>` : `<button class="button primary" id="start-button">${icon("play")}启动并检查</button>`}
      <button class="button secondary" id="startup-details">${icon("activity")}运行状态</button>
    </div>
  `;
}

function renderShell(): void {
  app.innerHTML = `
    <div class="desktop-shell">
      <header class="toolbar">
        <div class="brand">
          <img src="./logo.svg" alt="" />
          <div><strong>Sub2API</strong><span>Desktop</span></div>
        </div>
        <button class="status-button tone-${statusTone(status)}" id="status-button" title="打开运行状态" aria-label="打开运行状态">
          <span class="status-dot"></span>
          <span id="toolbar-status">${escapeHtml(status.message)}</span>
        </button>
        <div class="toolbar-spacer"></div>
        <span class="toolbar-meta" id="toolbar-country">${status.proxyCountry ? `出口 ${escapeHtml(status.proxyCountry)}` : ""}</span>
        <button class="icon-button" id="reload-button" title="刷新原网页" aria-label="刷新原网页">${icon("refresh-cw")}</button>
        <button class="icon-button" id="selfcheck-button" title="自检" aria-label="自检">${icon("shield-check")}</button>
        <button class="icon-button" id="control-button" title="运行状态" aria-label="运行状态">${icon("activity")}</button>
        <button class="icon-button" id="update-button" title="更新" aria-label="更新">${icon("download")}<span class="update-indicator hidden" id="update-indicator" aria-hidden="true"></span></button>
        <button class="icon-button" id="settings-button" title="设置" aria-label="设置">${icon("settings")}</button>
      </header>

      <main class="local-surface" id="local-surface">
        <section class="startup-view ${bootstrap.firstRun ? "first-run-mode" : ""}" id="startup-view">
          ${bootstrap.firstRun ? renderFirstRun() : renderStartup()}
        </section>

        <section class="control-view hidden" id="control-view">
          <header class="control-header">
            <div><h1>Sub2API 控制中心</h1><span>v${escapeHtml(bootstrap.appVersion)}</span></div>
            <button class="icon-button" id="close-overlay" title="返回原网页" aria-label="返回原网页">${icon("x")}</button>
          </header>
          <div class="control-layout">
            <nav class="control-tabs" aria-label="控制中心分类">
              <button data-tab="status" class="${activeTab === "status" ? "active" : ""}">${icon("activity")}运行状态</button>
              <button data-tab="selfcheck" class="${activeTab === "selfcheck" ? "active" : ""}">${icon("shield-check")}自检</button>
              <button data-tab="logs" class="${activeTab === "logs" ? "active" : ""}">${icon("file-text")}日志</button>
              <button data-tab="update" class="${activeTab === "update" ? "active" : ""}">${icon("download")}更新</button>
              <button data-tab="settings" class="${activeTab === "settings" ? "active" : ""}">${icon("settings")}设置</button>
            </nav>
            <div class="control-content" id="control-content">${renderActiveTab()}</div>
          </div>
        </section>
      </main>

      <div class="toast hidden" id="toast" role="status" aria-live="polite"></div>
      <dialog class="confirm-dialog" id="confirm-dialog" aria-labelledby="confirm-title" aria-describedby="confirm-body">
        <div class="dialog-title" id="confirm-title"></div>
        <p id="confirm-body"></p>
        <div class="dialog-actions">
          <button class="button secondary" id="confirm-cancel">取消</button>
          <button class="button danger" id="confirm-ok">确认</button>
        </div>
      </dialog>
    </div>
  `;
  bindShellEvents();
  installIcons();
  syncVisibility();
}

function renderProgress(): string {
  const items = progress.slice(-5);
  if (!items.length) {
    return `<div class="progress-line"><span class="pulse-dot"></span><span>等待运行状态</span></div>`;
  }
  return items.map((event) => `
    <div class="progress-line ${event.type}">
      ${event.type === "error" ? icon("circle-alert", 15) : event.type === "warning" ? icon("circle-alert", 15) : icon("loader-circle", 15)}
      <span>${escapeHtml(event.message)}</span>
    </div>
  `).join("");
}

function renderActiveTab(): string {
  if (activeTab === "status") return renderStatusPanel();
  if (activeTab === "selfcheck") return renderSelfCheckPanel();
  if (activeTab === "logs") return renderLogsPanel();
  if (activeTab === "update") return renderUpdatePanel();
  return renderSettingsPanel();
}

const selfCheckLabels: Record<string, string> = {
  "desktop-runtime": "桌面运行时",
  "wsl-runtime": "WSL2 与发行版",
  "wsl-tools": "WSL 基础工具",
  "docker-cli": "Docker CLI",
  "docker-daemon": "Docker daemon",
  "docker-compose": "Docker Compose",
  "compose-project": "Compose 项目",
  "postgres-container": "PostgreSQL 数据库",
  "redis-container": "Redis 缓存",
  "sub2api-container": "Sub2API 容器",
  "sub2api-health": "Sub2API 健康接口",
  "windows-service-port": "Windows 本机端口",
  "proxy-local": "本机代理链路",
  "proxy-egress": "外部网络出口",
  "ops-session": "管理登录与指标接口",
  "account-pool": "账号池",
  "upstream-quality": "上游请求质量",
  "github-release": "GitHub 官方版本",
  "docker-image": "官方镜像一致性",
  "update-lock": "当前镜像锁",
};

const faultLayerLabels: Record<string, string> = {
  desktop: "桌面客户端",
  wsl: "WSL",
  docker: "Docker",
  compose: "Compose 项目",
  containers: "容器",
  "service-http": "Sub2API 服务",
  "windows-network": "Windows 本机网络",
  "proxy-local": "本机代理",
  "proxy-egress": "代理出口",
  "auth-ops": "登录会话或管理接口",
  "account-pool": "账号池",
  upstream: "上游供应商",
  "update-integrity": "更新一致性",
};

function selfCheckStatusLabel(value: SelfCheckCheck["status"] | SelfCheckRun["status"]): string {
  const labels: Record<string, string> = {
    healthy: "全部正常",
    degraded: "需要关注",
    failed: "发现故障",
    unavailable: "部分证据不可用",
    cancelled: "已取消",
    pending: "等待检测",
    running: "检测中",
    pass: "正常",
    warning: "需关注",
    fail: "故障",
    skipped: "已跳过",
  };
  return labels[value] || value;
}

function selfCheckTone(value: SelfCheckCheck["status"] | SelfCheckRun["status"]): string {
  if (["healthy", "pass"].includes(value)) return "success";
  if (["degraded", "warning"].includes(value)) return "warning";
  if (["failed", "fail"].includes(value)) return "error";
  if (value === "running") return "working";
  return "idle";
}

function selfCheckSummary(check: SelfCheckCheck): string {
  if (check.code === "dependency-blocked") return "上游依赖未提供可用证据，已跳过此项";
  if (check.code === "run-cancelled") return "本次自检已取消";
  if (check.code === "probe-running") return "正在采集结构化证据";
  return check.summary;
}

function renderAccountHealth(): string {
  if (!accountHealth || accountHealth.selfCheckId !== selfCheck?.id) {
    return `<section class="selfcheck-evidence"><header><strong>账号池聚合</strong><span>本次自检未取得账号计数；不会读取账号名称、邮箱、密钥或代理详情</span></header></section>`;
  }
  const counts: Array<[string, number]> = [
    ["账号总数", accountHealth.total],
    ["可调度", accountHealth.activeAndSchedulable],
    ["状态错误", accountHealth.error],
    ["已过期", accountHealth.expired],
    ["速率限制", accountHealth.rateLimited],
    ["上游过载", accountHealth.overloaded],
    ["临时不可调度", accountHealth.tempUnschedulable],
    ["额度耗尽", accountHealth.quotaExhausted],
    ["并发已满", accountHealth.concurrencySaturated],
  ];
  return `
    <section class="selfcheck-evidence">
      <header><strong>账号池聚合</strong><span>仅显示计数，不包含任何账号明细或凭据</span></header>
      <div class="account-count-grid">${counts.map(([label, value]) => `<div><strong>${value}</strong><span>${escapeHtml(label)}</span></div>`).join("")}</div>
    </section>
  `;
}

function renderSelfCheckPanel(): string {
  const checks = selfCheckBusy ? selfCheckLiveChecks : selfCheck?.checks ?? [];
  const primary = selfCheck?.primaryFault;
  const primaryCheck = primary ? selfCheck?.checks.find((check) => check.id === primary.checkId) : null;
  const summary = selfCheckBusy
    ? "正在按依赖顺序检测"
    : selfCheck
      ? selfCheckStatusLabel(selfCheck.status)
      : "尚未运行自检";
  const tone = selfCheckBusy ? "working" : selfCheck ? selfCheckTone(selfCheck.status) : "idle";
  return `
    <section class="panel-section selfcheck-summary tone-${tone}">
      <div class="summary-icon">${icon(selfCheckBusy ? "loader-circle" : selfCheck?.status === "healthy" ? "shield-check" : "circle-alert", 20)}</div>
      <div><strong>${escapeHtml(summary)}</strong><span>${selfCheck ? `${selfCheck.depth === "full" ? "完整" : "快速"}自检 · ${selfCheck.durationMs} ms · ${escapeHtml(selfCheck.id)}` : "快速自检定位运行与账号问题；完整自检额外验证官方更新链路"}</span></div>
      <div class="action-buttons">
        <button class="button secondary small" id="selfcheck-quick" ${selfCheckBusy ? "disabled" : ""}>${icon("activity")}快速自检</button>
        <button class="button primary small" id="selfcheck-full" ${selfCheckBusy ? "disabled" : ""}>${icon("shield-check")}完整自检</button>
      </div>
    </section>
    ${primary && primaryCheck ? `
      <section class="root-cause tone-${selfCheckTone(primary.status)}">
        <span>${icon("circle-alert", 18)}</span>
        <div><strong>主要问题：${escapeHtml(faultLayerLabels[primary.faultLayer] || primary.faultLayer)}</strong><span>${escapeHtml(primaryCheck.summary)}</span><small>置信度 ${primary.confidence === "high" ? "高" : primary.confidence === "medium" ? "中" : "低"} · ${selfCheck?.recoveryPolicy === "report-only" ? "仅报告，不自动恢复运行环境" : selfCheck?.automaticRecoveryAllowed ? "只允许安全的本机恢复" : "需要手动处理"}</small></div>
      </section>
    ` : ""}
    <section class="selfcheck-list" aria-live="polite">
      ${checks.length ? checks.map((check) => `
        <div class="selfcheck-row tone-${selfCheckTone(check.status)}">
          <span class="selfcheck-row-icon">${icon(check.status === "running" ? "loader-circle" : check.status === "pass" ? "check" : check.status === "skipped" ? "square" : "circle-alert", 15)}</span>
          <div><strong>${escapeHtml(selfCheckLabels[check.id] || check.id)}</strong><span>${escapeHtml(selfCheckSummary(check))}</span></div>
          <em>${escapeHtml(selfCheckStatusLabel(check.status))}</em>
        </div>
      `).join("") : `<div class="selfcheck-empty">选择快速或完整自检</div>`}
    </section>
    ${renderAccountHealth()}
    ${renderConversationCard()}
    ${renderPreflightPanel()}
  `;
}

function renderStatusPanel(): string {
  const project = yesNo(status.projectFound);
  const docker = yesNo(status.dockerReady);
  const container = yesNo(status.containerRunning);
  const network = yesNo(status.relayReady);
  const outbound = yesNo(status.networkReachable);
  const service = yesNo(status.serviceReady);
  const healthOkay = ["healthy", "none"].includes(status.containerHealth);
  const postgresOkay = status.postgresRunning && status.postgresHealth !== "unhealthy";
  const redisOkay = status.redisRunning && status.redisHealth !== "unhealthy";
  const networkCells = settings.networkMode === "clash"
    ? `${statusCell("代理中转", status.gateway ? `${status.gateway}:${settings.relayPort}` : `端口 ${settings.relayPort}`, network.label, network.tone, "shield-check")}
       ${statusCell("代理出口", status.proxyCountry || "国家信息不可用", outbound.label, outbound.tone, "globe-2")}`
    : `${statusCell("网络配置", "直连（不使用 Clash 或 socat）", outbound.label, outbound.tone, "shield-check")}
       ${statusCell("出口地区", status.proxyCountry || "未检测", status.proxyCountry ? "已检测" : "可选", status.proxyCountry ? "ok" : "neutral", "globe-2")}`;
  return `
    <section class="panel-section status-summary tone-${statusTone(status)}">
      <div class="summary-icon">${statusTone(status) === "success" ? icon("check", 20) : icon("circle-alert", 20)}</div>
      <div><strong>${escapeHtml(status.message)}</strong><span>${escapeHtml(status.lockedReference || status.image || "镜像尚未锁定")}</span></div>
      <button class="button secondary small" data-action="status">${icon("refresh-cw")}重新检查</button>
    </section>
    <div class="web-surface-recovery-host">${renderWebSurfaceRecoveryCard()}</div>
    <div class="recovery-host">${renderRecoveryCard()}</div>
    ${renderConversationCard()}
    ${renderRequestQualityCard()}
    <div class="credential-host">${renderCredentialNotice()}</div>
    <section class="status-grid">
      ${statusCell("WSL 项目", settings.distro, project.label, project.tone, "server")}
      ${statusCell("Docker", settings.projectDir, docker.label, docker.tone, "server")}
      ${statusCell("Sub2API 容器", status.image || "sub2api", container.label, container.tone, "server")}
      ${statusCell("PostgreSQL", status.postgresHealth, postgresOkay ? "正常" : "异常", postgresOkay ? "ok" : "bad", "database")}
      ${statusCell("Redis", status.redisHealth, redisOkay ? "正常" : "异常", redisOkay ? "ok" : "bad", "database")}
      ${networkCells}
      ${statusCell("网页服务", settings.serviceUrl, service.label, service.tone, "gauge")}
      ${statusCell("Docker 健康", status.containerHealth, healthOkay ? "正常" : "异常", healthOkay ? "ok" : "warn", "activity")}
      ${statusCell("镜像一致性", status.lockedDigest || "尚未建立镜像锁", status.updateConsistency === "consistent" ? "已验证" : status.updateConsistency === "unlocked" ? "待下次更新锁定" : status.updateConsistency === "mismatch" ? "不一致" : "待检查", status.updateConsistency === "consistent" ? "ok" : status.updateConsistency === "mismatch" ? "bad" : "neutral", "shield-check")}
    </section>
    <section class="panel-section action-section">
      <div><strong>服务操作</strong><span>更新和修复均不会执行 docker compose down</span></div>
      <div class="action-buttons">
        <button class="button primary" data-action="ensure">${icon("play")}启动 / 恢复链路</button>
        <button class="button secondary" data-action="restart">${icon("rotate-cw")}重启应用</button>
        <button class="button secondary" data-action="repair">${icon("wrench")}修复健康检查</button>
        <button class="button secondary danger-text" data-action="stop">${icon("square")}停止应用</button>
      </div>
    </section>
  `;
}

function statusCell(title: string, detail: string, state: string, tone: string, iconName: string): string {
  return `
    <div class="status-cell">
      <span class="cell-icon">${icon(iconName)}</span>
      <div><strong>${escapeHtml(title)}</strong><span title="${escapeHtml(detail)}">${escapeHtml(detail)}</span></div>
      <em class="state-${tone}">${escapeHtml(state)}</em>
    </div>
  `;
}

function renderLogsPanel(): string {
  return `
    <section class="panel-section log-toolbar">
      <div><strong>Sub2API 最近日志</strong><span>敏感授权字段会在客户端中遮盖</span></div>
      <button class="button secondary small" data-action="logs">${icon("refresh-cw")}刷新日志</button>
    </section>
    <pre class="log-output">${logs.length ? escapeHtml(logs.join("\n")) : "尚未读取日志"}</pre>
  `;
}

function formatBackupDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "大小未记录";
  const units = ["B", "KB", "MB", "GB"];
  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${amount >= 10 || unit === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`;
}

function renderBackupsPanel(): string {
  const totalBytes = backups.reduce((sum, backup) => sum + backup.totalBytes, 0);
  const cleanupRecommended = backups.length > 5 || totalBytes > 5 * 1024 * 1024 * 1024;
  let content: string;
  if (backupsBusy && !backupsLoaded) {
    content = `<div class="backup-empty is-loading">${icon("loader-circle")}正在读取可恢复备份</div>`;
  } else if (backupsError) {
    content = `<div class="backup-empty error-text">${icon("circle-alert")}${escapeHtml(backupsError)}</div>`;
  } else if (!backups.length) {
    content = `<div class="backup-empty">暂无可恢复的更新备份</div>`;
  } else {
    content = `<div class="backup-list">${backups.map((backup) => `
      <div class="backup-row">
        <span class="backup-icon">${icon("hard-drive", 17)}</span>
        <div class="backup-copy"><strong>${escapeHtml(formatBackupDate(backup.createdAt))}</strong><span>${escapeHtml(backup.associatedDigest || backup.image || "镜像版本未记录")} · 实际占用 ${escapeHtml(formatBytes(backup.totalBytes))}</span><small title="${escapeHtml(backup.path)}">${backup.protected ? `受保护：${escapeHtml(backup.protectionReason)}` : "可在确认后清理"} · ${escapeHtml(backup.path)}</small></div>
        <button class="button secondary small" data-backup-id="${escapeHtml(backup.id)}" ${!backup.restorable || backupsBusy ? "disabled" : ""}>${icon("archive-restore")}恢复</button>
      </div>
    `).join("")}</div>`;
  }
  return `
    <section class="backup-section">
      <header><div><strong>更新备份</strong><span>${backups.length} 份 · 实际占用 ${escapeHtml(formatBytes(totalBytes))}；恢复会替换数据库与客户端托管配置</span></div><div class="action-buttons"><button class="button secondary small" id="backup-refresh" ${backupsBusy ? "disabled" : ""}>${icon("refresh-cw")}刷新</button>${cleanupRecommended ? `<button class="button secondary small" id="backup-cleanup-preview" ${backupsBusy || cleanupBusy ? "disabled" : ""}>${icon("hard-drive")}预览清理</button>` : ""}</div></header>
      ${cleanupPreview ? `<div class="update-status">清理预览：${cleanupPreview.removable.length} 份、${escapeHtml(formatBytes(cleanupPreview.removableBytes))} 可移除；${cleanupPreview.protectedCount} 份受保护</div>` : ""}
      ${content}
    </section>
  `;
}

function renderUpdatePanel(): string {
  const installed = status.lockedVersion || status.imageVersion || "未知";
  const latest = officialRelease?.version || "尚未检查";
  const officialState = officialReleaseError
    ? officialReleaseError
    : officialRelease && !officialRelease.installable
      ? `已阻止更新：${officialRelease.blockingReason}`
    : officialRelease && !status.imageVersion
      ? `官方最新版本 ${latest}，当前镜像版本尚未读取`
    : officialUpdateAvailable()
      ? `发现官方版本 ${latest}`
      : officialRelease ? "已是官方最新版本" : "检查官方发布源获取最新版本";
  return `
    <section class="update-band">
      <div class="band-icon">${icon("server", 20)}</div>
      <div><strong>Sub2API 服务</strong><span>当前 ${escapeHtml(installed)} · 官方 ${escapeHtml(latest)}</span></div>
      <button class="button secondary" id="official-update-check">${icon("refresh-cw")}检查</button>
      <button class="button primary" id="sub2api-update" ${!officialUpdateAvailable() || busy ? "disabled" : ""}>${icon("download")}一键安全更新</button>
    </section>
    <div class="update-status ${officialReleaseError ? "error-text" : ""}">${escapeHtml(officialState)}</div>
    <div class="update-details">
      <div>${icon("external-link")}上游：Wei-Shaw/sub2api 稳定发行版</div>
      <div>${icon("shield-check")}${officialRelease?.installable ? `index ${escapeHtml(officialRelease.indexDigest)} · commit ${escapeHtml(officialRelease.commit)}` : "仅在 GitHub、Docker tag、digest 与 revision 全部一致时允许更新"}</div>
    </div>
    ${progress.length ? `<div class="update-progress">${progress.slice(-4).map((event) => `<div class="${event.type}">${escapeHtml(event.message)}</div>`).join("")}</div>` : ""}
    ${renderBackupsPanel()}
    <section class="update-band client-band">
      <div class="band-icon neutral">${icon("download", 20)}</div>
      <div><strong>Sub2API Desktop</strong><span>当前版本 ${escapeHtml(bootstrap.appVersion)} · 非官方客户端</span></div>
    </section>
    <div class="client-update-result" id="client-update-result" aria-live="polite">
      <span class="client-update-message">桌面客户端自身自动更新本轮未启用；发布包保持可重复构建并附 SHA-256 清单。</span>
    </div>
  `;
}

function renderSettingsPanel(): string {
  return `
    <form class="settings-form" id="settings-form">
      <div class="field-grid">
        <label><span>WSL 发行版</span><select name="distro" id="distro-select">${renderDistroOptions()}</select></label>
        <label><span>WSL 项目目录</span><input name="projectDir" value="${escapeHtml(settings.projectDir)}" /></label>
        <label class="full"><span>Sub2API 页面地址</span><input name="serviceUrl" value="${escapeHtml(settings.serviceUrl)}" /></label>
        <input name="servicePort" type="hidden" value="${settings.servicePort}" />
        <label><span>Codex API 诊断端口</span><input name="apiGatewayPort" type="number" min="1" max="65535" value="${settings.apiGatewayPort}" /></label>
        <label><span>网络模式</span><select name="networkMode" id="network-mode"><option value="direct" ${settings.networkMode === "direct" ? "selected" : ""}>直连</option><option value="clash" ${settings.networkMode === "clash" ? "selected" : ""}>Clash 代理</option></select></label>
        <label class="proxy-field"><span>Clash Mixed 端口</span><input name="proxyPort" type="number" min="1" max="65535" value="${settings.proxyPort}" /></label>
        <label class="proxy-field"><span>WSL 中转端口</span><input name="relayPort" type="number" min="1" max="65535" value="${settings.relayPort}" /></label>
        <label class="full proxy-field"><span>Clash Verge 路径</span><input name="clashPath" value="${escapeHtml(settings.clashPath)}" /></label>
      </div>
      <div class="toggle-row">
        <label><input name="autoStart" type="checkbox" ${settings.autoStart ? "checked" : ""} /><span>启动客户端时自动恢复 Sub2API</span></label>
        <label class="proxy-field"><input name="autoLaunchClash" type="checkbox" ${settings.autoLaunchClash ? "checked" : ""} /><span>Clash 未运行时自动启动</span></label>
        <label><input name="autoCheckUpdates" type="checkbox" ${settings.autoCheckUpdates ? "checked" : ""} /><span>自动检查官方更新</span></label>
        <label><input name="aggregateRequestDiagnostics" type="checkbox" ${settings.aggregateRequestDiagnostics ? "checked" : ""} /><span>聚合请求质量诊断（仅元数据）</span></label>
        <label><input name="apiGatewayEnabled" type="checkbox" ${settings.apiGatewayEnabled ? "checked" : ""} /><span>Codex 对话失败诊断（仅本机元数据）</span></label>
      </div>
      <input name="updateManifestUrl" type="hidden" value="" />
      <div class="form-actions"><span class="settings-dirty-note hidden" aria-live="polite">有未保存的更改</span><button class="button primary" type="submit">${icon("check")}保存设置</button></div>
    </form>
  `;
}

function bindShellEvents(): void {
  document.querySelector("#status-button")?.addEventListener("click", () => void openOverlay("status"));
  document.querySelector("#control-button")?.addEventListener("click", () => void openOverlay("status"));
  document.querySelector("#selfcheck-button")?.addEventListener("click", () => void openOverlay("selfcheck"));
  document.querySelector("#update-button")?.addEventListener("click", () => void openOverlay("update"));
  document.querySelector("#settings-button")?.addEventListener("click", () => void openOverlay("settings"));
  document.querySelector("#reload-button")?.addEventListener("click", () => void reloadServiceUi());
  document.querySelector("#start-button")?.addEventListener("click", () => void actionWithConfirmation("ensure"));
  document.querySelector("#provision-button")?.addEventListener("click", () => void actionWithConfirmation("provision"));
  document.querySelector("#wsl-help")?.addEventListener("click", () => void bridge.openWslHelp());
  document.querySelector("#refresh-distros")?.addEventListener("click", () => void refreshFirstRunDistros());
  document.querySelector("#setup-start")?.addEventListener("click", () => void runSetupUi());
  document.querySelector("#setup-diagnose")?.addEventListener("click", () => void runSelfCheckUi("quick"));
  document.querySelector("#startup-details")?.addEventListener("click", () => void openOverlay("status"));
  document.querySelector("#close-overlay")?.addEventListener("click", () => void closeOverlay());
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((button) => {
    button.addEventListener("click", () => void switchTab(button.dataset.tab as typeof activeTab));
  });
  bindActiveTabEvents();
}

function bindActiveTabEvents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((button) => {
    button.addEventListener("click", () => void actionWithConfirmation(button.dataset.action!));
  });
  document.querySelector("#sub2api-update")?.addEventListener("click", () => void actionWithConfirmation("update"));
  document.querySelector("#official-update-check")?.addEventListener("click", () => void checkOfficialRelease(false));
  document.querySelector("#backup-refresh")?.addEventListener("click", () => void loadBackups(false));
  document.querySelector("#backup-cleanup-preview")?.addEventListener("click", () => void previewAndCleanupBackups());
  document.querySelector("#quality-recheck")?.addEventListener("click", () => void recheckRequestQuality());
  document.querySelector("#conversation-check")?.addEventListener("click", () => void runConversationCheckUi());
  document.querySelector("#conversation-report")?.addEventListener("click", () => void exportDiagnosticReport("conversation"));
  document.querySelector("#selfcheck-quick")?.addEventListener("click", () => void runSelfCheckUi("quick"));
  document.querySelector("#selfcheck-full")?.addEventListener("click", () => void runSelfCheckUi("full"));
  document.querySelectorAll<HTMLButtonElement>("[data-backup-id]").forEach((button) => {
    button.addEventListener("click", () => void restoreBackup(button.dataset.backupId || ""));
  });
  document.querySelector("#preflight-refresh")?.addEventListener("click", () => void runPreflight(false));
  bindEnvironmentActionEvents();
  bindRecoveryEvents();
  bindWebSurfaceRecoveryEvents();
  const settingsForm = document.querySelector<HTMLFormElement>("#settings-form");
  const firstRunForm = document.querySelector<HTMLFormElement>("#first-run-form");
  settingsForm?.addEventListener("submit", (event) => void saveSettings(event));
  firstRunForm?.addEventListener("submit", (event) => void saveSettings(event));
  settingsForm?.addEventListener("input", markSettingsDirty);
  settingsForm?.addEventListener("change", markSettingsDirty);
  document.querySelector<HTMLSelectElement>("#network-mode")?.addEventListener("change", syncNetworkFields);
  if (activeTab === "settings") void populateDistros();
  syncNetworkFields();
}

function bindWebSurfaceRecoveryEvents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-web-surface-action]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.webSurfaceAction === "recover") void recoverServicePageUi();
      else if (button.dataset.webSurfaceAction === "selfcheck") void recheckEvidence();
      else if (button.dataset.webSurfaceAction === "report") void exportDiagnosticReport("web-surface");
      else if (button.dataset.webSurfaceAction === "directory") void openDiagnosticDirectory();
    });
  });
}

function bindEnvironmentActionEvents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-environment-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const actionId = button.dataset.environmentAction as EnvironmentInstallActionId;
      if (actionId in environmentActionLabels) void runEnvironmentAction(actionId);
    });
  });
}

function markSettingsDirty(): void {
  settingsDirty = true;
  document.querySelector(".settings-dirty-note")?.classList.remove("hidden");
}

function bindRecoveryEvents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-recovery-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const action = button.dataset.recoveryAction;
      if (action === "report") void exportDiagnosticReport();
      if (action === "report-directory") void openDiagnosticDirectory();
      if (action === "recheck") void recheckEvidence();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-safety-backup-id]").forEach((button) => {
    button.addEventListener("click", () => void restoreBackup(button.dataset.safetyBackupId || ""));
  });
}

function syncNetworkFields(): void {
  const direct = document.querySelector<HTMLSelectElement>("#network-mode")?.value !== "clash";
  document.querySelectorAll<HTMLElement>(".proxy-field").forEach((element) => element.classList.toggle("hidden", direct));
}

async function refreshFirstRunDistros(): Promise<void> {
  if (busy) return;
  const select = document.querySelector<HTMLSelectElement>("#distro-select");
  const submit = document.querySelector<HTMLButtonElement>("#first-run-form button[type='submit']");
  busy = true;
  setButtonsDisabled(true);
  try {
    bootstrap.distros = await bridge.listDistros();
    if (bootstrap.distros.length) {
      const selected = bootstrap.distros.includes(settings.distro) ? settings.distro : bootstrap.distros[0];
      settings = { ...settings, distro: selected };
      if (select) {
        select.innerHTML = renderDistroOptions();
        select.disabled = false;
        select.value = selected;
      }
      document.querySelector("#wsl-help")?.remove();
      document.querySelector("#refresh-distros")?.remove();
      toast(`已检测到 WSL 发行版 ${selected}`, "success");
    } else {
      rememberError("仍未检测到 WSL 发行版");
      toast("仍未检测到 WSL 发行版", "error");
    }
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    busy = false;
    setButtonsDisabled(false);
    if (submit) submit.disabled = bootstrap.distros.length === 0;
  }
  void runPreflight(true);
}

function refreshPreflightPanel(): void {
  const panel = document.querySelector<HTMLElement>("#preflight-panel");
  if (!panel) return;
  panel.outerHTML = renderPreflightPanel();
  document.querySelector("#preflight-refresh")?.addEventListener("click", () => void runPreflight(false));
  bindEnvironmentActionEvents();
  installIcons();
}

async function runPreflight(background: boolean): Promise<void> {
  if (preflightBusy) return;
  preflightBusy = true;
  preflightError = "";
  refreshPreflightPanel();
  try {
    const form = document.querySelector<HTMLFormElement>("#first-run-form");
    preflightResult = await bridge.preflight(form ? settingsFromForm(form) : undefined);
    if (!background && preflightResult.ready) toast("运行环境已就绪", "success");
  } catch (error) {
    preflightError = errorMessage(error);
    rememberError(preflightError);
    if (!background) toast(preflightError, "error");
  } finally {
    preflightBusy = false;
    refreshPreflightPanel();
    refreshRecoveryHosts();
  }
}

async function runSelfCheckUi(depth: SelfCheckDepth): Promise<void> {
  if (busy || selfCheckBusy) return;
  busy = true;
  selfCheckBusy = true;
  selfCheckLiveChecks = [];
  selfCheckRunId = "";
  if (overlayVisible && activeTab === "selfcheck") renderOverlayContent();
  setButtonsDisabled(true);
  try {
    selfCheck = await bridge.runSelfCheck(depth);
    const latest = await bridge.bootstrap();
    status = latest.status;
    requestQuality = latest.requestQuality;
    preflightResult = latest.preflight;
    accountHealth = latest.accountHealth;
    if (selfCheck.status === "healthy") {
      lastError = null;
      toast("自检完成，未发现故障", "success");
    } else {
      const fault = selfCheck.primaryFault;
      const detail = fault
        ? selfCheck.checks.find((check) => check.id === fault.checkId)?.summary || fault.code
        : selfCheckStatusLabel(selfCheck.status);
      rememberError(detail);
      toast(`自检完成：${detail}`, selfCheck.status === "failed" ? "error" : undefined);
    }
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    busy = false;
    selfCheckBusy = false;
    setButtonsDisabled(false);
    updateUi();
  }
}

async function runSetupUi(): Promise<void> {
  if (setupBusy || busy) return;
  setupBusy = true;
  busy = true;
  renderShell();
  setButtonsDisabled(true);
  try {
    const resultJournal = setupJournal ? await bridge.resumeSetup() : await bridge.startSetup();
    setupJournal = resultJournal;
    const latest = await bridge.bootstrap();
    applyBootstrapSnapshot(latest);
    setupJournal ??= resultJournal;
    if (resultJournal.status === "succeeded") toast("环境与 Sub2API 已自动配置完成", "success");
    else if (resultJournal.status === "waiting-reboot") toast("请重启 Windows；再次打开客户端会自动继续");
    else if (resultJournal.status === "waiting-user") toast("Sub2API 已启动，请在原网页添加可用账号");
    else if (resultJournal.status === "failed") {
      const failure = resultJournal.lastFailure?.message || "自动配置暂停";
      rememberError(failure);
      toast(`自动配置暂停：${failure}`, "error");
    }
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    setupBusy = false;
    busy = false;
    setButtonsDisabled(false);
    renderShell();
  }
}

async function refreshBootstrapAfterSetupCompletion(): Promise<void> {
  if (setupCompletionRefreshRunning || !bootstrap.firstRun) return;
  setupCompletionRefreshRunning = true;
  try {
    const refreshed = await readSetupCompletionWithRetry({
      read: () => bridge.bootstrap(),
      isComplete: (next) => next.settings.setupComplete && !next.firstRun,
    });
    if (!refreshed.snapshot) return;
    applyBootstrapSnapshot(refreshed.snapshot);
    renderShell();
    if (refreshed.complete) toast("环境与 Sub2API 已自动配置完成", "success");
  } finally {
    setupCompletionRefreshRunning = false;
  }
}

async function runConversationCheckUi(): Promise<void> {
  if (conversationBusy || busy) return;
  conversationBusy = true;
  if (overlayVisible) renderOverlayContent();
  try {
    conversationDiagnosis = await bridge.runConversationCheck();
    const summary = conversationDiagnosis.summary || conversationDiagnosis.noviceExplanation || conversationDiagnosis.faultCode || "诊断完成";
    rememberError(summary);
    toast(summary, conversationDiagnosis.confidence === "high" ? "error" : undefined);
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    conversationBusy = false;
    updateUi();
  }
}

async function runEnvironmentAction(actionId: EnvironmentInstallActionId): Promise<void> {
  if (busy) return;
  const visibleWsl = actionId.startsWith("install-apt-");
  const body = visibleWsl
    ? "客户端将打开一个可见的 WSL 安装过程，只安装策略中固定的软件包。系统可能要求你在该窗口输入 sudo 密码；客户端不会读取、保存或记录密码。完成后会自动重新检测环境。"
    : "客户端只会打开策略中固定且经过校验的官方说明页面，不会自动下载或运行安装器。请按官方步骤完成后回到客户端重新检测。";
  if (!(await confirmAction(environmentActionLabels[actionId], body))) return;

  busy = true;
  setButtonsDisabled(true);
  try {
    const result = await bridge.runEnvironmentAction(actionId);
    if (result.preflight) preflightResult = result.preflight;
    const restartMessage = result.restart === "none"
      ? ""
      : result.restart === "windows-may-be-required"
        ? "；官方步骤可能要求重启 Windows"
        : "；完成官方步骤后可能需要重启所选 WSL 发行版";
    toast(`${result.message}${restartMessage}`, result.exitCode === 0 ? "success" : undefined);
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    busy = false;
    setButtonsDisabled(false);
    if (overlayVisible && activeTab === "selfcheck") renderOverlayContent();
    else refreshPreflightPanel();
    refreshRecoveryHosts();
  }
}

function renderOverlayContent(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === activeTab);
  });
  const content = document.querySelector<HTMLDivElement>("#control-content");
  if (content) content.innerHTML = renderActiveTab();
  bindActiveTabEvents();
  installIcons();
}

function updateUi(): void {
  const toolbar = document.querySelector("#toolbar-status");
  if (toolbar) toolbar.textContent = status.message;
  const statusButton = document.querySelector("#status-button");
  if (statusButton) statusButton.className = `status-button tone-${statusTone(status)}`;
  const country = document.querySelector("#toolbar-country");
  if (country) country.textContent = settings.networkMode === "direct" ? "网络 直连" : status.proxyCountry ? `出口 ${status.proxyCountry}` : "";
  const startupTitle = document.querySelector("#startup-title");
  if (startupTitle) startupTitle.textContent = status.message;
  const progressElement = document.querySelector("#startup-progress");
  if (progressElement) progressElement.innerHTML = renderProgress();
  if (overlayVisible && !(activeTab === "settings" && settingsDirty)) renderOverlayContent();
  refreshRecoveryHosts();
  document.querySelector("#update-indicator")?.classList.toggle("hidden", !officialUpdateAvailable());
  installIcons();
  syncVisibility();
  if (busy) setButtonsDisabled(true);
}

function refreshRecoveryHosts(): void {
  document.querySelectorAll<HTMLElement>(".recovery-host").forEach((host) => { host.innerHTML = renderRecoveryCard(); });
  document.querySelectorAll<HTMLElement>(".credential-host").forEach((host) => { host.innerHTML = renderCredentialNotice(); });
  document.querySelectorAll<HTMLElement>(".web-surface-recovery-host").forEach((host) => { host.innerHTML = renderWebSurfaceRecoveryCard(); });
  bindRecoveryEvents();
  bindWebSurfaceRecoveryEvents();
  installIcons();
}

function syncVisibility(): void {
  const showService = serviceVisible && !webSurfaceNeedsRecovery();
  document.querySelector("#startup-view")?.classList.toggle("hidden", overlayVisible || showService);
  document.querySelector("#control-view")?.classList.toggle("hidden", !overlayVisible);
}

async function openOverlay(tab: typeof activeTab): Promise<void> {
  if (overlayVisible) {
    await switchTab(tab);
    return;
  }
  activeTab = tab;
  settingsDirty = false;
  overlayVisible = true;
  await bridge.setOverlay(true);
  syncVisibility();
  renderOverlayContent();
  activateTab(tab);
}

async function closeOverlay(): Promise<void> {
  if (!(await canLeaveSettings())) return;
  settingsDirty = false;
  overlayVisible = false;
  await bridge.setOverlay(false);
  syncVisibility();
}

async function switchTab(tab: typeof activeTab): Promise<void> {
  if (tab === activeTab) return;
  if (!(await canLeaveSettings())) return;
  settingsDirty = false;
  activeTab = tab;
  renderOverlayContent();
  activateTab(tab);
}

async function canLeaveSettings(): Promise<boolean> {
  if (!(overlayVisible && activeTab === "settings" && settingsDirty)) return true;
  return confirmAction("放弃未保存的设置？", "当前修改尚未保存。确认后将恢复到上一次保存的设置。");
}

function activateTab(tab: typeof activeTab): void {
  if (tab === "update") {
    void checkOfficialRelease(true);
    void loadBackups(true);
    return;
  }
  if (tab === "selfcheck") {
    if (!selfCheck) void runSelfCheckUi("quick");
    else if (!preflightResult) void runPreflight(true);
  }
}

async function run(action: "status" | "ensure" | "provision" | "repair" | "restart" | "stop" | "update" | "logs", silentSuccess = false): Promise<void> {
  if (busy) return;
  let showProvisionNotice = false;
  let reloadBackups = false;
  busy = true;
  setButtonsDisabled(true);
  try {
    const result = await bridge.run(action);
    status = result.status;
    if (result.logs.length) logs = result.logs;
    if (result.exitCode === 0) {
      if (result.status.phase === "ready") lastError = null;
      if (action === "provision") {
        provisionCredentialPath = `${settings.projectDir.replace(/\/+$/, "")}/.env`;
        showProvisionNotice = true;
        bootstrap.firstRun = false;
        settings = { ...settings, setupComplete: true };
        renderShell();
      }
      if (action === "update") reloadBackups = true;
      if (!silentSuccess) toast(action === "logs" ? "日志已刷新" : action === "update" ? "更新检查完成" : "操作完成", "success");
    } else {
      const message = result.events.find((event) => event.type === "error")?.message || result.status.message || "操作失败";
      rememberError(message);
      toast(message, "error");
    }
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    busy = false;
    setButtonsDisabled(false);
    updateUi();
  }
  if (reloadBackups) void loadBackups(true);
  if (showProvisionNotice) {
    toast(`管理员凭据保存在 ${provisionCredentialPath}`, "success");
    await openOverlay("status");
  }
}

async function actionWithConfirmation(action: string): Promise<void> {
  if (action === "status" || action === "logs") {
    await run(action);
    return;
  }
  const copy: Record<string, [string, string]> = {
    ensure: ["启动 / 恢复 Sub2API 链路", "将检查 WSL、Docker、Clash 和代理中转；如果容器代理地址发生变化，可能重新创建 sub2api 应用容器。"],
    provision: ["从 Sub2API 官方模板创建部署", "非官方桌面客户端将下载并校验 Wei-Shaw/sub2api v0.1.162 标准模板，生成随机密钥，并使用内置验证过的固定 digest 创建新容器。已有目录或文件绝不会被覆盖。"],
    restart: ["重启 Sub2API", "应用容器会短暂中断，PostgreSQL、Redis 和 Docker 网络不会停止。"],
    repair: ["修复 Docker 健康检查", "客户端将创建独立 Compose override，并只重新创建 sub2api 应用容器。"],
    stop: ["停止 Sub2API", "应用容器将停止；数据库和 Redis 保持运行。"],
    update: ["一键安全更新 Sub2API", `将安装主进程已验证的 ${officialRelease?.dockerReference || "固定官方镜像"}。流程会复验 digest、检查磁盘、创建快照并只切换 sub2api；失败会恢复旧镜像锁，数据库迁移异常时保留显式安全快照。`],
  };
  const [title, body] = copy[action] || ["确认操作", "是否继续？"];
  if (await confirmAction(title, body)) await run(action as "ensure" | "provision" | "repair" | "restart" | "stop" | "update");
}

function confirmAction(title: string, body: string): Promise<boolean> {
  const dialog = document.querySelector<HTMLDialogElement>("#confirm-dialog")!;
  document.querySelector("#confirm-title")!.textContent = title;
  document.querySelector("#confirm-body")!.textContent = body;
  dialog.showModal();
  return new Promise((resolve) => {
    const cancel = document.querySelector<HTMLButtonElement>("#confirm-cancel")!;
    const okay = document.querySelector<HTMLButtonElement>("#confirm-ok")!;
    const finish = (value: boolean) => {
      dialog.close();
      cancel.onclick = null;
      okay.onclick = null;
      resolve(value);
    };
    cancel.onclick = () => finish(false);
    okay.onclick = () => finish(true);
    dialog.oncancel = () => finish(false);
  });
}

async function exportDiagnosticReport(scope: DiagnosticReportScope = "latest"): Promise<void> {
  if (busy) return;
  busy = true;
  setButtonsDisabled(true);
  try {
    const result = await bridge.exportDiagnosticReport(scope);
    const detail = result.source === "automatic" ? "错误发生时的 AI 维修包" : "当前状态的 AI 维修包";
    toast(`${detail}已打包为 ZIP，并已在资源管理器中选中：${result.path}`, "success");
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    busy = false;
    setButtonsDisabled(false);
    updateUi();
  }
}

async function openDiagnosticDirectory(): Promise<void> {
  try {
    await bridge.openDiagnosticDirectory();
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

async function recheckRequestQuality(): Promise<void> {
  try {
    requestQuality = await bridge.recheckRequestQuality();
    if (requestQuality.status === "degraded") rememberError(requestQuality.message);
    toast(requestQuality.message, requestQuality.status === "degraded" ? "error" : undefined);
  } catch (error) {
    toast(errorMessage(error), "error");
  }
  updateUi();
}

function markWebSurfaceFailure(failureCode: string): void {
  webSurface = {
    surface: "service-view",
    state: "failed",
    failureCode,
    recoveryAttempt: webSurface.recoveryAttempt,
    canRecover: true,
    updatedAt: new Date().toISOString(),
  };
  serviceVisible = false;
}

async function reloadServiceUi(): Promise<void> {
  try {
    await bridge.reloadService();
  } catch {
    markWebSurfaceFailure("desktop.webview-reload-failed");
    updateUi();
    toast("Sub2API 网页刷新失败，已保留本地恢复入口。", "error");
  }
}

async function recoverServicePageUi(): Promise<void> {
  if (webSurfaceRecoveryBusy || !webSurface.canRecover) return;
  webSurfaceRecoveryBusy = true;
  serviceVisible = false;
  webSurface = {
    ...webSurface,
    state: "recovering",
    canRecover: false,
    updatedAt: new Date().toISOString(),
  };
  updateUi();
  try {
    const result = await bridge.recoverServicePage();
    webSurface = result.state;
    if (result.recovered) {
      toast("Sub2API 页面已恢复，登录状态已保留。", "success");
    }
  } catch {
    markWebSurfaceFailure("desktop.webview-recovery-failed");
    toast("页面恢复没有完成，可以先运行只读自检并导出 AI 维修包。", "error");
  } finally {
    webSurfaceRecoveryBusy = false;
    updateUi();
  }
}

async function recheckEvidence(): Promise<void> {
  if (busy) return;
  if (!overlayVisible) await openOverlay("selfcheck");
  else await switchTab("selfcheck");
  await runSelfCheckUi("quick");
}

async function loadBackups(background: boolean): Promise<void> {
  if (backupsBusy) return;
  backupsBusy = true;
  backupsError = "";
  if (overlayVisible && activeTab === "update") renderOverlayContent();
  try {
    backups = await bridge.listBackups();
    backupsLoaded = true;
  } catch (error) {
    backupsError = errorMessage(error);
    rememberError(backupsError);
    if (!background) toast(backupsError, "error");
  } finally {
    backupsBusy = false;
    if (overlayVisible && activeTab === "update") renderOverlayContent();
    refreshRecoveryHosts();
  }
}

async function previewAndCleanupBackups(): Promise<void> {
  if (cleanupBusy || backupsBusy || busy) return;
  cleanupBusy = true;
  try {
    cleanupPreview = await bridge.previewBackupCleanup();
    if (!cleanupPreview.removable.length) {
      toast("没有可清理的非保护备份");
      return;
    }
    if (!(await confirmAction(
      "清理预览",
      `将移除 ${cleanupPreview.removable.length} 份非保护备份，释放约 ${formatBytes(cleanupPreview.removableBytes)}。最近 5 份、最后成功更新、活动 journal 和安全快照保持不变。确认执行？`,
    ))) return;
    const result = await bridge.cleanupBackups();
    status = result.status;
    if (result.exitCode !== 0) throw new Error(result.events.find((event) => event.type === "error")?.message || "备份清理失败");
    cleanupPreview = null;
    toast("非保护备份已清理", "success");
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    cleanupBusy = false;
    await loadBackups(true);
    updateUi();
  }
}

async function restoreBackup(id: string): Promise<void> {
  if (!id || busy) return;
  if (!backups.some((item) => item.id === id)) await loadBackups(false);
  const backup = backups.find((item) => item.id === id);
  if (!backup?.restorable) return;
  const label = formatBackupDate(backup.createdAt);
  if (!(await confirmAction("恢复更新备份", `将恢复 ${label} 的 PostgreSQL 数据、配置与镜像记录。服务会暂时中断。`))) return;
  if (!(await confirmAction("最后确认", "当前数据库内容将被所选备份替换，恢复期间请勿关闭客户端。确定继续？"))) return;

  busy = true;
  backupsBusy = true;
  setButtonsDisabled(true);
  try {
    const result = await bridge.restoreBackup(id);
    status = result.status;
    if (result.logs.length) logs = result.logs;
    if (result.exitCode === 0) {
      if (result.status.phase === "ready") lastError = null;
      toast(`备份 ${label} 已恢复`, "success");
    } else {
      const message = result.events.find((event) => event.type === "error")?.message || result.status.message || "备份恢复失败";
      rememberError(message);
      toast(message, "error");
    }
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
  } finally {
    backupsBusy = false;
    busy = false;
    setButtonsDisabled(false);
    updateUi();
  }
  void loadBackups(true);
}

async function populateDistros(): Promise<void> {
  const select = document.querySelector<HTMLSelectElement>("#distro-select");
  if (!select) return;
  try {
    const selected = select.value;
    const distros = await bridge.listDistros();
    bootstrap.distros = distros;
    if (settingsDirty) return;
    select.innerHTML = distros.map((distro) => `<option ${distro === selected || (!selected && distro === settings.distro) ? "selected" : ""}>${escapeHtml(distro)}</option>`).join("");
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

function settingsFromForm(form: HTMLFormElement): DesktopSettings {
  const data = new FormData(form);
  return {
    schemaVersion: 6,
    setupComplete: true,
    setupMode: settings.setupMode || "existing-wsl",
    managedDistroClaimState: settings.managedDistroClaimState,
    managedDistroInstallId: settings.managedDistroInstallId,
    managedDistroRegistrationId: settings.managedDistroRegistrationId,
    distro: String(data.get("distro") || settings.distro),
    projectDir: String(data.get("projectDir") || ""),
    serviceUrl: normalizeServiceUrl(String(data.get("serviceUrl") || "")),
    servicePort: Number(data.get("servicePort") || settings.servicePort || 8080),
    apiGatewayEnabled: data.get("apiGatewayEnabled") === "on",
    apiGatewayPort: Number(data.get("apiGatewayPort") || settings.apiGatewayPort || 18080),
    networkMode: String(data.get("networkMode") || "direct") as DesktopSettings["networkMode"],
    proxyPort: Number(data.get("proxyPort")),
    relayPort: Number(data.get("relayPort")),
    clashPath: String(data.get("clashPath") || ""),
    autoStart: data.get("autoStart") === "on",
    autoLaunchClash: data.get("autoLaunchClash") === "on",
    autoCheckUpdates: data.get("autoCheckUpdates") === "on",
    aggregateRequestDiagnostics: data.get("aggregateRequestDiagnostics") === "on",
    updateManifestUrl: "",
  };
}

async function saveSettings(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (busy) return;
  busy = true;
  setButtonsDisabled(true);
  const form = event.currentTarget as HTMLFormElement;
  const next = settingsFromForm(form);
  let saved = false;
  let startupCompleted = false;
  let shouldProvision = false;
  try {
    const result = await bridge.saveSettings(next);
    settings = result.settings;
    preflightResult = result.preflight;
    bootstrap.firstRun = !result.settings.setupComplete;
    settingsDirty = false;
    saved = true;
    startupCompleted = result.startup !== null;
    shouldProvision = bootstrap.firstRun && result.preflight?.canProvision === true;
    if (result.startup) {
      status = result.startup.status;
      if (result.startup.logs.length) logs = result.startup.logs;
    }
    if (result.startup && result.startup.exitCode !== 0) {
      const message = result.startup.events.find((item) => item.type === "error")?.message || result.startup.status.message;
      rememberError(message);
      renderShell();
      toast(message, "error");
    } else if (bootstrap.firstRun) {
      renderShell();
      toast(shouldProvision ? "环境已就绪，确认后将创建新的 Sub2API 部署" : "设置草稿已保存，请先处理未就绪的环境项目", shouldProvision ? "success" : undefined);
    } else {
      if (result.startup?.status.phase === "ready") lastError = null;
      renderShell();
      toast(result.startup ? "设置已保存，Sub2API 已安全恢复" : "设置已保存", "success");
    }
  } catch (error) {
    const message = errorMessage(error);
    rememberError(message);
    toast(message, "error");
    refreshRecoveryHosts();
  } finally {
    busy = false;
    setButtonsDisabled(false);
  }
  if (shouldProvision) await actionWithConfirmation("provision");
  else if (saved && !startupCompleted && !bootstrap.firstRun) await run("status", true);
}

async function checkOfficialRelease(background: boolean): Promise<void> {
  try {
    officialRelease = await bridge.checkOfficialRelease(!background);
    officialReleaseError = "";
    if (!background) {
      const currentVersion = status.lockedVersion || status.imageVersion;
      const message = !officialRelease.installable
        ? `更新已阻止：${officialRelease.blockingReason}`
        : !currentVersion
        ? `官方最新版本 ${officialRelease.version}，当前镜像版本尚未读取`
        : officialUpdateAvailable() ? `发现官方版本 ${officialRelease.version}` : "Sub2API 已是官方最新版本";
      toast(message, !officialRelease.installable ? "error" : officialUpdateAvailable() ? "success" : undefined);
    }
  } catch (error) {
    officialReleaseError = errorMessage(error);
    if (!background) toast(officialReleaseError, "error");
  }
  if (overlayVisible && activeTab === "update") renderOverlayContent();
  updateUi();
}

function setButtonsDisabled(disabled: boolean): void {
  document.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
    if (!button.closest("dialog")) button.disabled = disabled;
  });
}

function toast(message: string, tone?: "success" | "error"): void {
  const element = document.querySelector<HTMLDivElement>("#toast")!;
  element.className = `toast ${tone || ""}`;
  element.innerHTML = `${tone === "error" ? icon("circle-alert", 16) : tone === "success" ? icon("check", 16) : icon("activity", 16)}<span>${escapeHtml(message)}</span>`;
  installIcons();
  window.setTimeout(() => element.classList.add("hidden"), 4200);
}

function errorMessage(error: unknown): string {
  return String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+':\s*/, "");
}

async function init(): Promise<void> {
  applyBootstrapSnapshot(await bridge.bootstrap());
  if (status.phase === "error") rememberError(status.message);
  renderShell();
  bridge.onStatus((next) => {
    status = next;
    if (next.phase === "ready") lastError = null;
    updateUi();
  });
  bridge.onManagerEvent((event) => {
    progress.push(event);
    if (progress.length > 30) progress = progress.slice(-30);
    if (event.type === "error") {
      rememberError(event.message);
      toast(event.message, "error");
    }
    updateUi();
  });
  bridge.onViewState((visible) => {
    serviceVisible = visible && webSurface.state === "ready";
    syncVisibility();
  });
  bridge.onWebSurfaceState((next) => {
    webSurface = next;
    if (next.state !== "ready") serviceVisible = false;
    updateUi();
  });
  bridge.onRequestQuality((next) => {
    requestQuality = next;
    if (next.status === "degraded") rememberError(next.message);
    updateUi();
  });
  bridge.onSelfCheckProgress((next: SelfCheckProgress) => {
    if (selfCheckRunId !== next.runId) {
      selfCheckRunId = next.runId;
      selfCheckLiveChecks = [];
    }
    const index = selfCheckLiveChecks.findIndex((check) => check.id === next.check.id);
    if (index >= 0) selfCheckLiveChecks[index] = next.check;
    else selfCheckLiveChecks.push(next.check);
    if (overlayVisible && activeTab === "selfcheck") renderOverlayContent();
  });
  bridge.onSelfCheckResult((next) => {
    selfCheck = next;
    if (overlayVisible && activeTab === "selfcheck") renderOverlayContent();
  });
  bridge.onSetupProgress((next: SetupProgress) => {
    setupJournal = next.journal;
    if (bootstrap.firstRun) renderShell();
    if (next.journal.status === "succeeded") void refreshBootstrapAfterSetupCompletion();
  });
  bridge.onConversationDiagnosis((next) => {
    conversationDiagnosis = next;
    if (next) {
      const summary = next.summary || next.faultCode || "已定位对话失败原因";
      rememberError(summary);
    }
    updateUi();
  });
  app.dataset.sub2apiDesktopSurface = "ready";
  await bridge.rendererReady();
  if (settings.autoCheckUpdates && !bootstrap.firstRun) {
    void checkOfficialRelease(true);
  }
  window.setInterval(() => {
    if (!settings.autoCheckUpdates || bootstrap.firstRun) return;
    void checkOfficialRelease(true);
  }, 6 * 60 * 60_000);
}

void init().catch((error) => {
  app.dataset.sub2apiDesktopSurface = "fatal";
  app.innerHTML = `<div class="fatal-error">${icon("circle-alert", 22)}<strong>客户端启动失败</strong><span>${escapeHtml(errorMessage(error))}</span><div class="fatal-actions"><button type="button" data-fatal-action="reload">重新加载界面</button><button type="button" data-fatal-action="report">导出 AI 维修包</button><button type="button" data-fatal-action="directory">打开报告目录</button></div><small id="fatal-action-status" aria-live="polite"></small></div>`;
  installIcons();
  const status = document.querySelector<HTMLElement>("#fatal-action-status");
  document.querySelectorAll<HTMLButtonElement>("[data-fatal-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const action = button.dataset.fatalAction;
      if (action === "reload") {
        window.location.reload();
        return;
      }
      const operation = action === "report"
        ? bridge?.exportDiagnosticReport("web-surface")
        : bridge?.openDiagnosticDirectory();
      if (!operation) {
        if (status) status.textContent = "维修入口暂时不可用，请重新打开客户端。";
        return;
      }
      void operation.then(() => {
        if (status) status.textContent = action === "report" ? "维修包已导出。" : "已打开报告目录。";
      }).catch(() => {
        if (status) status.textContent = "操作未完成，可以再次尝试。";
      });
    });
  });
  if (bridge && typeof bridge.rendererReady === "function") {
    void bridge.rendererReady("fatal").catch(() => undefined);
  }
});
