import type { ManagedDistroId, SetupJournal, SetupJournalSession, SetupJournalStore, SetupJournalTarget, SetupNetworkMode, SetupObservation, SetupStepId, SetupStepRecord } from "./setup-journal.js";
import { SETUP_STEP_IDS } from "./setup-journal.js";
import type { ManagedWslActionResult, ManagedWslInstaller, ManagedWslObservation } from "./managed-wsl-installer.js";
import type { WindowsPrerequisiteActionId, WindowsPrerequisiteInventory, WindowsPrerequisites } from "./windows-prerequisites.js";
import type { ManagedDistroClaim } from "./desktop-settings-schema.js";

export type SetupExecutionActionId =
  | WindowsPrerequisiteActionId
  | "initialize-distro"
  | "enable-systemd"
  | "restart-distro"
  | "install-base-tools"
  | "install-docker-engine"
  | "configure-docker-user"
  | "start-and-verify-docker"
  | "configure-docker-daemon-proxy"
  | "verify-network"
  | "provision-sub2api"
  | "verify-services";

export interface SetupProjectInventory {
  projectState: SetupObservation["projectState"];
  servicesReady: boolean;
  accountReady: boolean;
}

export interface SetupInventory extends SetupProjectInventory {
  windowsSupported: boolean;
  wslFeaturesReady: boolean;
  wslInstalled: boolean;
  wslRuntimeReady: boolean | null;
  wslVersionSupported: boolean | null;
  wslVersion: string | null;
  windowsRebootPending: boolean;
  firmwareVirtualizationEnabled: boolean | null;
  slatSupported: boolean | null;
  hypervisorPresent: boolean | null;
  systemDriveFreeBytes: number | null;
  userDataDriveFreeBytes: number | null;
  windowsPrerequisiteBlockingCodes: string[];
  distroListAvailable: boolean;
  distroInstalled: boolean;
  managedDistroRegistrationStatus: WindowsPrerequisiteInventory["managedDistroRegistrationStatus"];
  managedDistroClaimState: ManagedDistroClaim["state"];
  managedDistroOwned: boolean;
  managedDistroOwnershipFailureCode?: string;
  distroInitialized: boolean;
  systemdConfigured: boolean;
  systemdRunning: boolean;
  baseToolsReady: boolean;
  dockerEngineReady: boolean;
  dockerUserConfigured: boolean;
  dockerReady: boolean;
  networkReady: boolean;
}

export interface SetupActionResult {
  accepted: boolean;
  restartRequired?: boolean;
  failureCode?: string;
  effectiveNetworkMode?: SetupNetworkMode;
  automaticNetworkFallback?: boolean;
  directNetworkFailureCode?: string;
}

export interface SetupEnvironmentAdapter {
  inspect(target: SetupJournalTarget): Promise<SetupInventory>;
  execute(actionId: SetupExecutionActionId, target: SetupJournalTarget): Promise<SetupActionResult>;
}

export interface SetupRunResult {
  outcome: "ready" | "waiting-reboot" | "waiting-account" | "paused" | "blocked";
  journal: SetupJournal;
}

export interface SetupOrchestratorOptions {
  journalStore: SetupJournalStore;
  environment: SetupEnvironmentAdapter;
  maxStepsPerRun?: number;
  onProgress?: (journal: Readonly<SetupJournal>) => void | Promise<void>;
  onNetworkModeChanged?: (mode: SetupNetworkMode) => void | Promise<void>;
  /** A close request is honored only after the current action and its observation are persisted. */
  shouldPause?: () => boolean;
}

const STEP_ORDER = [...SETUP_STEP_IDS];
const STEP_ACTIONS: Partial<Record<SetupStepId, SetupExecutionActionId>> = {
  "enable-wsl": "enable-wsl",
  "update-wsl": "update-wsl",
  "install-managed-distro": "install-managed-distro",
  "initialize-distro": "initialize-distro",
  "enable-systemd": "enable-systemd",
  "restart-distro": "restart-distro",
  "install-base-tools": "install-base-tools",
  "install-docker-engine": "install-docker-engine",
  "configure-docker-user": "configure-docker-user",
  "start-and-verify-docker": "start-and-verify-docker",
  "verify-network": "verify-network",
  "provision-sub2api": "provision-sub2api",
  "verify-services": "verify-services",
};

const NON_RETRYABLE_FAILURES = new Set([
  "unsupported-windows",
  "unsupported-windows-architecture",
  "firmware-virtualization-disabled",
  "slat-not-supported",
  "unsupported-managed-distro",
  "existing-managed-distro-not-owned",
  "managed-distro-ownership-marker-conflict",
  "managed-distro-ownership-marker-invalid",
  "managed-distro-ownership-marker-mismatch",
  "managed-distro-ownership-marker-missing",
  "managed-distro-registration-ambiguous",
  "managed-distro-registration-missing",
  "managed-distro-registration-mismatch",
  "managed-distro-install-race-detected",
  "existing-project-not-managed",
  "setup-runtime-integrity-failed",
  "setup-lock-unavailable",
  "setup-journal-corrupt",
  "settings-generations-unavailable",
  "docker-proxy-config-conflict",
  "docker-proxy-rollback-failed",
]);

function emptyInventory(): SetupInventory {
  return {
    windowsSupported: false,
    wslFeaturesReady: false,
    wslInstalled: false,
    wslRuntimeReady: null,
    wslVersionSupported: null,
    wslVersion: null,
    windowsRebootPending: false,
    firmwareVirtualizationEnabled: null,
    slatSupported: null,
    hypervisorPresent: null,
    systemDriveFreeBytes: null,
    userDataDriveFreeBytes: null,
    windowsPrerequisiteBlockingCodes: [],
    distroListAvailable: false,
    distroInstalled: false,
    managedDistroRegistrationStatus: "unavailable",
    managedDistroClaimState: "unclaimed",
    managedDistroOwned: false,
    distroInitialized: false,
    systemdConfigured: false,
    systemdRunning: false,
    baseToolsReady: false,
    dockerEngineReady: false,
    dockerUserConfigured: false,
    dockerReady: false,
    networkReady: false,
    projectState: "unknown",
    servicesReady: false,
    accountReady: false,
  };
}

function toObservation(inventory: SetupInventory): SetupObservation {
  return {
    windowsSupported: inventory.windowsSupported,
    wslInstalled: inventory.wslInstalled,
    wslRuntimeReady: inventory.wslRuntimeReady,
    wslVersionSupported: inventory.wslVersionSupported,
    wslVersion: inventory.wslVersion,
    windowsRebootPending: inventory.windowsRebootPending,
    firmwareVirtualizationEnabled: inventory.firmwareVirtualizationEnabled,
    slatSupported: inventory.slatSupported,
    hypervisorPresent: inventory.hypervisorPresent,
    systemDriveFreeBytes: inventory.systemDriveFreeBytes,
    userDataDriveFreeBytes: inventory.userDataDriveFreeBytes,
    distroInstalled: inventory.distroInstalled,
    distroInitialized: inventory.distroInitialized,
    systemdConfigured: inventory.systemdConfigured,
    systemdRunning: inventory.systemdRunning,
    baseToolsReady: inventory.baseToolsReady,
    dockerEngineReady: inventory.dockerEngineReady,
    dockerUserConfigured: inventory.dockerUserConfigured,
    dockerReady: inventory.dockerReady,
    networkReady: inventory.networkReady,
    projectState: inventory.projectState,
    servicesReady: inventory.servicesReady,
    accountReady: inventory.accountReady,
  };
}

function isTargetEqual(left: SetupJournalTarget, right: SetupJournalTarget): boolean {
  return left.distro === right.distro && left.networkMode === right.networkMode;
}

function actionFailureCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(error.code)) {
    return error.code;
  }
  return "setup-action-failed";
}

function normalizedFailureCode(value: string | undefined, fallback: string): string {
  return value && /^[a-z][a-z0-9-]{1,63}$/.test(value) ? value : fallback;
}

function managedDistroBlock(inventory: SetupInventory): { code: string; retryable: boolean } | null {
  const runtimeReady = inventory.wslRuntimeReady === true && inventory.wslVersionSupported === true && inventory.wslVersion !== null;
  if (runtimeReady && !inventory.windowsRebootPending && !inventory.distroListAvailable) {
    return { code: "managed-distro-list-unavailable", retryable: true };
  }
  if (runtimeReady && !inventory.windowsRebootPending && inventory.managedDistroOwnershipFailureCode) {
    const code = inventory.managedDistroOwnershipFailureCode;
    return { code, retryable: !NON_RETRYABLE_FAILURES.has(code) };
  }
  if (inventory.distroInstalled && inventory.managedDistroClaimState === "unclaimed") {
    return { code: "existing-managed-distro-not-owned", retryable: false };
  }
  return null;
}

function actionCondition(step: SetupStepId, inventory: SetupInventory): boolean {
  switch (step) {
    case "inventory": return true;
    case "check-windows": return inventory.windowsSupported && inventory.windowsPrerequisiteBlockingCodes.length === 0;
    case "enable-wsl": return inventory.wslFeaturesReady;
    // A restart is only a wait when Windows has actually requested one.
    case "waiting-reboot": return !inventory.windowsRebootPending;
    case "update-wsl": return inventory.wslRuntimeReady === true && inventory.wslVersionSupported === true && inventory.wslVersion !== null;
    case "install-managed-distro": return inventory.distroInstalled && inventory.managedDistroOwned;
    case "initialize-distro": return inventory.distroInitialized;
    case "enable-systemd": return inventory.systemdConfigured;
    case "restart-distro": return inventory.systemdRunning;
    case "install-base-tools": return inventory.baseToolsReady;
    case "install-docker-engine": return inventory.dockerEngineReady;
    case "configure-docker-user": return inventory.dockerUserConfigured;
    case "start-and-verify-docker": return inventory.dockerReady;
    case "verify-network": return inventory.networkReady;
    case "provision-sub2api": return inventory.projectState === "managed";
    case "verify-services": return inventory.servicesReady;
    case "waiting-account": return inventory.accountReady;
    case "ready": return inventory.servicesReady && inventory.accountReady;
  }
}

function step(journal: SetupJournal, id: SetupStepId): SetupStepRecord {
  const value = journal.steps.find((candidate) => candidate.id === id);
  if (!value) throw new Error("setup-journal-step-missing");
  return value;
}

function updateStep(journal: SetupJournal, id: SetupStepId, update: Partial<SetupStepRecord>): SetupJournal {
  return {
    ...journal,
    currentStep: id,
    steps: journal.steps.map((candidate) => candidate.id === id ? { ...candidate, ...update } : candidate),
  };
}

function reconcileSatisfiedSteps(journal: SetupJournal, inventory: SetupInventory): { journal: SetupJournal; changed: boolean } {
  const completedAt = new Date().toISOString();
  let changed = false;
  const steps = journal.steps.map((candidate) => {
    // WSL exposes no trustworthy "already checked for updates" fact. This step is
    // satisfied only by its persisted successful execution, not by version output alone.
    if (candidate.id === "update-wsl") return candidate;
    if (candidate.id === "ready" || !actionCondition(candidate.id, inventory) || candidate.status === "succeeded") return candidate;
    changed = true;
    return {
      ...candidate,
      status: "succeeded" as const,
      completedAt,
      failureCode: undefined,
      waitReason: undefined,
    };
  });
  return { journal: changed ? { ...journal, steps } : journal, changed };
}

function asSetupActionResult(result: SetupActionResult | ManagedWslActionResult): SetupActionResult {
  return {
    accepted: result.accepted,
    ...(result.restartRequired !== undefined ? { restartRequired: result.restartRequired } : {}),
    ...(result.failureCode ? { failureCode: result.failureCode } : {}),
    ...(result.effectiveNetworkMode ? { effectiveNetworkMode: result.effectiveNetworkMode } : {}),
    ...(result.automaticNetworkFallback ? { automaticNetworkFallback: true } : {}),
    ...(result.directNetworkFailureCode ? { directNetworkFailureCode: result.directNetworkFailureCode } : {}),
  };
}

export class SetupOrchestrator {
  private readonly maxStepsPerRun: number;

  constructor(private readonly options: SetupOrchestratorOptions) {
    this.maxStepsPerRun = options.maxStepsPerRun ?? STEP_ORDER.length * 2;
    if (!Number.isSafeInteger(this.maxStepsPerRun) || this.maxStepsPerRun < STEP_ORDER.length) {
      throw new Error("invalid-setup-step-limit");
    }
  }

  async run(target: SetupJournalTarget): Promise<SetupRunResult> {
    return this.options.journalStore.withLock(async (session) => this.runLocked(session, target));
  }

  private async runLocked(session: SetupJournalSession, target: SetupJournalTarget): Promise<SetupRunResult> {
    let journal = await session.load();
    let activeTarget = target;
    if (!journal) {
      journal = await session.create(target);
      await this.reportProgress(journal);
    } else if (!isTargetEqual(journal.target, target)) {
      // If the process stopped between persisting a verified direct-to-Clash fallback and
      // syncing settings, the journal remains the source of truth for this one-way transition.
      if (journal.target.networkMode === "clash" && target.networkMode === "direct" && journal.target.distro === target.distro) {
        activeTarget = journal.target;
      } else {
        throw new Error("setup-target-does-not-match-existing-journal");
      }
    }

    // A blocked journal is intentionally resumable: rerunning performs fresh checks first.
    if (journal.state === "blocked" || journal.state === "waiting-reboot" || journal.state === "waiting-account") {
      journal = { ...journal, state: "running", rebootRequired: false };
      journal = await this.persist(session, journal);
    }

    let inventory: SetupInventory;
    try {
      inventory = await this.options.environment.inspect(activeTarget);
    } catch {
      journal = this.fail(journal, "inventory", "environment-inspection-failed", false);
      journal = await this.persist(session, journal);
      return { outcome: "blocked", journal };
    }
    journal = { ...journal, observation: toObservation(inventory), state: "running", rebootRequired: false };
    journal = updateStep(journal, "inventory", { status: "succeeded", completedAt: new Date().toISOString(), failureCode: undefined, waitReason: undefined });
    journal = await this.persist(session, journal);
    if (this.options.shouldPause?.()) return { outcome: "paused", journal };

    let iterations = 0;
    while (iterations < this.maxStepsPerRun) {
      iterations += 1;
      const ownershipBlock = managedDistroBlock(inventory);
      if (ownershipBlock) {
        journal = this.fail(journal, "install-managed-distro", ownershipBlock.code, ownershipBlock.retryable);
        journal = await this.persist(session, journal);
        return { outcome: "blocked", journal };
      }
      const reconciled = reconcileSatisfiedSteps(journal, inventory);
      journal = reconciled.journal;
      if (reconciled.changed) journal = await this.persist(session, journal);
      const updateWslCompleted = step(journal, "update-wsl").status === "succeeded";
      const next = STEP_ORDER.find((candidate) => {
        if (candidate === "inventory") return false;
        if (candidate === "update-wsl") {
          return !updateWslCompleted || !actionCondition(candidate, inventory);
        }
        return !actionCondition(candidate, inventory);
      });
      if (!next) {
        journal = updateStep(journal, "ready", { status: "succeeded", completedAt: new Date().toISOString(), failureCode: undefined, waitReason: undefined });
        journal = { ...journal, state: "ready", currentStep: "ready", rebootRequired: false, lastFailure: undefined };
        journal = await this.persist(session, journal);
        return { outcome: "ready", journal };
      }

      // A prior crash may have left a step marked running. It is safe to retry because every
      // action has an idempotent postcondition and we check the real state above.
      const current = step(journal, next);
      if (current.status === "running") {
        journal = updateStep(journal, next, { status: "pending", startedAt: undefined });
        journal = await this.persist(session, journal);
      }

      if (next === "waiting-reboot" && inventory.windowsRebootPending) {
        journal = updateStep(journal, next, { status: "waiting", waitReason: "windows-restart", completedAt: undefined });
        journal = { ...journal, state: "waiting-reboot", rebootRequired: true };
        journal = await this.persist(session, journal);
        return { outcome: "waiting-reboot", journal };
      }
      if (next === "waiting-account" && !inventory.accountReady) {
        journal = updateStep(journal, next, { status: "waiting", waitReason: "account-required", completedAt: undefined });
        journal = { ...journal, state: "waiting-account", rebootRequired: false };
        journal = await this.persist(session, journal);
        return { outcome: "waiting-account", journal };
      }
      if (next === "check-windows") {
        const code = normalizedFailureCode(inventory.windowsPrerequisiteBlockingCodes[0], "unsupported-windows");
        journal = this.fail(journal, next, code, !NON_RETRYABLE_FAILURES.has(code));
        journal = await this.persist(session, journal);
        return { outcome: "blocked", journal };
      }
      if (next === "provision-sub2api" && inventory.projectState === "foreign-nonempty") {
        journal = this.fail(journal, next, "existing-project-not-managed", false);
        journal = await this.persist(session, journal);
        return { outcome: "blocked", journal };
      }

      const action = STEP_ACTIONS[next];
      if (!action) {
        journal = this.fail(journal, next, "setup-step-not-implemented", false);
        journal = await this.persist(session, journal);
        return { outcome: "blocked", journal };
      }
      const startedAt = new Date().toISOString();
      journal = updateStep(journal, next, {
        status: "running",
        attempt: current.attempt + 1,
        startedAt,
        completedAt: undefined,
        failureCode: undefined,
        waitReason: undefined,
      });
      journal = { ...journal, currentStep: next, state: "running", lastFailure: undefined };
      journal = await this.persist(session, journal);

      let actionResult: SetupActionResult;
      try {
        actionResult = asSetupActionResult(await this.options.environment.execute(action, activeTarget));
      } catch (error) {
        actionResult = { accepted: false, failureCode: actionFailureCode(error) };
      }

      if (
        actionResult.automaticNetworkFallback === true
        && actionResult.effectiveNetworkMode === "clash"
        && journal.target.networkMode === "direct"
      ) {
        activeTarget = { ...activeTarget, networkMode: "clash" };
        journal = { ...journal, target: activeTarget };
        journal = await this.persist(session, journal);
        try {
          await this.options.onNetworkModeChanged?.("clash");
        } catch {
          journal = this.fail(journal, next, "setup-network-mode-persist-failed", true);
          journal = await this.persist(session, journal);
          return { outcome: "blocked", journal };
        }
      }

      try {
        inventory = await this.options.environment.inspect(activeTarget);
      } catch {
        journal = this.fail(journal, next, "environment-inspection-failed", true);
        journal = await this.persist(session, journal);
        return { outcome: "blocked", journal };
      }
      journal = { ...journal, observation: toObservation(inventory) };

      const windowsRestartAction = next === "enable-wsl" || next === "update-wsl" || next === "install-managed-distro";
      if (windowsRestartAction && actionResult.accepted && (inventory.windowsRebootPending || actionResult.restartRequired)) {
        if (actionCondition(next, inventory)) {
          journal = updateStep(journal, next, { status: "succeeded", completedAt: new Date().toISOString(), failureCode: undefined, waitReason: undefined });
        }
        journal = updateStep(journal, "waiting-reboot", { status: "waiting", waitReason: "windows-restart", completedAt: undefined });
        journal = { ...journal, state: "waiting-reboot", rebootRequired: true };
        journal = await this.persist(session, journal);
        return { outcome: "waiting-reboot", journal };
      }
      // A WSL version already being readable does not prove that this run's
      // pinned update command succeeded. The update step is complete only
      // when Windows accepted the fixed command and the fresh inventory also
      // satisfies the runtime/version postcondition.
      if (actionCondition(next, inventory) && (next !== "update-wsl" || actionResult.accepted)) {
        journal = updateStep(journal, next, { status: "succeeded", completedAt: new Date().toISOString(), failureCode: undefined, waitReason: undefined });
        journal = await this.persist(session, journal);
        if (this.options.shouldPause?.()) return { outcome: "paused", journal };
        continue;
      }
      const explicitActionCode = actionResult.failureCode
        ? normalizedFailureCode(actionResult.failureCode, `${next}-postcondition-failed`)
        : undefined;
      if (!actionResult.accepted && explicitActionCode && NON_RETRYABLE_FAILURES.has(explicitActionCode)) {
        journal = this.fail(journal, next, explicitActionCode, false);
        journal = await this.persist(session, journal);
        return { outcome: "blocked", journal };
      }
      const postActionOwnershipBlock = managedDistroBlock(inventory);
      if (postActionOwnershipBlock) {
        journal = this.fail(journal, "install-managed-distro", postActionOwnershipBlock.code, postActionOwnershipBlock.retryable);
        journal = await this.persist(session, journal);
        return { outcome: "blocked", journal };
      }
      const postconditionCode = next === "update-wsl" ? "wsl-runtime-update-incomplete" : `${next}-postcondition-failed`;
      const code = normalizedFailureCode(actionResult.failureCode, postconditionCode);
      const retryable = !NON_RETRYABLE_FAILURES.has(code);
      journal = this.fail(journal, next, code, retryable);
      journal = await this.persist(session, journal);
      return { outcome: "blocked", journal };
    }

    journal = this.fail(journal, journal.currentStep, "setup-step-limit-exceeded", true);
    journal = await this.persist(session, journal);
    return { outcome: "blocked", journal };
  }

  private async persist(session: SetupJournalSession, journal: SetupJournal): Promise<SetupJournal> {
    const saved = await session.save(journal);
    await this.reportProgress(saved);
    return saved;
  }

  private async reportProgress(journal: SetupJournal): Promise<void> {
    try {
      await this.options.onProgress?.(journal);
    } catch {
      // UI progress reporting must never interrupt an idempotent setup action.
    }
  }

  private fail(journal: SetupJournal, id: SetupStepId, code: string, retryable: boolean): SetupJournal {
    const occurredAt = new Date().toISOString();
    return {
      ...updateStep(journal, id, { status: "failed", completedAt: occurredAt, failureCode: code, waitReason: undefined }),
      state: "blocked",
      currentStep: id,
      rebootRequired: false,
      lastFailure: { step: id, code, retryable, occurredAt },
    };
  }
}

/**
 * Adapter used by the main process. It composes the fixed Windows and WSL executors with
 * callbacks for the already-maintained Sub2API manager. Callbacks return only aggregate state.
 */
export interface ManagedSetupEnvironmentOptions {
  windows: WindowsPrerequisites;
  wsl: ManagedWslInstaller;
  getManagedDistroClaim: () => ManagedDistroClaim;
  beginManagedDistroClaim: () => Promise<ManagedDistroClaim>;
  completeManagedDistroClaim: (installId: string, registrationId: string) => Promise<void>;
  clearManagedDistroClaim: (installId: string) => Promise<void>;
  inspectProject: () => Promise<SetupProjectInventory>;
  provisionSub2Api: () => Promise<SetupActionResult>;
  verifyServices: () => Promise<SetupProjectInventory>;
}

function fromWindowsInventory(value: WindowsPrerequisiteInventory): Pick<SetupInventory,
  | "windowsSupported"
  | "wslFeaturesReady"
  | "wslInstalled"
  | "wslRuntimeReady"
  | "wslVersionSupported"
  | "wslVersion"
  | "windowsRebootPending"
  | "firmwareVirtualizationEnabled"
  | "slatSupported"
  | "hypervisorPresent"
  | "systemDriveFreeBytes"
  | "userDataDriveFreeBytes"
  | "windowsPrerequisiteBlockingCodes"
  | "distroListAvailable"
  | "distroInstalled"
  | "managedDistroRegistrationStatus"
> {
  return {
    windowsSupported: value.windowsSupported,
    wslFeaturesReady: value.wslFeaturesReady,
    wslInstalled: value.wslInstalled,
    wslRuntimeReady: value.wslRuntimeReady,
    wslVersionSupported: value.wslVersionSupported,
    wslVersion: value.wslVersion,
    windowsRebootPending: value.windowsRebootPending,
    firmwareVirtualizationEnabled: value.firmwareVirtualizationEnabled,
    slatSupported: value.slatSupported,
    hypervisorPresent: value.hypervisorPresent,
    systemDriveFreeBytes: value.systemDriveFreeBytes,
    userDataDriveFreeBytes: value.userDataDriveFreeBytes,
    windowsPrerequisiteBlockingCodes: [...value.blockingCodes],
    distroListAvailable: value.distroListAvailable,
    distroInstalled: value.managedDistroInstalled,
    managedDistroRegistrationStatus: value.managedDistroRegistrationStatus,
  };
}

function fromWslObservation(value: ManagedWslObservation): Pick<SetupInventory, "distroInitialized" | "systemdConfigured" | "systemdRunning" | "baseToolsReady" | "dockerEngineReady" | "dockerUserConfigured" | "dockerReady" | "networkReady"> {
  return {
    distroInitialized: value.initialized,
    systemdConfigured: value.systemdConfigured,
    systemdRunning: value.systemdRunning,
    baseToolsReady: value.baseToolsReady,
    dockerEngineReady: value.dockerEngineReady,
    dockerUserConfigured: value.dockerUserConfigured,
    dockerReady: value.dockerReady,
    networkReady: value.networkReady,
  };
}

export class ManagedSetupEnvironment implements SetupEnvironmentAdapter {
  constructor(private readonly options: ManagedSetupEnvironmentOptions) {}

  private registrationFailure(windows: WindowsPrerequisiteInventory): string | undefined {
    if (windows.managedDistroRegistrationStatus === "unavailable") return "managed-distro-registration-unavailable";
    if (windows.managedDistroRegistrationStatus === "ambiguous") return "managed-distro-registration-ambiguous";
    if (windows.managedDistroInstalled && windows.managedDistroRegistrationStatus === "absent") {
      return "managed-distro-registration-missing";
    }
    if (!windows.managedDistroInstalled && windows.managedDistroRegistrationStatus === "unique") {
      return "managed-distro-install-race-detected";
    }
    return undefined;
  }

  private async verifyOwnership(
    target: SetupJournalTarget,
    claim: ManagedDistroClaim,
    windows: WindowsPrerequisiteInventory,
  ): Promise<{ verified: boolean; failureCode?: string }> {
    if (claim.state !== "owned" || !claim.installId) {
      return { verified: false, failureCode: "existing-managed-distro-not-owned" };
    }
    const registrationFailure = this.registrationFailure(windows);
    if (registrationFailure) return { verified: false, failureCode: registrationFailure };
    if (
      windows.managedDistroRegistrationStatus !== "unique"
      || !claim.registrationId
      || windows.managedDistroRegistrationId !== claim.registrationId
    ) {
      return { verified: false, failureCode: "managed-distro-registration-mismatch" };
    }
    try {
      const result = await this.options.wsl.verifyOwnership(target.distro, claim.installId);
      if (result.accepted && result.observation.ownershipMatches) return { verified: true };
      return { verified: false, failureCode: result.failureCode || "managed-distro-ownership-check-unavailable" };
    } catch {
      return { verified: false, failureCode: "managed-distro-ownership-check-unavailable" };
    }
  }

  private async completePendingClaim(
    target: SetupJournalTarget,
    claim: ManagedDistroClaim,
    windows: WindowsPrerequisiteInventory,
  ): Promise<SetupActionResult> {
    if (claim.state !== "pending" || !claim.installId) {
      return { accepted: false, restartRequired: false, failureCode: "managed-distro-pending-claim-missing" };
    }
    const registrationFailure = this.registrationFailure(windows);
    if (registrationFailure) {
      return { accepted: false, restartRequired: false, failureCode: registrationFailure };
    }
    if (windows.managedDistroRegistrationStatus !== "unique" || !windows.managedDistroRegistrationId) {
      return { accepted: false, restartRequired: false, failureCode: "managed-distro-registration-unavailable" };
    }
    let claimed: ManagedWslActionResult;
    try {
      claimed = await this.options.wsl.claimOwnership(target.distro, claim.installId);
    } catch {
      return { accepted: false, restartRequired: false, failureCode: "managed-distro-ownership-marker-write-failed" };
    }
    if (!claimed.accepted || !claimed.observation.ownershipMatches) {
      return {
        accepted: false,
        restartRequired: false,
        failureCode: claimed.failureCode || "managed-distro-ownership-marker-write-failed",
      };
    }
    let verified: ManagedWslActionResult;
    try {
      verified = await this.options.wsl.verifyOwnership(target.distro, claim.installId);
    } catch {
      return { accepted: false, restartRequired: false, failureCode: "managed-distro-ownership-check-unavailable" };
    }
    if (!verified.accepted || !verified.observation.ownershipMatches) {
      return {
        accepted: false,
        restartRequired: false,
        failureCode: verified.failureCode || "managed-distro-ownership-check-unavailable",
      };
    }
    try {
      await this.options.completeManagedDistroClaim(claim.installId, windows.managedDistroRegistrationId);
    } catch {
      return { accepted: false, restartRequired: false, failureCode: "managed-distro-ownership-persist-failed" };
    }
    return { accepted: true, restartRequired: false };
  }

  private async clearPendingClaim(installId: string): Promise<boolean> {
    try {
      await this.options.clearManagedDistroClaim(installId);
      return true;
    } catch {
      return false;
    }
  }

  async inspect(target: SetupJournalTarget): Promise<SetupInventory> {
    const windows = await this.options.windows.inventory(target.distro);
    const claim = this.options.getManagedDistroClaim();
    const registrationFailure = windows.wslRuntimeReady === true && windows.wslVersionSupported === true
      && !windows.windowsRebootPending && windows.distroListAvailable
      ? this.registrationFailure(windows)
      : undefined;
    const ownership: { verified: boolean; failureCode?: string } = windows.distroListAvailable && windows.managedDistroInstalled && claim.state === "owned"
      ? await this.verifyOwnership(target, claim, windows)
      : { verified: false };
    const mayProbeManagedDistro = windows.wslRuntimeReady === true
      && windows.wslVersionSupported === true
      && windows.wslVersion !== null
      && windows.distroListAvailable
      && windows.managedDistroInstalled
      && ownership.verified;
    const wsl = mayProbeManagedDistro
      ? await this.options.wsl.probe(target.distro, claim.installId)
      : undefined;
    const managedDistroOwned = ownership.verified && wsl?.available === true && wsl.ownershipMatches;
    const ownershipFailureCode = registrationFailure
      || (claim.state === "owned" && !windows.managedDistroInstalled ? "managed-distro-registration-missing" : undefined)
      || ownership.failureCode
      || (ownership.verified && !managedDistroOwned ? "managed-distro-ownership-check-unavailable" : undefined);
    const project = managedDistroOwned
      ? await this.options.inspectProject()
      : { projectState: "unknown" as const, servicesReady: false, accountReady: false };
    return {
      ...emptyInventory(),
      ...fromWindowsInventory(windows),
      managedDistroClaimState: claim.state,
      managedDistroOwned,
      ...(ownershipFailureCode ? { managedDistroOwnershipFailureCode: ownershipFailureCode } : {}),
      ...(wsl ? fromWslObservation(wsl) : {}),
      ...project,
    };
  }

  async execute(actionId: SetupExecutionActionId, target: SetupJournalTarget): Promise<SetupActionResult> {
    if (actionId === "install-managed-distro") {
      const inventory = await this.options.windows.inventory(target.distro);
      if (inventory.wslRuntimeReady !== true) {
        return { accepted: false, restartRequired: false, failureCode: "wsl-runtime-not-ready" };
      }
      if (inventory.wslVersionSupported !== true || inventory.wslVersion === null) {
        return { accepted: false, restartRequired: false, failureCode: "wsl-version-unsupported" };
      }
      if (!inventory.distroListAvailable) {
        return { accepted: false, restartRequired: false, failureCode: "managed-distro-list-unavailable" };
      }
      let claim = this.options.getManagedDistroClaim();
      const registrationFailure = this.registrationFailure(inventory)
        || (claim.state === "owned" && !inventory.managedDistroInstalled ? "managed-distro-registration-missing" : undefined);
      if (registrationFailure) {
        return { accepted: false, restartRequired: false, failureCode: registrationFailure };
      }
      if (inventory.managedDistroInstalled) {
        if (claim.state === "pending") return this.completePendingClaim(target, claim, inventory);
        if (claim.state === "owned") {
          const ownership = await this.verifyOwnership(target, claim, inventory);
          return ownership.verified
            ? { accepted: true, restartRequired: false }
            : { accepted: false, restartRequired: false, failureCode: ownership.failureCode || "managed-distro-ownership-check-unavailable" };
        }
        return { accepted: false, restartRequired: false, failureCode: "existing-managed-distro-not-owned" };
      }
      let beganPendingClaim = false;
      if (claim.state !== "pending") {
        try {
          claim = await this.options.beginManagedDistroClaim();
          beganPendingClaim = true;
        } catch {
          return { accepted: false, restartRequired: false, failureCode: "managed-distro-ownership-persist-failed" };
        }
      }
      if (!beganPendingClaim) {
        const cleared = await this.clearPendingClaim(claim.installId);
        return {
          accepted: false,
          restartRequired: false,
          failureCode: cleared ? "managed-distro-install-not-observed" : "managed-distro-claim-clear-failed",
        };
      }
      let preInstall: WindowsPrerequisiteInventory;
      try {
        preInstall = await this.options.windows.inventory(target.distro);
      } catch {
        await this.clearPendingClaim(claim.installId);
        return { accepted: false, restartRequired: false, failureCode: "managed-distro-postclaim-inspection-failed" };
      }
      const preInstallFailure = this.registrationFailure(preInstall);
      if (!preInstall.distroListAvailable || preInstall.managedDistroInstalled || preInstallFailure) {
        const cleared = await this.clearPendingClaim(claim.installId);
        return {
          accepted: false,
          restartRequired: false,
          failureCode: cleared
            ? (preInstallFailure || (preInstall.distroListAvailable ? "managed-distro-install-race-detected" : "managed-distro-list-unavailable"))
            : "managed-distro-claim-clear-failed",
        };
      }
      const result = await this.options.windows.execute(actionId, target.distro);
      if (!result.accepted) {
        const cleared = await this.clearPendingClaim(claim.installId);
        return {
          accepted: false,
          restartRequired: false,
          failureCode: cleared ? (result.failureCode || "windows-action-failed") : "managed-distro-claim-clear-failed",
        };
      }
      if (result.restartMayBeRequired) return { accepted: true, restartRequired: true };
      let postInstall: WindowsPrerequisiteInventory;
      try {
        postInstall = await this.options.windows.inventory(target.distro);
      } catch {
        return { accepted: false, restartRequired: false, failureCode: "managed-distro-postinstall-inspection-failed" };
      }
      if (!postInstall.distroListAvailable) {
        return { accepted: false, restartRequired: false, failureCode: "managed-distro-list-unavailable" };
      }
      if (!postInstall.managedDistroInstalled) {
        const cleared = await this.clearPendingClaim(claim.installId);
        return {
          accepted: false,
          restartRequired: false,
          failureCode: cleared ? "managed-distro-install-not-observed" : "managed-distro-claim-clear-failed",
        };
      }
      return this.completePendingClaim(target, claim, postInstall);
    }
    if (actionId === "enable-wsl" || actionId === "update-wsl") {
      const result = await this.options.windows.execute(actionId, target.distro);
      return { accepted: result.accepted, restartRequired: result.restartMayBeRequired, ...(result.failureCode ? { failureCode: result.failureCode } : {}) };
    }
    const claim = this.options.getManagedDistroClaim();
    let windows: WindowsPrerequisiteInventory;
    try {
      windows = await this.options.windows.inventory(target.distro);
    } catch {
      return { accepted: false, restartRequired: false, failureCode: "managed-distro-registration-unavailable" };
    }
    const ownership = await this.verifyOwnership(target, claim, windows);
    if (!ownership.verified) {
      return { accepted: false, restartRequired: false, failureCode: ownership.failureCode || "managed-distro-ownership-check-unavailable" };
    }
    if (actionId === "restart-distro") {
      const accepted = await this.options.wsl.terminate(target.distro);
      return { accepted, restartRequired: false, ...(accepted ? {} : { failureCode: "distro-restart-failed" }) };
    }
    if (actionId === "provision-sub2api") return this.options.provisionSub2Api();
    if (actionId === "verify-services") {
      const value = await this.options.verifyServices();
      return { accepted: value.servicesReady };
    }
    const result = await this.options.wsl.execute(actionId, target.distro, claim.installId);
    return asSetupActionResult(result);
  }
}
