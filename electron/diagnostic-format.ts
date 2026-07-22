import os from "node:os";
import type {
  ActionResult,
  DesktopSettings,
  ManagerEvent,
  PreflightResult,
  RuntimeStatus,
  VerifiedUpstreamRelease,
} from "./types.js";
import type {
  ErrorDistributionCategory,
  IncidentBreach,
  IncidentSnapshotV2,
  OpsEvidenceIssueKind,
  OpsEvidenceSource,
} from "./ops-metrics-service.js";
import type { AccountHealthSnapshotV1 } from "./account-health-service.js";
import type { BuildProvenance, ConversationFailureDiagnosis, SetupJournalV1 } from "./types.js";

export type { IncidentSnapshotV2 } from "./ops-metrics-service.js";

export interface DiagnosticSnapshot {
  reason: string;
  appVersion: string;
  settings: DesktopSettings;
  status: RuntimeStatus;
  preflight: PreflightResult | null;
  events: ManagerEvent[];
  lastAction: ActionResult | null;
  activeAction: string | null;
  compatibility: Record<string, unknown> | null;
  incident?: IncidentSnapshotV2 | null;
  accountHealth?: AccountHealthSnapshotV1 | null;
  selfCheck?: unknown;
  verifiedRelease?: VerifiedUpstreamRelease | null;
  setupJournal?: SetupJournalV1 | null;
  conversationDiagnosis?: ConversationFailureDiagnosis | null;
  buildProvenance?: BuildProvenance;
  apiObservation?: unknown;
}

const INCIDENT_BREACHES = new Set<IncidentBreach>([
  "health_score",
  "sla",
  "ttft_p99",
  "request_error_rate",
  "upstream_error_rate",
]);
const EVIDENCE_SOURCES = new Set<OpsEvidenceSource>([
  "overview",
  "metric_thresholds",
  "error_distribution",
  "latency_histogram",
]);
const EVIDENCE_ISSUE_KINDS = new Set<OpsEvidenceIssueKind>([
  "timeout",
  "network_error",
  "http_status",
  "redirected",
  "cross_origin",
  "invalid_content_type",
  "response_too_large",
  "malformed_json",
  "invalid_shape",
]);
const DISTRIBUTION_CATEGORIES = new Set<ErrorDistributionCategory>([
  "upstream",
  "client",
  "system",
  "other",
]);

function escapedPattern(value: string): RegExp | null {
  if (!value) return null;
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
}

export function redactDiagnosticText(value: string): string {
  let result = value
    .replace(/-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g, "[REDACTED PRIVATE KEY]")
    .replace(/((?:Authorization|Proxy-Authorization|Cookie|Set-Cookie|X-Api-Key)\s*:\s*)[^\r\n"']+/gi, "$1[REDACTED]")
    .replace(/(Authorization:\s*Bearer\s+)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^@\s/?#]+@/gi, "$1[REDACTED]@")
    .replace(/([?&](?:code|token|access_token|refresh_token|api_key|key|client_secret|password)=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/\b(?:sk|ac)_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED JWT]")
    .replace(/((?:PASSWORD|PASSWD|SECRET|TOKEN|API[-_]?KEY|ENCRYPTION_KEY)\s*[=:]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/((?:--?)(?:password|passwd|pwd|secret|token|api[-_]?key|client[-_]?secret)(?:\s*=\s*|\s+))[^\s"']+/gi, "$1[REDACTED]")
    .replace(/(\\"[^"\\]*(?:password|passwd|pwd|secret|token|api[-_]?key|authorization|cookie)[^"\\]*\\"\s*:\s*\\")[^"\\]*(\\")/gi, "$1[REDACTED]$2")
    .replace(/("[^"]*(?:password|passwd|pwd|secret|token|api[-_]?key|authorization|cookie)[^"]*"\s*:\s*")[^"]*(")/gi, "$1[REDACTED]$2")
    .replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\r\n"']+(?=[\\/]|$)/gi, "%USERPROFILE%")
    .replace(/\/mnt\/[a-z]\/Users\/[^/\r\n"']+(?=\/|$)/gi, "/mnt/c/Users/[REDACTED]")
    .replace(/\/home\/[^/\s"']+(?=\/|\b)/gi, "~")
    .replace(/```/g, "'''");
  const userProfile = process.env.USERPROFILE || "";
  const profilePattern = escapedPattern(userProfile);
  if (profilePattern) result = result.replace(profilePattern, "%USERPROFILE%");
  const username = os.userInfo().username;
  if (username) {
    result = result.replace(new RegExp(`/home/${username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=/|\\b)`, "gi"), "~");
  }
  return result;
}

function jsonBlock(value: unknown): string {
  return `\`\`\`json\n${redactDiagnosticText(JSON.stringify(value, null, 2))}\n\`\`\``;
}

function safeNumber(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum
    ? value
    : null;
}

function safeCount(value: unknown): number {
  const parsed = safeNumber(value);
  return parsed !== null && Number.isSafeInteger(parsed) ? parsed : 0;
}

function strictCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function safeSelfCheckId(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
    ? value
    : null;
}

function safeIsoTimestamp(value: unknown): string | null {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value))
    ? value
    : null;
}

function safeEnum(value: unknown, allowed: ReadonlySet<string>): string | null {
  return typeof value === "string" && allowed.has(value) ? value : null;
}

function safeStructuredText(value: unknown, maximum: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/[\0\r\n\t]/g, " ").replace(/\s+/g, " ").trim();
  return normalized && normalized.length <= maximum ? normalized : null;
}

const SELF_CHECK_CAPABILITIES = new Set([
  "desktop-runtime", "windows-service-port", "wsl-distribution", "wsl-command", "docker-cli",
  "docker-daemon", "docker-compose", "compose-project", "postgres-container", "redis-container",
  "sub2api-container", "sub2api-health", "ops-session", "ops-api", "account-pool", "clash-port",
  "proxy-relay", "proxy-egress", "upstream-quality", "github-release", "docker-image", "update-lock",
]);
const SELF_CHECK_LAYERS = new Set([
  "desktop", "windows-network", "wsl", "docker", "compose", "containers", "service-http", "auth-ops",
  "account-pool", "proxy-local", "proxy-egress", "upstream", "update-integrity",
]);
const SELF_CHECK_STATUSES = new Set(["pending", "running", "pass", "warning", "fail", "unavailable", "skipped"]);
const SELF_CHECK_RECOVERY = new Set(["none", "safe-local-recovery", "report-only", "manual-recovery"]);

function sanitizeSelfCheckCheck(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const id = typeof source.id === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(source.id) ? source.id : null;
  const capability = safeEnum(source.capability, SELF_CHECK_CAPABILITIES);
  const faultLayer = safeEnum(source.faultLayer, SELF_CHECK_LAYERS);
  const status = safeEnum(source.status, SELF_CHECK_STATUSES);
  const code = typeof source.code === "string" && /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(source.code)
    && source.code.length <= 96 ? source.code : null;
  const summary = safeStructuredText(source.summary, 400);
  const probeSource = safeStructuredText(source.source, 80);
  const depth = safeEnum(source.depth, new Set(["quick", "full"]));
  const recoveryPolicy = safeEnum(source.recoveryPolicy, SELF_CHECK_RECOVERY);
  if (!id || !capability || !faultLayer || !status || !code || !summary || !probeSource || !depth || !recoveryPolicy) {
    return null;
  }
  const dependsOn = Array.isArray(source.dependsOn)
    ? source.dependsOn.slice(0, 24).filter((item): item is string => typeof item === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(item))
    : [];
  return {
    id,
    capability,
    faultLayer,
    status,
    code,
    summary,
    source: probeSource,
    depth,
    dependsOn,
    blocksDependents: source.blocksDependents === true,
    recoveryPolicy,
    startedAt: safeIsoTimestamp(source.startedAt),
    finishedAt: safeIsoTimestamp(source.finishedAt),
    durationMs: strictCount(source.durationMs),
  };
}

function sanitizeSelfCheck(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const selfCheckId = safeSelfCheckId(source.id) ?? safeSelfCheckId(source.selfCheckId);
  if (!selfCheckId) return null;
  const startedAt = safeIsoTimestamp(source.startedAt);
  const finishedAt = safeIsoTimestamp(source.finishedAt) ?? safeIsoTimestamp(source.completedAt);
  const durationMs = strictCount(source.durationMs);
  const depth = safeEnum(source.depth, new Set(["quick", "full"]));
  const status = safeEnum(source.status, new Set(["healthy", "degraded", "failed", "unavailable", "cancelled"]));
  const confidence = safeEnum(source.confidence, new Set(["none", "low", "medium", "high"]));
  const recoveryPolicy = safeEnum(source.recoveryPolicy, SELF_CHECK_RECOVERY);
  const primaryFaultLayer = source.primaryFaultLayer === null ? null : safeEnum(source.primaryFaultLayer, SELF_CHECK_LAYERS);
  const checks = Array.isArray(source.checks)
    ? source.checks.slice(0, 32).map(sanitizeSelfCheckCheck).filter((check): check is Record<string, unknown> => Boolean(check))
    : [];
  let primaryFault: Record<string, unknown> | null = null;
  if (source.primaryFault && typeof source.primaryFault === "object" && !Array.isArray(source.primaryFault)) {
    const raw = source.primaryFault as Record<string, unknown>;
    const checkId = typeof raw.checkId === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(raw.checkId) ? raw.checkId : null;
    const capability = safeEnum(raw.capability, SELF_CHECK_CAPABILITIES);
    const faultLayer = safeEnum(raw.faultLayer, SELF_CHECK_LAYERS);
    const faultStatus = safeEnum(raw.status, new Set(["warning", "fail", "unavailable"]));
    const code = typeof raw.code === "string" && /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(raw.code) ? raw.code : null;
    const faultConfidence = safeEnum(raw.confidence, new Set(["low", "medium", "high"]));
    if (checkId && capability && faultLayer && faultStatus && code && faultConfidence) {
      primaryFault = { checkId, capability, faultLayer, status: faultStatus, code, confidence: faultConfidence };
    }
  }
  return {
    ...(source.schemaVersion === 1 ? { schemaVersion: 1 } : {}),
    selfCheckId,
    ...(startedAt ? { startedAt } : {}),
    ...(finishedAt ? { finishedAt } : {}),
    ...(durationMs === null ? {} : { durationMs }),
    ...(depth ? { depth } : {}),
    ...(status ? { status } : {}),
    ...(confidence ? { confidence } : {}),
    ...(recoveryPolicy ? { recoveryPolicy } : {}),
    automaticRecoveryAllowed: source.automaticRecoveryAllowed === true,
    primaryFaultLayer,
    primaryFault,
    checks,
  };
}

function sanitizeAccountHealth(value: AccountHealthSnapshotV1 | null | undefined): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  const fields = [
    "total",
    "active",
    "activeAndSchedulable",
    "error",
    "expired",
    "rateLimited",
    "overloaded",
    "tempUnschedulable",
    "quotaExhausted",
    "concurrencySaturated",
  ] as const;
  const counts = Object.fromEntries(fields.map((field) => [field, strictCount(value[field])])) as Record<
    (typeof fields)[number],
    number | null
  >;
  if (Object.values(counts).some((count) => count === null)) return null;
  if (
    fields.some((field) => field !== "total" && (counts[field] as number) > (counts.total as number))
    || (counts.activeAndSchedulable as number) > (counts.active as number)
  ) {
    return null;
  }
  const observedAt = safeIsoTimestamp(value.observedAt);
  const selfCheckId = safeSelfCheckId(value.selfCheckId);
  if (!observedAt || !selfCheckId) return null;
  return {
    schemaVersion: 1,
    privacyLevel: "counts-only",
    selfCheckId,
    observedAt,
    ...counts,
  };
}

type EvidenceBinding = "absent" | "matched" | "stale-or-unbound";

function evidenceBinding(hasEvidence: boolean, selfCheckId: string | null, evidenceId: unknown): EvidenceBinding {
  if (!hasEvidence) return "absent";
  const checkedEvidenceId = safeSelfCheckId(evidenceId);
  return selfCheckId && checkedEvidenceId === selfCheckId ? "matched" : "stale-or-unbound";
}

function fixedValues<T extends string>(value: unknown, allowed: ReadonlySet<T>): T[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 16)
    .filter((item): item is T => typeof item === "string" && allowed.has(item as T));
}

function sanitizeIncident(incident: IncidentSnapshotV2 | null | undefined): Record<string, unknown> | null {
  if (!incident || typeof incident !== "object") return null;
  const histogram = incident.histogram && typeof incident.histogram === "object"
    ? {
        totalRequests: safeCount(incident.histogram.totalRequests),
        bucketCounts: Array.isArray(incident.histogram.bucketCounts)
          ? incident.histogram.bucketCounts.slice(0, 128).map(safeCount)
          : [],
      }
    : undefined;
  const errorDistribution = Array.isArray(incident.errorDistribution)
    ? incident.errorDistribution
        .slice(0, 4)
        .filter((item) => item && DISTRIBUTION_CATEGORIES.has(item.category))
        .map((item) => ({ category: item.category, count: safeCount(item.count) }))
    : undefined;
  const statusCodeDistribution = Array.isArray(incident.statusCodeDistribution)
    ? incident.statusCodeDistribution
        .slice(0, 128)
        .filter((item) => item && Number.isInteger(item.statusCode) && item.statusCode >= 100 && item.statusCode <= 599)
        .map((item) => ({ statusCode: item.statusCode, count: safeCount(item.count) }))
    : undefined;
  const collectionIssues = Array.isArray(incident.collectionIssues)
    ? incident.collectionIssues
        .slice(0, 4)
        .filter((item) =>
          item &&
          EVIDENCE_SOURCES.has(item.source) &&
          EVIDENCE_ISSUE_KINDS.has(item.kind),
        )
        .map((item) => {
          const httpStatus = safeNumber(item.httpStatus, 100, 599);
          return {
            source: item.source,
            kind: item.kind,
            ...(httpStatus === null || !Number.isInteger(httpStatus) ? {} : { httpStatus }),
          };
        })
    : [];

  return {
    schemaVersion: 2,
    incidentKind: "upstream-request-quality",
    privacyLevel: "metadata-only",
    ...(safeSelfCheckId(incident.selfCheckId) ? { selfCheckId: safeSelfCheckId(incident.selfCheckId) } : {}),
    observedAt: typeof incident.observedAt === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(incident.observedAt)
      ? incident.observedAt
      : null,
    window: "5m",
    sample: {
      requestCount: safeCount(incident.sample?.requestCount),
      slaRequestCount: safeCount(incident.sample?.slaRequestCount),
      successCount: safeCount(incident.sample?.successCount),
    },
    quality: {
      healthScore: safeNumber(incident.quality?.healthScore, 0, 100),
      slaPercent: safeNumber(incident.quality?.slaPercent, 0, 100),
      requestErrorRatePercent: safeNumber(incident.quality?.requestErrorRatePercent, 0, 100),
      upstreamErrorRatePercent: safeNumber(incident.quality?.upstreamErrorRatePercent, 0, 100),
      ttftP99Ms: safeNumber(incident.quality?.ttftP99Ms),
      durationP99Ms: safeNumber(incident.quality?.durationP99Ms),
    },
    errorCounts: {
      requestErrors: safeCount(incident.errorCounts?.requestErrors),
      businessLimited: safeCount(incident.errorCounts?.businessLimited),
      upstreamExcluding429And529: safeCount(incident.errorCounts?.upstreamExcluding429And529),
      upstream429: safeCount(incident.errorCounts?.upstream429),
      upstream529: safeCount(incident.errorCounts?.upstream529),
    },
    thresholds: {
      slaPercentMin: safeNumber(incident.thresholds?.slaPercentMin, 0, 100),
      ttftP99MsMax: safeNumber(incident.thresholds?.ttftP99MsMax),
      requestErrorRatePercentMax: safeNumber(incident.thresholds?.requestErrorRatePercentMax, 0, 100),
      upstreamErrorRatePercentMax: safeNumber(incident.thresholds?.upstreamErrorRatePercentMax, 0, 100),
    },
    ...(histogram ? { histogram } : {}),
    ...(errorDistribution ? { errorDistribution } : {}),
    ...(statusCodeDistribution ? { statusCodeDistribution } : {}),
    missingEvidence: fixedValues(incident.missingEvidence, EVIDENCE_SOURCES),
    collectionIssues,
    breaches: fixedValues(incident.breaches, INCIDENT_BREACHES),
    triggered: incident.triggered === true,
  };
}

export function buildDiagnosticReport(snapshot: DiagnosticSnapshot): string {
  const safeSettings = {
    distro: snapshot.settings.distro,
    projectDir: snapshot.settings.projectDir,
    serviceUrl: snapshot.settings.serviceUrl,
    networkMode: snapshot.settings.networkMode,
    proxyPort: snapshot.settings.proxyPort,
    relayPort: snapshot.settings.relayPort,
    autoStart: snapshot.settings.autoStart,
    autoLaunchClash: snapshot.settings.autoLaunchClash,
    autoCheckUpdates: snapshot.settings.autoCheckUpdates,
  };
  const selfCheck = sanitizeSelfCheck(snapshot.selfCheck);
  const selfCheckId = safeSelfCheckId(selfCheck?.selfCheckId);
  const incidentBinding = evidenceBinding(Boolean(snapshot.incident), selfCheckId, snapshot.incident?.selfCheckId);
  const accountHealthBinding = evidenceBinding(
    Boolean(snapshot.accountHealth),
    selfCheckId,
    snapshot.accountHealth?.selfCheckId,
  );
  const incident = incidentBinding === "matched" ? sanitizeIncident(snapshot.incident) : null;
  const accountHealth = accountHealthBinding === "matched" ? sanitizeAccountHealth(snapshot.accountHealth) : null;
  const selfCheckLayer = typeof selfCheck?.primaryFaultLayer === "string" ? selfCheck.primaryFaultLayer : null;
  const selfCheckIncidentKinds: Record<string, string> = {
    desktop: "desktop-runtime",
    wsl: "runtime-wsl",
    docker: "runtime-docker",
    compose: "runtime-compose",
    containers: "runtime-containers",
    "service-http": "sub2api-service",
    "windows-network": "windows-local-network",
    "proxy-local": "network-or-proxy",
    "proxy-egress": "network-or-proxy",
    "auth-ops": "auth-or-ops-api",
    "account-pool": "account-pool",
    upstream: "upstream-request-quality",
    "update-integrity": "update-integrity",
  };
  const incidentKind = selfCheckLayer && selfCheckIncidentKinds[selfCheckLayer]
    ? selfCheckIncidentKinds[selfCheckLayer]
    : incident?.triggered ? "upstream-request-quality"
      : /digest|OCI|Release|版本|镜像锁|候选/i.test(snapshot.reason) ? "update-integrity"
        : /Clash|代理|network|网络/i.test(snapshot.reason) ? "network-or-proxy"
          : "desktop-runtime";
  const safeLastAction = snapshot.lastAction ? {
    action: snapshot.lastAction.action,
    exitCode: snapshot.lastAction.exitCode,
    status: snapshot.lastAction.status,
    events: snapshot.lastAction.events.slice(-100),
    rawContainerLogsIncluded: false,
  } : null;
  const networkProbes = {
    networkMode: snapshot.settings.networkMode,
    localServiceReady: snapshot.status.serviceReady,
    dockerReady: snapshot.status.dockerReady,
    containerRunning: snapshot.status.containerRunning,
    relayReady: snapshot.status.relayReady,
    outboundReachable: snapshot.status.networkReachable,
    proxyCountryDisplayOnly: snapshot.status.proxyCountry || null,
  };
  const report = [
    "# Sub2API Desktop Diagnostic Report",
    "",
    "> This report is self-contained and was generated without any chat history. Secrets and local user-profile names are redacted.",
    "",
    "## Instructions for a new AI session",
    "",
    "Analyze the failure using only this report. Identify the most likely failing layer, cite the evidence below, and propose the smallest safe code or configuration fix. Do not request previous chat history. Never reconstruct redacted credentials.",
    "",
    "## System topology and safety invariants",
    "",
    "- Sub2API Desktop is an independent Electron wrapper that displays the original local Sub2API web UI.",
    "- Runtime path: Windows client -> WSL distribution -> Docker Compose -> Sub2API service.",
    "- In Clash mode, containers use a client-managed socat relay to the local Clash mixed port. Direct mode does not require Clash or socat.",
    "- Proxy country is informational. Any working exit country is accepted; changing country must not by itself recreate containers.",
    "- The client does not bundle WSL, Docker, Clash, socat, or the Sub2API images and must not overwrite an existing non-empty project during provisioning.",
    "- Diagnose in this order: environment preflight, runtime status, last action error/event, network probes, update integrity, then upstream compatibility.",
    "",
    "## Report metadata",
    "",
    jsonBlock({
      generatedAt: new Date().toISOString(),
      reportSchemaVersion: 3,
      incidentKind,
      privacyLevel: "metadata-only",
      selfCheckId,
      incidentBinding,
      accountHealthBinding,
      reason: snapshot.reason,
      appVersion: snapshot.appVersion,
      platform: process.platform,
      architecture: process.arch,
      windowsVersion: os.release(),
      electron: process.versions.electron,
      node: process.versions.node,
      activeAction: snapshot.activeAction,
    }),
    "",
    "## Self-check binding",
    "",
    "Only evidence carrying the same SelfCheck identifier is attached to this report. Older or unbound account summaries and request-quality incidents are excluded.",
    "",
    jsonBlock(selfCheck),
    "",
    "## Sanitized settings",
    "",
    jsonBlock(safeSettings),
    "",
    "## Runtime status",
    "",
    jsonBlock(snapshot.status),
    "",
    "## Environment preflight",
    "",
    jsonBlock(snapshot.preflight),
    "",
    "## Last action",
    "",
    jsonBlock(safeLastAction),
    "",
    "## Recent manager events",
    "",
    jsonBlock(snapshot.events.slice(-100)),
    "",
    "## Network probes",
    "",
    jsonBlock(networkProbes),
    "",
    "## Verified update candidate",
    "",
    jsonBlock(snapshot.verifiedRelease ?? null),
    "",
    "## Upstream compatibility",
    "",
    jsonBlock(snapshot.compatibility),
    "",
    "## Account health summary",
    "",
    accountHealth
      ? "This section contains counts only. It excludes account IDs, names, emails, credentials, provider details, proxy data, messages, and raw account records."
      : accountHealthBinding === "stale-or-unbound"
        ? "An account-health snapshot existed but was excluded because it was not bound to this SelfCheck."
        : "Account-health counts were not collected for this SelfCheck.",
    "",
    jsonBlock(accountHealth),
    "",
    "## Request quality incident",
    "",
    incident
      ? "This section contains aggregate request-quality metadata only. It excludes account and user identifiers, original request IDs, message/detail fields, request and response bodies, prompts, chat history, and raw container logs."
      : incidentBinding === "stale-or-unbound"
        ? "A request-quality incident existed but was excluded because it was not bound to this SelfCheck. This prevents an older incident from being misclassified as the current failure."
        : "Request-quality metadata was not collected or no incident snapshot was attached. This absence is not evidence that upstream requests were healthy.",
    "",
    "Local runtime health and upstream request quality are independent layers. A new AI session should compare breaches with their thresholds, then use the network and runtime evidence above to identify the failing layer.",
    "",
    jsonBlock(incident),
    "",
  ].join("\n");
  return redactDiagnosticText(report);
}
