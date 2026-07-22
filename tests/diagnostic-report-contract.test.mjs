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

test("diagnostic export contract preserves the original automatic report", async () => {
  const source = await fs.readFile(path.join(testDirectory, "..", "electron", "main.ts"), "utf8");
  const service = await fs.readFile(path.join(testDirectory, "..", "electron", "diagnostic-report.ts"), "utf8");

  assert.match(source, /exportAutomatic\(automaticPath\)/);
  assert.match(source, /source:\s*"automatic"\s*\|\s*"current"/);
  assert.doesNotMatch(source, /automaticPath:\s*lastAutomaticReport/);
  assert.match(service, /async exportAutomatic\(sourcePath: string\)/);
  assert.match(service, /redactDiagnosticText\(await fs\.readFile\(source, "utf8"\)\)/);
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
