import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const module = await import(pathToFileURL(path.join(compiledRoot, "windows-prerequisites.js")).href);
const {
  WindowsPrerequisites,
  createWindowsPrerequisitePlan,
  parseLxssRegistrations,
  parseWindowsHardwareFacts,
  parseWslVersion,
  windowsPrerequisiteBlockingCodes,
} = module;
const registrationId = "22222222-2222-4222-8222-222222222222";
const hostFacts = () => ({ platform: "win32", architecture: "x64", release: "10.0.26100" });
const storagePaths = () => ({ systemPath: "system-drive", userDataPath: "userdata-drive" });
const enoughDisk = { freeBytes: async () => 10 * 1024 ** 3 };

function windowsWith(runner, diskSpace = enoughDisk) {
  return new WindowsPrerequisites(runner, hostFacts, storagePaths, diskSpace);
}

test("Windows actions are fixed, elevated, and distro names are allowlisted", () => {
  const plan = createWindowsPrerequisitePlan("install-managed-distro", "ubuntu-24.04");
  assert.equal(plan.executable, "powershell.exe");
  assert.equal(plan.elevated, true);
  assert.match(plan.arguments.at(-1), /Ubuntu-24\.04/);
  assert.doesNotMatch(plan.arguments.at(-1), /docker-desktop|curl\s*\|\s*sh/i);
  assert.throws(() => createWindowsPrerequisitePlan("install-managed-distro", "Fedora"), /unsupported/);
  assert.throws(() => createWindowsPrerequisitePlan("run-command", "debian"), /unsupported/);
  assert.match(createWindowsPrerequisitePlan("update-wsl", "ubuntu-24.04", "web-download").arguments.at(-1), /--web-download/);
  assert.doesNotMatch(createWindowsPrerequisitePlan("update-wsl", "ubuntu-24.04", "standard").arguments.at(-1), /--web-download/);
  assert.throws(() => createWindowsPrerequisitePlan("update-wsl", "ubuntu-24.04", "mirror"), /unsupported/);
});

test("inventory uses only fixed probes and maps a managed distro", async () => {
  const calls = [];
  const runner = { run: async (request) => {
    calls.push(request);
    if (request.executable === "dism.exe") return { exitCode: 0, stdout: "State : Enabled\n", timedOut: false };
    if (request.executable === "wsl.exe" && request.arguments[0] === "--list") return { exitCode: 0, stdout: "Ubuntu-24.04\r\n", timedOut: false };
    if (request.executable === "wsl.exe" && request.arguments[0] === "--version") return { exitCode: 0, stdout: "WSL version: 2.4.13.0\n", timedOut: false };
    if (request.executable === "powershell.exe" && request.arguments.at(-1).includes("Win32_Processor")) {
      return { exitCode: 0, stdout: '{"firmwareVirtualizationEnabled":true,"slatSupported":true,"hypervisorPresent":true}', timedOut: false };
    }
    if (request.executable === "powershell.exe") return { exitCode: 0, stdout: `@@LXSS@@{${registrationId}}\tUbuntu-24.04\n`, timedOut: false };
    return { exitCode: 0, stdout: "", timedOut: false };
  }};
  const windows = windowsWith(runner);
  const inventory = await windows.inventory("ubuntu-24.04");
  assert.equal(inventory.windowsSupported, true);
  assert.equal(inventory.wslInstalled, true);
  assert.equal(inventory.wslRuntimeReady, true);
  assert.equal(inventory.wslVersionSupported, true);
  assert.equal(inventory.wslVersion, "2.4.13.0");
  assert.equal(inventory.firmwareVirtualizationEnabled, true);
  assert.equal(inventory.slatSupported, true);
  assert.equal(inventory.hypervisorPresent, true);
  assert.equal(inventory.systemDriveFreeBytes, 10 * 1024 ** 3);
  assert.deepEqual(inventory.blockingCodes, []);
  assert.equal(inventory.distroListAvailable, true);
  assert.equal(inventory.managedDistroInstalled, true);
  assert.equal(inventory.managedDistroRegistrationStatus, "unique");
  assert.equal(inventory.managedDistroRegistrationId, registrationId);
  assert.ok(calls.every((call) => call.shell === undefined));
  assert.ok(calls.some((call) => call.executable === "reg.exe"));
});

test("inventory distinguishes an unavailable distro list from an empty list", async () => {
  const runner = { run: async (request) => {
    if (request.executable === "dism.exe") return { exitCode: 0, stdout: "State : Enabled\n", timedOut: false };
    if (request.executable === "wsl.exe" && request.arguments[0] === "--list") {
      return { exitCode: 1, stdout: "", timedOut: false };
    }
    return { exitCode: 0, stdout: "", timedOut: false };
  }};
  const windows = windowsWith(runner);
  const inventory = await windows.inventory("ubuntu-24.04");
  assert.equal(inventory.wslInstalled, true);
  assert.equal(inventory.distroListAvailable, false);
  assert.equal(inventory.managedDistroInstalled, false);
});

test("UAC cancellation is surfaced as a stable code", async () => {
  const runner = { run: async () => ({ exitCode: 1223, stdout: "", timedOut: false }) };
  const windows = windowsWith(runner);
  const result = await windows.execute("enable-wsl", "ubuntu-24.04");
  assert.equal(result.accepted, false);
  assert.equal(result.failureCode, "uac-cancelled");
  assert.equal(result.restartMayBeRequired, false);
});

test("install exit 3010 is accepted and requests a Windows restart", async () => {
  const runner = { run: async () => ({ exitCode: 3010, stdout: "", timedOut: false }) };
  const windows = windowsWith(runner);
  const result = await windows.execute("install-managed-distro", "ubuntu-24.04");
  assert.equal(result.accepted, true);
  assert.equal(result.restartMayBeRequired, true);
  assert.equal(result.failureCode, undefined);
});

test("Lxss registration parsing normalizes GUIDs and rejects malformed identity evidence", () => {
  assert.deepEqual(
    parseLxssRegistrations(`@@LXSS@@{${registrationId.toUpperCase()}}\tUbuntu-24.04\n`),
    [{ registrationId, distroName: "Ubuntu-24.04" }],
  );
  assert.throws(
    () => parseLxssRegistrations("@@LXSS@@not-a-guid\tUbuntu-24.04\n"),
    /registration-protocol-invalid/,
  );
});

test("duplicate same-name registrations are ambiguous and never bound arbitrarily", async () => {
  const secondId = "33333333-3333-4333-8333-333333333333";
  const runner = { run: async (request) => {
    if (request.executable === "dism.exe") return { exitCode: 0, stdout: "State : Enabled\n", timedOut: false };
    if (request.executable === "wsl.exe" && request.arguments[0] === "--list") return { exitCode: 0, stdout: "Ubuntu-24.04\n", timedOut: false };
    if (request.executable === "powershell.exe") {
      return { exitCode: 0, stdout: `@@LXSS@@${registrationId}\tUbuntu-24.04\n@@LXSS@@${secondId}\tUbuntu-24.04\n`, timedOut: false };
    }
    return { exitCode: 0, stdout: "", timedOut: false };
  }};
  const windows = windowsWith(runner);
  const inventory = await windows.inventory("ubuntu-24.04");
  assert.equal(inventory.managedDistroRegistrationStatus, "ambiguous");
  assert.equal(inventory.managedDistroRegistrationId, "");
});

test("hardware and WSL version parsers preserve unknown values instead of inventing facts", () => {
  assert.deepEqual(parseWindowsHardwareFacts('{"firmwareVirtualizationEnabled":false,"slatSupported":true,"hypervisorPresent":null}'), {
    firmwareVirtualizationEnabled: false,
    slatSupported: true,
    hypervisorPresent: null,
  });
  assert.deepEqual(parseWindowsHardwareFacts("not-json"), {
    firmwareVirtualizationEnabled: null,
    slatSupported: null,
    hypervisorPresent: null,
  });
  assert.equal(parseWslVersion("WSL version: 2.4.13.0\nKernel version: 6.6.87.2"), "2.4.13.0");
  assert.equal(parseWslVersion("unknown output"), null);
});

test("read-only prerequisite blockers use stable codes for firmware, SLAT, hypervisor, and both disks", () => {
  const base = {
    windowsPlatformSupported: true,
    windowsBuildSupported: true,
    architectureSupported: true,
    wslFeaturesReady: true,
    wslRuntimeReady: false,
    windowsRebootPending: false,
    firmwareVirtualizationEnabled: false,
    slatSupported: false,
    hypervisorPresent: false,
    systemDriveFreeBytes: 1024,
    userDataDriveFreeBytes: null,
  };
  assert.deepEqual(windowsPrerequisiteBlockingCodes(base), [
    "firmware-virtualization-disabled",
    "slat-not-supported",
    "windows-hypervisor-not-running",
    "system-drive-space-insufficient",
    "userdata-drive-space-unavailable",
  ]);
  assert.deepEqual(windowsPrerequisiteBlockingCodes({
    ...base,
    wslRuntimeReady: null,
    wslFeaturesReady: false,
    firmwareVirtualizationEnabled: null,
    slatSupported: null,
    hypervisorPresent: null,
    systemDriveFreeBytes: 10 * 1024 ** 3,
    userDataDriveFreeBytes: 10 * 1024 ** 3,
  }), ["windows-virtualization-status-unavailable"]);
});

test("WSL update retries the fixed standard source after a non-UAC, non-timeout failure", async () => {
  const calls = [];
  const runner = { run: async (request) => {
    calls.push(request);
    return calls.length === 1
      ? { exitCode: 1, stdout: "", timedOut: false }
      : { exitCode: 0, stdout: "", timedOut: false };
  }};
  const result = await windowsWith(runner).execute("update-wsl", "ubuntu-24.04");
  assert.equal(result.accepted, true);
  assert.equal(calls.length, 2);
  assert.match(calls[0].arguments.at(-1), /--web-download/);
  assert.doesNotMatch(calls[1].arguments.at(-1), /--web-download/);
});

test("WSL update never retries after UAC cancellation or timeout", async () => {
  for (const failed of [
    { exitCode: 1223, stdout: "", timedOut: false, code: "uac-cancelled" },
    { exitCode: 124, stdout: "", timedOut: true, code: "wsl-update-timeout" },
  ]) {
    let calls = 0;
    const runner = { run: async () => { calls += 1; return failed; } };
    const result = await windowsWith(runner).execute("update-wsl", "ubuntu-24.04");
    assert.equal(result.accepted, false);
    assert.equal(result.failureCode, failed.code);
    assert.equal(calls, 1);
  }
});
