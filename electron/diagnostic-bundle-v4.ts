import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  API_OBSERVATION_CODES,
  type ApiObservationCode,
} from "./api-observation-gateway.js";
import {
  BUILD_REPOSITORY_URL,
  resolveBuildProvenance,
  type BuildProvenance,
} from "./build-provenance.js";
import {
  REMEDIATION_ACTION_IDS,
  type RemediationActionId,
} from "./remediation-policy.js";
import {
  sanitizeWebSurfaceEvidence,
  type WebSurfaceEvidenceV1,
} from "./web-surface-health.js";

export const DIAGNOSTIC_BUNDLE_SCHEMA_VERSION = 4 as const;
export const DIAGNOSTIC_BUNDLE_PRIVACY_LEVEL = "metadata-only" as const;

/** Single repair vocabulary shared with the classifier and main process. */
export const ALLOWED_REPAIR_ACTION_IDS = REMEDIATION_ACTION_IDS;
export type AllowedRepairActionId = RemediationActionId;

export const SETUP_STEP_IDS = Object.freeze([
  "inventory",
  "check-windows",
  "enable-wsl",
  "waiting-reboot",
  "update-wsl",
  "install-managed-distro",
  "initialize-distro",
  "enable-systemd",
  "restart-distro",
  "install-base-tools",
  "install-docker-engine",
  "configure-docker-user",
  "start-and-verify-docker",
  "verify-network",
  "provision-sub2api",
  "verify-services",
  "waiting-account",
  "ready",
] as const);

export type SetupStepId = (typeof SETUP_STEP_IDS)[number];
export type DiagnosticConfidence = "none" | "low" | "medium" | "high";
export type DiagnosticFaultLayer =
  | "unknown"
  | "desktop"
  | "windows-network"
  | "wsl"
  | "docker"
  | "compose"
  | "containers"
  | "service-http"
  | "auth-ops"
  | "account-pool"
  | "proxy-local"
  | "proxy-egress"
  | "upstream"
  | "update-integrity"
  | "windows-wsl"
  | "docker-compose"
  | "sub2api-service"
  | "authentication"
  | "client-request"
  | "proxy-network"
  | "upstream-provider"
  | "ambiguous";

/** Every automatic report origin is a fixed code/layer pair. */
export const DIAGNOSTIC_TRIGGER_LAYERS = Object.freeze({
  "diagnostic.manual-export": "desktop",
  "update.release-integrity-blocked": "update-integrity",
  "request-quality.threshold-breached": "upstream",
  "conversation.failure-observed": "ambiguous",
  "conversation.check-unobserved": "ambiguous",
  "self-check.degraded": "desktop",
  "self-check.execution-failed": "desktop",
  "environment.action-failed": "desktop",
  "environment.distro-list-failed": "wsl",
  "environment.preflight-failed": "desktop",
  "runtime.operation-warning": "desktop",
  "runtime.action-failed": "desktop",
  "runtime.update-failed": "update-integrity",
  "runtime.health-recovery-started": "service-http",
  "backup.list-failed": "desktop",
  "backup.cleanup-preview-failed": "desktop",
  "backup.cleanup-failed": "desktop",
  "backup.restore-failed": "desktop",
  "setup.blocked": "windows-wsl",
  "setup.journal-corrupt": "desktop",
  "setup.runtime-error": "desktop",
  "desktop.webview-load-failed": "desktop",
  "desktop.shell.load-failed": "desktop",
  "desktop.shell.renderer-gone": "desktop",
  "desktop.shell.unresponsive": "desktop",
  "desktop.shell.ready-timeout": "desktop",
  "desktop.shell.blank-after-ready": "desktop",
  "desktop.shell.recovery-exhausted": "desktop",
  "desktop.service-view.navigation-failed": "desktop",
  "desktop.service-view.blank-after-load": "desktop",
  "desktop.service-view.blank-after-ready": "desktop",
  "desktop.service-view.renderer-gone": "desktop",
  "desktop.service-view.unresponsive": "desktop",
  "desktop.service-view.resource-policy-blocked": "desktop",
  "desktop.service-view.recovery-exhausted": "desktop",
  "desktop.gpu-process-gone": "desktop",
  "settings.save-failed": "desktop",
  "settings.startup-failed": "desktop",
  "update.release-check-failed": "update-integrity",
} as const satisfies Record<string, DiagnosticFaultLayer>);

export type DiagnosticTriggerCode = keyof typeof DIAGNOSTIC_TRIGGER_LAYERS;

export interface DiagnosticTriggerV4 {
  code: DiagnosticTriggerCode;
  layer: DiagnosticFaultLayer;
}

export interface DiagnosticConversationBinding<T> {
  value: T;
  createdAt: number;
  selfCheckId: string | null;
  observationAvailability: "observed" | "unavailable";
  requestIdHmac: string | null;
  observationSequence: number | null;
}

const CONVERSATION_TRIGGER_CODES = new Set<DiagnosticTriggerCode>([
  "conversation.failure-observed",
  "conversation.check-unobserved",
]);

const WEB_SURFACE_TRIGGER_CODES = new Set<DiagnosticTriggerCode>([
  "desktop.shell.load-failed",
  "desktop.shell.renderer-gone",
  "desktop.shell.unresponsive",
  "desktop.shell.ready-timeout",
  "desktop.shell.blank-after-ready",
  "desktop.shell.recovery-exhausted",
  "desktop.service-view.navigation-failed",
  "desktop.service-view.blank-after-load",
  "desktop.service-view.blank-after-ready",
  "desktop.service-view.renderer-gone",
  "desktop.service-view.unresponsive",
  "desktop.service-view.resource-policy-blocked",
  "desktop.service-view.recovery-exhausted",
  "desktop.gpu-process-gone",
]);

export function diagnosticTrigger(code: DiagnosticTriggerCode): DiagnosticTriggerV4 {
  const layer = DIAGNOSTIC_TRIGGER_LAYERS[code];
  if (!layer) throw new Error("diagnostic-trigger-not-allowlisted");
  return Object.freeze({ code, layer });
}

/** Select conversation evidence only for the exact short-lived report that produced it. */
export function selectDiagnosticConversationBinding<T>(
  binding: DiagnosticConversationBinding<T> | null,
  triggerCode: DiagnosticTriggerCode,
  options: {
    now: number;
    freshnessMs: number;
    selfCheckId: string | null;
    requestIdHmac: string | null;
    observationSequence: number | null;
  },
): T | null {
  if (!binding || !CONVERSATION_TRIGGER_CODES.has(triggerCode)) return null;
  if (
    !Number.isFinite(options.now)
    || !Number.isFinite(options.freshnessMs)
    || options.freshnessMs <= 0
    || options.now < binding.createdAt
    || options.now - binding.createdAt > options.freshnessMs
  ) return null;
  if (binding.observationAvailability === "unavailable") {
    return binding.observationSequence === null
      && options.observationSequence === null
      && binding.selfCheckId !== null
      && binding.selfCheckId === options.selfCheckId
      ? binding.value
      : null;
  }
  const sequenceMatches = binding.observationSequence !== null
    && Number.isSafeInteger(binding.observationSequence)
    && binding.observationSequence >= 0
    && binding.observationSequence === options.observationSequence;
  return sequenceMatches
    && binding.selfCheckId === options.selfCheckId
    && binding.requestIdHmac !== null
    && binding.requestIdHmac === options.requestIdHmac
    ? binding.value
    : null;
}

export interface DiagnosticFaultV4 {
  layer: DiagnosticFaultLayer;
  code: string;
  confidence: DiagnosticConfidence;
}

export interface DiagnosticCheckV4 {
  id: string;
  capability: string | null;
  faultLayer: DiagnosticFaultLayer;
  status: "pass" | "warning" | "fail" | "unavailable" | "skipped";
  code: string;
  confidence: DiagnosticConfidence;
  source: string | null;
  durationMs: number | null;
}

export interface SelfCheckSummaryV4 {
  id: string | null;
  depth: "quick" | "full" | "conversation" | null;
  status: "healthy" | "degraded" | "failed" | "unavailable" | "cancelled";
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  checks: DiagnosticCheckV4[];
}

export interface SetupJournalSummaryV4 {
  schemaVersion: 1;
  state: "not-started" | "running" | "paused" | "blocked" | "completed" | "failed" | "unavailable";
  currentStep: SetupStepId | null;
  completedSteps: SetupStepId[];
  failedStep: SetupStepId | null;
  resumeCount: number;
  interruptionReason: "none" | "uac" | "windows-restart" | "wsl-restart" | "network" | "user" | "unknown";
  blockerCode: string | null;
  lastTransitionAt: string | null;
}

export interface RuntimeEvidenceV4 {
  observedAt: string | null;
  desktopPhase: "idle" | "checking" | "starting" | "ready" | "degraded" | "error" | "updating" | "unknown";
  windowsSupported: boolean | null;
  rebootRequired: boolean | null;
  firmwareVirtualizationEnabled: boolean | null;
  slatSupported: boolean | null;
  hypervisorPresent: boolean | null;
  wslInstalled: boolean | null;
  wslRuntimeReady: boolean | null;
  wslVersionSupported: boolean | null;
  wslVersion: string | null;
  systemDriveFreeBytes: number | null;
  userDataDriveFreeBytes: number | null;
  distro: string | null;
  distroReady: boolean | null;
  dockerCliReady: boolean | null;
  dockerDaemonReady: boolean | null;
  composeReady: boolean | null;
  projectFound: boolean | null;
  postgresState: "running" | "stopped" | "missing" | "unhealthy" | "unknown";
  redisState: "running" | "stopped" | "missing" | "unhealthy" | "unknown";
  sub2apiState: "running" | "stopped" | "missing" | "unhealthy" | "unknown";
  serviceHealth: "healthy" | "unhealthy" | "unreachable" | "unknown";
  serviceHttpStatus: number | null;
  networkMode: "direct" | "clash" | "unknown";
  clashPortReachable: boolean | null;
  relayReady: boolean | null;
  outboundReachable: boolean | null;
  githubReachable: boolean | null;
  registryReachable: boolean | null;
  proxyCountryDisplayOnly: string | null;
  imageVersion: string | null;
  imageDigest: string | null;
  imageRevision: string | null;
}

export interface AccountPoolCountsV4 {
  total: number | null;
  active: number | null;
  activeAndSchedulable: number | null;
  error: number | null;
  expired: number | null;
  rateLimited: number | null;
  overloaded: number | null;
  tempUnschedulable: number | null;
  quotaExhausted: number | null;
  concurrencySaturated: number | null;
}

export interface RequestQualityV4 {
  observedAt: string | null;
  window: "5m" | "15m" | "1h" | "24h" | null;
  requestCount: number | null;
  successCount: number | null;
  requestErrors: number | null;
  healthScore: number | null;
  slaPercent: number | null;
  requestErrorRatePercent: number | null;
  upstreamErrorRatePercent: number | null;
  ttftP99Ms: number | null;
  durationP99Ms: number | null;
  thresholds: {
    healthScoreMin: number | null;
    slaPercentMin: number | null;
    requestErrorRatePercentMax: number | null;
    upstreamErrorRatePercentMax: number | null;
    ttftP99MsMax: number | null;
  };
  statusCodeCounts: Array<{ status: number; count: number }>;
  errorCategoryCounts: Array<{ category: "upstream" | "client" | "system" | "other"; count: number }>;
  histogram: {
    totalRequests: number | null;
    bucketCounts: number[];
  } | null;
  missingEvidence: Array<"overview" | "metric_thresholds" | "error_distribution" | "latency_histogram">;
  collectionIssues: Array<{
    source: "overview" | "metric_thresholds" | "error_distribution" | "latency_histogram";
    kind:
      | "timeout"
      | "network_error"
      | "http_status"
      | "redirected"
      | "cross_origin"
      | "invalid_content_type"
      | "response_too_large"
      | "malformed_json"
      | "invalid_shape";
    httpStatus: number | null;
  }>;
  breaches: string[];
}

export const VERIFIED_UPDATE_BLOCKING_REASONS = Object.freeze([
  "candidate.tag-unavailable-or-invalid",
  "candidate.commit-unavailable-or-invalid",
  "candidate.docker-tag-unavailable-or-invalid",
  "candidate.index-digest-unavailable-or-invalid",
  "candidate.platform-digest-unavailable-or-invalid",
  "candidate.config-digest-unavailable-or-invalid",
  "candidate.oci-version-unavailable-or-invalid",
  "candidate.oci-revision-unavailable-or-invalid",
  "candidate.oci-source-unavailable-or-invalid",
  "candidate.version-mismatch",
  "candidate.revision-mismatch",
  "candidate.source-mismatch",
  "candidate.checked-at-unavailable",
  "github.release-metadata-invalid",
  "github.tag-commit-unverified",
  "github.release-check-unavailable",
  "docker.registry-unavailable",
  "docker.image-metadata-invalid",
  "docker.digest-mismatch",
  "docker.platform-mismatch",
  "oci.version-mismatch",
  "oci.revision-mismatch",
  "oci.source-mismatch",
  "candidate.verification-failed",
] as const);

export type VerifiedUpdateBlockingReason = (typeof VERIFIED_UPDATE_BLOCKING_REASONS)[number];

export interface VerifiedUpdateCandidateV4 {
  tag: string | null;
  commit: string | null;
  dockerTag: string | null;
  indexDigest: string | null;
  platformDigest: string | null;
  configDigest: string | null;
  ociVersion: string | null;
  ociRevision: string | null;
  ociSource: "https://github.com/Wei-Shaw/sub2api" | null;
  installable: boolean;
  blockingReasons: VerifiedUpdateBlockingReason[];
  checkedAt: string | null;
}

export interface ConversationFailureV4 {
  observedAt: string | null;
  endpointClass: "responses" | "unknown";
  httpStatus: number | null;
  safeCode: ApiObservationCode | null;
  errorClass:
    | "service-unavailable"
    | "rate-limited"
    | "unauthorized"
    | "forbidden"
    | "timeout"
    | "network"
    | "service-error"
    | "other-4xx"
    | "other-5xx"
    | "unknown";
  requestIdHash: string | null;
}

export interface DiagnosticSnapshotV4 {
  schemaVersion: typeof DIAGNOSTIC_BUNDLE_SCHEMA_VERSION;
  privacyLevel: typeof DIAGNOSTIC_BUNDLE_PRIVACY_LEVEL;
  generatedAt: string;
  triggerCode: DiagnosticTriggerCode;
  triggerLayer: DiagnosticFaultLayer;
  incidentKind: string;
  reasonCode: string;
  fault: DiagnosticFaultV4;
  application: {
    name: "Sub2API Desktop";
    version: string;
    platform: "win32" | "linux" | "darwin" | "unknown";
    architecture: "x64" | "arm64" | "ia32" | "arm" | "unknown";
    provenance: BuildProvenance;
  };
  selfCheck: SelfCheckSummaryV4 | null;
  setupJournal: SetupJournalSummaryV4;
  runtime: RuntimeEvidenceV4;
  webSurface?: WebSurfaceEvidenceV1 | null;
  conversationFailure: ConversationFailureV4 | null;
  accountPool: AccountPoolCountsV4 | null;
  requestQuality: RequestQualityV4 | null;
  verifiedUpdateCandidate: VerifiedUpdateCandidateV4 | null;
  missingEvidence: string[];
  allowedRepairActions: AllowedRepairActionId[];
  exclusions: {
    chatHistory: true;
    promptsAndResponses: true;
    credentialsAndSessions: true;
    accountDetails: true;
    rawRequestAndErrorBodies: true;
    rawContainerLogs: true;
    localUserPaths: true;
  };
}

export interface DiagnosticBundleManifestV4 {
  schemaVersion: 1;
  bundleSchemaVersion: typeof DIAGNOSTIC_BUNDLE_SCHEMA_VERSION;
  privacyLevel: typeof DIAGNOSTIC_BUNDLE_PRIVACY_LEVEL;
  authority: "snapshot.json";
  generatedAt: string;
  files: {
    "snapshot.json": DiagnosticBundleFileManifest;
    "report.md": DiagnosticBundleFileManifest;
  };
}

export interface DiagnosticBundleFileManifest {
  sha256: string;
  bytes: number;
  contentType: string;
}

export interface PreparedDiagnosticBundleV4 {
  snapshot: DiagnosticSnapshotV4;
  report: string;
  manifest: DiagnosticBundleManifestV4;
  files: {
    "snapshot.json": { content: string; sha256: string; bytes: number };
    "report.md": { content: string; sha256: string; bytes: number };
    "manifest.json": { content: string; sha256: string; bytes: number };
  };
}

export interface WrittenDiagnosticBundleV4 {
  directory: string;
  snapshotPath: string;
  reportPath: string;
  manifestPath: string;
  sha256: Record<"snapshot.json" | "report.md" | "manifest.json", string>;
  snapshot: DiagnosticSnapshotV4;
}

export interface ExportedDiagnosticBundleV4 extends WrittenDiagnosticBundleV4 {
  sourceDirectory: string;
}

export interface DiagnosticBundleV4Options {
  generatedAt?: string;
  appVersion?: string;
  platform?: string;
  architecture?: string;
  buildProvenance?: unknown;
  packaged?: boolean;
}

const FAULT_LAYERS = new Set<DiagnosticFaultLayer>([
  "unknown", "desktop", "windows-network", "wsl", "docker", "compose", "containers",
  "service-http", "auth-ops", "account-pool", "proxy-local", "proxy-egress", "upstream",
  "update-integrity", "windows-wsl", "docker-compose", "sub2api-service", "authentication",
  "client-request", "proxy-network", "upstream-provider", "ambiguous",
]);
const CONFIDENCE = new Set<DiagnosticConfidence>(["none", "low", "medium", "high"]);
const CHECK_STATUS = new Set(["pass", "warning", "fail", "unavailable", "skipped"] as const);
const SELF_CHECK_STATUS = new Set(["healthy", "degraded", "failed", "unavailable", "cancelled"] as const);
const SETUP_STATE = new Set(["not-started", "running", "paused", "blocked", "completed", "failed", "unavailable"] as const);
const INTERRUPTION_REASON = new Set(["none", "uac", "windows-restart", "wsl-restart", "network", "user", "unknown"] as const);
const CONTAINER_STATE = new Set(["running", "stopped", "missing", "unhealthy", "unknown"] as const);
const DESKTOP_PHASE = new Set(["idle", "checking", "starting", "ready", "degraded", "error", "updating", "unknown"] as const);
const NETWORK_MODE = new Set(["direct", "clash", "unknown"] as const);
const REQUEST_WINDOWS = new Set(["5m", "15m", "1h", "24h"] as const);
const ERROR_CATEGORIES = new Set(["upstream", "client", "system", "other"] as const);
type RequestQualityEvidenceSource = RequestQualityV4["missingEvidence"][number];
type RequestQualityIssueKind = RequestQualityV4["collectionIssues"][number]["kind"];
const REQUEST_QUALITY_EVIDENCE_SOURCES = new Set<RequestQualityEvidenceSource>([
  "overview", "metric_thresholds", "error_distribution", "latency_histogram",
]);
const REQUEST_QUALITY_ISSUE_KINDS = new Set<RequestQualityIssueKind>([
  "timeout", "network_error", "http_status", "redirected", "cross_origin",
  "invalid_content_type", "response_too_large", "malformed_json", "invalid_shape",
]);
const ALLOWED_ACTIONS = new Set<string>(ALLOWED_REPAIR_ACTION_IDS);
const ALLOWED_OBSERVATION_CODES = new Set<string>(API_OBSERVATION_CODES);
const SETUP_STEPS = new Set<string>(SETUP_STEP_IDS);
const CODE_PATTERN = /^[a-z0-9]+(?:[._:-][a-z0-9]+)*$/;
const SAFE_VERSION_PATTERN = /^(?:v)?(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){1,3}(?:[-+][0-9A-Za-z.-]+)?$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const REVISION_PATTERN = /^[0-9a-f]{7,64}$/;
const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const STABLE_UPSTREAM_VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const STABLE_UPSTREAM_TAG_PATTERN = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const DOCKER_TAG_PATTERN = /^weishaw\/sub2api:((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const OFFICIAL_OCI_SOURCE = "https://github.com/Wei-Shaw/sub2api" as const;
const UPDATE_BLOCKING_REASONS = new Set<VerifiedUpdateBlockingReason>(VERIFIED_UPDATE_BLOCKING_REASONS);
const SENSITIVE_CODE_SEGMENT = /(?:^|[._:-])(?:secret|token|cookie|password|passwd|authorization|bearer|api-key|apikey|private-key|prompt|request-body|response-body|raw-log)(?:$|[._:-])/i;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function ownDataProperty(
  source: Record<string, unknown>,
  key: string,
): { present: boolean; value: unknown } {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    return descriptor && "value" in descriptor
      ? { present: true, value: descriptor.value }
      : { present: false, value: undefined };
  } catch {
    return { present: false, value: undefined };
  }
}

function enumValue<T extends string>(value: unknown, values: ReadonlySet<T>, fallback: T): T {
  return typeof value === "string" && values.has(value as T) ? value as T : fallback;
}

function nullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function boundedInteger(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum
    ? value
    : null;
}

function boundedNumber(value: unknown, minimum: number, maximum: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum
    ? value
    : null;
}

function isoTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 32 || !Number.isFinite(Date.parse(value))) return null;
  const parsed = new Date(value).toISOString();
  return parsed === value || parsed.replace(".000Z", "Z") === value ? parsed : null;
}

function safeCode(value: unknown, fallback: string | null = null, maximum = 128): string | null {
  if (typeof value !== "string" || !value || value.length > maximum || !CODE_PATTERN.test(value)) return fallback;
  if (SENSITIVE_CODE_SEGMENT.test(value)) return fallback;
  return value;
}

function safeVersion(value: unknown): string | null {
  return typeof value === "string" && value.length <= 64 && SAFE_VERSION_PATTERN.test(value) ? value : null;
}

function safeDistro(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^(?:Ubuntu(?:-\d{2}\.\d{2})?|Debian(?: GNU\/Linux)?)$/.test(value) ? value : null;
}

function firstDefined(...values: unknown[]): unknown {
  return values.find((value) => value !== undefined);
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function sanitizeFault(value: unknown): DiagnosticFaultV4 {
  const source = record(value);
  return {
    layer: enumValue(source.layer ?? source.faultLayer, FAULT_LAYERS, "unknown"),
    code: safeCode(source.code, "diagnosis.unavailable") ?? "diagnosis.unavailable",
    confidence: enumValue(source.confidence, CONFIDENCE, "none"),
  };
}

function sanitizeCheck(value: unknown): DiagnosticCheckV4 | null {
  const source = record(value);
  const id = safeCode(source.id, null, 64);
  const code = safeCode(source.code, null, 96);
  const layer = enumValue(source.faultLayer ?? source.layer, FAULT_LAYERS, "unknown");
  const status = enumValue(source.status, CHECK_STATUS, "skipped");
  if (!id || !code) return null;
  return {
    id,
    capability: safeCode(source.capability, null, 64),
    faultLayer: layer,
    status,
    code,
    confidence: enumValue(source.confidence, CONFIDENCE, "none"),
    source: safeCode(source.source, null, 64),
    durationMs: boundedInteger(source.durationMs, 24 * 60 * 60 * 1000),
  };
}

function sanitizeSelfCheck(value: unknown): SelfCheckSummaryV4 | null {
  const source = record(value);
  if (Object.keys(source).length === 0) return null;
  const checks = Array.isArray(source.checks)
    ? source.checks.slice(0, 64).map(sanitizeCheck).filter((item): item is DiagnosticCheckV4 => item !== null)
    : [];
  const depth = source.depth === "quick" || source.depth === "full" || source.depth === "conversation"
    ? source.depth
    : null;
  return {
    id: safeCode(source.id, null, 96),
    depth,
    status: enumValue(source.status, SELF_CHECK_STATUS, "unavailable"),
    startedAt: isoTimestamp(source.startedAt),
    finishedAt: isoTimestamp(source.finishedAt),
    durationMs: boundedInteger(source.durationMs, 24 * 60 * 60 * 1000),
    checks,
  };
}

function sanitizeSetupJournal(value: unknown): SetupJournalSummaryV4 {
  const source = record(value);
  const stepRecords = Array.isArray(source.steps) ? source.steps.slice(0, SETUP_STEP_IDS.length).map(record) : [];
  const rawCompleted = Array.isArray(source.completedSteps)
    ? source.completedSteps
    : stepRecords.filter((step) => step.status === "succeeded" || step.status === "skipped").map((step) => step.id);
  const completedSteps = [...new Set(rawCompleted.filter((step): step is SetupStepId => typeof step === "string" && SETUP_STEPS.has(step)))].slice(0, SETUP_STEP_IDS.length);
  const currentStep = typeof source.currentStep === "string" && SETUP_STEPS.has(source.currentStep)
    ? source.currentStep as SetupStepId
    : null;
  const lastFailure = record(source.lastFailure);
  const failedRecord = stepRecords.find((step) => step.status === "failed") ?? {};
  const failedStepValue = firstDefined(source.failedStep, lastFailure.step, failedRecord.id);
  const failedStep = typeof failedStepValue === "string" && SETUP_STEPS.has(failedStepValue)
    ? failedStepValue as SetupStepId
    : null;
  const rawState = source.state ?? source.status;
  const state: SetupJournalSummaryV4["state"] = rawState === "ready" || rawState === "succeeded"
    ? "completed"
    : rawState === "waiting-reboot" || rawState === "waiting-account" || rawState === "waiting-user" || rawState === "cancelled"
      ? "paused"
      : enumValue(rawState, SETUP_STATE, "unavailable");
  const interruptionReason = source.interruptionReason ?? (rawState === "waiting-reboot"
    ? "windows-restart"
    : rawState === "waiting-account" || rawState === "waiting-user" || rawState === "cancelled" ? "user" : undefined);
  const failure = record(failedRecord.failure);
  return {
    schemaVersion: 1,
    state,
    currentStep,
    completedSteps,
    failedStep,
    resumeCount: boundedInteger(source.resumeCount, 10_000) ?? 0,
    interruptionReason: enumValue(interruptionReason, INTERRUPTION_REASON, "unknown"),
    blockerCode: safeCode(firstDefined(source.blockerCode, lastFailure.code, failedRecord.failureCode, failure.code), null, 96),
    lastTransitionAt: isoTimestamp(source.lastTransitionAt ?? source.updatedAt),
  };
}

function containerState(value: unknown, runningFallback: unknown, healthFallback: unknown): RuntimeEvidenceV4["sub2apiState"] {
  if (typeof value === "string" && CONTAINER_STATE.has(value as RuntimeEvidenceV4["sub2apiState"])) {
    return value as RuntimeEvidenceV4["sub2apiState"];
  }
  if (runningFallback === false) return "stopped";
  if (runningFallback === true) return healthFallback === "unhealthy" ? "unhealthy" : "running";
  return "unknown";
}

function sanitizeRuntime(value: unknown): RuntimeEvidenceV4 {
  const source = record(value);
  const windows = record(source.windows);
  const wsl = record(source.wsl);
  const docker = record(source.docker);
  const compose = record(source.compose);
  const containers = record(source.containers);
  const service = record(source.service);
  const network = record(source.network);
  const image = record(source.image);
  const httpStatus = boundedInteger(firstDefined(service.httpStatus, source.serviceHttpStatus), 599);
  const healthValue = firstDefined(service.health, source.serviceHealth);
  let serviceHealth: RuntimeEvidenceV4["serviceHealth"] = "unknown";
  if (healthValue === "healthy" || firstDefined(service.ready, source.serviceReady) === true) serviceHealth = "healthy";
  else if (healthValue === "unhealthy") serviceHealth = "unhealthy";
  else if (healthValue === "unreachable" || firstDefined(service.ready, source.serviceReady) === false) serviceHealth = "unreachable";

  const wslVersion = safeVersion(firstDefined(wsl.version, source.wslVersion));
  const country = firstDefined(network.proxyCountry, source.proxyCountry);
  const digest = firstDefined(image.digest, source.imageDigest, source.lockedImageDigest);
  const revision = firstDefined(image.revision, source.imageRevision);
  return {
    observedAt: isoTimestamp(firstDefined(source.observedAt, source.updatedAt)),
    desktopPhase: enumValue(firstDefined(source.desktopPhase, source.phase), DESKTOP_PHASE, "unknown"),
    windowsSupported: nullableBoolean(firstDefined(windows.supported, source.windowsSupported)),
    rebootRequired: nullableBoolean(firstDefined(windows.rebootRequired, source.rebootRequired)),
    firmwareVirtualizationEnabled: nullableBoolean(firstDefined(windows.firmwareVirtualizationEnabled, source.firmwareVirtualizationEnabled)),
    slatSupported: nullableBoolean(firstDefined(windows.slatSupported, source.slatSupported)),
    hypervisorPresent: nullableBoolean(firstDefined(windows.hypervisorPresent, source.hypervisorPresent)),
    wslInstalled: nullableBoolean(firstDefined(wsl.installed, source.wslInstalled)),
    wslRuntimeReady: nullableBoolean(firstDefined(wsl.runtimeReady, source.wslRuntimeReady)),
    wslVersionSupported: nullableBoolean(firstDefined(wsl.versionSupported, source.wslVersionSupported)),
    wslVersion,
    systemDriveFreeBytes: boundedInteger(firstDefined(windows.systemDriveFreeBytes, source.systemDriveFreeBytes)),
    userDataDriveFreeBytes: boundedInteger(firstDefined(windows.userDataDriveFreeBytes, source.userDataDriveFreeBytes)),
    distro: safeDistro(firstDefined(wsl.distro, source.distro)),
    distroReady: nullableBoolean(firstDefined(wsl.ready, source.distroReady)),
    dockerCliReady: nullableBoolean(firstDefined(docker.cliReady, source.dockerCliReady)),
    dockerDaemonReady: nullableBoolean(firstDefined(docker.daemonReady, source.dockerDaemonReady, source.dockerReady)),
    composeReady: nullableBoolean(firstDefined(compose.ready, docker.composeReady, source.composeReady)),
    projectFound: nullableBoolean(firstDefined(compose.projectFound, source.projectFound)),
    postgresState: containerState(firstDefined(containers.postgres, source.postgresState), source.postgresRunning, source.postgresHealth),
    redisState: containerState(firstDefined(containers.redis, source.redisState), source.redisRunning, source.redisHealth),
    sub2apiState: containerState(firstDefined(containers.sub2api, source.sub2apiState), source.containerRunning, source.containerHealth),
    serviceHealth,
    serviceHttpStatus: httpStatus !== null && httpStatus >= 100 ? httpStatus : null,
    networkMode: enumValue(firstDefined(network.mode, source.networkMode), NETWORK_MODE, "unknown"),
    clashPortReachable: nullableBoolean(firstDefined(network.clashPortReachable, source.clashPortReachable)),
    relayReady: nullableBoolean(firstDefined(network.relayReady, source.relayReady)),
    outboundReachable: nullableBoolean(firstDefined(network.outboundReachable, source.outboundReachable, source.networkReachable)),
    githubReachable: nullableBoolean(firstDefined(network.githubReachable, source.githubReachable)),
    registryReachable: nullableBoolean(firstDefined(network.registryReachable, source.registryReachable)),
    proxyCountryDisplayOnly: typeof country === "string" && /^[A-Z]{2,3}$/.test(country) ? country : null,
    imageVersion: safeVersion(firstDefined(image.version, source.imageVersion)),
    imageDigest: typeof digest === "string" && DIGEST_PATTERN.test(digest) ? digest : null,
    imageRevision: typeof revision === "string" && REVISION_PATTERN.test(revision) ? revision : null,
  };
}

function sanitizeAccountPool(value: unknown): AccountPoolCountsV4 | null {
  const source = record(value);
  if (Object.keys(source).length === 0) return null;
  return {
    total: boundedInteger(source.total),
    active: boundedInteger(source.active),
    activeAndSchedulable: boundedInteger(source.activeAndSchedulable),
    error: boundedInteger(source.error),
    expired: boundedInteger(source.expired),
    rateLimited: boundedInteger(source.rateLimited),
    overloaded: boundedInteger(source.overloaded),
    tempUnschedulable: boundedInteger(source.tempUnschedulable),
    quotaExhausted: boundedInteger(source.quotaExhausted),
    concurrencySaturated: boundedInteger(source.concurrencySaturated),
  };
}

function sanitizeRequestQuality(value: unknown): RequestQualityV4 | null {
  const source = record(value);
  if (Object.keys(source).length === 0) return null;
  const sample = record(source.sample);
  const quality = record(source.quality);
  const errors = record(source.errorCounts);
  const thresholds = record(source.thresholds);
  const rawStatusCounts = Array.isArray(source.statusCodeCounts)
    ? source.statusCodeCounts
    : Array.isArray(source.statusCodeDistribution) ? source.statusCodeDistribution : [];
  const statusCodeCounts = rawStatusCounts.slice(0, 128).flatMap((item) => {
    const entry = record(item);
    const status = boundedInteger(entry.status ?? entry.statusCode, 599);
    const count = boundedInteger(entry.count ?? entry.total);
    return status !== null && status >= 100 && count !== null ? [{ status, count }] : [];
  });
  const rawCategories = Array.isArray(source.errorCategoryCounts)
    ? source.errorCategoryCounts
    : Array.isArray(source.errorDistribution) ? source.errorDistribution : [];
  const errorCategoryCounts = rawCategories.slice(0, 8).flatMap((item) => {
    const entry = record(item);
    const category = enumValue(entry.category, ERROR_CATEGORIES, "other");
    const count = boundedInteger(entry.count);
    return count === null ? [] : [{ category, count }];
  });
  const rawHistogram = record(source.histogram);
  const rawBucketCounts = rawHistogram.bucketCounts;
  const parsedBucketCounts = Array.isArray(rawBucketCounts) && rawBucketCounts.length <= 128
    ? rawBucketCounts.map((item) => boundedInteger(item))
    : [];
  const histogramTotal = boundedInteger(rawHistogram.totalRequests);
  const histogram = Object.keys(rawHistogram).length > 0
    && histogramTotal !== null
    && Array.isArray(rawBucketCounts)
    && rawBucketCounts.length <= 128
    && parsedBucketCounts.every((item) => item !== null)
    ? {
        totalRequests: histogramTotal,
        bucketCounts: parsedBucketCounts as number[],
      }
    : null;
  const missingEvidence = Array.isArray(source.missingEvidence)
    ? [...new Set(source.missingEvidence.filter(
        (item): item is RequestQualityEvidenceSource =>
          typeof item === "string" && REQUEST_QUALITY_EVIDENCE_SOURCES.has(item as RequestQualityEvidenceSource),
      ))].slice(0, REQUEST_QUALITY_EVIDENCE_SOURCES.size)
    : [];
  const collectionIssues = Array.isArray(source.collectionIssues)
    ? source.collectionIssues.slice(0, 16).flatMap((item) => {
        const entry = record(item);
        const evidenceSource = typeof entry.source === "string"
          && REQUEST_QUALITY_EVIDENCE_SOURCES.has(entry.source as RequestQualityEvidenceSource)
          ? entry.source as RequestQualityEvidenceSource
          : null;
        const kind = typeof entry.kind === "string"
          && REQUEST_QUALITY_ISSUE_KINDS.has(entry.kind as RequestQualityIssueKind)
          ? entry.kind as RequestQualityIssueKind
          : null;
        if (!evidenceSource || !kind) return [];
        const status = boundedInteger(entry.httpStatus, 599);
        return [{
          source: evidenceSource,
          kind,
          httpStatus: status !== null && status >= 100 ? status : null,
        }];
      })
    : [];
  const breaches = Array.isArray(source.breaches)
    ? [...new Set(source.breaches.map((item) => safeCode(item, null, 64)).filter((item): item is string => item !== null))].slice(0, 16)
    : [];
  return {
    observedAt: isoTimestamp(source.observedAt),
    window: enumValue(source.window, REQUEST_WINDOWS, null as never) as RequestQualityV4["window"],
    requestCount: boundedInteger(firstDefined(source.requestCount, sample.requestCount)),
    successCount: boundedInteger(firstDefined(source.successCount, sample.successCount)),
    requestErrors: boundedInteger(firstDefined(source.requestErrors, errors.requestErrors)),
    healthScore: boundedNumber(firstDefined(source.healthScore, quality.healthScore), 0, 100),
    slaPercent: boundedNumber(firstDefined(source.slaPercent, quality.slaPercent), 0, 100),
    requestErrorRatePercent: boundedNumber(firstDefined(source.requestErrorRatePercent, quality.requestErrorRatePercent), 0, 100),
    upstreamErrorRatePercent: boundedNumber(firstDefined(source.upstreamErrorRatePercent, quality.upstreamErrorRatePercent), 0, 100),
    ttftP99Ms: boundedNumber(firstDefined(source.ttftP99Ms, quality.ttftP99Ms), 0, 24 * 60 * 60 * 1000),
    durationP99Ms: boundedNumber(firstDefined(source.durationP99Ms, quality.durationP99Ms), 0, 24 * 60 * 60 * 1000),
    thresholds: {
      healthScoreMin: boundedNumber(thresholds.healthScoreMin, 0, 100),
      slaPercentMin: boundedNumber(thresholds.slaPercentMin, 0, 100),
      requestErrorRatePercentMax: boundedNumber(thresholds.requestErrorRatePercentMax, 0, 100),
      upstreamErrorRatePercentMax: boundedNumber(thresholds.upstreamErrorRatePercentMax, 0, 100),
      ttftP99MsMax: boundedNumber(thresholds.ttftP99MsMax, 0, 24 * 60 * 60 * 1000),
    },
    statusCodeCounts,
    errorCategoryCounts,
    histogram,
    missingEvidence,
    collectionIssues,
    breaches,
  };
}

export function classifyVerifiedUpdateBlockingReason(value: unknown): VerifiedUpdateBlockingReason | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const reason = value.slice(0, 512).toLowerCase();
  if (reason.includes("oci version") && reason.includes("does not match")) return "oci.version-mismatch";
  if (reason.includes("oci revision") && reason.includes("does not match")) return "oci.revision-mismatch";
  if (reason.includes("oci source") && reason.includes("does not match")) return "oci.source-mismatch";
  if (reason.includes("digest does not match") || reason.includes("size does not match")) {
    return "docker.digest-mismatch";
  }
  if (reason.includes("linux/amd64") || reason.includes("platform is not")) return "docker.platform-mismatch";
  if (reason.includes("github") && (
    reason.includes("tag")
    || reason.includes("commit")
    || reason.includes("annotated")
  )) return "github.tag-commit-unverified";
  if (reason.includes("official release") || reason.includes("latest release")) {
    return "github.release-metadata-invalid";
  }
  if (reason.includes("github")) return "github.release-check-unavailable";
  if (reason.includes("docker") && (
    reason.includes("manifest")
    || reason.includes("index")
    || reason.includes("media type")
    || reason.includes("config")
    || reason.includes("schema")
  )) return "docker.image-metadata-invalid";
  if (reason.includes("docker") || reason.includes("registry") || reason.includes("authorization")) {
    return "docker.registry-unavailable";
  }
  return null;
}

function sanitizeVerifiedUpdateCandidate(value: unknown): VerifiedUpdateCandidateV4 | null {
  const source = record(value);
  if (Object.keys(source).length === 0) return null;

  const rawTag = typeof source.tag === "string" ? source.tag : "";
  const tag = rawTag.length <= 64 && STABLE_UPSTREAM_TAG_PATTERN.test(rawTag) ? rawTag : null;
  const rawCommit = typeof source.commit === "string" && source.commit.length === 40
    ? source.commit.toLowerCase()
    : "";
  const commit = FULL_COMMIT_PATTERN.test(rawCommit) ? rawCommit : null;
  const rawDockerTag = typeof source.dockerTag === "string" ? source.dockerTag : "";
  const dockerTagMatch = rawDockerTag.length <= 96 ? DOCKER_TAG_PATTERN.exec(rawDockerTag) : null;
  const dockerTag = dockerTagMatch ? rawDockerTag : null;
  const digest = (candidate: unknown): string | null =>
    typeof candidate === "string" && candidate.length === 71 && DIGEST_PATTERN.test(candidate) ? candidate : null;
  const indexDigest = digest(source.indexDigest);
  const platformDigest = digest(source.platformDigest);
  const configDigest = digest(source.configDigest);
  const rawOciVersion = typeof source.ociVersion === "string" ? source.ociVersion : "";
  const ociVersion = rawOciVersion.length <= 64 && STABLE_UPSTREAM_VERSION_PATTERN.test(rawOciVersion) ? rawOciVersion : null;
  const rawOciRevision = typeof source.ociRevision === "string" && source.ociRevision.length === 40
    ? source.ociRevision.toLowerCase()
    : "";
  const ociRevision = FULL_COMMIT_PATTERN.test(rawOciRevision) ? rawOciRevision : null;
  const ociSource = source.ociSource === OFFICIAL_OCI_SOURCE ? OFFICIAL_OCI_SOURCE : null;
  const checkedAt = isoTimestamp(source.checkedAt);
  const reasons: VerifiedUpdateBlockingReason[] = Array.isArray(source.blockingReasons)
    ? [...new Set(source.blockingReasons.slice(0, 64).filter(
        (item): item is VerifiedUpdateBlockingReason =>
          typeof item === "string" && UPDATE_BLOCKING_REASONS.has(item as VerifiedUpdateBlockingReason),
      ))]
    : [];
  const addReason = (reason: VerifiedUpdateBlockingReason): void => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };

  if (!tag) addReason("candidate.tag-unavailable-or-invalid");
  if (!commit) addReason("candidate.commit-unavailable-or-invalid");
  if (!dockerTag) addReason("candidate.docker-tag-unavailable-or-invalid");
  if (!indexDigest) addReason("candidate.index-digest-unavailable-or-invalid");
  if (!platformDigest) addReason("candidate.platform-digest-unavailable-or-invalid");
  if (!configDigest) addReason("candidate.config-digest-unavailable-or-invalid");
  if (!ociVersion) addReason("candidate.oci-version-unavailable-or-invalid");
  if (!ociRevision) addReason("candidate.oci-revision-unavailable-or-invalid");
  if (!ociSource) addReason("candidate.oci-source-unavailable-or-invalid");
  if (!checkedAt) addReason("candidate.checked-at-unavailable");

  const tagVersion = tag?.slice(1) ?? null;
  const dockerVersion = dockerTagMatch?.[1] ?? null;
  if (tagVersion && (
    (ociVersion && ociVersion !== tagVersion)
    || (dockerVersion && dockerVersion !== tagVersion)
  )) addReason("candidate.version-mismatch");
  if (commit && ociRevision && commit !== ociRevision) addReason("candidate.revision-mismatch");
  if (typeof source.ociSource === "string" && source.ociSource.length > 0 && !ociSource) {
    addReason("candidate.source-mismatch");
  }
  const derivedBlockingReason = classifyVerifiedUpdateBlockingReason(source.blockingReason);
  if (derivedBlockingReason) addReason(derivedBlockingReason);
  if (
    source.installable !== true
    || (typeof source.blockingReason === "string" && source.blockingReason.length > 0)
    || reasons.length > 0
  ) addReason("candidate.verification-failed");

  return {
    tag,
    commit,
    dockerTag,
    indexDigest,
    platformDigest,
    configDigest,
    ociVersion,
    ociRevision,
    ociSource,
    installable: source.installable === true && reasons.length === 0,
    blockingReasons: reasons.slice(0, VERIFIED_UPDATE_BLOCKING_REASONS.length),
    checkedAt,
  };
}

function classifyConversationError(
  status: number | null,
  safeCode: ApiObservationCode | null,
): ConversationFailureV4["errorClass"] {
  if (status === 503) return "service-unavailable";
  if (status === 429) return "rate-limited";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 500) return "service-error";
  if (safeCode === "http.other-4xx") return "other-4xx";
  if (safeCode === "http.other-5xx") return "other-5xx";
  return "unknown";
}

function sanitizeConversationFailure(value: unknown): ConversationFailureV4 | null {
  const source = record(value);
  if (Object.keys(source).length === 0) return null;
  const statusByObservationCode: Record<string, number> = {
    "http.400": 400, "http.401": 401, "http.403": 403, "http.404": 404, "http.405": 405,
    "http.413": 413, "http.422": 422, "http.429": 429, "http.500": 500, "http.503": 503,
  };
  const rawSafeCode = firstDefined(source.safeCode, source.code);
  const safeCode = typeof rawSafeCode === "string" && ALLOWED_OBSERVATION_CODES.has(rawSafeCode)
    ? rawSafeCode as ApiObservationCode
    : null;
  const categoryOnly = safeCode === "http.other-4xx" || safeCode === "http.other-5xx";
  const status = categoryOnly || safeCode === null
    ? null
    : statusByObservationCode[safeCode] ?? null;
  const suppliedHash = source.requestIdHash ?? source.requestIdHmac;
  const existingHash = typeof suppliedHash === "string" && /^(?:sha256|hmac-sha256):[0-9a-f]{64}$/.test(suppliedHash)
    ? suppliedHash
    : null;
  let errorClass = classifyConversationError(status, safeCode);
  if (safeCode === "transport.timeout") errorClass = "timeout";
  else if (safeCode?.startsWith("transport.")) errorClass = "network";
  return {
    observedAt: isoTimestamp(source.observedAt),
    endpointClass: source.endpointClass === "responses" || source.endpoint === "responses" ? "responses" : "unknown",
    httpStatus: status,
    safeCode,
    errorClass,
    requestIdHash: existingHash,
  };
}

function incidentKindForLayer(layer: DiagnosticFaultLayer): string {
  const kinds: Record<DiagnosticFaultLayer, string> = {
    unknown: "diagnosis-unavailable",
    desktop: "desktop-runtime",
    "windows-network": "windows-local-network",
    wsl: "runtime-wsl",
    docker: "runtime-docker",
    compose: "runtime-compose",
    containers: "runtime-containers",
    "service-http": "sub2api-service",
    "auth-ops": "auth-or-ops-api",
    "account-pool": "account-pool",
    "proxy-local": "network-or-proxy",
    "proxy-egress": "network-or-proxy",
    upstream: "upstream-request-quality",
    "update-integrity": "update-integrity",
    "windows-wsl": "runtime-wsl",
    "docker-compose": "runtime-docker-compose",
    "sub2api-service": "sub2api-service",
    authentication: "auth-or-ops-api",
    "client-request": "client-request",
    "proxy-network": "network-or-proxy",
    "upstream-provider": "upstream-request-quality",
    ambiguous: "diagnosis-ambiguous",
  };
  return kinds[layer];
}

function safeGeneratedAt(value: unknown): string {
  return isoTimestamp(value) ?? new Date().toISOString();
}

function sanitizeActions(value: unknown): AllowedRepairActionId[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is AllowedRepairActionId => typeof item === "string" && ALLOWED_ACTIONS.has(item)))].slice(0, ALLOWED_REPAIR_ACTION_IDS.length);
}

function sanitizeMissingEvidence(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => safeCode(item, null, 96)).filter((item): item is string => item !== null))].slice(0, 64);
}

/**
 * Build the authoritative snapshot through structural allowlisting. Unknown
 * properties are discarded, so redaction is a defense in depth rather than the
 * primary privacy boundary.
 */
export function sanitizeDiagnosticSnapshotV4(
  input: unknown,
  options: DiagnosticBundleV4Options = {},
): DiagnosticSnapshotV4 {
  const source = record(input);
  const application = record(source.application);
  const diagnosis = record(source.diagnosis);
  const selfCheckSource = firstDefined(source.selfCheck, source.selfCheckSummary);
  const selfCheck = sanitizeSelfCheck(selfCheckSource);
  const primaryFaultSource = firstDefined(
    source.fault,
    source.primaryFault,
    Object.keys(diagnosis).length ? {
      faultLayer: diagnosis.faultLayer,
      code: diagnosis.faultCode,
      confidence: diagnosis.confidence,
    } : undefined,
    source.faultLayer || source.faultCode ? {
      faultLayer: source.faultLayer,
      code: source.faultCode,
      confidence: source.confidence,
    } : undefined,
    record(selfCheckSource).primaryFault,
  );
  const fault = sanitizeFault(primaryFaultSource);
  const rawTriggerCode = source.triggerCode;
  const triggerCode = typeof rawTriggerCode === "string" && Object.hasOwn(DIAGNOSTIC_TRIGGER_LAYERS, rawTriggerCode)
    ? rawTriggerCode as DiagnosticTriggerCode
    : "diagnostic.manual-export";
  const triggerLayer = DIAGNOSTIC_TRIGGER_LAYERS[triggerCode];
  const appVersion = safeVersion(firstDefined(options.appVersion, application.version, source.appVersion)) ?? "0.0.0-dev";
  const rawProvenance = firstDefined(options.buildProvenance, application.provenance, source.buildProvenance);
  const provenance = resolveBuildProvenance(rawProvenance, {
    expectedVersion: appVersion,
    packaged: options.packaged,
  });
  const setupJournal = sanitizeSetupJournal(firstDefined(source.setupJournal, source.setupJournalSummary));
  const requestQuality = sanitizeRequestQuality(firstDefined(source.requestQuality, source.incident, source.metrics));
  const webSurfaceProperty = ownDataProperty(source, "webSurface");
  const hasWebSurface = webSurfaceProperty.present;
  const webSurface = hasWebSurface ? sanitizeWebSurfaceEvidence(webSurfaceProperty.value) : undefined;
  const verifiedUpdateCandidate = sanitizeVerifiedUpdateCandidate(firstDefined(
    source.verifiedUpdateCandidate,
    source.verifiedRelease,
    source.updateCandidate,
  ));
  const suppliedMissing = sanitizeMissingEvidence(source.missingEvidence);
  const missingEvidence = [...suppliedMissing, ...provenance.missingEvidence];
  if (!selfCheck) missingEvidence.push("self-check.summary");
  if (setupJournal.state === "unavailable") missingEvidence.push("setup-journal.summary");
  if (fault.layer === "unknown") missingEvidence.push("diagnosis.primary-fault");
  if (fault.layer === "update-integrity" && !verifiedUpdateCandidate) {
    missingEvidence.push("update-candidate.verification");
  }
  if (WEB_SURFACE_TRIGGER_CODES.has(triggerCode) && !webSurface) {
    missingEvidence.push("web-surface.snapshot");
  }
  for (const evidenceSource of requestQuality?.missingEvidence ?? []) {
    missingEvidence.push(`request-quality.${evidenceSource}`);
  }
  for (const issue of requestQuality?.collectionIssues ?? []) {
    missingEvidence.push(`request-quality.${issue.source}.${issue.kind}`);
  }

  return {
    schemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
    privacyLevel: DIAGNOSTIC_BUNDLE_PRIVACY_LEVEL,
    generatedAt: safeGeneratedAt(firstDefined(options.generatedAt, source.generatedAt)),
    triggerCode,
    triggerLayer,
    incidentKind: safeCode(firstDefined(source.incidentKind, diagnosis.incidentKind), incidentKindForLayer(fault.layer), 96) ?? incidentKindForLayer(fault.layer),
    reasonCode: safeCode(source.reasonCode, fault.code, 96) ?? fault.code,
    fault,
    application: {
      name: "Sub2API Desktop",
      version: appVersion,
      platform: options.platform === "win32" || options.platform === "linux" || options.platform === "darwin"
        ? options.platform
        : process.platform === "win32" || process.platform === "linux" || process.platform === "darwin"
          ? process.platform
          : "unknown",
      architecture: options.architecture === "x64" || options.architecture === "arm64" || options.architecture === "ia32" || options.architecture === "arm"
        ? options.architecture
        : process.arch === "x64" || process.arch === "arm64" || process.arch === "ia32" || process.arch === "arm"
          ? process.arch
          : "unknown",
      provenance,
    },
    selfCheck,
    setupJournal,
    runtime: sanitizeRuntime(source.runtime),
    ...(hasWebSurface ? { webSurface } : {}),
    conversationFailure: sanitizeConversationFailure(firstDefined(source.conversationFailure, source.observation)),
    accountPool: sanitizeAccountPool(firstDefined(source.accountPool, source.accountHealth)),
    requestQuality,
    verifiedUpdateCandidate,
    missingEvidence: [...new Set(missingEvidence)].slice(0, 96),
    allowedRepairActions: sanitizeActions(firstDefined(
      source.allowedRepairActions,
      source.repairActions,
      source.recommendedActionIds,
      diagnosis.recommendedActionIds,
    )),
    exclusions: {
      chatHistory: true,
      promptsAndResponses: true,
      credentialsAndSessions: true,
      accountDetails: true,
      rawRequestAndErrorBodies: true,
      rawContainerLogs: true,
      localUserPaths: true,
    },
  };
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function reportList(items: readonly string[], empty: string): string[] {
  return items.length ? items.map((item) => `- \`${item}\``) : [`- ${empty}`];
}

function webSurfaceReport(webSurface: WebSurfaceEvidenceV1 | null | undefined): string[] {
  if (webSurface === undefined) return [];
  if (webSurface === null) {
    return [
      "## 网页显示层证据",
      "",
      "- 页面显示证据不可用；不得据此推断 WSL、Docker、账号或上游故障。",
      "- 本报告没有采集网页 URL、DOM 正文、控制台错误、登录信息或本地路径。",
      "",
    ];
  }
  const blocked = webSurface.blockedResourceCounts;
  const frontend = webSurface.frontend;
  return [
    "## 网页显示层证据",
    "",
    `- 显示范围（安全枚举）：\`${webSurface.surface}\``,
    `- 显示状态（安全枚举）：\`${webSurface.state}\``,
    `- 来源类别 / 文档状态：\`${webSurface.originClass}\` / \`${webSurface.readyState}\``,
    `- 网络错误类别 / 进程退出原因：\`${webSurface.netErrorClass}\` / \`${webSurface.processReason}\``,
    `- 页面结构元数据：body=${String(webSurface.bodyPresent)}，元素数量分桶=\`${webSurface.elementCountBucket}\`，首次内容绘制=${String(webSurface.firstContentfulPaintObserved)}`,
    ...(frontend ? [
      `- 前端启动元数据：visibility=\`${frontend.visibilityState}\`，viewportUsable=${String(frontend.viewportUsable)}，appRoot=${String(frontend.appRootPresent)}，frameworkMount=${String(frontend.frameworkMountObserved)}，rootNodes=\`${frontend.appRootNodeCountBucket}\`，rootElements=\`${frontend.appRootElementCountBucket}\`，modules=\`${frontend.moduleScriptCountBucket}\`，sameOriginModules=\`${frontend.sameOriginModuleScriptCountBucket}\`。`,
    ] : []),
    `- 安全策略拦截计数：script=${blocked.script}，xhr=${blocked.xhr}，websocket=${blocked.websocket}，subframe=${blocked.subframe}，other=${blocked.other}`,
    `- 页面恢复阶段 / 结果：\`${webSurface.recoveryStage}\` / \`${webSurface.recoveryResult}\``,
    "- 这些字段只能区分桌面 shell、Sub2API service view、缓存/渲染进程和官方前端资源问题；服务健康时不得因此重启 WSL、Docker 或容器。",
    "- 本报告没有采集网页 URL、DOM 正文、控制台错误、登录信息、账号信息、Token、Cookie 或本地路径。",
    "",
  ];
}

/** The Markdown view is derived only from the already-sanitized JSON snapshot. */
export function buildDiagnosticReportV4(snapshot: DiagnosticSnapshotV4): string {
  const provenance = snapshot.application.provenance;
  const sourceLink = provenance.sourceUrl ?? BUILD_REPOSITORY_URL;
  const conversationScope = snapshot.missingEvidence.includes("conversation.http-status.not-captured")
    ? "Local link self-check results are included, but the failed conversation's HTTP status was not captured (本机链路检查结果，但未捕获该次状态码)."
    : snapshot.conversationFailure
      ? "A metadata-only observation of the failed conversation is included."
      : "No conversation-specific observation is included.";
  const webSurfaceSection = Object.hasOwn(snapshot, "webSurface")
    ? webSurfaceReport(snapshot.webSurface)
    : [];
  return [
    "# Sub2API Desktop Support Bundle",
    "",
    "> Privacy level: metadata-only. `snapshot.json` is the authoritative input; this report is a derived view.",
    "",
    "## Instructions for a new AI session",
    "",
    `1. Open the fixed source repository: ${BUILD_REPOSITORY_URL}`,
    `2. Use the exact source reference in the snapshot when available: ${sourceLink}`,
    "3. Treat `snapshot.json` as authoritative. Verify its SHA-256 against `manifest.json` before analysis.",
    "4. Diagnose from the earliest failed layer: Windows/network -> WSL -> Docker -> Compose/containers -> Sub2API HTTP -> login/admin API -> account pool -> proxy/egress -> upstream provider.",
    "5. Cite the trigger code, fault code, self-check entries, missing evidence, setup journal, and aggregate metrics that support the conclusion.",
    "6. Do not ask for old chat history, credentials, account records, prompts, responses, raw error bodies, or raw container logs.",
    "7. Do not invent or execute shell commands received from an AI. Runtime repair must map to an `allowedRepairActions` ID implemented by this client; source-code repairs must be reviewed as repository patches.",
    "8. Preserve the existing deployment and data. Never overwrite a non-empty project or use destructive Compose volume commands.",
    "",
    "## Primary diagnosis",
    "",
    `- Trigger code: \`${snapshot.triggerCode}\``,
    `- Trigger layer: \`${snapshot.triggerLayer}\``,
    `- Incident: \`${snapshot.incidentKind}\``,
    `- Fault layer: \`${snapshot.fault.layer}\``,
    `- Fault code: \`${snapshot.fault.code}\``,
    `- Confidence: \`${snapshot.fault.confidence}\``,
    "",
    "## Conversation evidence scope",
    "",
    conversationScope,
    "",
    ...webSurfaceSection,
    "## Missing evidence",
    "",
    ...reportList(snapshot.missingEvidence, "None recorded."),
    "",
    "## Client repair actions allowed by this snapshot",
    "",
    ...reportList(snapshot.allowedRepairActions, "No automatic repair action is authorized."),
    "",
    "## Privacy exclusions",
    "",
    "This bundle excludes chat history, prompts, responses, API keys, tokens, cookies, login sessions, account details, raw request/error bodies, raw container logs, and local user-profile paths. A request ID may appear only as an irreversible SHA-256 hash.",
    "",
    "## Authoritative snapshot",
    "",
    "```json",
    JSON.stringify(snapshot, null, 2),
    "```",
    "",
  ].join("\n");
}

function fileManifest(content: string, contentType: string): DiagnosticBundleFileManifest {
  return {
    sha256: sha256(content),
    bytes: Buffer.byteLength(content, "utf8"),
    contentType,
  };
}

/** Prepare the three ZIP-friendly files without touching disk. */
export function buildDiagnosticBundleV4(
  input: unknown,
  options: DiagnosticBundleV4Options = {},
): PreparedDiagnosticBundleV4 {
  const snapshot = sanitizeDiagnosticSnapshotV4(input, options);
  const snapshotJson = json(snapshot);
  const report = buildDiagnosticReportV4(snapshot);
  const manifest: DiagnosticBundleManifestV4 = {
    schemaVersion: 1,
    bundleSchemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
    privacyLevel: DIAGNOSTIC_BUNDLE_PRIVACY_LEVEL,
    authority: "snapshot.json",
    generatedAt: snapshot.generatedAt,
    files: {
      "snapshot.json": fileManifest(snapshotJson, "application/json; charset=utf-8"),
      "report.md": fileManifest(report, "text/markdown; charset=utf-8"),
    },
  };
  const manifestJson = json(manifest);
  return {
    snapshot,
    report,
    manifest,
    files: {
      "snapshot.json": {
        content: snapshotJson,
        sha256: sha256(snapshotJson),
        bytes: Buffer.byteLength(snapshotJson, "utf8"),
      },
      "report.md": {
        content: report,
        sha256: sha256(report),
        bytes: Buffer.byteLength(report, "utf8"),
      },
      "manifest.json": {
        content: manifestJson,
        sha256: sha256(manifestJson),
        bytes: Buffer.byteLength(manifestJson, "utf8"),
      },
    },
  };
}

function bundleTimestamp(value: string): string {
  return value.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z").replace("T", "-");
}

/**
 * Write a self-contained directory that can be zipped without path rewriting.
 * The manifest covers both payload files; the returned result also exposes the
 * SHA-256 of manifest.json (a manifest cannot contain its own file hash).
 */
export async function writeDiagnosticBundleV4(
  outputRoot: string,
  input: unknown,
  options: DiagnosticBundleV4Options = {},
): Promise<WrittenDiagnosticBundleV4> {
  const prepared = buildDiagnosticBundleV4(input, options);
  await fs.mkdir(outputRoot, { recursive: true });
  const prefix = `Sub2API-Desktop-Support-${bundleTimestamp(prepared.snapshot.generatedAt)}-${randomBytes(3).toString("hex")}`;
  const directory = path.join(outputRoot, prefix);
  await fs.mkdir(directory, { recursive: false, mode: 0o700 });
  const snapshotPath = path.join(directory, "snapshot.json");
  const reportPath = path.join(directory, "report.md");
  const manifestPath = path.join(directory, "manifest.json");
  try {
    await Promise.all([
      fs.writeFile(snapshotPath, prepared.files["snapshot.json"].content, { encoding: "utf8", flag: "wx", mode: 0o600 }),
      fs.writeFile(reportPath, prepared.files["report.md"].content, { encoding: "utf8", flag: "wx", mode: 0o600 }),
      fs.writeFile(manifestPath, prepared.files["manifest.json"].content, { encoding: "utf8", flag: "wx", mode: 0o600 }),
    ]);
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    directory,
    snapshotPath,
    reportPath,
    manifestPath,
    sha256: {
      "snapshot.json": prepared.files["snapshot.json"].sha256,
      "report.md": prepared.files["report.md"].sha256,
      "manifest.json": prepared.files["manifest.json"].sha256,
    },
    snapshot: prepared.snapshot,
  };
}

function containedChild(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function readRegularBundleFile(file: string, maximumBytes: number): Promise<string> {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximumBytes) {
    throw new Error("diagnostic-bundle-file-invalid");
  }
  return fs.readFile(file, "utf8");
}

/**
 * Export the exact automatic snapshot instead of rebuilding it from newer state.
 * Only the three v4 allowlisted files are copied, after their derived contents and
 * manifest hashes have been revalidated.
 */
export async function exportAutomaticDiagnosticBundleV4(
  sourceDirectory: string,
  automaticRoot: string,
  outputRoot: string,
): Promise<ExportedDiagnosticBundleV4> {
  const source = path.resolve(sourceDirectory);
  const root = path.resolve(automaticRoot);
  if (!containedChild(root, source) || !/^Sub2API-Desktop-Support-\d{8}-\d{6}Z-[0-9a-f]{6}$/.test(path.basename(source))) {
    throw new Error("automatic-diagnostic-bundle-path-invalid");
  }
  const sourceStat = await fs.lstat(source);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw new Error("automatic-diagnostic-bundle-invalid");
  const entries = (await fs.readdir(source)).sort();
  const expectedEntries = ["manifest.json", "report.md", "snapshot.json"];
  if (entries.length !== expectedEntries.length || entries.some((entry, index) => entry !== expectedEntries[index])) {
    throw new Error("automatic-diagnostic-bundle-files-invalid");
  }

  const [snapshotContent, reportContent, manifestContent] = await Promise.all([
    readRegularBundleFile(path.join(source, "snapshot.json"), 2 * 1024 * 1024),
    readRegularBundleFile(path.join(source, "report.md"), 3 * 1024 * 1024),
    readRegularBundleFile(path.join(source, "manifest.json"), 128 * 1024),
  ]);
  let parsedSnapshot: DiagnosticSnapshotV4;
  let parsedManifest: DiagnosticBundleManifestV4;
  try {
    parsedSnapshot = JSON.parse(snapshotContent) as DiagnosticSnapshotV4;
    parsedManifest = JSON.parse(manifestContent) as DiagnosticBundleManifestV4;
  } catch {
    throw new Error("automatic-diagnostic-bundle-json-invalid");
  }
  const verifiedSnapshot = sanitizeDiagnosticSnapshotV4(parsedSnapshot, {
    generatedAt: parsedSnapshot.generatedAt,
    appVersion: parsedSnapshot.application?.version,
    platform: parsedSnapshot.application?.platform,
    architecture: parsedSnapshot.application?.architecture,
    buildProvenance: parsedSnapshot.application?.provenance,
    packaged: parsedSnapshot.application?.provenance?.channel === "release",
  });
  const canonicalSnapshot = json(verifiedSnapshot);
  const canonicalReport = buildDiagnosticReportV4(verifiedSnapshot);
  const expectedManifest: DiagnosticBundleManifestV4 = {
    schemaVersion: 1,
    bundleSchemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
    privacyLevel: DIAGNOSTIC_BUNDLE_PRIVACY_LEVEL,
    authority: "snapshot.json",
    generatedAt: verifiedSnapshot.generatedAt,
    files: {
      "snapshot.json": fileManifest(canonicalSnapshot, "application/json; charset=utf-8"),
      "report.md": fileManifest(canonicalReport, "text/markdown; charset=utf-8"),
    },
  };
  if (
    snapshotContent !== canonicalSnapshot
    || reportContent !== canonicalReport
    || manifestContent !== json(expectedManifest)
    || JSON.stringify(parsedManifest) !== JSON.stringify(expectedManifest)
  ) {
    throw new Error("automatic-diagnostic-bundle-integrity-failed");
  }

  await fs.mkdir(outputRoot, { recursive: true });
  let target = path.join(outputRoot, path.basename(source));
  for (let suffix = 2; await fs.lstat(target).then(() => true).catch(() => false); suffix += 1) {
    target = path.join(outputRoot, `${path.basename(source)}-${suffix}`);
  }
  await fs.mkdir(target, { recursive: false, mode: 0o700 });
  try {
    await Promise.all([
      fs.writeFile(path.join(target, "snapshot.json"), snapshotContent, { encoding: "utf8", flag: "wx", mode: 0o600 }),
      fs.writeFile(path.join(target, "report.md"), reportContent, { encoding: "utf8", flag: "wx", mode: 0o600 }),
      fs.writeFile(path.join(target, "manifest.json"), manifestContent, { encoding: "utf8", flag: "wx", mode: 0o600 }),
    ]);
  } catch (error) {
    await fs.rm(target, { recursive: true, force: true });
    throw error;
  }
  return {
    sourceDirectory: source,
    directory: target,
    snapshotPath: path.join(target, "snapshot.json"),
    reportPath: path.join(target, "report.md"),
    manifestPath: path.join(target, "manifest.json"),
    sha256: {
      "snapshot.json": expectedManifest.files["snapshot.json"].sha256,
      "report.md": expectedManifest.files["report.md"].sha256,
      "manifest.json": sha256(manifestContent),
    },
    snapshot: verifiedSnapshot,
  };
}

export const createDiagnosticBundleV4 = buildDiagnosticBundleV4;
export const exportDiagnosticBundleV4 = writeDiagnosticBundleV4;
/** Names used by the main-process integration layer. */
export const buildSupportBundle = buildDiagnosticBundleV4;
export const writeSupportBundle = writeDiagnosticBundleV4;
