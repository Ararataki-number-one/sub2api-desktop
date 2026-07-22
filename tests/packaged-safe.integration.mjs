import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(testDirectory, "..");
const configuredExecutable = process.env.SUB2API_DESKTOP_TEST_EXECUTABLE?.trim();
if (!configuredExecutable) {
  throw new Error("Set SUB2API_DESKTOP_TEST_EXECUTABLE to an installed or unpacked Sub2API Desktop executable");
}

const executable = path.resolve(project, configuredExecutable);
if (/\b(?:setup|portable)\b/i.test(path.basename(executable))) {
  throw new Error("Packaged safe test requires the installed or win-unpacked application executable, not an installer wrapper");
}
await fs.access(executable);

const testRoot = path.join(testDirectory, `.packaged-safe-${process.pid}`);
const userData = path.join(testRoot, "user-data");
const settingsFile = path.join(userData, "settings.json");

async function waitForSettings(child, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Packaged application exited before first-run setup (code ${child.exitCode})`);
    try {
      return JSON.parse(await fs.readFile(settingsFile, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for isolated first-run settings");
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
  if (child.exitCode === null && process.platform === "win32") {
    await execFileAsync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      timeout: 10_000,
    }).catch(() => undefined);
  }
}

await fs.mkdir(userData, { recursive: true });
const child = spawn(executable, [], {
  cwd: project,
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    SUB2API_DESKTOP_SAFE_TEST: "1",
    SUB2API_DESKTOP_TEST_USER_DATA: userData,
  },
});

try {
  const settings = await waitForSettings(child);
  assert.equal(settings.schemaVersion, 6);
  assert.equal(settings.setupComplete, false);
  assert.equal(settings.networkMode, "direct");
  assert.equal(settings.aggregateRequestDiagnostics, true);
  assert.equal(settings.serviceUrl, "http://127.0.0.1:8080/admin/ops");
  process.stdout.write(JSON.stringify({ packagedBooted: true, isolatedFirstRun: true, wslActionsDisabled: true }) + "\n");
} finally {
  await stopChild(child);
  const resolved = path.resolve(testRoot);
  assert.equal(resolved.startsWith(testDirectory + path.sep), true);
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
