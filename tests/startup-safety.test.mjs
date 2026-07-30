import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(testDirectory, "..");
const managerSource = await fs.readFile(path.join(project, "resources", "sub2api-manager.sh"), "utf8");
const desktopManagerSource = await fs.readFile(path.join(project, "electron", "wsl-manager.ts"), "utf8");
const preflightSource = await fs.readFile(path.join(project, "electron", "preflight-service.ts"), "utf8");
const mainSource = await fs.readFile(path.join(project, "electron", "main.ts"), "utf8");
const serviceResourcePolicySource = await fs.readFile(
  path.join(project, "electron", "service-resource-policy.ts"),
  "utf8",
);

function bashFunction(name, nextName) {
  const startMarker = `${name}() {`;
  const endMarker = `\n${nextName}() {`;
  const start = managerSource.indexOf(startMarker);
  const end = managerSource.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing ${name}`);
  assert.notEqual(end, -1, `Missing boundary after ${name}`);
  return managerSource.slice(start, end);
}

test("startup accepts any non-empty proxy country and never rebuilds the existing container", () => {
  const startup = bashFunction("action_startup", "action_ensure");

  assert.match(startup, /proxy_outbound_ready\s+\|\|\s+fail/);
  assert.match(startup, /country="\$\(proxy_country\s+\|\|\s+true\)"/);
  assert.match(startup, /\[\[ -n "\$country" \]\]/);
  assert.doesNotMatch(startup, /(?:^|[^A-Za-z])TW(?:[^A-Za-z]|$)/m);
  assert.doesNotMatch(startup, /proxy_country[^\n]*(?:fail|exit|return\s+[1-9])/);
  assert.doesNotMatch(startup, /compose_managed\s+up|force-recreate/);
  assert.match(startup, /start_existing_service/);
});

test("safe integration mode never invokes WSL or the real preflight script", () => {
  assert.match(desktopManagerSource, /constructor\(\s*private readonly safeTestMode = false,/);
  assert.match(desktopManagerSource, /if \(this\.safeTestMode\) \{\s*return \[process\.env\.SUB2API_TEST_DISTRO/);
  const safeGuard = desktopManagerSource.indexOf("if (this.safeTestMode)");
  const wslInvocation = desktopManagerSource.indexOf('execFileAsync("wsl.exe"');
  assert.ok(safeGuard >= 0 && safeGuard < wslInvocation);
  assert.match(preflightSource, /if \(this\.safeTestMode\) \{[\s\S]*?未访问 .*Docker、Clash/);
  assert.match(mainSource, /new WslManager\(SAFE_TEST_MODE(?:,|\))/);
  assert.match(mainSource, /new PreflightService\(manager, SAFE_TEST_MODE\)/);
  assert.match(mainSource, /const lock = SAFE_TEST_MODE \|\| app\.requestSingleInstanceLock\(\)/);
  assert.match(mainSource, /ipcMain\.handle\("desktop:safeTestCloseWindow"/);
  assert.match(mainSource, /if\s*\(!SAFE_TEST_MODE\)\s*throw new Error\("desktop-safe-test-only"\)/);
});

test("the WSL manager verifies the exact packaged manager script before execution", () => {
  const expected = /MANAGER_SCRIPT_SHA256\s*=\s*"([a-f0-9]{64})"/.exec(desktopManagerSource)?.[1];
  assert.equal(expected, createHash("sha256").update(managerSource).digest("hex"));
  assert.match(desktopManagerSource, /scriptDigest\s*!==\s*MANAGER_SCRIPT_SHA256/);
  assert.ok(
    desktopManagerSource.indexOf("scriptDigest !== MANAGER_SCRIPT_SHA256")
      < desktopManagerSource.indexOf("child.stdin.end(script)"),
  );
});

test("an official release integrity mismatch emits a standalone diagnostic", () => {
  assert.match(mainSource, /if \(release\.installable\) \{/);
  assert.match(mainSource, /lastBlockedReleaseFingerprint/);
  assert.match(mainSource, /writeAutomaticDiagnostic\(\s*"update\.release-integrity-blocked",\s*null,?\s*\)/);
});

test("the embedded page delegates official CSP matching to Chromium without failing open", () => {
  assert.match(mainSource, /webRequest\.onHeadersReceived\(/);
  assert.match(mainSource, /readContentSecurityPolicyHeaders\(details\.responseHeaders\)/);
  assert.match(mainSource, /createServiceDocumentPolicy\(details\.url,\s*headers\)/);
  assert.match(mainSource, /let cancelled = true/);
  assert.match(
    mainSource,
    /const localMainFrame\s*=\s*details\.resourceType\s*===\s*"mainFrame"\s*&&\s*isLocalServiceUrl\(details\.url\)/,
  );
  assert.match(mainSource, /details\.resourceType\s*===\s*"mainFrame"\s*\?\s*localMainFrame/);
  assert.match(mainSource, /shouldAllowServiceResource\(/);
  assert.match(mainSource, /catch \{\s*cancelled = true;\s*\}\s*finally \{\s*callback\(\{ cancel: cancelled \}\)/);
  assert.match(mainSource, /setPermissionRequestHandler\([^]*?callback\(false\)/);
  assert.match(mainSource, /setPermissionCheckHandler\(\(\) => false\)/);
  assert.match(serviceResourcePolicySource, /candidate\.protocol === "https:" \|\| candidate\.protocol === "wss:"/);
  assert.match(serviceResourcePolicySource, /restrictsScript/);
  assert.match(serviceResourcePolicySource, /restrictsConnect/);
  assert.match(serviceResourcePolicySource, /restrictsFrame/);
  assert.doesNotMatch(mainSource, /BLOCKED_CROSS_ORIGIN_RESOURCE_TYPES/);
});

test("request quality monitoring cannot trigger runtime recovery", () => {
  const start = mainSource.indexOf("async function monitorRequestQuality");
  const end = mainSource.indexOf("async function runSelfCheck", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const monitor = mainSource.slice(start, end);

  assert.match(monitor, /opsMetricsService\.collect/);
  assert.doesNotMatch(monitor, /manager\.|keepalive\.|runAction\(|startManagedRuntime\(|scheduleAutomaticRecovery\(/);
});

test("a normal setup close waits for a persisted step before quitting and resuming", () => {
  assert.ok((mainSource.match(/\["status", "logs"\]\.includes\(activeAction\)/g) || []).length >= 2);
  assert.match(mainSource, /if \(activeAction === "setup"\) \{\s*requestSetupCloseAfterCurrentStep\(\)/);
  assert.match(mainSource, /shouldPause:\s*\(\) => setupCloseRequested/);
  assert.match(mainSource, /if \(setupCloseRequested\) \{[\s\S]*?setTimeout\(\(\) => app\.quit\(\), 0\)/);
  assert.doesNotMatch(mainSource, /\["status", "logs", "setup"\]\.includes\(activeAction\)/);
  assert.match(mainSource, /nativeSetupJournal\.state === "running"/);
  assert.match(mainSource, /setupNetworkController\?\.stop\(\)/);
});
