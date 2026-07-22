import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { redactDiagnosticText } from "../dist-electron/diagnostic-format.js";
import { DiagnosticReportService } from "../dist-electron/diagnostic-report.js";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(await fs.readFile(
  path.join(testDirectory, "fixtures", "diagnostic-report.json"),
  "utf8",
));

test("diagnostic fixture defines a self-contained report with deterministic redactions", () => {
  const input = JSON.stringify(fixture.input);
  const report = JSON.stringify(fixture.expectedReport);

  for (const pathName of ["metadata", "settings", "status", "events", "logs"]) {
    assert.ok(Object.hasOwn(fixture.expectedReport, pathName), `Expected report is missing ${pathName}`);
  }
  for (const secret of fixture.forbiddenLiterals) {
    assert.equal(input.includes(secret), true, `Fixture input does not exercise ${secret}`);
    assert.equal(report.includes(secret), false, `Expected report leaked ${secret}`);
  }
  assert.match(report, /\[REDACTED\]/);
  assert.match(report, /%USERPROFILE%/);
});

test("diagnostic redaction matches the deterministic fixture contract", () => {
  const actual = JSON.parse(redactDiagnosticText(JSON.stringify(fixture.input)));
  assert.deepEqual(actual, fixture.expectedReport);
});

test("diagnostic export contract preserves the original automatic v4 bundle", async () => {
  const source = await fs.readFile(path.join(testDirectory, "..", "electron", "main.ts"), "utf8");

  assert.match(source, /const automaticPath = await automaticDiagnosticPath\(scope\)/);
  assert.match(source, /exportAutomaticDiagnosticBundleV4\(/);
  assert.match(source, /const source = automaticPath \? "automatic" : "current"/);
  assert.match(source, /return \{[\s\S]*?source,[\s\S]*?format:\s*"support-bundle-v4"/);
  assert.doesNotMatch(source, /automaticPath:\s*lastAutomaticReport/);
  assert.doesNotMatch(source, /DiagnosticReportService|legacyTask|\.writeAutomatic\(/);
});

test("manual conversation diagnostics run a read-only self-check without fabricating an observation", async () => {
  const source = await fs.readFile(path.join(testDirectory, "..", "electron", "main.ts"), "utf8");
  const start = source.indexOf("async function computeConversationFailureCheck");
  const end = source.indexOf("function commitConversationFailureCheck", start);
  assert.ok(start >= 0 && end > start, "manual conversation diagnostic block is missing");
  const block = source.slice(start, end);

  assert.match(block, /if \(!actionRunning\)[\s\S]*?await runSelfCheck\("quick"\)/);
  assert.match(block, /else if \(!observation\)[\s\S]*?请等待当前管理操作完成/);
  assert.match(source, /classifier\.classifyWithoutObservation\(\{ evidence \}\)/);
  assert.doesNotMatch(block, /fetch\(|syntheticObservation|transport\.failure|http\.503|http\.other-5xx/);
  assert.match(source, /const API_OBSERVATION_FRESHNESS_MS = 10 \* 60_000/);
  assert.match(source, /conversationFailureCoordinator\?\.current\(now, API_OBSERVATION_FRESHNESS_MS\)/);
  assert.match(source, /lastAccountHealth\?\.selfCheckId === selfCheckId/);
  assert.match(source, /lastIncidentSnapshot\?\.selfCheckId === selfCheckId/);
  assert.match(source, /async function restartObservationGateway[\s\S]*?ensureConversationFailureCoordinator\(\)\.observeSuccess\(\)/);
});

test("automatic reports bind an allowlisted trigger and cannot inherit a stale conversation diagnosis", async () => {
  const source = await fs.readFile(path.join(testDirectory, "..", "electron", "main.ts"), "utf8");
  const writeStart = source.indexOf("function writeAutomaticDiagnostic");
  const writeEnd = source.indexOf("async function withAutomaticDiagnostic", writeStart);
  const supportStart = source.indexOf("function supportBundleInput");
  const supportEnd = source.indexOf("async function exportSupportBundle", supportStart);
  assert.ok(writeStart >= 0 && writeEnd > writeStart && supportStart >= 0 && supportEnd > supportStart);
  const writeBlock = source.slice(writeStart, writeEnd);
  const supportBlock = source.slice(supportStart, supportEnd);

  assert.match(writeBlock, /triggerCode:\s*DiagnosticTriggerCode/);
  assert.match(writeBlock, /supportBundleInput\(triggerCode, incident\)/);
  assert.doesNotMatch(writeBlock, /reason:\s*string|error\.message|String\(error\)/);
  assert.match(supportBlock, /selectDiagnosticConversationBinding\(/);
  assert.match(supportBlock, /reportConversationDiagnosis/);
  assert.doesNotMatch(supportBlock, /const fault = conversationDiagnosis\s*\?/);
  assert.doesNotMatch(supportBlock, /\breason\s*[,}]/);
  assert.match(source, /writeAutomaticDiagnostic\("backup\.cleanup-failed"\)/);
});

test("a completed successful response clears only the live failure card", async () => {
  const source = await fs.readFile(path.join(testDirectory, "..", "electron", "main.ts"), "utf8");
  const start = source.indexOf("function handleApiSuccessObservation");
  const end = source.indexOf("function ensureConversationFailureCoordinator", start);
  assert.ok(start >= 0 && end > start, "success observation handler is missing");
  const block = source.slice(start, end);
  assert.match(block, /observeSuccess\(\)/);
  assert.match(block, /clearConversationDiagnosis\(\)/);
  const clearStart = source.indexOf("function clearConversationDiagnosis");
  const clearEnd = source.indexOf("function freshEvidenceSelfCheckId", clearStart);
  assert.ok(clearStart >= 0 && clearEnd > clearStart, "live diagnosis clear helper is missing");
  const clearBlock = source.slice(clearStart, clearEnd);
  assert.match(clearBlock, /conversationDiagnosis = null/);
  assert.match(clearBlock, /conversationDiagnosisBinding = null/);
  assert.match(clearBlock, /send\("desktop:conversationDiagnosis", null\)/);
  assert.doesNotMatch(block, /rm\(|unlink\(|automaticDiagnosticSlots\.clear/);
  assert.match(source, /const startingGeneration = coordinator\.generation\(\)/);
  assert.match(source, /if \(!current\)[\s\S]*?本次旧失败已失效/);
});

test("an old observation gateway cannot repopulate diagnostics after settings switch", async () => {
  const source = await fs.readFile(path.join(testDirectory, "..", "electron", "main.ts"), "utf8");
  const start = source.indexOf("async function restartObservationGateway");
  const end = source.indexOf("async function reconcileManagedDockerProxy", start);
  assert.ok(start >= 0 && end > start, "observation gateway restart block is missing");
  const block = source.slice(start, end);
  assert.match(block, /const epoch = observationGatewayEpoch \+ 1/);
  assert.match(block, /observationGatewayEpoch = epoch/);
  assert.match(block, /onFailure:[\s\S]*?epoch === observationGatewayEpoch[\s\S]*?handleApiFailureObservation/);
  assert.match(block, /onSuccess:[\s\S]*?epoch === observationGatewayEpoch[\s\S]*?handleApiSuccessObservation/);
});

test("exports the saved failure report and redacts it again", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-diagnostic-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const downloadsDir = path.join(root, "downloads");
  const automaticDir = path.join(dataDir, "diagnostics");
  await fs.mkdir(automaticDir, { recursive: true });
  const source = path.join(automaticDir, "Sub2API-Desktop-Diagnostic-original.md");
  await fs.writeFile(source, "original update failure\nDATABASE_URL=postgres://admin:secret-password@db/sub2api\n", "utf8");
  const service = new DiagnosticReportService(dataDir, downloadsDir);

  const target = await service.exportAutomatic(source);
  const report = await fs.readFile(target, "utf8");
  assert.match(report, /original update failure/);
  assert.match(report, /postgres:\/\/\[REDACTED\]@db\/sub2api/);
  assert.doesNotMatch(report, /secret-password|admin/);

  const outside = path.join(root, "Sub2API-Desktop-Diagnostic-outside.md");
  await fs.writeFile(outside, "outside", "utf8");
  await assert.rejects(service.exportAutomatic(outside), /outside the diagnostics directory/);
});

test("keeps only the ten newest automatic reports", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-diagnostic-retention-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const service = new DiagnosticReportService(dataDir, path.join(root, "downloads"));
  const status = {
    phase: "error",
    message: "runtime unavailable",
    distro: "Ubuntu",
    projectFound: true,
    dockerReady: false,
    containerRunning: false,
    containerHealth: "unknown",
    gateway: "",
    relayReady: false,
    proxyCountry: "",
    serviceReady: false,
    image: "weishaw/sub2api:latest",
    imageVersion: "",
    imageRevision: "",
    updatedAt: "2026-07-21T12:00:00.000Z",
  };
  const snapshot = {
    reason: "automatic failure",
    appVersion: "0.4.0",
    settings: {
      schemaVersion: 4,
      setupComplete: true,
      distro: "Ubuntu",
      projectDir: "~/sub2api-deploy",
      serviceUrl: "http://127.0.0.1:8080/admin/ops",
      networkMode: "direct",
      proxyPort: 7897,
      relayPort: 17897,
      autoStart: true,
      autoLaunchClash: false,
      clashPath: "",
      autoCheckUpdates: true,
      updateManifestUrl: "",
    },
    status,
    preflight: null,
    events: [],
    lastAction: null,
    activeAction: null,
    compatibility: null,
  };

  for (let index = 0; index < 12; index += 1) {
    await service.writeAutomatic({ ...snapshot, reason: `automatic failure ${index}` });
  }

  const reports = await fs.readdir(path.join(dataDir, "diagnostics"));
  assert.equal(reports.length, 10);
  assert.ok(reports.every((name) => /^Sub2API-Desktop-Diagnostic-.*\.md$/.test(name)));
});
