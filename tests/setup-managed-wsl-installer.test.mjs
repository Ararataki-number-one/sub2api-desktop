import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const module = await import(pathToFileURL(path.join(compiledRoot, "managed-wsl-installer.js")).href);
const journalModule = await import(pathToFileURL(path.join(compiledRoot, "setup-journal.js")).href);
const windowsModule = await import(pathToFileURL(path.join(compiledRoot, "windows-prerequisites.js")).href);
const { ManagedWslInstaller, SETUP_RUNTIME_SHA256, parseManagedWslProtocol } = module;
const installId = "11111111-1111-4111-8111-111111111111";

test("maintained setup policy matches the executable allowlists", async () => {
  const policy = JSON.parse(await fs.readFile(path.join(project, "resources", "setup-policy.json"), "utf8"));
  assert.deepEqual(policy.steps, [...journalModule.SETUP_STEP_IDS]);
  assert.equal(policy.minimumSystemDriveFreeBytes, 5 * 1024 ** 3);
  assert.equal(policy.minimumUserDataDriveFreeBytes, 5 * 1024 ** 3);
  assert.deepEqual(Object.keys(policy.managedDistros), Object.keys(windowsModule.MANAGED_DISTROS));
  assert.deepEqual(policy.wslActions, [
    "claim-ownership", "verify-ownership", "probe", "initialize-distro", "enable-systemd", "install-base-tools", "install-docker-engine",
    "configure-docker-user", "start-and-verify-docker", "configure-docker-daemon-proxy", "verify-network",
  ]);
  assert.ok(policy.officialUrls.every((url) => new URL(url).protocol === "https:"));
  assert.equal(policy.networkPolicy.windowsClashHost, "127.0.0.1");
  assert.equal(policy.networkPolicy.natRelayBinding, "verified-wsl-hyper-v-private-interface-only");
  assert.equal(policy.networkPolicy.tlsVerificationRequired, true);
  assert.equal(policy.networkPolicy.ambientProxyAllowed, false);
});

test("runtime script is pinned and does not pipe remote content to a shell", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  assert.equal(createHash("sha256").update(script).digest("hex"), SETUP_RUNTIME_SHA256);
  assert.doesNotMatch(script, /curl[^\n]*\|\s*(ba)?sh/i);
  assert.match(script, /download\.docker\.com\/linux\/(ubuntu|debian)\/gpg/);
  assert.match(script, /DOCKER_FINGERPRINT/);
  assert.doesNotMatch(script, /docker-desktop/i);
  assert.match(script, /unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy/);
  assert.match(script, /Acquire::https::Proxy/);
  assert.match(script, /Acquire::https::Proxy=DIRECT/);
  assert.match(script, /--proxy "\$PROXY_URL"/);
  assert.doesNotMatch(script, /(?:^|\s)-(?:k|insecure)(?:\s|$)/m);
});

test("mutating setup actions use a nonblocking root-owned distro lock before ownership checks", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  const lockFunctionStart = script.indexOf("acquire_setup_lock() {");
  const ownershipDispatch = script.indexOf('if [[ "$ACTION" == "claim-ownership" ]]');
  const lockDispatch = script.lastIndexOf('case "$ACTION" in', ownershipDispatch);
  const lockDirectoryFunction = script.slice(script.indexOf("setup_lock_directory_safe() {"), script.indexOf("setup_lock_file_safe() {"));
  const lockFileFunction = script.slice(script.indexOf("setup_lock_file_safe() {"), lockFunctionStart);
  const lockFunction = script.slice(lockFunctionStart, script.indexOf("ownership_directory_safe() {", lockFunctionStart));
  const dispatch = script.slice(lockDispatch, ownershipDispatch);

  assert.ok(lockFunctionStart >= 0 && lockDispatch >= 0 && lockDispatch < ownershipDispatch);
  assert.match(script, /readonly SETUP_LOCK_DIR="\/run\/lock\/sub2api-desktop"/);
  assert.match(script, /readonly SETUP_LOCK_FILE="\$SETUP_LOCK_DIR\/setup-runtime\.lock"/);
  assert.match(lockDirectoryFunction, /stat -c '%u:%g'[\s\S]*== "0:0"[\s\S]*== "700"/);
  assert.match(lockFileFunction, /stat -c '%u:%g'[\s\S]*== "0:0"[\s\S]*== "600"/);
  assert.match(lockFunction, /exec 9<>"\$SETUP_LOCK_FILE"/);
  assert.match(lockFunction, /flock -n 9 \|\| fail setup-action-busy 75/);
  assert.match(lockFunction, /fail setup-lock-unavailable 75/);
  assert.match(dispatch, /verify-ownership\|probe\)[\s\S]*;;[\s\S]*\*\)[\s\S]*acquire_setup_lock/);
  assert.doesNotMatch(script, /rm\s+(?:-[^\s]+\s+)*--?\s*"?\$SETUP_LOCK_(?:DIR|FILE)/);
});

test("WSL installer accepts only fixed actions and strips raw command output", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  const calls = [];
  const runner = { run: async (request) => {
    calls.push(request);
    return {
      exitCode: 0,
      timedOut: false,
      stdout: "@@SETUP@@distroId\tubuntu\n@@SETUP@@distroVersion\t24.04\n@@SETUP@@ownershipMatches\ttrue\n@@SETUP@@initialized\ttrue\n@@SETUP@@systemdConfigured\ttrue\n@@SETUP@@systemdRunning\ttrue\n@@SETUP@@baseToolsReady\ttrue\n@@SETUP@@dockerEngineReady\ttrue\n@@SETUP@@dockerUserConfigured\ttrue\n@@SETUP@@dockerReady\ttrue\n@@SETUP@@networkReady\ttrue\n@@SETUP@@result\tok\n",
    };
  }};
  const installer = new ManagedWslInstaller({ runtimeScript: script, runner, networkContextProvider: async () => ({ mode: "direct" }) });
  const result = await installer.execute("probe", "ubuntu-24.04", installId);
  assert.equal(result.accepted, true);
  assert.equal(result.observation.dockerReady, true);
  assert.equal(result.observation.ownershipMatches, true);
  assert.deepEqual(calls[0].arguments, ["-d", "Ubuntu-24.04", "-u", "root", "--", "bash", "-s", "--", "probe", installId, "direct", "none", "0"]);
  await installer.claimOwnership("ubuntu-24.04", installId);
  await installer.verifyOwnership("ubuntu-24.04", installId);
  await installer.configureDockerDaemonProxy("ubuntu-24.04", installId);
  assert.deepEqual(calls.slice(1).map((call) => call.arguments.at(-5)), [
    "claim-ownership",
    "verify-ownership",
    "configure-docker-daemon-proxy",
  ]);
  await assert.rejects(() => installer.execute("arbitrary-command", "ubuntu-24.04", installId), /unsupported/);
  await assert.rejects(() => installer.execute("probe", "Fedora", installId), /unsupported/);
  await assert.rejects(() => installer.execute("probe", "ubuntu-24.04", "not-an-install-id"), /invalid-managed-install-id/);
});

test("ownership marker mismatch is returned as a structured failure", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  const installer = new ManagedWslInstaller({
    runtimeScript: script,
    networkContextProvider: async () => ({ mode: "direct" }),
    runner: {
      run: async () => ({
        exitCode: 78,
        timedOut: false,
        stdout: "@@SETUP@@distroId\tubuntu\n@@SETUP@@distroVersion\t24.04\n@@SETUP@@result\terror\n@@SETUP@@code\tmanaged-distro-ownership-marker-mismatch\n",
      }),
    },
  });

  const result = await installer.verifyOwnership("ubuntu-24.04", installId);
  assert.equal(result.accepted, false);
  assert.equal(result.observation.ownershipMatches, false);
  assert.equal(result.failureCode, "managed-distro-ownership-marker-mismatch");
});

test("WSL network failure retries once through a strongly typed Clash context", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  const calls = [];
  const providerRequests = [];
  const installer = new ManagedWslInstaller({
    runtimeScript: script,
    networkContextProvider: async (_distro, request) => {
      providerRequests.push(request);
      return request.reason === "configured"
        ? { mode: "direct" }
        : { mode: "clash", topology: "nat", proxyHost: "172.22.64.1", proxyPort: 17897 };
    },
    runner: { run: async (request) => {
      calls.push(request.arguments);
      return calls.length === 1
        ? { exitCode: 69, timedOut: false, stdout: "@@SETUP@@result\terror\n@@SETUP@@code\tnetwork-dns-failed\n" }
        : { exitCode: 0, timedOut: false, stdout: "@@SETUP@@networkReady\ttrue\n@@SETUP@@result\tok\n" };
    } },
  });
  const result = await installer.execute("verify-network", "ubuntu-24.04", installId);
  assert.equal(result.accepted, true);
  assert.equal(result.automaticNetworkFallback, true);
  assert.equal(result.effectiveNetworkMode, "clash");
  assert.equal(result.directNetworkFailureCode, "network-dns-failed");
  assert.deepEqual(providerRequests.map((request) => request.reason), ["configured", "direct-fallback"]);
  assert.deepEqual(calls.map((arguments_) => arguments_.slice(-3)), [
    ["direct", "none", "0"],
    ["clash", "172.22.64.1", "17897"],
  ]);
});

test("a successful fallback never overrides later mode or port settings", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  const calls = [];
  let configured = { mode: "direct" };
  const installer = new ManagedWslInstaller({
    runtimeScript: script,
    networkContextProvider: async (_distro, request) => request.reason === "direct-fallback"
      ? { mode: "clash", topology: "nat", proxyHost: "172.22.64.1", proxyPort: 17897 }
      : configured,
    runner: { run: async (request) => {
      calls.push(request.arguments);
      if (calls.length === 1) {
        return { exitCode: 69, timedOut: false, stdout: "@@SETUP@@result\terror\n@@SETUP@@code\tnetwork-dns-failed\n" };
      }
      return { exitCode: 0, timedOut: false, stdout: "@@SETUP@@dockerReady\ttrue\n@@SETUP@@networkReady\ttrue\n@@SETUP@@result\tok\n" };
    } },
  });

  const fallback = await installer.execute("verify-network", "ubuntu-24.04", installId);
  assert.equal(fallback.automaticNetworkFallback, true);
  configured = { mode: "clash", topology: "nat", proxyHost: "172.22.64.2", proxyPort: 18888 };
  await installer.configureDockerDaemonProxy("ubuntu-24.04", installId);
  configured = { mode: "direct" };
  await installer.configureDockerDaemonProxy("ubuntu-24.04", installId);

  assert.deepEqual(calls.map((arguments_) => arguments_.slice(-3)), [
    ["direct", "none", "0"],
    ["clash", "172.22.64.1", "17897"],
    ["clash", "172.22.64.2", "18888"],
    ["direct", "none", "0"],
  ]);
});

test("failed automatic Clash retry restores direct Docker state without persisting fallback", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  const calls = [];
  const installer = new ManagedWslInstaller({
    runtimeScript: script,
    networkContextProvider: async (_distro, request) => request.reason === "configured"
      ? { mode: "direct" }
      : { mode: "clash", topology: "nat", proxyHost: "172.22.64.1", proxyPort: 17897 },
    runner: { run: async (request) => {
      calls.push(request.arguments);
      const action = request.arguments.at(-5);
      const mode = request.arguments.at(-3);
      if (action === "configure-docker-daemon-proxy" && mode === "direct") {
        return { exitCode: 0, timedOut: false, stdout: "@@SETUP@@dockerReady\ttrue\n@@SETUP@@result\tok\n" };
      }
      return calls.length === 1
        ? { exitCode: 69, timedOut: false, stdout: "@@SETUP@@result\terror\n@@SETUP@@code\tnetwork-dns-failed\n" }
        : { exitCode: 69, timedOut: false, stdout: "@@SETUP@@result\terror\n@@SETUP@@code\tnetwork-proxy-handshake-failed\n" };
    } },
  });
  const result = await installer.execute("verify-network", "ubuntu-24.04", installId);
  assert.equal(result.accepted, false);
  assert.notEqual(result.automaticNetworkFallback, true);
  assert.equal(result.effectiveNetworkMode, "direct");
  assert.equal(result.failureCode, "network-proxy-handshake-failed");
  assert.deepEqual(calls.map((arguments_) => [arguments_.at(-5), arguments_.at(-3)]), [
    ["verify-network", "direct"],
    ["verify-network", "clash"],
    ["configure-docker-daemon-proxy", "direct"],
  ]);
});

test("failed automatic Clash retry reports an explicit rollback failure", async () => {
  const script = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
  let call = 0;
  const installer = new ManagedWslInstaller({
    runtimeScript: script,
    networkContextProvider: async (_distro, request) => request.reason === "configured"
      ? { mode: "direct" }
      : { mode: "clash", topology: "nat", proxyHost: "172.22.64.1", proxyPort: 17897 },
    runner: { run: async () => {
      call += 1;
      if (call === 1) return { exitCode: 69, timedOut: false, stdout: "@@SETUP@@result\terror\n@@SETUP@@code\tnetwork-dns-failed\n" };
      if (call === 2) return { exitCode: 69, timedOut: false, stdout: "@@SETUP@@result\terror\n@@SETUP@@code\tnetwork-tcp-failed\n" };
      return { exitCode: 78, timedOut: false, stdout: "@@SETUP@@result\terror\n@@SETUP@@code\tdocker-proxy-config-conflict\n" };
    } },
  });
  const result = await installer.execute("verify-network", "ubuntu-24.04", installId);
  assert.equal(result.accepted, false);
  assert.equal(result.failureCode, "docker-proxy-rollback-failed");
  assert.equal(result.effectiveNetworkMode, "direct");
});

test("protocol parser rejects unknown setup fields", () => {
  assert.throws(() => parseManagedWslProtocol("@@SETUP@@secret\tvalue\n@@SETUP@@result\tok\n"), /protocol-invalid/);
});
