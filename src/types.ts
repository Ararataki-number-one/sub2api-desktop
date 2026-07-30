export type SetupMode = "managed-wsl" | "existing-wsl";
export type ManagedDistroClaimState = "unclaimed" | "pending" | "owned";
export type SetupStepId =
  | "inventory" | "check-windows" | "enable-wsl" | "waiting-reboot" | "update-wsl"
  | "install-managed-distro" | "initialize-distro" | "enable-systemd" | "restart-distro"
  | "install-base-tools" | "install-docker-engine" | "configure-docker-user"
  | "start-and-verify-docker" | "verify-network" | "provision-sub2api"
  | "verify-services" | "waiting-account" | "ready";
export type SetupPhase = SetupStepId;
export type SetupStepStatus = "pending" | "running" | "waiting-reboot" | "waiting-user" | "succeeded" | "failed" | "skipped";
export interface SetupFailure {
  code: string;
  layer: FaultLayer;
  message: string;
  retryable: boolean;
  requiresReboot: boolean;
  remediationActionIds: string[];
}
export interface SetupStepRecord {
  id: SetupStepId;
  status: SetupStepStatus;
  attempt: number;
  startedAt: string | null;
  finishedAt: string | null;
  message: string;
  failure: SetupFailure | null;
}
export interface SetupJournalV1 {
  schemaVersion: 1;
  id: string;
  mode: SetupMode;
  distro: string;
  projectDir: string;
  createdAt: string;
  updatedAt: string;
  currentStep: SetupStepId;
  status: "idle" | "running" | "waiting-reboot" | "waiting-user" | "failed" | "succeeded" | "cancelled";
  steps: SetupStepRecord[];
  lastFailure: SetupFailure | null;
  ownershipMarker: string;
}
export interface SetupProgress { journal: SetupJournalV1; step: SetupStepRecord; }
export interface ApiObservation {
  availability: "observed" | "unavailable";
  transport: "direct" | "observation-gateway" | "unknown";
  method: "POST" | "unknown";
  routeClass: "responses" | "health" | "unknown";
  statusCode: number | null;
  safeErrorCode: string | null;
  durationMs: number | null;
  ttftMs: number | null;
  streamingStarted: boolean | null;
  retryAfterBucket: "none" | "short" | "long" | "unknown";
  requestIdHmac: string | null;
  observedAt: string | null;
}
export type ConversationFaultLayer = "windows-wsl" | "docker-compose" | "sub2api-service" | "authentication" | "client-request" | "account-pool" | "proxy-network" | "upstream-provider" | "ambiguous";
export interface ConversationFailureDiagnosis {
  schemaVersion: 1;
  incidentId: string;
  incidentKind?: "codex-conversation-failure";
  privacyLevel?: "metadata-only";
  primaryLayer?: FaultLayer | ConversationFaultLayer;
  faultLayer?: ConversationFaultLayer;
  code?: string;
  faultCode?: string;
  confidence: "low" | "medium" | "high";
  noviceTitle?: string;
  noviceExplanation?: string;
  nextStep?: string;
  recoveryPolicy?: RecoveryPolicy;
  observation?: ApiObservation;
  evidenceRefs?: string[];
  ruledOutRefs?: string[];
  remediationActionIds?: string[];
  httpStatus?: number | null;
  http503Kind?: "service" | "account" | "proxy" | "upstream" | "ambiguous" | null;
  summary?: string;
  reasonCodes?: readonly string[];
  recommendedActionIds?: readonly string[];
}
export type RemediationActionId = "run-full-self-check" | "repair-wsl" | "restart-docker-engine" | "restart-sub2api" | "repair-service-binding" | "sign-in-admin" | "review-api-credentials" | "review-api-endpoint" | "reduce-request-size" | "review-account-pool" | "retry-after-backoff" | "retest-proxy" | "switch-network-mode" | "retry-upstream" | "export-support-bundle" | "start-wsl" | "start-docker-daemon" | "start-compose-project" | "rebuild-proxy-relay" | "restart-sub2api-app" | "normalize-local-endpoint" | "regenerate-ccswitch-config" | "rerun-setup";
export interface BuildProvenance {
  appVersion: string;
  repository: string;
  sourceCommit: string;
  releaseTag: string;
  sourceUrl: string;
  releaseUrl: string;
  channel: "stable" | "prerelease" | "development";
  signed: boolean;
}

export interface DesktopSettings {
  schemaVersion: 6;
  setupComplete: boolean;
  setupMode: SetupMode;
  managedDistroClaimState: ManagedDistroClaimState;
  managedDistroInstallId: string;
  managedDistroRegistrationId: string;
  distro: string;
  projectDir: string;
  serviceUrl: string;
  servicePort: number;
  apiGatewayEnabled: boolean;
  apiGatewayPort: number;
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
  postgresRunning: boolean;
  postgresHealth: string;
  redisRunning: boolean;
  redisHealth: string;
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
  setupPhase?: SetupStepId;
  setupMessage?: string;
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

export interface WebSurfaceUiState {
  surface: "service-view";
  state: "idle" | "loading" | "ready" | "recovering" | "blank" | "failed";
  failureCode: string | null;
  recoveryAttempt: number;
  canRecover: boolean;
  updatedAt: string;
}

export interface WebSurfaceRecoveryResult {
  recovered: boolean;
  state: WebSurfaceUiState;
}

export interface BootstrapData {
  appVersion: string;
  settings: DesktopSettings;
  status: RuntimeStatus;
  serviceVisible: boolean;
  webSurface: WebSurfaceUiState;
  safeTestMode: boolean;
  firstRun: boolean;
  settingsRecovered: boolean;
  settingsIntegrityState: "healthy" | "backup-recovered" | "generations-unavailable";
  distros: string[];
  clientUpdateConfigured: boolean;
  clientUpdateSource: "custom" | "embedded" | "none";
  clientSelfUpdateEnabled: false;
  requestQuality: RequestQualityState;
  preflight: PreflightResult | null;
  lastSelfCheck: SelfCheckRun | null;
  accountHealth: AccountHealthSnapshot | null;
  setupJournal: SetupJournalV1 | null;
  conversationDiagnosis: ConversationFailureDiagnosis | null;
  buildProvenance: BuildProvenance;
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

export interface UpdateManifest {
  version: string;
  url: string;
  sha256: string;
  notes?: string;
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
  | "auto-setup"
  | "resume-setup"
  | "install-wsl"
  | "install-managed-distro"
  | "install-docker-engine"
  | "repair-docker"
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
  | "update-lock"
  | "api-gateway"
  | "api-client-config"
  | "api-route"
  | "api-auth"
  | "api-request"
  | "model-routing"
  | "provider-dispatch";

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
  | "update-integrity"
  | ConversationFaultLayer;

export type RecoveryPolicy = "none" | "safe-local-recovery" | "report-only" | "manual-recovery";
export type SelfCheckDepth = "quick" | "full";
export type SelfCheckStatus = "pending" | "running" | "pass" | "warning" | "fail" | "unavailable" | "skipped";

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

export interface AccountHealthSnapshot {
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

export interface DiagnosticReportResult {
  path: string;
  source: "automatic" | "current";
  format?: "markdown-v3" | "support-bundle-v4";
  reportId?: string;
  sha256?: string;
  archiveSha256?: string;
  bytes?: number;
}

export type DiagnosticReportScope = "latest" | "conversation" | "setup" | "request-quality" | "web-surface";

export interface DesktopBridge {
  bootstrap(): Promise<BootstrapData>;
  listDistros(): Promise<string[]>;
  preflight(settings?: DesktopSettings): Promise<PreflightResult>;
  runSelfCheck(depth: SelfCheckDepth): Promise<SelfCheckRun>;
  runEnvironmentAction(actionId: EnvironmentInstallActionId): Promise<EnvironmentActionResult>;
  setupStatus(): Promise<SetupJournalV1 | null>;
  startSetup(): Promise<SetupJournalV1>;
  resumeSetup(): Promise<SetupJournalV1>;
  runConversationCheck(): Promise<ConversationFailureDiagnosis>;
  saveSettings(settings: DesktopSettings): Promise<SaveSettingsResult>;
  run(action: "status" | "ensure" | "provision" | "repair" | "restart" | "stop" | "update" | "logs"): Promise<ActionResult>;
  exportDiagnosticReport(scope?: DiagnosticReportScope): Promise<DiagnosticReportResult>;
  listBackups(): Promise<BackupInfo[]>;
  previewBackupCleanup(): Promise<BackupCleanupPreview>;
  cleanupBackups(): Promise<ActionResult>;
  restoreBackup(id: string): Promise<ActionResult>;
  setOverlay(visible: boolean): Promise<void>;
  reloadService(): Promise<void>;
  rendererReady(state?: "ready" | "fatal"): Promise<void>;
  safeTestCloseWindow(): Promise<void>;
  recoverServicePage(): Promise<WebSurfaceRecoveryResult>;
  checkOfficialRelease(force?: boolean): Promise<VerifiedUpstreamRelease>;
  recheckRequestQuality(): Promise<RequestQualityState>;
  openDiagnosticDirectory(): Promise<void>;
  openWslHelp(): Promise<void>;
  onStatus(callback: (status: RuntimeStatus) => void): () => void;
  onManagerEvent(callback: (event: ManagerEvent) => void): () => void;
  onViewState(callback: (visible: boolean) => void): () => void;
  onWebSurfaceState(callback: (state: WebSurfaceUiState) => void): () => void;
  onRequestQuality(callback: (state: RequestQualityState) => void): () => void;
  onSelfCheckProgress(callback: (progress: SelfCheckProgress) => void): () => void;
  onSelfCheckResult(callback: (result: SelfCheckRun) => void): () => void;
  onSetupProgress(callback: (progress: SetupProgress) => void): () => void;
  onConversationDiagnosis(callback: (diagnosis: ConversationFailureDiagnosis | null) => void): () => void;
}

declare global {
  interface Window {
    sub2apiDesktop: DesktopBridge;
  }
}
