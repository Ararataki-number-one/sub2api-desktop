export interface DesktopSettings {
  schemaVersion: 5;
  setupComplete: boolean;
  distro: string;
  projectDir: string;
  serviceUrl: string;
  networkMode: "direct" | "clash";
  proxyPort: number;
  relayPort: number;
  autoStart: boolean;
  autoLaunchClash: boolean;
  clashPath: string;
  autoCheckUpdates: boolean;
  aggregateRequestDiagnostics: boolean;
  updateManifestUrl: string;
}

export interface RuntimeStatus {
  phase: "idle" | "checking" | "starting" | "ready" | "degraded" | "error" | "updating";
  message: string;
  distro: string;
  projectFound: boolean;
  dockerReady: boolean;
  containerRunning: boolean;
  containerHealth: string;
  gateway: string;
  relayReady: boolean;
  proxyCountry: string;
  networkReachable: boolean;
  serviceReady: boolean;
  image: string;
  imageVersion: string;
  imageRevision: string;
  lockedVersion: string;
  lockedReference: string;
  lockedDigest: string;
  lockedRevision: string;
  updateConsistency: "unknown" | "unlocked" | "consistent" | "mismatch";
  operationWarning: string;
  operationJournalOperation: string;
  operationJournalPhase: string;
  operationJournalBackupPath: string;
  operationJournalSafetyBackupPath: string;
  updatedAt: string;
}

export interface ManagerEvent {
  type: "progress" | "warning" | "error" | "log";
  message: string;
}

export interface ActionResult {
  action: string;
  exitCode: number;
  status: RuntimeStatus;
  events: ManagerEvent[];
  logs: string[];
}

export interface SaveSettingsResult {
  settings: DesktopSettings;
  startup: ActionResult | null;
  preflight: PreflightResult | null;
}

export interface PreflightCheck {
  id: string;
  label: string;
  status: "ready" | "warning" | "error" | "skipped";
  detail: string;
  remedy?: string;
  remediationActionIds?: EnvironmentInstallActionId[];
}

export type EnvironmentInstallActionId =
  | "open-wsl-install"
  | "open-docker-engine-install"
  | "open-docker-compose-install"
  | "open-docker-postinstall"
  | "open-clash-install"
  | "open-wsl-systemd-guide"
  | "install-apt-runtime-tools"
  | "install-apt-clash-tools";

export interface EnvironmentCapabilityAssessment {
  state: "ready" | "blocked" | "not-required";
  available: boolean;
  required: boolean;
  blockingCheckIds: string[];
}

export interface EnvironmentCapabilities {
  runExisting: EnvironmentCapabilityAssessment;
  provision: EnvironmentCapabilityAssessment;
  clash: EnvironmentCapabilityAssessment;
  update: EnvironmentCapabilityAssessment;
  diagnose: EnvironmentCapabilityAssessment;
}

export interface PreflightResult {
  policyVersion: 1;
  distroId: "ubuntu" | "debian" | "unknown";
  ready: boolean;
  canProvision: boolean;
  checks: PreflightCheck[];
  capabilities: EnvironmentCapabilities;
}

export interface EnvironmentActionResult {
  actionId: EnvironmentInstallActionId;
  kind: "openOfficialUrl" | "visibleWslTool";
  launched: boolean;
  exitCode: number | null;
  restart: "none" | "windows-may-be-required" | "distro-may-be-required" | "selected-distro-required";
  message: string;
  preflight: PreflightResult | null;
}

export interface BackupInfo {
  id: string;
  createdAt: string;
  path: string;
  image: string;
  databaseBytes: number;
  restorable: boolean;
  totalBytes: number;
  associatedDigest: string;
  protected: boolean;
  protectionReason: string;
}

export interface BackupCleanupPreview {
  generatedAt: string;
  totalBytes: number;
  removableBytes: number;
  removable: BackupInfo[];
  protectedCount: number;
}

export interface RequestQualityState {
  status: "idle" | "healthy" | "degraded" | "unavailable";
  message: string;
  lastCheckedAt: string;
  incidentKind: "upstream-request-quality";
  window: "5m";
  requestCount: number;
  healthScore: number | null;
  slaPercent: number | null;
  breaches: string[];
  missingEvidence: string[];
  latestReportAvailable: boolean;
}

export type Capability =
  | "desktop-runtime"
  | "windows-service-port"
  | "wsl-distribution"
  | "wsl-command"
  | "docker-cli"
  | "docker-daemon"
  | "docker-compose"
  | "compose-project"
  | "postgres-container"
  | "redis-container"
  | "sub2api-container"
  | "sub2api-health"
  | "ops-session"
  | "ops-api"
  | "account-pool"
  | "clash-port"
  | "proxy-relay"
  | "proxy-egress"
  | "upstream-quality"
  | "github-release"
  | "docker-image"
  | "update-lock";

export type FaultLayer =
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
  | "update-integrity";

export type RecoveryPolicy =
  | "none"
  | "safe-local-recovery"
  | "report-only"
  | "manual-recovery";

export type SelfCheckDepth = "quick" | "full";

export type SelfCheckStatus =
  | "pending"
  | "running"
  | "pass"
  | "warning"
  | "fail"
  | "unavailable"
  | "skipped";

export interface SelfCheckCheck {
  id: string;
  capability: Capability;
  faultLayer: FaultLayer;
  status: SelfCheckStatus;
  code: string;
  summary: string;
  source: string;
  depth: SelfCheckDepth;
  dependsOn: string[];
  blocksDependents: boolean;
  recoveryPolicy: RecoveryPolicy;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface SelfCheckPrimaryFault {
  checkId: string;
  capability: Capability;
  faultLayer: FaultLayer;
  status: "warning" | "fail" | "unavailable";
  code: string;
  confidence: "low" | "medium" | "high";
}

export interface SelfCheckRun {
  schemaVersion: 1;
  id: string;
  depth: SelfCheckDepth;
  status: "healthy" | "degraded" | "failed" | "unavailable" | "cancelled";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: SelfCheckCheck[];
  primaryFault: SelfCheckPrimaryFault | null;
  primaryFaultLayer: FaultLayer | null;
  confidence: "none" | "low" | "medium" | "high";
  recoveryPolicy: RecoveryPolicy;
  automaticRecoveryAllowed: boolean;
}

export interface SelfCheckProgress {
  runId: string;
  depth: SelfCheckDepth;
  check: SelfCheckCheck;
}

export interface AccountHealthSnapshot extends Record<string, unknown> {
  schemaVersion: 1;
  privacyLevel: "counts-only";
  observedAt: string;
  selfCheckId: string;
  total: number;
  active: number;
  activeAndSchedulable: number;
  error: number;
  expired: number;
  rateLimited: number;
  overloaded: number;
  tempUnschedulable: number;
  quotaExhausted: number;
  concurrencySaturated: number;
}

export interface DiagnosticReportResult {
  path: string;
  source: "automatic" | "current";
}

export interface BootstrapData {
  appVersion: string;
  settings: DesktopSettings;
  status: RuntimeStatus;
  serviceVisible: boolean;
  safeTestMode: boolean;
  firstRun: boolean;
  settingsRecovered: boolean;
  distros: string[];
  clientUpdateConfigured: boolean;
  clientUpdateSource: "custom" | "embedded" | "none";
  clientSelfUpdateEnabled: false;
  requestQuality: RequestQualityState;
  preflight: PreflightResult | null;
  lastSelfCheck: SelfCheckRun | null;
  accountHealth: AccountHealthSnapshot | null;
}

export interface OfficialReleaseInfo {
  tag: string;
  version: string;
  url: string;
  publishedAt: string;
  repository: "Wei-Shaw/sub2api";
}

export interface VerifiedUpstreamRelease extends OfficialReleaseInfo {
  commit: string;
  dockerTag: string;
  dockerReference: string;
  indexDigest: string;
  platformDigest: string;
  configDigest: string;
  ociVersion: string;
  ociRevision: string;
  ociSource: string;
  installable: boolean;
  blockingReason: string;
}

export type { IncidentSnapshotV2 } from "./ops-metrics-service.js";

export interface UpdateManifest {
  version: string;
  url: string;
  sha256: string;
  notes?: string;
  keyId?: string;
  signature?: string;
}
