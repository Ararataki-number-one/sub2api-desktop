import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const journalModule = await import(pathToFileURL(path.join(compiledRoot, "setup-journal.js")).href);
const orchestratorModule = await import(pathToFileURL(path.join(compiledRoot, "setup-orchestrator.js")).href);
const { SetupJournalStore } = journalModule;
const { ManagedSetupEnvironment, SetupOrchestrator } = orchestratorModule;

const target = { distro: "ubuntu-24.04", networkMode: "direct" };
const installId = "11111111-1111-4111-8111-111111111111";
const registrationId = "22222222-2222-4222-8222-222222222222";
const replacementRegistrationId = "33333333-3333-4333-8333-333333333333";

function fakeEnvironment(initial = {}) {
  const runtimeInitiallyReady = initial.wslInstalled === true;
  const state = {
    windowsSupported: true, wslFeaturesReady: runtimeInitiallyReady, wslInstalled: runtimeInitiallyReady,
    wslRuntimeReady: runtimeInitiallyReady, wslVersionSupported: runtimeInitiallyReady,
    wslVersion: runtimeInitiallyReady ? "2.4.13.0" : null,
    windowsRebootPending: true, firmwareVirtualizationEnabled: true, slatSupported: true,
    hypervisorPresent: runtimeInitiallyReady, systemDriveFreeBytes: 10 * 1024 ** 3,
    userDataDriveFreeBytes: 10 * 1024 ** 3, windowsPrerequisiteBlockingCodes: [], distroListAvailable: true,
    distroInstalled: false, managedDistroOwned: false,
    distroInitialized: false, systemdConfigured: false, systemdRunning: false, baseToolsReady: false,
    dockerEngineReady: false, dockerUserConfigured: false, dockerReady: false, networkReady: false,
    projectState: "empty", servicesReady: false, accountReady: false, ...initial,
  };
  const calls = [];
  return {
    state,
    calls,
    inspect: async () => ({ ...state }),
    execute: async (action) => {
      calls.push(action);
      const mapping = {
        "install-managed-distro": "distroInstalled", "initialize-distro": "distroInitialized",
        "enable-systemd": "systemdConfigured", "restart-distro": "systemdRunning", "install-base-tools": "baseToolsReady",
        "install-docker-engine": "dockerEngineReady", "configure-docker-user": "dockerUserConfigured",
        "start-and-verify-docker": "dockerReady", "verify-network": "networkReady", "provision-sub2api": "projectState",
        "verify-services": "servicesReady",
      };
      const key = mapping[action];
      if (action === "enable-wsl") {
        state.wslFeaturesReady = true;
      } else if (action === "update-wsl") {
        state.wslInstalled = true;
        state.wslRuntimeReady = true;
        state.wslVersionSupported = true;
        state.wslVersion = "2.4.13.0";
        state.hypervisorPresent = true;
      } else if (action === "install-managed-distro") {
        state.distroInstalled = true;
        state.managedDistroOwned = true;
      } else if (key === "projectState") state.projectState = "managed";
      else if (key) state[key] = true;
      return { accepted: true };
    },
  };
}

async function createOrchestrator(environment, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-setup-orchestrator-"));
  return new SetupOrchestrator({ journalStore: new SetupJournalStore(directory), environment, ...options });
}

function windowsInventory(overrides = {}) {
  return {
    windowsSupported: true,
    windowsBuild: 26100,
    architectureSupported: true,
    wslFeatureEnabled: true,
    virtualMachinePlatformEnabled: true,
    wslFeaturesReady: true,
    wslInstalled: true,
    wslRuntimeReady: true,
    wslVersionSupported: true,
    wslVersion: "2.4.13.0",
    windowsRebootPending: false,
    firmwareVirtualizationEnabled: true,
    slatSupported: true,
    hypervisorPresent: true,
    systemDriveFreeBytes: 10 * 1024 ** 3,
    userDataDriveFreeBytes: 10 * 1024 ** 3,
    blockingCodes: [],
    distroListAvailable: true,
    managedDistroInstalled: false,
    managedDistroRegistrationStatus: "absent",
    managedDistroRegistrationId: "",
    ...overrides,
  };
}

function readyWslObservation() {
  return {
    available: true,
    distroId: "ubuntu",
    distroVersion: "24.04",
    initialized: true,
    systemdConfigured: true,
    systemdRunning: true,
    baseToolsReady: true,
    dockerEngineReady: true,
    dockerUserConfigured: true,
    dockerReady: true,
    networkReady: true,
    ownershipMatches: true,
  };
}

function wslAction(actionId, overrides = {}) {
  const observation = { ...readyWslObservation(), ...overrides };
  return {
    actionId,
    accepted: observation.ownershipMatches,
    restartRequired: false,
    observation,
    ...(observation.ownershipMatches ? {} : { failureCode: "managed-distro-ownership-marker-mismatch" }),
  };
}

const readyProject = { projectState: "managed", servicesReady: true, accountReady: true };

test("setup resumes after Windows reboot and then waits for account configuration", async () => {
  const environment = fakeEnvironment();
  const orchestrator = await createOrchestrator(environment);
  const first = await orchestrator.run(target);
  assert.equal(first.outcome, "waiting-reboot");
  assert.deepEqual(environment.calls, ["enable-wsl"]);
  environment.state.windowsRebootPending = false;
  const second = await orchestrator.run(target);
  assert.equal(second.outcome, "waiting-account");
  assert.ok(environment.calls.indexOf("update-wsl") < environment.calls.indexOf("install-managed-distro"));
  assert.equal(second.journal.steps.find((entry) => entry.id === "update-wsl").status, "succeeded");
  assert.ok(environment.calls.includes("install-docker-engine"));
  environment.state.accountReady = true;
  const third = await orchestrator.run(target);
  assert.equal(third.outcome, "ready");
  assert.equal(third.journal.state, "ready");
});

test("a stable Windows prerequisite blocker stops setup before any elevated action", async () => {
  const environment = fakeEnvironment({
    windowsRebootPending: false,
    windowsPrerequisiteBlockingCodes: ["firmware-virtualization-disabled"],
  });
  const orchestrator = await createOrchestrator(environment);
  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.currentStep, "check-windows");
  assert.equal(result.journal.lastFailure.code, "firmware-virtualization-disabled");
  assert.equal(result.journal.lastFailure.retryable, false);
  assert.deepEqual(environment.calls, []);
});

test("a supported WSL runtime still performs the pinned update step exactly once", async () => {
  const environment = fakeEnvironment({
    windowsRebootPending: false,
    wslInstalled: true,
    distroInstalled: true,
    managedDistroOwned: true,
    distroInitialized: true,
    systemdConfigured: true,
    systemdRunning: true,
    baseToolsReady: true,
    dockerEngineReady: true,
    dockerUserConfigured: true,
    dockerReady: true,
    networkReady: true,
    projectState: "managed",
    servicesReady: true,
    accountReady: true,
  });
  const orchestrator = await createOrchestrator(environment);
  assert.equal((await orchestrator.run(target)).outcome, "ready");
  assert.deepEqual(environment.calls, ["update-wsl"]);
  assert.equal((await orchestrator.run(target)).outcome, "ready");
  assert.deepEqual(environment.calls, ["update-wsl"]);
});

test("a readable WSL version never masks a rejected pinned update command", async () => {
  const environment = fakeEnvironment({
    windowsRebootPending: false,
    wslInstalled: true,
  });
  environment.execute = async (action) => {
    environment.calls.push(action);
    assert.equal(action, "update-wsl");
    return { accepted: false, failureCode: "wsl-update-failed" };
  };
  const orchestrator = await createOrchestrator(environment);
  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.currentStep, "update-wsl");
  assert.equal(result.journal.lastFailure.code, "wsl-update-failed");
  assert.equal(result.journal.steps.find((entry) => entry.id === "update-wsl").status, "failed");
  assert.deepEqual(environment.calls, ["update-wsl"]);
});

test("non-empty foreign projects are never passed to the provision action", async () => {
  const environment = fakeEnvironment({ windowsRebootPending: false, projectState: "foreign-nonempty" });
  const orchestrator = await createOrchestrator(environment);
  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "existing-project-not-managed");
  assert.equal(environment.calls.includes("provision-sub2api"), false);
});

test("a failed action is retryable and a later run re-checks its postcondition", async () => {
  const environment = fakeEnvironment({ windowsRebootPending: false });
  let failOnce = true;
  const execute = environment.execute;
  environment.execute = async (action) => {
    if (action === "install-base-tools" && failOnce) {
      failOnce = false;
      environment.calls.push(action);
      return { accepted: false, failureCode: "base-package-install-failed" };
    }
    return execute(action);
  };
  const orchestrator = await createOrchestrator(environment);
  const first = await orchestrator.run(target);
  assert.equal(first.outcome, "blocked");
  assert.equal(first.journal.lastFailure.retryable, true);
  const second = await orchestrator.run(target);
  assert.equal(second.outcome, "waiting-account");
  assert.ok(environment.calls.filter((action) => action === "install-base-tools").length >= 2);
});

test("a verified WSL direct failure persists the one-way automatic Clash fallback in the journal", async () => {
  const environment = fakeEnvironment({
    windowsRebootPending: false,
    wslInstalled: true,
    distroInstalled: true,
    managedDistroOwned: true,
    distroInitialized: true,
    systemdConfigured: true,
    systemdRunning: true,
    baseToolsReady: true,
    dockerEngineReady: true,
    dockerUserConfigured: true,
    dockerReady: true,
    networkReady: false,
    projectState: "managed",
    servicesReady: true,
    accountReady: true,
  });
  const observedModes = [];
  const persistedModes = [];
  environment.inspect = async (activeTarget) => {
    observedModes.push(activeTarget.networkMode);
    return { ...environment.state };
  };
  environment.execute = async (action) => {
    environment.calls.push(action);
    if (action === "update-wsl") return { accepted: true };
    assert.equal(action, "verify-network");
    environment.state.networkReady = true;
    return {
      accepted: true,
      effectiveNetworkMode: "clash",
      automaticNetworkFallback: true,
      directNetworkFailureCode: "network-dns-failed",
    };
  };
  const orchestrator = await createOrchestrator(environment, {
    onNetworkModeChanged: async (mode) => persistedModes.push(mode),
  });
  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "ready");
  assert.equal(result.journal.target.networkMode, "clash");
  assert.deepEqual(observedModes, ["direct", "direct", "clash"]);
  assert.deepEqual(persistedModes, ["clash"]);

  // A crash can leave settings on direct after the journal was already fsynced as Clash.
  const resumed = await orchestrator.run(target);
  assert.equal(resumed.outcome, "ready");
  assert.equal(resumed.journal.target.networkMode, "clash");
});

test("setup reports every persisted transition without letting UI failures interrupt setup", async () => {
  const environment = fakeEnvironment({
    windowsRebootPending: false,
    wslInstalled: true,
    distroInstalled: true,
    managedDistroOwned: true,
    distroInitialized: true,
    systemdConfigured: true,
    systemdRunning: true,
    baseToolsReady: true,
    dockerEngineReady: true,
    dockerUserConfigured: true,
    dockerReady: true,
    networkReady: true,
    projectState: "managed",
    servicesReady: false,
    accountReady: true,
  });
  const transitions = [];
  const orchestrator = await createOrchestrator(environment, {
    onProgress: (journal) => {
      transitions.push({ revision: journal.revision, state: journal.state, currentStep: journal.currentStep });
      if (transitions.length === 2) throw new Error("renderer unavailable");
    },
  });

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "ready");
  assert.ok(transitions.length >= 3);
  assert.equal(transitions[0].revision, 0);
  assert.equal(transitions.at(-1).state, "ready");
  assert.equal(transitions.at(-1).currentStep, "ready");
  assert.ok(transitions.some((transition) => transition.state === "running" && transition.currentStep === "verify-services"));
  assert.ok(transitions.every((transition, index) => index === 0 || transition.revision > transitions[index - 1].revision));
});

test("a close request pauses only after the current action and its journal transition are saved", async () => {
  const environment = fakeEnvironment({
    windowsRebootPending: false,
    wslFeaturesReady: true,
    wslInstalled: true,
    wslRuntimeReady: true,
    wslVersionSupported: true,
    wslVersion: "2.4.13.0",
    hypervisorPresent: true,
    distroInstalled: true,
    managedDistroOwned: true,
    distroInitialized: true,
    systemdConfigured: true,
    systemdRunning: true,
    baseToolsReady: true,
    dockerEngineReady: true,
    dockerUserConfigured: true,
    dockerReady: true,
    networkReady: true,
    projectState: "managed",
    servicesReady: false,
    accountReady: true,
  });
  let closeRequested = false;
  const originalExecute = environment.execute;
  environment.execute = async (action) => {
    const result = await originalExecute(action);
    if (action === "verify-services") closeRequested = true;
    return result;
  };
  const orchestrator = await createOrchestrator(environment, { shouldPause: () => closeRequested });

  const paused = await orchestrator.run(target);
  assert.equal(paused.outcome, "paused");
  assert.equal(paused.journal.state, "running");
  assert.equal(paused.journal.steps.find((step) => step.id === "verify-services").status, "succeeded");

  closeRequested = false;
  const resumed = await orchestrator.run(target);
  assert.equal(resumed.outcome, "ready");
});

test("an invalid distro lock is a non-retryable safety blocker", async () => {
  const environment = fakeEnvironment({
    windowsRebootPending: false,
    wslFeaturesReady: true,
    wslInstalled: true,
    wslRuntimeReady: true,
    wslVersionSupported: true,
    wslVersion: "2.4.13.0",
    hypervisorPresent: true,
    distroInstalled: true,
    managedDistroOwned: true,
  });
  environment.execute = async (action) => {
    environment.calls.push(action);
    return { accepted: false, failureCode: "setup-lock-unavailable" };
  };
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "setup-lock-unavailable");
  assert.equal(result.journal.lastFailure.retryable, false);
});

test("enable-wsl restart requirement pauses setup even before Windows exposes a pending-reboot key", async () => {
  const environment = fakeEnvironment({ windowsRebootPending: false });
  environment.execute = async (action) => {
    environment.calls.push(action);
    if (action === "enable-wsl") return { accepted: true, restartRequired: true };
    throw new Error(`unexpected action ${action}`);
  };
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "waiting-reboot");
  assert.equal(result.journal.state, "waiting-reboot");
  assert.equal(result.journal.rebootRequired, true);
  assert.equal(result.journal.lastFailure, undefined);
});

test("enable-wsl waits for reboot when WSL is installed but its distro list is not ready yet", async () => {
  const environment = fakeEnvironment({ windowsRebootPending: false, distroListAvailable: false });
  environment.execute = async (action) => {
    environment.calls.push(action);
    assert.equal(action, "enable-wsl");
    environment.state.wslFeaturesReady = true;
    environment.state.windowsRebootPending = true;
    return { accepted: true, restartRequired: true };
  };
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "waiting-reboot");
  assert.equal(result.journal.state, "waiting-reboot");
  assert.equal(result.journal.rebootRequired, true);
  assert.equal(result.journal.steps.find((entry) => entry.id === "enable-wsl").status, "succeeded");
  assert.equal(result.journal.lastFailure, undefined);
});

test("a cancelled WSL elevation is reported instead of being mistaken for a reboot", async () => {
  const environment = fakeEnvironment({ windowsRebootPending: false });
  environment.execute = async (action) => {
    environment.calls.push(action);
    return { accepted: false, restartRequired: true, failureCode: "uac-cancelled" };
  };
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.rebootRequired, false);
  assert.equal(result.journal.lastFailure.code, "uac-cancelled");
  assert.equal(result.journal.lastFailure.retryable, true);
});

test("an existing same-name distro is blocked before any WSL or project operation when not owned", async () => {
  let wslCalls = 0;
  let projectCalls = 0;
  let windowsActions = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory({
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: registrationId,
      }),
      execute: async () => { windowsActions += 1; return { accepted: true, restartMayBeRequired: false }; },
    },
    wsl: {
      probe: async () => { wslCalls += 1; return readyWslObservation(); },
      execute: async () => { wslCalls += 1; return { accepted: true }; },
      claimOwnership: async () => { wslCalls += 1; return wslAction("claim-ownership"); },
      verifyOwnership: async () => { wslCalls += 1; return wslAction("verify-ownership"); },
      terminate: async () => { wslCalls += 1; return true; },
    },
    getManagedDistroClaim: () => ({ state: "unclaimed", installId: "", registrationId: "" }),
    beginManagedDistroClaim: async () => { throw new Error("must not claim"); },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { projectCalls += 1; return readyProject; },
    provisionSub2Api: async () => { throw new Error("must not provision"); },
    verifyServices: async () => { throw new Error("must not verify"); },
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "existing-managed-distro-not-owned");
  assert.equal(result.journal.lastFailure.retryable, false);
  assert.equal(wslCalls, 0);
  assert.equal(projectCalls, 0);
  assert.equal(windowsActions, 0);
});

test("an unavailable distro list blocks retryably without claiming ownership", async () => {
  let claims = 0;
  let wslCalls = 0;
  let projectCalls = 0;
  let windowsActions = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory({ distroListAvailable: false }),
      execute: async () => { windowsActions += 1; return { accepted: true, restartMayBeRequired: false }; },
    },
    wsl: {
      probe: async () => { wslCalls += 1; return readyWslObservation(); },
      execute: async () => { wslCalls += 1; return { accepted: true }; },
      claimOwnership: async () => { wslCalls += 1; return wslAction("claim-ownership"); },
      verifyOwnership: async () => { wslCalls += 1; return wslAction("verify-ownership"); },
      terminate: async () => { wslCalls += 1; return true; },
    },
    getManagedDistroClaim: () => ({ state: "unclaimed", installId: "", registrationId: "" }),
    beginManagedDistroClaim: async () => { claims += 1; return { state: "pending", installId, registrationId: "" }; },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { projectCalls += 1; return readyProject; },
    provisionSub2Api: async () => { throw new Error("must not provision"); },
    verifyServices: async () => { throw new Error("must not verify"); },
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "managed-distro-list-unavailable");
  assert.equal(result.journal.lastFailure.retryable, true);
  assert.equal(claims, 0);
  assert.equal(wslCalls, 0);
  assert.equal(projectCalls, 0);
  assert.equal(windowsActions, 0);
});

test("a new distro is pending before elevation and owned only after GUID and root marker verification", async () => {
  let claim = { state: "unclaimed", installId: "", registrationId: "" };
  let installed = false;
  const order = [];
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory(installed ? {
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: registrationId,
      } : {}),
      execute: async (actionId) => {
        if (actionId === "update-wsl") return { accepted: true, restartMayBeRequired: false };
        assert.equal(actionId, "install-managed-distro");
        assert.equal(claim.state, "pending");
        order.push("windows-install");
        installed = true;
        return { accepted: true, restartMayBeRequired: false };
      },
    },
    wsl: {
      claimOwnership: async (_distro, id) => { assert.equal(id, installId); order.push("marker-claim"); return wslAction("claim-ownership"); },
      verifyOwnership: async (_distro, id) => { assert.equal(id, installId); order.push("marker-verify"); return wslAction("verify-ownership"); },
      probe: async (_distro, id) => { assert.equal(id, installId); order.push("probe"); return readyWslObservation(); },
      execute: async () => { throw new Error("all runtime postconditions are already ready"); },
      terminate: async () => true,
    },
    getManagedDistroClaim: () => ({ ...claim }),
    beginManagedDistroClaim: async () => {
      order.push("begin-pending");
      claim = { state: "pending", installId, registrationId: "" };
      return { ...claim };
    },
    completeManagedDistroClaim: async (id, registration) => {
      assert.equal(id, installId);
      assert.equal(registration, registrationId);
      order.push("complete-owned");
      claim = { state: "owned", installId, registrationId: registration };
    },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { order.push("project"); return readyProject; },
    provisionSub2Api: async () => ({ accepted: true }),
    verifyServices: async () => readyProject,
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "ready");
  assert.equal(claim.state, "owned");
  assert.ok(order.indexOf("begin-pending") < order.indexOf("windows-install"));
  assert.ok(order.indexOf("windows-install") < order.indexOf("marker-claim"));
  assert.ok(order.indexOf("marker-verify") < order.indexOf("complete-owned"));
  assert.ok(order.indexOf("complete-owned") < order.indexOf("probe"));
});

test("an owned distro requires both its immutable registration GUID and root marker", async () => {
  let probes = 0;
  let projectCalls = 0;
  let markerChecks = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory({
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: registrationId,
      }),
      execute: async (actionId) => {
        if (actionId === "update-wsl") return { accepted: true, restartMayBeRequired: false };
        throw new Error("must not install");
      },
    },
    wsl: {
      claimOwnership: async () => { throw new Error("must not reclaim"); },
      verifyOwnership: async () => { markerChecks += 1; return wslAction("verify-ownership"); },
      probe: async () => { probes += 1; return readyWslObservation(); },
      execute: async () => ({ accepted: true }),
      terminate: async () => true,
    },
    getManagedDistroClaim: () => ({ state: "owned", installId, registrationId }),
    beginManagedDistroClaim: async () => { throw new Error("must not begin"); },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { projectCalls += 1; return readyProject; },
    provisionSub2Api: async () => ({ accepted: true }),
    verifyServices: async () => readyProject,
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "ready");
  assert.ok(markerChecks >= 1);
  assert.ok(probes >= 1);
  assert.ok(projectCalls >= 1);
});

test("Docker daemon proxy reconciliation requires registration GUID and root marker first", async () => {
  const order = [];
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => {
        order.push("registration");
        return windowsInventory({
          managedDistroInstalled: true,
          managedDistroRegistrationStatus: "unique",
          managedDistroRegistrationId: registrationId,
        });
      },
      execute: async () => { throw new Error("must not run Windows mutation"); },
    },
    wsl: {
      claimOwnership: async () => { throw new Error("must not claim"); },
      verifyOwnership: async () => { order.push("marker"); return wslAction("verify-ownership"); },
      probe: async () => { throw new Error("must not probe"); },
      execute: async (actionId) => {
        order.push(actionId);
        return wslAction(actionId);
      },
      terminate: async () => { throw new Error("must not terminate"); },
    },
    getManagedDistroClaim: () => ({ state: "owned", installId, registrationId }),
    beginManagedDistroClaim: async () => { throw new Error("must not begin"); },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { throw new Error("must not inspect project"); },
    provisionSub2Api: async () => { throw new Error("must not provision"); },
    verifyServices: async () => { throw new Error("must not verify services"); },
  });

  const result = await environment.execute("configure-docker-daemon-proxy", target);
  assert.equal(result.accepted, true);
  assert.deepEqual(order, ["registration", "marker", "configure-docker-daemon-proxy"]);
});

test("Docker daemon proxy reconciliation stops before WSL on registration replacement", async () => {
  let wslCalls = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory({
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: replacementRegistrationId,
      }),
      execute: async () => { throw new Error("must not mutate Windows"); },
    },
    wsl: {
      claimOwnership: async () => { wslCalls += 1; throw new Error("must not claim"); },
      verifyOwnership: async () => { wslCalls += 1; return wslAction("verify-ownership"); },
      probe: async () => { wslCalls += 1; return readyWslObservation(); },
      execute: async () => { wslCalls += 1; return wslAction("configure-docker-daemon-proxy"); },
      terminate: async () => { wslCalls += 1; return true; },
    },
    getManagedDistroClaim: () => ({ state: "owned", installId, registrationId }),
    beginManagedDistroClaim: async () => { throw new Error("must not begin"); },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { throw new Error("must not inspect project"); },
    provisionSub2Api: async () => { throw new Error("must not provision"); },
    verifyServices: async () => { throw new Error("must not verify services"); },
  });

  const result = await environment.execute("configure-docker-daemon-proxy", target);
  assert.equal(result.accepted, false);
  assert.equal(result.failureCode, "managed-distro-registration-mismatch");
  assert.equal(wslCalls, 0);
});

test("a replaced same-name registration is blocked before any WSL or project access", async () => {
  let wslCalls = 0;
  let projectCalls = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory({
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: replacementRegistrationId,
      }),
      execute: async () => { throw new Error("must not install"); },
    },
    wsl: {
      claimOwnership: async () => { wslCalls += 1; return wslAction("claim-ownership"); },
      verifyOwnership: async () => { wslCalls += 1; return wslAction("verify-ownership"); },
      probe: async () => { wslCalls += 1; return readyWslObservation(); },
      execute: async () => { wslCalls += 1; return wslAction("install-base-tools"); },
      terminate: async () => { wslCalls += 1; return true; },
    },
    getManagedDistroClaim: () => ({ state: "owned", installId, registrationId }),
    beginManagedDistroClaim: async () => { throw new Error("must not begin"); },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { projectCalls += 1; return readyProject; },
    provisionSub2Api: async () => { throw new Error("must not provision"); },
    verifyServices: async () => { throw new Error("must not verify"); },
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "managed-distro-registration-mismatch");
  assert.equal(result.journal.lastFailure.retryable, false);
  assert.equal(wslCalls, 0);
  assert.equal(projectCalls, 0);
});

test("a mismatched root marker blocks probing, project inspection, and mutation", async () => {
  let probes = 0;
  let mutations = 0;
  let projectCalls = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory({
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: registrationId,
      }),
      execute: async () => { throw new Error("must not install"); },
    },
    wsl: {
      claimOwnership: async () => { throw new Error("must not reclaim"); },
      verifyOwnership: async () => wslAction("verify-ownership", { ownershipMatches: false }),
      probe: async () => { probes += 1; return readyWslObservation(); },
      execute: async () => { mutations += 1; return wslAction("install-base-tools"); },
      terminate: async () => { mutations += 1; return true; },
    },
    getManagedDistroClaim: () => ({ state: "owned", installId, registrationId }),
    beginManagedDistroClaim: async () => { throw new Error("must not begin"); },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => { projectCalls += 1; return readyProject; },
    provisionSub2Api: async () => { throw new Error("must not provision"); },
    verifyServices: async () => { throw new Error("must not verify"); },
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "managed-distro-ownership-marker-mismatch");
  assert.equal(probes, 0);
  assert.equal(mutations, 0);
  assert.equal(projectCalls, 0);
});

test("UAC cancellation clears pending ownership and cannot claim a later same-name distro", async () => {
  let installed = false;
  let claim = { state: "unclaimed", installId: "", registrationId: "" };
  let windowsActions = 0;
  let wslCalls = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory(installed ? {
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: replacementRegistrationId,
      } : {}),
      execute: async () => { windowsActions += 1; return { accepted: false, restartMayBeRequired: false, failureCode: "uac-cancelled" }; },
    },
    wsl: {
      claimOwnership: async () => { wslCalls += 1; return wslAction("claim-ownership"); },
      verifyOwnership: async () => { wslCalls += 1; return wslAction("verify-ownership"); },
      probe: async () => { wslCalls += 1; return readyWslObservation(); },
      execute: async () => { wslCalls += 1; return wslAction("install-base-tools"); },
      terminate: async () => { wslCalls += 1; return true; },
    },
    getManagedDistroClaim: () => ({ ...claim }),
    beginManagedDistroClaim: async () => { claim = { state: "pending", installId, registrationId: "" }; return { ...claim }; },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async (id) => { assert.equal(id, installId); claim = { state: "unclaimed", installId: "", registrationId: "" }; },
    inspectProject: async () => readyProject,
    provisionSub2Api: async () => ({ accepted: true }),
    verifyServices: async () => readyProject,
  });
  const orchestrator = await createOrchestrator(environment);

  const first = await orchestrator.run(target);
  assert.equal(first.outcome, "blocked");
  assert.equal(first.journal.lastFailure.code, "uac-cancelled");
  assert.equal(claim.state, "unclaimed");
  installed = true;
  const second = await orchestrator.run(target);
  assert.equal(second.outcome, "blocked");
  assert.equal(second.journal.lastFailure.code, "existing-managed-distro-not-owned");
  assert.equal(windowsActions, 1);
  assert.equal(wslCalls, 0);
});

test("install exit 3010 keeps pending claim and resumes safely after reboot", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-setup-reboot-"));
  let afterReboot = false;
  let windowsActions = 0;
  let claim = { state: "unclaimed", installId: "", registrationId: "" };
  let markerClaims = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory(afterReboot ? {
        managedDistroInstalled: true,
        managedDistroRegistrationStatus: "unique",
        managedDistroRegistrationId: registrationId,
      } : {}),
      execute: async (action) => {
        windowsActions += 1;
        return action === "update-wsl"
          ? { accepted: true, restartMayBeRequired: false }
          : { accepted: true, restartMayBeRequired: true };
      },
    },
    wsl: {
      claimOwnership: async () => { markerClaims += 1; return wslAction("claim-ownership"); },
      verifyOwnership: async () => wslAction("verify-ownership"),
      probe: async () => readyWslObservation(),
      execute: async () => ({ accepted: true }),
      terminate: async () => true,
    },
    getManagedDistroClaim: () => ({ ...claim }),
    beginManagedDistroClaim: async () => { claim = { state: "pending", installId, registrationId: "" }; return { ...claim }; },
    completeManagedDistroClaim: async (id, registration) => { claim = { state: "owned", installId: id, registrationId: registration }; },
    clearManagedDistroClaim: async () => { claim = { state: "unclaimed", installId: "", registrationId: "" }; },
    inspectProject: async () => readyProject,
    provisionSub2Api: async () => ({ accepted: true }),
    verifyServices: async () => readyProject,
  });

  const firstOrchestrator = new SetupOrchestrator({ journalStore: new SetupJournalStore(directory), environment });
  const first = await firstOrchestrator.run(target);
  assert.equal(first.outcome, "waiting-reboot");
  assert.equal(first.journal.lastFailure, undefined);
  assert.equal(claim.state, "pending");
  assert.equal(windowsActions, 2);
  assert.equal(markerClaims, 0);

  afterReboot = true;
  const secondOrchestrator = new SetupOrchestrator({ journalStore: new SetupJournalStore(directory), environment });
  const second = await secondOrchestrator.run(target);
  assert.equal(second.outcome, "ready");
  assert.equal(claim.state, "owned");
  assert.equal(claim.registrationId, registrationId);
  assert.equal(windowsActions, 2);
  assert.equal(markerClaims, 1);
  assert.ok(second.journal.revision > first.journal.revision);
});

test("a registration appearing between pending persistence and elevation is treated as a race", async () => {
  let inventoryCalls = 0;
  let claim = { state: "unclaimed", installId: "", registrationId: "" };
  let windowsActions = 0;
  let wslCalls = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => {
        inventoryCalls += 1;
        return windowsInventory(claim.state === "pending" ? {
          managedDistroInstalled: true,
          managedDistroRegistrationStatus: "unique",
          managedDistroRegistrationId: replacementRegistrationId,
        } : {});
      },
      execute: async (actionId) => {
        if (actionId === "update-wsl") return { accepted: true, restartMayBeRequired: false };
        windowsActions += 1;
        return { accepted: true, restartMayBeRequired: false };
      },
    },
    wsl: {
      claimOwnership: async () => { wslCalls += 1; return wslAction("claim-ownership"); },
      verifyOwnership: async () => { wslCalls += 1; return wslAction("verify-ownership"); },
      probe: async () => { wslCalls += 1; return readyWslObservation(); },
      execute: async () => { wslCalls += 1; return wslAction("install-base-tools"); },
      terminate: async () => { wslCalls += 1; return true; },
    },
    getManagedDistroClaim: () => ({ ...claim }),
    beginManagedDistroClaim: async () => { claim = { state: "pending", installId, registrationId: "" }; return { ...claim }; },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { claim = { state: "unclaimed", installId: "", registrationId: "" }; },
    inspectProject: async () => readyProject,
    provisionSub2Api: async () => ({ accepted: true }),
    verifyServices: async () => readyProject,
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "managed-distro-install-race-detected");
  assert.equal(result.journal.lastFailure.retryable, false);
  assert.equal(claim.state, "unclaimed");
  assert.equal(windowsActions, 0);
  assert.equal(wslCalls, 0);
});

test("unavailable registration evidence blocks retryably without WSL access", async () => {
  let wslCalls = 0;
  const environment = new ManagedSetupEnvironment({
    windows: {
      inventory: async () => windowsInventory({ managedDistroRegistrationStatus: "unavailable" }),
      execute: async () => { throw new Error("must not install"); },
    },
    wsl: {
      claimOwnership: async () => { wslCalls += 1; return wslAction("claim-ownership"); },
      verifyOwnership: async () => { wslCalls += 1; return wslAction("verify-ownership"); },
      probe: async () => { wslCalls += 1; return readyWslObservation(); },
      execute: async () => { wslCalls += 1; return wslAction("install-base-tools"); },
      terminate: async () => { wslCalls += 1; return true; },
    },
    getManagedDistroClaim: () => ({ state: "unclaimed", installId: "", registrationId: "" }),
    beginManagedDistroClaim: async () => { throw new Error("must not begin"); },
    completeManagedDistroClaim: async () => { throw new Error("must not complete"); },
    clearManagedDistroClaim: async () => { throw new Error("must not clear"); },
    inspectProject: async () => readyProject,
    provisionSub2Api: async () => ({ accepted: true }),
    verifyServices: async () => readyProject,
  });
  const orchestrator = await createOrchestrator(environment);

  const result = await orchestrator.run(target);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.journal.lastFailure.code, "managed-distro-registration-unavailable");
  assert.equal(result.journal.lastFailure.retryable, true);
  assert.equal(wslCalls, 0);
});
