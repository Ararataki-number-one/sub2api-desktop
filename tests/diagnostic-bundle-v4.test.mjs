import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const {
  ALLOWED_REPAIR_ACTION_IDS,
  VERIFIED_UPDATE_BLOCKING_REASONS,
  buildDiagnosticBundleV4,
  diagnosticTrigger,
  exportAutomaticDiagnosticBundleV4,
  sanitizeDiagnosticSnapshotV4,
  selectDiagnosticConversationBinding,
  writeSupportBundle,
} = await import("../dist-electron/diagnostic-bundle-v4.js");
const { createReleaseBuildInfo } = await import("../dist-electron/build-provenance.js");

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

const commit = "d".repeat(40);
const releaseInfo = createReleaseBuildInfo({
  appVersion: "0.6.0",
  commit,
  builtAt: "2026-07-22T00:00:00.000Z",
});

function unsafeInput() {
  return {
    generatedAt: "2026-07-22T01:02:03.000Z",
    incidentKind: "sub2api-service",
    reasonCode: "service-http.unavailable",
    fault: { layer: "service-http", code: "service-http.unavailable", confidence: "high", message: "secret-token-value" },
    application: {
      version: "0.6.0",
      provenance: releaseInfo,
      localPath: "C:\\Users\\Alice\\AppData\\Roaming\\Sub2API Desktop",
    },
    selfCheck: {
      id: "self-check:conversation",
      depth: "conversation",
      status: "failed",
      startedAt: "2026-07-22T01:02:00.000Z",
      finishedAt: "2026-07-22T01:02:02.000Z",
      durationMs: 2000,
      authorization: "Bearer secret-token-value",
      checks: [
        {
          id: "sub2api-health",
          capability: "sub2api-health",
          faultLayer: "service-http",
          status: "fail",
          code: "service-http.unavailable",
          confidence: "high",
          source: "health-endpoint",
          durationMs: 30,
          summary: "raw error body: password=do-not-leak",
        },
      ],
      primaryFault: { checkId: "sub2api-health", faultLayer: "service-http", code: "service-http.unavailable", confidence: "high" },
    },
    setupJournal: {
      state: "completed",
      currentStep: null,
      completedSteps: ["inventory", "update-wsl", "verify-services", "not-a-real-step"],
      failedStep: null,
      resumeCount: 2,
      interruptionReason: "none",
      blockerCode: null,
      lastTransitionAt: "2026-07-22T01:02:03.000Z",
      projectDir: "/home/alice/sub2api-deploy",
      events: [{ message: "Cookie: session=do-not-leak" }],
    },
    runtime: {
      observedAt: "2026-07-22T01:02:02.000Z",
      phase: "ready",
      windows: {
        supported: true,
        rebootRequired: false,
        firmwareVirtualizationEnabled: true,
        slatSupported: true,
        hypervisorPresent: true,
        systemDriveFreeBytes: 20 * 1024 ** 3,
        userDataDriveFreeBytes: 18 * 1024 ** 3,
      },
      wsl: { installed: true, runtimeReady: true, versionSupported: true, version: "2.4.13.0", distro: "Ubuntu", ready: true },
      docker: { cliReady: true, daemonReady: true },
      compose: { ready: true, projectFound: true },
      containers: { postgres: "running", redis: "running", sub2api: "running" },
      service: { ready: true, health: "healthy", httpStatus: 200 },
      network: { mode: "direct", githubReachable: true, registryReachable: true, outboundReachable: true },
      image: { version: "0.6.0", digest: `sha256:${"e".repeat(64)}`, revision: commit },
      userPath: "C:\\Users\\Alice\\secret",
    },
    webSurface: {
      schemaVersion: 99,
      surface: "service-view",
      state: "suspected-blank",
      originClass: "local-service",
      readyState: "complete",
      netErrorClass: "none",
      processReason: "none",
      bodyPresent: true,
      elementCountBucket: "1-4",
      firstContentfulPaintObserved: false,
      frontend: {
        schemaVersion: 99,
        visibilityState: "visible",
        viewportUsable: true,
        appRootPresent: true,
        frameworkMountObserved: true,
        appRootNodeCountBucket: "1-4",
        appRootElementCountBucket: "1-4",
        moduleScriptCountBucket: "1-4",
        sameOriginModuleScriptCountBucket: "1-4",
        consoleMessage: "frontend-console-secret",
        scriptUrl: "https://cdn.example.invalid/app.js?token=frontend-secret",
      },
      blockedResourceCounts: {
        script: 2,
        xhr: 1,
        websocket: 0,
        subframe: 0,
        other: 3,
        blockedUrl: "https://cdn.example.invalid/app.js?token=blocked-url-query-secret",
      },
      recoveryStage: "spa-route-nudge",
      recoveryResult: "failed",
      url: "http://127.0.0.1:8080/admin/ops?token=web-url-query-secret",
      domText: "网页正文-绝不能导出",
      html: "<main>DOM HTML must never survive</main>",
      token: "web-surface-token-secret",
      cookie: "session=web-surface-cookie-secret",
      consoleError: "console-error-secret",
      localUserPath: "C:\\Users\\WebSurfaceSecret\\AppData",
    },
    conversationFailure: {
      observedAt: "2026-07-22T01:02:03.000Z",
      endpointClass: "responses",
      safeCode: "http.503",
      httpStatus: 503,
      requestId: "11111111-2222-4333-8444-555555555555",
      requestIdHmac: `hmac-sha256:${"a".repeat(64)}`,
      requestBody: "prompt must not survive",
      responseBody: "upstream secret response must not survive",
      errorClass: "service-unavailable",
    },
    accountPool: {
      total: 10,
      active: 7,
      activeAndSchedulable: 4,
      account_id: "account-secret",
      accounts: [{ email: "alice@example.invalid", token: "do-not-leak" }],
    },
    requestQuality: {
      observedAt: "2026-07-22T01:02:03.000Z",
      window: "5m",
      requestCount: 24,
      successCount: 23,
      requestErrors: 1,
      healthScore: 50,
      slaPercent: 95.8,
      upstreamErrorRatePercent: 4.17,
      statusCodeCounts: [{ statusCode: 503, total: 1, requestBody: "no" }],
      errorDistribution: [{ category: "upstream", count: 1, detail: "secret" }],
      rawLogs: "docker logs must not survive",
    },
    missingEvidence: ["ops-api.session", "message-secret-value", "C:\\Users\\Alice"],
    allowedRepairActions: ["run-full-self-check", "export-support-bundle", "arbitrary.shell", "restart-docker-engine"],
    chatHistory: "old conversation must not survive",
    token: "sk-test-secret-value-123456789",
  };
}

test("snapshot is a strict metadata-only allowlist and classifies a 503 conversation failure", () => {
  const snapshot = sanitizeDiagnosticSnapshotV4(unsafeInput(), { packaged: true, platform: "win32", architecture: "x64" });
  assert.equal(snapshot.schemaVersion, 4);
  assert.equal(snapshot.privacyLevel, "metadata-only");
  assert.equal(snapshot.fault.layer, "service-http");
  assert.equal(snapshot.fault.code, "service-http.unavailable");
  assert.equal(snapshot.fault.confidence, "high");
  assert.equal(snapshot.conversationFailure.httpStatus, 503);
  assert.equal(snapshot.conversationFailure.errorClass, "service-unavailable");
  assert.equal(snapshot.conversationFailure.requestIdHash, `hmac-sha256:${"a".repeat(64)}`);
  assert.equal(snapshot.application.provenance.verified, true);
  assert.deepEqual(snapshot.setupJournal.completedSteps, ["inventory", "update-wsl", "verify-services"]);
  assert.equal(snapshot.runtime.firmwareVirtualizationEnabled, true);
  assert.equal(snapshot.runtime.observedAt, "2026-07-22T01:02:02.000Z");
  assert.equal(snapshot.runtime.slatSupported, true);
  assert.equal(snapshot.runtime.hypervisorPresent, true);
  assert.equal(snapshot.runtime.wslRuntimeReady, true);
  assert.equal(snapshot.runtime.wslVersionSupported, true);
  assert.equal(snapshot.runtime.wslVersion, "2.4.13.0");
  assert.equal(snapshot.runtime.systemDriveFreeBytes, 20 * 1024 ** 3);
  assert.equal(snapshot.runtime.userDataDriveFreeBytes, 18 * 1024 ** 3);
  assert.deepEqual(snapshot.webSurface, {
    schemaVersion: 1,
    surface: "service-view",
    state: "suspected-blank",
    originClass: "local-service",
    readyState: "complete",
    netErrorClass: "none",
    processReason: "none",
    bodyPresent: true,
    elementCountBucket: "1-4",
    firstContentfulPaintObserved: false,
    frontend: {
      schemaVersion: 1,
      visibilityState: "visible",
      viewportUsable: true,
      appRootPresent: true,
      frameworkMountObserved: true,
      appRootNodeCountBucket: "1-4",
      appRootElementCountBucket: "1-4",
      moduleScriptCountBucket: "1-4",
      sameOriginModuleScriptCountBucket: "1-4",
    },
    blockedResourceCounts: { script: 2, xhr: 1, websocket: 0, subframe: 0, other: 3 },
    recoveryStage: "spa-route-nudge",
    recoveryResult: "failed",
  });
  assert.deepEqual(snapshot.allowedRepairActions, ["run-full-self-check", "export-support-bundle", "restart-docker-engine"]);
  assert.equal(Object.hasOwn(snapshot.accountPool, "accounts"), false);
  assert.equal(Object.hasOwn(snapshot.runtime, "userPath"), false);
});

test("webSurface is an optional additive v4 field read only from its exact key", () => {
  const options = { appVersion: "0.6.0", platform: "win32", architecture: "x64" };
  const legacy = sanitizeDiagnosticSnapshotV4({
    webSurfaceEvidence: {
      surface: "service-view",
      state: "suspected-blank",
    },
  }, options);
  assert.equal(Object.hasOwn(legacy, "webSurface"), false);
  assert.doesNotMatch(buildDiagnosticBundleV4(legacy, options).report, /网页显示层证据/);

  const explicitNull = sanitizeDiagnosticSnapshotV4({ webSurface: null }, options);
  assert.equal(Object.hasOwn(explicitNull, "webSurface"), true);
  assert.equal(explicitNull.webSurface, null);

  const rejected = sanitizeDiagnosticSnapshotV4({
    triggerCode: "desktop.service-view.blank-after-load",
    webSurface: {
      surface: "forged-surface",
      url: "http://127.0.0.1:8080/?token=must-not-survive",
    },
  }, options);
  assert.equal(rejected.webSurface, null);
  assert.ok(rejected.missingEvidence.includes("web-surface.snapshot"));
  assert.doesNotMatch(JSON.stringify(rejected), /forged-surface|must-not-survive|127\.0\.0\.1/);

  let getterCalled = false;
  const accessorInput = {};
  Object.defineProperty(accessorInput, "webSurface", {
    enumerable: true,
    get() {
      getterCalled = true;
      return { surface: "service-view" };
    },
  });
  const accessorSnapshot = sanitizeDiagnosticSnapshotV4(accessorInput, options);
  assert.equal(getterCalled, false);
  assert.equal(Object.hasOwn(accessorSnapshot, "webSurface"), false);
});

test("unknown Windows prerequisite evidence remains null and legacy guessed WSL versions are rejected", () => {
  const snapshot = sanitizeDiagnosticSnapshotV4({
    runtime: {
      windows: {
        firmwareVirtualizationEnabled: "unknown",
        slatSupported: undefined,
        hypervisorPresent: 1,
        systemDriveFreeBytes: -1,
        userDataDriveFreeBytes: "lots",
      },
      wsl: { installed: true, runtimeReady: undefined, versionSupported: "yes", version: 2 },
    },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.equal(snapshot.runtime.firmwareVirtualizationEnabled, null);
  assert.equal(snapshot.runtime.slatSupported, null);
  assert.equal(snapshot.runtime.hypervisorPresent, null);
  assert.equal(snapshot.runtime.wslRuntimeReady, null);
  assert.equal(snapshot.runtime.wslVersionSupported, null);
  assert.equal(snapshot.runtime.wslVersion, null);
  assert.equal(snapshot.runtime.systemDriveFreeBytes, null);
  assert.equal(snapshot.runtime.userDataDriveFreeBytes, null);
  assert.equal(snapshot.runtime.observedAt, null);
});

test("verified update candidate is a consistency-checked strict allowlist", () => {
  const upstreamCommit = "c".repeat(40);
  const valid = sanitizeDiagnosticSnapshotV4({
    verifiedUpdateCandidate: {
      tag: "v0.1.163",
      commit: upstreamCommit,
      dockerTag: "weishaw/sub2api:0.1.163",
      dockerReference: `weishaw/sub2api:0.1.163@sha256:${"d".repeat(64)}`,
      indexDigest: `sha256:${"d".repeat(64)}`,
      platformDigest: `sha256:${"e".repeat(64)}`,
      configDigest: `sha256:${"f".repeat(64)}`,
      ociVersion: "0.1.163",
      ociRevision: upstreamCommit,
      ociSource: "https://github.com/Wei-Shaw/sub2api",
      installable: true,
      blockingReason: "",
      checkedAt: "2026-07-22T01:00:00.000Z",
      releaseNotes: "must not survive",
    },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.deepEqual(valid.verifiedUpdateCandidate, {
    tag: "v0.1.163",
    commit: upstreamCommit,
    dockerTag: "weishaw/sub2api:0.1.163",
    indexDigest: `sha256:${"d".repeat(64)}`,
    platformDigest: `sha256:${"e".repeat(64)}`,
    configDigest: `sha256:${"f".repeat(64)}`,
    ociVersion: "0.1.163",
    ociRevision: upstreamCommit,
    ociSource: "https://github.com/Wei-Shaw/sub2api",
    installable: true,
    blockingReasons: [],
    checkedAt: "2026-07-22T01:00:00.000Z",
  });
  assert.doesNotMatch(JSON.stringify(valid), /dockerReference|releaseNotes|must not survive/);

  const invalid = sanitizeDiagnosticSnapshotV4({
    verifiedRelease: {
      tag: "v0.1.164?token=do-not-leak",
      commit: "not-a-commit-secret",
      dockerTag: "evil/sub2api:latest",
      indexDigest: `sha256:${"A".repeat(64)}`,
      platformDigest: "not-a-digest",
      configDigest: `sha256:${"f".repeat(64)}`,
      ociVersion: "0.1.165",
      ociRevision: "b".repeat(40),
      ociSource: "https://evil.invalid/token-secret",
      installable: true,
      blockingReason: "registry failed with Authorization: Bearer do-not-leak",
      blockingReasons: ["candidate.source-mismatch", "arbitrary.secret"],
      checkedAt: "not-a-date",
    },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.equal(invalid.verifiedUpdateCandidate.installable, false);
  assert.equal(invalid.verifiedUpdateCandidate.tag, null);
  assert.equal(invalid.verifiedUpdateCandidate.commit, null);
  assert.equal(invalid.verifiedUpdateCandidate.dockerTag, null);
  assert.equal(invalid.verifiedUpdateCandidate.indexDigest, null);
  assert.equal(invalid.verifiedUpdateCandidate.ociSource, null);
  assert.ok(invalid.verifiedUpdateCandidate.blockingReasons.includes("candidate.source-mismatch"));
  assert.ok(invalid.verifiedUpdateCandidate.blockingReasons.includes("docker.registry-unavailable"));
  assert.ok(invalid.verifiedUpdateCandidate.blockingReasons.includes("candidate.verification-failed"));
  assert.equal(invalid.verifiedUpdateCandidate.blockingReasons.includes("arbitrary.secret"), false);
  assert.doesNotMatch(JSON.stringify(invalid), /do-not-leak|Authorization|evil\.invalid|not-a-commit-secret|arbitrary\.secret/);

  const revisionMismatch = sanitizeDiagnosticSnapshotV4({
    verifiedRelease: {
      tag: "v0.1.163",
      commit: upstreamCommit,
      dockerTag: "weishaw/sub2api:0.1.163",
      installable: false,
      blockingReason: "Docker OCI revision does not match the GitHub tag commit",
      checkedAt: "2026-07-22T01:00:00.000Z",
    },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.ok(revisionMismatch.verifiedUpdateCandidate.blockingReasons.includes("oci.revision-mismatch"));
  assert.doesNotMatch(JSON.stringify(revisionMismatch), /Docker OCI revision does not match/);
});

test("published v4 schema requires freshness and matches the fixed update blocking vocabulary", async () => {
  const schema = JSON.parse(await fs.readFile(
    path.join(project, "docs", "schemas", "diagnostic-bundle-v4.schema.json"),
    "utf8",
  ));
  assert.ok(schema.required.includes("verifiedUpdateCandidate"));
  assert.ok(schema.$defs.runtime.required.includes("observedAt"));
  assert.ok(schema.$defs.requestQuality.required.includes("histogram"));
  assert.ok(schema.$defs.requestQuality.required.includes("missingEvidence"));
  assert.ok(schema.$defs.requestQuality.required.includes("collectionIssues"));
  assert.equal(schema.required.includes("webSurface"), false, "webSurface must remain an additive optional v4 field");
  assert.equal(schema.properties.webSurface.anyOf.some((item) => item.type === "null"), true);
  assert.ok(schema.properties.triggerCode.enum.includes("desktop.shell.blank-after-ready"));
  assert.ok(schema.properties.triggerCode.enum.includes("desktop.shell.recovery-exhausted"));
  assert.ok(schema.properties.triggerCode.enum.includes("desktop.service-view.blank-after-ready"));
  assert.equal(schema.$defs.webSurface.additionalProperties, false);
  assert.ok(schema.$defs.webSurface.properties.frontend.required.includes("viewportUsable"));
  assert.ok(schema.$defs.webSurface.properties.recoveryStage.enum.includes("clear-web-cache"));
  assert.match(schema.$defs.webSurface.properties.recoveryStage.description, /legacy 0\.6\.1\/0\.6\.2/);
  assert.ok(schema.$defs.webSurface.properties.recoveryStage.enum.includes("spa-route-nudge"));
  assert.deepEqual(schema.$defs.webSurface.required, [
    "schemaVersion",
    "surface",
    "state",
    "originClass",
    "readyState",
    "netErrorClass",
    "processReason",
    "bodyPresent",
    "elementCountBucket",
    "firstContentfulPaintObserved",
    "blockedResourceCounts",
    "recoveryStage",
    "recoveryResult",
  ]);
  assert.deepEqual(
    schema.$defs.verifiedUpdateCandidate.properties.blockingReasons.items.enum,
    [...VERIFIED_UPDATE_BLOCKING_REASONS],
  );
  assert.ok(schema.$defs.conversationFailure.properties.errorClass.enum.includes("service-error"));
  assert.equal(schema.$defs.conversationFailure.properties.errorClass.enum.includes("upstream-5xx"), false);
});

test("the codebook and AI handoff keep blank-page repair at the desktop display layer", async () => {
  const expectedCodes = [
    "desktop.shell.load-failed",
    "desktop.shell.renderer-gone",
    "desktop.shell.unresponsive",
    "desktop.shell.ready-timeout",
    "desktop.shell.blank-after-ready",
    "desktop.shell.recovery-exhausted",
    "desktop.service-view.navigation-failed",
    "desktop.service-view.blank-after-load",
    "desktop.service-view.blank-after-ready",
    "desktop.service-view.renderer-gone",
    "desktop.service-view.unresponsive",
    "desktop.service-view.resource-policy-blocked",
    "desktop.service-view.recovery-exhausted",
    "desktop.gpu-process-gone",
  ];
  const [codebook, handoff] = await Promise.all([
    fs.readFile(path.join(project, "resources", "diagnostic-codebook.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(project, "docs", "AI_HANDOFF.md"), "utf8"),
  ]);
  for (const code of expectedCodes) {
    const entry = codebook.codes.find((item) => item.faultCode === code);
    assert.ok(entry, `missing diagnostic codebook entry: ${code}`);
    assert.equal(entry.layer, "desktop");
    assert.match(entry.userMessageZh, /[\u3400-\u9fff]/);
  }
  for (const code of [
    "sub2api.frontend.bootstrap-empty",
    "sub2api.frontend.router-empty",
  ]) {
    const entry = codebook.codes.find((item) => item.faultCode === code);
    assert.ok(entry, `missing diagnostic codebook entry: ${code}`);
    assert.equal(entry.layer, "sub2api-service");
    assert.match(entry.userMessageZh, /[\u3400-\u9fff]/);
    assert.match(entry.aiHint, /do not restart WSL, Docker, Compose, containers/i);
  }
  assert.match(handoff, /surface=desktop-shell/);
  assert.match(handoff, /surface=service-view/);
  assert.match(handoff, /desktop\.shell\.blank-after-ready/);
  assert.match(handoff, /reload-shell.*recreate-shell/s);
  assert.match(handoff, /desktop\.service-view\.blank-after-ready/);
  assert.match(handoff, /Do not merge.*blank-after-load/s);
  assert.match(handoff, /official frontend problem/);
  assert.match(handoff, /sub2api\.frontend\.bootstrap-empty/);
  assert.match(handoff, /sub2api\.frontend\.router-empty/);
  assert.match(handoff, /do not restart WSL, Docker, Compose, or\s+containers/);
});

test("bundle files are derived from snapshot and hashes are reproducible", async (t) => {
  const prepared = buildDiagnosticBundleV4(unsafeInput(), { packaged: true, platform: "win32", architecture: "x64" });
  const snapshotJson = JSON.stringify(prepared.snapshot, null, 2) + "\n";
  assert.equal(prepared.files["snapshot.json"].content, snapshotJson);
  assert.equal(prepared.files["snapshot.json"].sha256, digest(snapshotJson));
  assert.equal(prepared.manifest.files["snapshot.json"].sha256, prepared.files["snapshot.json"].sha256);
  assert.equal(prepared.manifest.files["report.md"].sha256, prepared.files["report.md"].sha256);
  assert.match(prepared.report, /Instructions for a new AI session/);
  assert.match(prepared.report, /snapshot\.json.*authoritative/i);
  assert.match(prepared.report, /https:\/\/github\.com\/Ararataki-number-one\/sub2api-desktop/);
  assert.match(prepared.report, /service-http\.unavailable/);
  assert.match(prepared.report, /allowedRepairActions/);
  assert.match(prepared.report, /网页显示层证据/);
  assert.match(prepared.report, /service-view/);
  assert.match(prepared.report, /spa-route-nudge/);
  assert.match(prepared.report, /不得因此重启 WSL、Docker 或容器/);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-support-v4-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const written = await writeSupportBundle(root, unsafeInput(), { packaged: true, platform: "win32", architecture: "x64" });
  assert.equal((await fs.readdir(written.directory)).sort().join(","), "manifest.json,report.md,snapshot.json");
  const [snapshotText, reportText, manifestText] = await Promise.all([
    fs.readFile(written.snapshotPath, "utf8"),
    fs.readFile(written.reportPath, "utf8"),
    fs.readFile(written.manifestPath, "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.authority, "snapshot.json");
  assert.equal(manifest.files["snapshot.json"].sha256, digest(snapshotText));
  assert.equal(manifest.files["report.md"].sha256, digest(reportText));
  assert.equal(written.sha256["manifest.json"], digest(manifestText));
});

test("sanitizing an authoritative snapshot is idempotent", () => {
  const first = sanitizeDiagnosticSnapshotV4(unsafeInput(), {
    packaged: true,
    platform: "win32",
    architecture: "x64",
  });
  const second = sanitizeDiagnosticSnapshotV4(first, {
    appVersion: first.application.version,
    buildProvenance: first.application.provenance,
    packaged: true,
    platform: first.application.platform,
    architecture: first.application.architecture,
    generatedAt: first.generatedAt,
  });

  assert.deepEqual(second, first);
});

test("automatic bundle export preserves the original validated failure snapshot", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-support-export-v4-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const automaticRoot = path.join(root, "automatic");
  const downloadsRoot = path.join(root, "downloads");
  const written = await writeSupportBundle(automaticRoot, unsafeInput(), {
    packaged: true,
    platform: "win32",
    architecture: "x64",
  });
  const exported = await exportAutomaticDiagnosticBundleV4(written.directory, automaticRoot, downloadsRoot);
  assert.equal(exported.sourceDirectory, written.directory);
  for (const name of ["snapshot.json", "report.md", "manifest.json"]) {
    assert.equal(
      await fs.readFile(path.join(exported.directory, name), "utf8"),
      await fs.readFile(path.join(written.directory, name), "utf8"),
    );
  }

  await fs.writeFile(written.reportPath, "tampered report\n", "utf8");
  await assert.rejects(
    exportAutomaticDiagnosticBundleV4(written.directory, automaticRoot, downloadsRoot),
    /integrity-failed/,
  );
  await assert.rejects(
    exportAutomaticDiagnosticBundleV4(path.join(root, "outside"), automaticRoot, downloadsRoot),
    /path-invalid/,
  );
});

test("no forbidden fixture literal survives in any support file", () => {
  const prepared = buildDiagnosticBundleV4(unsafeInput(), { packaged: true, platform: "win32", architecture: "x64" });
  const serialized = `${prepared.files["snapshot.json"].content}\n${prepared.files["report.md"].content}\n${prepared.files["manifest.json"].content}`;
  for (const forbidden of [
    "secret-token-value",
    "Bearer secret-token-value",
    "password=do-not-leak",
    "Cookie: session=do-not-leak",
    "prompt must not survive",
    "upstream secret response must not survive",
    "account-secret",
    "alice@example.invalid",
    "do-not-leak",
    "docker logs must not survive",
    "old conversation must not survive",
    "sk-test-secret-value-123456789",
    "C:\\Users\\Alice",
    "/home/alice/sub2api-deploy",
    "blocked-url-query-secret",
    "web-url-query-secret",
    "网页正文-绝不能导出",
    "DOM HTML must never survive",
    "web-surface-token-secret",
    "web-surface-cookie-secret",
    "console-error-secret",
    "C:\\Users\\WebSurfaceSecret\\AppData",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `forbidden literal leaked: ${forbidden}`);
  }
  assert.match(serialized, /metadata-only/);
  assert.match(serialized, /sha256:/);
});

test("repair actions remain a fixed allowlist", () => {
  assert.ok(ALLOWED_REPAIR_ACTION_IDS.includes("run-full-self-check"));
  assert.ok(ALLOWED_REPAIR_ACTION_IDS.includes("export-support-bundle"));
  assert.equal(ALLOWED_REPAIR_ACTION_IDS.includes("arbitrary.shell"), false);
});

test("automatic diagnostic triggers are fixed code/layer pairs and exclude raw reasons", () => {
  const trigger = diagnosticTrigger("backup.cleanup-failed");
  assert.deepEqual(trigger, { code: "backup.cleanup-failed", layer: "desktop" });
  assert.throws(() => diagnosticTrigger("arbitrary.trigger"), /not-allowlisted/);

  const prepared = buildDiagnosticBundleV4({
    triggerCode: "backup.cleanup-failed",
    triggerLayer: "upstream-provider",
    incidentKind: "backup.cleanup-failed",
    reasonCode: "backup.cleanup-failed",
    fault: { layer: "desktop", code: "backup.cleanup-failed", confidence: "medium" },
    reason: "backup failed with password=must-not-survive",
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });

  assert.equal(prepared.snapshot.triggerCode, "backup.cleanup-failed");
  assert.equal(prepared.snapshot.triggerLayer, "desktop", "the allowlist, not caller input, owns the layer");
  assert.equal(prepared.snapshot.reasonCode, "backup.cleanup-failed");
  assert.doesNotMatch(JSON.stringify(prepared), /must-not-survive|password=/);
});

test("web-surface triggers are fixed desktop-layer codes", () => {
  for (const code of [
    "desktop.shell.load-failed",
    "desktop.shell.renderer-gone",
    "desktop.shell.unresponsive",
    "desktop.shell.ready-timeout",
    "desktop.shell.blank-after-ready",
    "desktop.shell.recovery-exhausted",
    "desktop.service-view.navigation-failed",
    "desktop.service-view.blank-after-load",
    "desktop.service-view.blank-after-ready",
    "desktop.service-view.renderer-gone",
    "desktop.service-view.unresponsive",
    "desktop.service-view.resource-policy-blocked",
    "desktop.service-view.recovery-exhausted",
    "desktop.gpu-process-gone",
  ]) {
    assert.deepEqual(diagnosticTrigger(code), { code, layer: "desktop" });
  }
});

test("conversation evidence is valid only for its report trigger, self-check and freshness window", () => {
  const value = { faultCode: "conversation.observation.not-captured" };
  const binding = {
    value,
    createdAt: 1_000,
    selfCheckId: "self-check-current",
    observationAvailability: "unavailable",
    requestIdHmac: null,
    observationSequence: null,
  };
  const options = {
    now: 2_000,
    freshnessMs: 10_000,
    selfCheckId: "self-check-current",
    requestIdHmac: null,
    observationSequence: null,
  };

  assert.equal(
    selectDiagnosticConversationBinding(binding, "conversation.check-unobserved", options),
    value,
  );
  assert.equal(
    selectDiagnosticConversationBinding(binding, "backup.cleanup-failed", options),
    null,
    "a generic operation failure must not inherit a prior conversation diagnosis",
  );
  assert.equal(
    selectDiagnosticConversationBinding(binding, "conversation.check-unobserved", { ...options, selfCheckId: "self-check-new" }),
    null,
  );
  assert.equal(
    selectDiagnosticConversationBinding(binding, "conversation.check-unobserved", { ...options, now: 20_000 }),
    null,
  );
});

test("observed conversation evidence requires the same immutable sequence, self-check and HMAC", () => {
  const value = { faultCode: "conversation.upstream.unavailable" };
  const requestIdHmac = `hmac-sha256:${"c".repeat(64)}`;
  const binding = {
    value,
    createdAt: 1_000,
    selfCheckId: "self-check-current",
    observationAvailability: "observed",
    requestIdHmac,
    observationSequence: 7,
  };
  const options = {
    now: 2_000,
    freshnessMs: 10_000,
    selfCheckId: "self-check-current",
    requestIdHmac,
    observationSequence: 7,
  };

  assert.equal(selectDiagnosticConversationBinding(binding, "conversation.failure-observed", options), value);
  assert.equal(selectDiagnosticConversationBinding(binding, "conversation.failure-observed", { ...options, observationSequence: 8 }), null);
  assert.equal(selectDiagnosticConversationBinding(binding, "conversation.failure-observed", { ...options, selfCheckId: "self-check-new" }), null);
  assert.equal(selectDiagnosticConversationBinding(binding, "conversation.failure-observed", { ...options, requestIdHmac: `hmac-sha256:${"d".repeat(64)}` }), null);
});

test("safe observation code is the sole authority for status and error class", () => {
  const contradictory503 = sanitizeDiagnosticSnapshotV4({
    conversationFailure: {
      safeCode: "http.503",
      httpStatus: 401,
      status: 429,
      errorClass: "timeout",
      requestId: "raw-id-must-not-be-hashed-without-a-key",
    },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.equal(contradictory503.conversationFailure.httpStatus, 503);
  assert.equal(contradictory503.conversationFailure.errorClass, "service-unavailable");
  assert.equal(contradictory503.conversationFailure.requestIdHash, null);

  const internalError = sanitizeDiagnosticSnapshotV4({
    conversationFailure: { safeCode: "http.500", httpStatus: 503, errorClass: "service-unavailable" },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.equal(internalError.conversationFailure.httpStatus, 500);
  assert.equal(internalError.conversationFailure.errorClass, "service-error");

  const unknown = sanitizeDiagnosticSnapshotV4({
    conversationFailure: { httpStatus: 503, status: 503, errorClass: "service-unavailable" },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.equal(unknown.conversationFailure.httpStatus, null);
  assert.equal(unknown.conversationFailure.safeCode, null);
  assert.equal(unknown.conversationFailure.errorClass, "unknown");
});

test("real IncidentSnapshotV2 aggregate evidence survives the v4 metadata allowlist", () => {
  const snapshot = sanitizeDiagnosticSnapshotV4({
    incident: {
      schemaVersion: 2,
      incidentKind: "upstream-request-quality",
      privacyLevel: "metadata-only",
      observedAt: "2026-07-22T01:02:03.000Z",
      window: "5m",
      sample: { requestCount: 24, slaRequestCount: 24, successCount: 23 },
      quality: {
        healthScore: 50,
        slaPercent: 95.8,
        requestErrorRatePercent: 4.17,
        upstreamErrorRatePercent: 4.17,
        ttftP99Ms: 11_500,
        durationP99Ms: 13_000,
      },
      errorCounts: { requestErrors: 1, businessLimited: 0, upstreamExcluding429And529: 1, upstream429: 0, upstream529: 0 },
      thresholds: { slaPercentMin: 99, ttftP99MsMax: 10_000, requestErrorRatePercentMax: 5, upstreamErrorRatePercentMax: 5 },
      histogram: { totalRequests: 24, bucketCounts: [2, 5, 17] },
      errorDistribution: [{ category: "upstream", count: 1 }],
      statusCodeDistribution: [{ statusCode: 200, count: 23 }, { statusCode: 503, count: 1 }],
      missingEvidence: ["metric_thresholds"],
      collectionIssues: [{ source: "metric_thresholds", kind: "http_status", httpStatus: 401 }],
      breaches: ["health_score", "ttft_p99"],
      triggered: true,
    },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });

  assert.deepEqual(snapshot.requestQuality.statusCodeCounts, [{ status: 200, count: 23 }, { status: 503, count: 1 }]);
  assert.deepEqual(snapshot.requestQuality.errorCategoryCounts, [{ category: "upstream", count: 1 }]);
  assert.deepEqual(snapshot.requestQuality.histogram, { totalRequests: 24, bucketCounts: [2, 5, 17] });
  assert.deepEqual(snapshot.requestQuality.missingEvidence, ["metric_thresholds"]);
  assert.deepEqual(snapshot.requestQuality.collectionIssues, [{ source: "metric_thresholds", kind: "http_status", httpStatus: 401 }]);
  assert.ok(snapshot.missingEvidence.includes("request-quality.metric_thresholds"));
  assert.ok(snapshot.missingEvidence.includes("request-quality.metric_thresholds.http_status"));
});

test("other HTTP categories preserve safe metadata without synthetic status numbers", () => {
  for (const [code, errorClass] of [
    ["http.other-4xx", "other-4xx"],
    ["http.other-5xx", "other-5xx"],
  ]) {
    const snapshot = sanitizeDiagnosticSnapshotV4({
      triggerCode: "conversation.failure-observed",
      triggerLayer: "ambiguous",
      observation: {
        code,
        httpStatus: code === "http.other-4xx" ? 418 : 502,
        status: code === "http.other-4xx" ? 451 : 504,
        endpointClass: "responses",
        requestIdHmac: `hmac-sha256:${"b".repeat(64)}`,
      },
    }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
    assert.equal(snapshot.conversationFailure.httpStatus, null);
    assert.equal(snapshot.conversationFailure.safeCode, code);
    assert.equal(snapshot.conversationFailure.errorClass, errorClass);
    assert.doesNotMatch(JSON.stringify(snapshot.conversationFailure), /"httpStatus":(?:499|599)/);
  }
});

test("accepts the conversation classifier and observation gateway metadata contracts", () => {
  const requestIdHmac = `hmac-sha256:${"f".repeat(64)}`;
  const snapshot = sanitizeDiagnosticSnapshotV4({
    diagnosis: {
      incidentKind: "codex-conversation-failure",
      faultCode: "conversation.upstream.unavailable",
      faultLayer: "upstream-provider",
      confidence: "high",
      recommendedActionIds: ["retry-upstream", "export-support-bundle"],
      summary: "this free text is intentionally excluded",
    },
    observation: {
      schemaVersion: 1,
      privacyLevel: "metadata-only",
      code: "http.503",
      requestIdHmac,
      latencyBucket: "1s-5s",
      requestBytesBucket: "1kib-16kib",
      responseBytesBucket: "1b-1kib",
    },
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });
  assert.deepEqual(snapshot.fault, {
    layer: "upstream-provider",
    code: "conversation.upstream.unavailable",
    confidence: "high",
  });
  assert.equal(snapshot.conversationFailure.httpStatus, 503);
  assert.equal(snapshot.conversationFailure.safeCode, "http.503");
  assert.equal(snapshot.conversationFailure.requestIdHash, requestIdHmac);
  assert.deepEqual(snapshot.allowedRepairActions, ["retry-upstream", "export-support-bundle"]);
  assert.doesNotMatch(JSON.stringify(snapshot), /this free text/);
});

test("an unobserved manual diagnosis keeps the request status unknown and explains the evidence scope", () => {
  const bundle = buildDiagnosticBundleV4({
    incidentKind: "codex-conversation-failure",
    diagnosis: {
      incidentKind: "codex-conversation-failure",
      faultCode: "conversation.observation.not-captured",
      faultLayer: "ambiguous",
      confidence: "low",
      recommendedActionIds: ["run-full-self-check", "export-support-bundle"],
    },
    selfCheck: {
      schemaVersion: 1,
      id: "manual-check-1",
      depth: "quick",
      status: "healthy",
      startedAt: "2026-07-22T01:00:00.000Z",
      finishedAt: "2026-07-22T01:00:01.000Z",
      durationMs: 1000,
      checks: [],
      primaryFault: null,
      primaryFaultLayer: null,
      confidence: "none",
      recoveryPolicy: "none",
      automaticRecoveryAllowed: false,
    },
    conversationFailure: null,
    missingEvidence: ["conversation.observation", "conversation.http-status.not-captured"],
    allowedRepairActions: ["run-full-self-check", "export-support-bundle"],
  }, { appVersion: "0.6.0", platform: "win32", architecture: "x64" });

  assert.equal(bundle.snapshot.conversationFailure, null);
  assert.ok(bundle.snapshot.missingEvidence.includes("conversation.http-status.not-captured"));
  assert.match(bundle.report, /本机链路检查结果，但未捕获该次状态码/);
  assert.doesNotMatch(bundle.files["snapshot.json"].content, /transport\.failure|requestIdHmac|httpStatus\"\s*:\s*503/);
});
