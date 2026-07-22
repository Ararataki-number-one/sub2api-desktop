import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mainSource = await fs.readFile(path.join(project, "electron", "main.ts"), "utf8");

test("setup renderer uses the fixed novice codebook instead of internal failure prose", () => {
  assert.match(mainSource, /resolveSetupFailure\(step\.failureCode/);
  assert.match(mainSource, /message:\s*failureMessage\(stepFailure\)/);
  assert.doesNotMatch(mainSource, /message:\s*step\.failureCode/);
  assert.doesNotMatch(mainSource, /message:\s*value\.lastFailure\.code/);
  assert.doesNotMatch(mainSource, /remediationActionIds:\s*\["rerun-setup"\]/);
});

test("support bundles use cached WindowsPrerequisites facts and never guess WSL state", () => {
  for (const field of [
    "windowsSupported",
    "firmwareVirtualizationEnabled",
    "slatSupported",
    "hypervisorPresent",
    "wslInstalled",
    "wslRuntimeReady",
    "wslVersionSupported",
    "wslVersion",
    "systemDriveFreeBytes",
    "userDataDriveFreeBytes",
  ]) {
    assert.match(mainSource, new RegExp(`${field}: windowsEvidence\\?\\.${field}`));
  }
  assert.doesNotMatch(mainSource, /wslInstalled:\s*availableDistros\.length/);
  assert.doesNotMatch(mainSource, /wslVersion:\s*2\b/);
  assert.match(mainSource, /windows-prerequisites\.inventory/);
});

test("blocked, corrupt and thrown setup paths persist fixed v4 diagnostic triggers", () => {
  assert.match(mainSource, /persistSetupDiagnostic\("setup\.blocked"(?:,|\))/);
  assert.match(mainSource, /persistSetupDiagnostic\("setup\.journal-corrupt"(?:,|\))/);
  assert.match(mainSource, /persistSetupDiagnostic\("setup\.runtime-error"(?:,|\))/);
  assert.match(mainSource, /runSetupAssistant\(\)\.catch\(\(\) => persistSetupDiagnostic\("setup\.runtime-error"\)/);
  assert.match(mainSource, /loadSetupJournalWithRecovery/);
});

test("unavailable settings generations lock every managed mutation but preserve read-only diagnosis", () => {
  const guardStart = mainSource.indexOf("function assertManagedMutationsAllowed");
  const guardEnd = mainSource.indexOf("async function persistSetupDiagnostic", guardStart);
  assert.ok(guardStart >= 0 && guardEnd > guardStart, "settings mutation guard is missing");
  const guard = mainSource.slice(guardStart, guardEnd);
  assert.match(guard, /settingsStore\.assertMutationsAllowed\(\)/);
  assert.match(guard, /resolveSetupFailure\("settings-generations-unavailable"\)/);
  assert.match(guard, /writeAutomaticDiagnostic\("settings\.startup-failed"/);

  assert.match(mainSource, /if \(!\["status", "logs"\]\.includes\(action\)\) assertManagedMutationsAllowed\(\)/);
  assert.match(mainSource, /async function executeEnvironmentAction[\s\S]*?assertManagedMutationsAllowed\(\)/);
  assert.match(mainSource, /async function runCleanupBackups[\s\S]*?assertManagedMutationsAllowed\(\)/);
  assert.match(mainSource, /async function runRestoreBackup[\s\S]*?assertManagedMutationsAllowed\(\)/);
  assert.match(mainSource, /async function runSetupAssistant[\s\S]*?assertManagedMutationsAllowed\(\)/);
  assert.match(mainSource, /ipcMain\.handle\("desktop:saveSettings"[\s\S]*?assertManagedMutationsAllowed\(\)/);
  assert.match(mainSource, /getIntegrityState\(\) === "generations-unavailable"[\s\S]*?writeAutomaticDiagnostic\("settings\.startup-failed"/);
});

test("support bundles bind the verified upstream candidate without retaining its raw blocker", () => {
  assert.match(mainSource, /verifiedUpdateCandidate:\s*verifiedRelease\s*\?/);
  assert.match(mainSource, /classifyVerifiedUpdateBlockingReason\(verifiedRelease\.blockingReason\)/);
  assert.match(mainSource, /checkedAt:\s*verifiedReleaseCheckedAt > 0/);
  assert.doesNotMatch(mainSource, /verifiedUpdateCandidate:[\s\S]{0,1200}blockingReason:\s*verifiedRelease\.blockingReason/);
});

test("managed runtime mutations revalidate the owned Docker proxy drop-in", () => {
  const helperStart = mainSource.indexOf("async function reconcileManagedDockerProxy");
  const helperEnd = mainSource.indexOf("async function runAction", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, "Docker proxy reconciliation helper is missing");
  const helper = mainSource.slice(helperStart, helperEnd);
  assert.match(helper, /settings\.setupMode !== "managed-wsl" \|\| settings\.managedDistroClaimState !== "owned"/);
  assert.match(helper, /setupEnvironment\.execute\([\s\S]*?"configure-docker-daemon-proxy"/);
  assert.match(helper, /persistSetupDiagnostic\("setup\.runtime-error", failure\)/);
  assert.doesNotMatch(helper, /blockingReason|error\.message|String\(error\)/);

  assert.match(mainSource, /\["startup", "ensure", "provision", "repair", "restart", "update"\]\.includes\(action\)[\s\S]*?reconcileManagedDockerProxy\(settings\)/);
  assert.match(mainSource, /async function runRestoreBackup[\s\S]*?reconcileManagedDockerProxy\(settings\)/);
  assert.match(mainSource, /async function provisionSetupSub2Api[\s\S]*?reconcileManagedDockerProxy\(settings\)/);

  const actionStart = mainSource.indexOf("async function runAction");
  const actionEnd = mainSource.indexOf("async function listBackups", actionStart);
  const actionBlock = mainSource.slice(actionStart, actionEnd);
  assert.ok(actionBlock.indexOf('if (action === "update")') < actionBlock.indexOf("await reconcileManagedDockerProxy(settings)"));

  const restoreStart = mainSource.indexOf("async function runRestoreBackup");
  const restoreEnd = mainSource.indexOf("function setupTargetForSettings", restoreStart);
  const restoreBlock = mainSource.slice(restoreStart, restoreEnd);
  assert.ok(restoreBlock.indexOf("await manager.verifyBackup(settings, id)") < restoreBlock.indexOf("await reconcileManagedDockerProxy(settings)"));
  assert.ok(restoreBlock.indexOf("await reconcileManagedDockerProxy(settings)") < restoreBlock.indexOf("await manager.restoreBackup(settings, id"));
});

test("Clash setup resumes by starting or validating the configured local client", () => {
  const setupStart = mainSource.indexOf("async function runSetupAssistant");
  const setupEnd = mainSource.indexOf("function supportSetupSummary", setupStart);
  assert.ok(setupStart >= 0 && setupEnd > setupStart);
  const setupBlock = mainSource.slice(setupStart, setupEnd);
  assert.match(setupBlock, /setupSettings\.networkMode === "clash"[\s\S]*?await ensureClash\(setupSettings\)/);
  assert.match(setupBlock, /resolveSetupFailure\("network-proxy-port-unreachable"\)/);
  assert.ok(setupBlock.indexOf("await ensureClash(setupSettings)") < setupBlock.indexOf("await setupOrchestrator.run(target)"));
});

test("a late direct-network failure may auto-launch Clash before the one-time WSL retry", () => {
  const providerStart = mainSource.indexOf("networkContextProvider: async");
  const providerEnd = mainSource.indexOf("const environment = new ManagedSetupEnvironment", providerStart);
  assert.ok(providerStart >= 0 && providerEnd > providerStart);
  const provider = mainSource.slice(providerStart, providerEnd);
  assert.match(provider, /request\.reason === "direct-fallback"[\s\S]*?await ensureClash\(current\)/);
  assert.ok(provider.indexOf("await ensureClash(current)") < provider.indexOf("fallbackAfterDirectFailure"));
});

test("manual preflight collection invalidates an older self-check evidence binding", () => {
  const assignments = [...mainSource.matchAll(/lastPreflight\s*=\s*await/g)];
  assert.ok(assignments.length >= 4);
  for (const assignment of assignments) {
    const prefix = mainSource.slice(Math.max(0, assignment.index - 120), assignment.index);
    assert.match(prefix, /lastPreflightSelfCheckId = null/);
  }
  assert.match(mainSource, /lastPreflight = artifacts\.preflight;\s*lastPreflightSelfCheckId = artifacts\.run\.id/);
});
