import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(testDirectory, "..");
const testRoot = path.join(testDirectory, `.packaged-runtime-${process.pid}`);
const appData = path.join(testRoot, "appdata");
const userData = path.join(appData, "Sub2API Desktop");

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be set for the real WSL runtime test`);
  return value;
}

async function loadPlaywrightElectron() {
  const configured = process.env.SUB2API_DESKTOP_PLAYWRIGHT_MODULE?.trim();
  const specifier = configured && path.isAbsolute(configured)
    ? pathToFileURL(configured).href
    : configured || "playwright";
  try {
    const module = await import(specifier);
    if (!module._electron) throw new Error("module does not export _electron");
    return module._electron;
  } catch (error) {
    throw new Error(
      `Playwright is required for this optional test. Install playwright or set SUB2API_DESKTOP_PLAYWRIGHT_MODULE to its ESM entry point. (${error.message})`,
    );
  }
}

if (process.env.SUB2API_TEST_ALLOW_RUNTIME !== "1") {
  throw new Error("Refusing to touch a real WSL deployment without SUB2API_TEST_ALLOW_RUNTIME=1");
}

const electron = await loadPlaywrightElectron();
const distro = requiredEnvironment("SUB2API_TEST_DISTRO");
const projectDir = requiredEnvironment("SUB2API_TEST_PROJECT_DIR");
const networkMode = process.env.SUB2API_TEST_NETWORK_MODE?.trim() || "direct";
assert.match(networkMode, /^(?:direct|clash)$/);
const clashPath = process.env.SUB2API_TEST_CLASH_PATH?.trim() || "";
if (networkMode === "clash") requiredEnvironment("SUB2API_TEST_CLASH_PATH");
const serviceUrl = process.env.SUB2API_TEST_SERVICE_URL?.trim() || "http://127.0.0.1:8080/admin/ops";
const serviceOrigin = new URL(serviceUrl).origin;

const executableValue = process.env.SUB2API_DESKTOP_TEST_EXECUTABLE?.trim()
  || path.join("release", "win-unpacked", "Sub2API Desktop.exe");
const packagedExecutable = path.resolve(project, executableValue);
const packageJson = JSON.parse(await fs.readFile(path.join(project, "package.json"), "utf8"));

async function wsl(args) {
  const { stdout } = await execFileAsync("wsl.exe", ["-d", distro, "--", ...args], {
    windowsHide: true,
    timeout: 30_000,
  });
  return stdout.trim();
}

async function wslCompose(args) {
  const composeFile = process.env.SUB2API_TEST_COMPOSE_FILE?.trim() || "";
  const script = [
    'project="$1"',
    'compose_file="$2"',
    'shift 2',
    'case "$project" in "~") project="$HOME" ;; "~/"*) project="$HOME/${project#~/}" ;; esac',
    'cd "$project"',
    'if [[ -z "$compose_file" ]]; then',
    '  for candidate in docker-compose.yml docker-compose.yaml compose.yml compose.yaml docker-compose.local.yml; do',
    '    if [[ -f "$candidate" ]]; then compose_file="$candidate"; break; fi',
    '  done',
    'fi',
    '[[ -n "$compose_file" && -f "$compose_file" ]]',
    'exec docker compose -f "$compose_file" "$@"',
  ].join("\n");
  return wsl(["bash", "-lc", script, "sub2api-runtime-test", projectDir, composeFile, ...args]);
}

async function findKeepalive() {
  try {
    return await wsl(["pgrep", "-af", "^sub2api-desktop-keepalive$"]);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 1) return "";
    throw error;
  }
}

async function waitFor(check, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for packaged runtime");
}

await fs.access(packagedExecutable);
const beforeId = await wslCompose(["ps", "-q", "sub2api"]);
assert.ok(beforeId, "The runtime test requires an existing sub2api container");
const keepaliveBefore = await findKeepalive();
await fs.mkdir(userData, { recursive: true });
await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({
  schemaVersion: 4,
  setupComplete: true,
  distro,
  projectDir,
  serviceUrl,
  networkMode,
  proxyPort: Number(process.env.SUB2API_TEST_PROXY_PORT || 7897),
  relayPort: Number(process.env.SUB2API_TEST_RELAY_PORT || 17897),
  autoStart: true,
  autoLaunchClash: false,
  clashPath,
  autoCheckUpdates: false,
  updateManifestUrl: "",
}, null, 2), "utf8");

const env = { ...process.env };
delete env.SUB2API_DESKTOP_SAFE_TEST;
delete env.SUB2API_DESKTOP_TEST_USER_DATA;
env.APPDATA = appData;
env.LOCALAPPDATA = path.join(testRoot, "localappdata");

let application;
let result;
try {
  application = await electron.launch({ executablePath: packagedExecutable, env, timeout: 120_000 });
  try {
    const shellWindow = await application.firstWindow({ timeout: 120_000 });
    const version = await application.evaluate(({ app }) => app.getVersion());
    assert.equal(version, packageJson.version);
    const keepaliveProcess = await waitFor(async () => {
      const current = await findKeepalive();
      return current !== keepaliveBefore ? current : "";
    });
    const servicePage = await waitFor(async () =>
      application.windows().find((page) => page.url().startsWith(serviceOrigin)),
    );
    assert.ok(servicePage.url().includes("/admin/ops"));

    const response = await fetch(new URL("/health", serviceUrl), { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200);
    const state = await shellWindow.evaluate(() => window.sub2apiDesktop.bootstrap());
    assert.equal(state.status.serviceReady, true);
    if (networkMode === "clash") assert.equal(state.status.relayReady, true);
    const afterId = await wslCompose(["ps", "-q", "sub2api"]);
    assert.equal(afterId, beforeId, "Startup must not rebuild the existing container when the proxy exit changes");
    result = {
      version,
      keepaliveProcess,
      serviceReady: true,
      proxyCountry: state.status.proxyCountry,
      containerUnchanged: true,
    };
  } finally {
    await application.close();
    application = undefined;
  }

  await waitFor(async () => (await findKeepalive()) === keepaliveBefore ? "released" : "", 15_000);
  process.stdout.write(JSON.stringify({ ...result, keepaliveReleasedOnExit: true }) + "\n");
} finally {
  if (application) await application.close().catch(() => undefined);
  const resolved = path.resolve(testRoot);
  assert.equal(resolved.startsWith(testDirectory + path.sep), true);
  await fs.rm(resolved, { recursive: true, force: true });
}
