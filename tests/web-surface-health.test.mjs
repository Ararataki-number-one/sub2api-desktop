import assert from "node:assert/strict";
import test from "node:test";

const {
  MAX_BLOCKED_RESOURCE_COUNT,
  WEB_SURFACE_RECOVERY_WINDOW_MS,
  WebSurfaceRecoveryGate,
  classifyRenderProbe,
  classifyShellRenderProbe,
  sanitizeWebSurfaceEvidence,
} = await import("../dist-electron/web-surface-health.js");

test("render probes accept an interactive visible SPA before optional resources finish", () => {
  assert.deepEqual(classifyRenderProbe({
    readyState: "loading",
    bodyPresent: true,
    elementCount: 50,
    firstContentfulPaintObserved: true,
  }), {
    state: "pending",
    readyState: "loading",
    bodyPresent: true,
    elementCountBucket: "5+",
    firstContentfulPaintObserved: true,
  });
  assert.equal(classifyRenderProbe({
    readyState: "interactive",
    bodyPresent: true,
    elementCount: 1,
    firstContentfulPaintObserved: true,
  }).state, "healthy");

  for (const elementCount of [1, 4, 5]) {
    assert.equal(classifyRenderProbe({
      readyState: "complete",
      bodyPresent: true,
      elementCount,
      firstContentfulPaintObserved: false,
    }).state, "healthy");
  }

  assert.equal(classifyRenderProbe({
    readyState: "unknown",
    bodyPresent: true,
    elementCount: 5,
    firstContentfulPaintObserved: false,
  }).state, "pending");
  assert.equal(classifyRenderProbe({
    readyState: "complete",
    bodyPresent: true,
    elementCount: 0,
    firstContentfulPaintObserved: true,
  }).state, "suspected-blank");
  assert.equal(classifyRenderProbe({
    readyState: "complete",
    bodyPresent: false,
    elementCount: 0,
    firstContentfulPaintObserved: false,
  }).state, "suspected-blank");
});

test("render probe normalization rejects invented DOM metadata", () => {
  assert.deepEqual(classifyRenderProbe({
    readyState: "complete",
    bodyPresent: "yes",
    elementCount: 4.5,
    firstContentfulPaintObserved: 1,
    bodyText: "must not be inspected",
  }), {
    state: "suspected-blank",
    readyState: "complete",
    bodyPresent: null,
    elementCountBucket: "unknown",
    firstContentfulPaintObserved: null,
  });

  assert.equal(classifyRenderProbe(null).state, "pending");
});

test("frontend bootstrap evidence is metadata-only and distinguishes an empty mounted SPA", () => {
  const probe = classifyRenderProbe({
    readyState: "complete",
    bodyPresent: true,
    elementCount: 0,
    firstContentfulPaintObserved: false,
    frontend: {
      visibilityState: "visible",
      viewportUsable: true,
      appRootPresent: true,
      frameworkMountObserved: true,
      appRootNodeCount: 1,
      appRootElementCount: 0,
      moduleScriptCount: 1,
      sameOriginModuleScriptCount: 1,
      html: "<div>secret</div>",
      url: "http://127.0.0.1:8080/admin/ops?token=secret",
    },
  });

  assert.equal(probe.state, "suspected-blank");
  assert.deepEqual(probe.frontend, {
    schemaVersion: 1,
    visibilityState: "visible",
    viewportUsable: true,
    appRootPresent: true,
    frameworkMountObserved: true,
    appRootNodeCountBucket: "1-4",
    appRootElementCountBucket: "0",
    moduleScriptCountBucket: "1-4",
    sameOriginModuleScriptCountBucket: "1-4",
  });

  const safe = sanitizeWebSurfaceEvidence({
    surface: "service-view",
    frontend: {
      schemaVersion: 99,
      visibilityState: "hidden",
      viewportUsable: false,
      appRootPresent: true,
      frameworkMountObserved: false,
      appRootNodeCountBucket: "0",
      appRootElementCountBucket: "0",
      moduleScriptCountBucket: "5+",
      sameOriginModuleScriptCountBucket: "1-4",
      console: "private console output",
      scriptUrl: "https://example.invalid/private.js?token=secret",
    },
  });
  assert.deepEqual(safe.frontend, {
    schemaVersion: 1,
    visibilityState: "hidden",
    viewportUsable: false,
    appRootPresent: true,
    frameworkMountObserved: false,
    appRootNodeCountBucket: "0",
    appRootElementCountBucket: "0",
    moduleScriptCountBucket: "5+",
    sameOriginModuleScriptCountBucket: "1-4",
  });
  assert.doesNotMatch(JSON.stringify(safe), /private|example|token|console|scriptUrl/i);
  assert.equal(Object.isFrozen(safe.frontend), true);

  assert.equal(classifyRenderProbe({
    readyState: "complete",
    bodyPresent: true,
    elementCount: 0,
    firstContentfulPaintObserved: false,
    frontend: {
      visibilityState: "visible",
      viewportUsable: false,
      appRootPresent: true,
      frameworkMountObserved: true,
      appRootNodeCount: 1,
      appRootElementCount: 1,
      moduleScriptCount: 1,
      sameOriginModuleScriptCount: 1,
    },
  }).state, "healthy");

  assert.equal(classifyRenderProbe({
    readyState: "complete",
    bodyPresent: true,
    elementCount: 0,
    firstContentfulPaintObserved: false,
    frontend: {
      visibilityState: "visible",
      viewportUsable: true,
      appRootPresent: true,
      frameworkMountObserved: true,
      appRootNodeCount: 1,
      appRootElementCount: 1,
      moduleScriptCount: 1,
      sameOriginModuleScriptCount: 1,
    },
  }).state, "suspected-blank");
});

test("shell marker only accepts a currently populated desktop root", () => {
  assert.equal(classifyShellRenderProbe({
    readyState: "loading",
    bodyPresent: true,
    elementCount: 5,
    firstContentfulPaintObserved: true,
  }).state, "pending");
  assert.equal(classifyShellRenderProbe({
    readyState: "complete",
    bodyPresent: true,
    elementCount: 0,
    desktopSurfaceState: "ready",
  }).state, "suspected-blank");
  assert.equal(classifyShellRenderProbe({
    readyState: "complete",
    bodyPresent: true,
    elementCount: 1,
    desktopSurfaceState: "fatal",
  }).state, "suspected-blank");
  assert.equal(classifyShellRenderProbe({
    readyState: "complete",
    bodyPresent: true,
    elementCount: 1,
    desktopSurfaceState: "untrusted",
  }).state, "suspected-blank");
});

test("web-surface sanitizer emits only the metadata allowlist and clamps counters", () => {
  let getterCalls = 0;
  const unsafe = {
    schemaVersion: 999,
    surface: "service-view",
    state: "suspected-blank",
    originClass: "local-service",
    readyState: "complete",
    netErrorClass: "connection",
    processReason: "crashed",
    bodyPresent: true,
    elementCountBucket: "1-4",
    firstContentfulPaintObserved: false,
    blockedResourceCounts: {
      script: Number.MAX_SAFE_INTEGER,
      xhr: -7,
      websocket: 2.5,
      subframe: 12,
      other: "9",
      url: "https://evil.invalid/?token=secret",
    },
    recoveryStage: "spa-route-nudge",
    recoveryResult: "failed",
    url: "http://127.0.0.1:8080/admin/ops?token=secret",
    title: "private title",
    bodyText: "private DOM text",
    html: "<main>private response</main>",
    cookie: "session=secret",
    token: "sk-secret",
    path: "C:\\Users\\private\\file",
  };
  Object.defineProperty(unsafe, "requestBody", {
    enumerable: true,
    get() {
      getterCalls += 1;
      throw new Error("sanitizer must not invoke unknown accessors");
    },
  });

  const safe = sanitizeWebSurfaceEvidence(unsafe);
  assert.ok(safe);
  assert.deepEqual(safe, {
    schemaVersion: 1,
    surface: "service-view",
    state: "suspected-blank",
    originClass: "local-service",
    readyState: "complete",
    netErrorClass: "connection",
    processReason: "crashed",
    bodyPresent: true,
    elementCountBucket: "1-4",
    firstContentfulPaintObserved: false,
    blockedResourceCounts: {
      script: MAX_BLOCKED_RESOURCE_COUNT,
      xhr: 0,
      websocket: 0,
      subframe: 12,
      other: 0,
    },
    recoveryStage: "spa-route-nudge",
    recoveryResult: "failed",
  });
  assert.equal(getterCalls, 0);
  assert.deepEqual(Object.keys(safe), [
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
  assert.doesNotMatch(
    JSON.stringify(safe),
    /evil|token|private|cookie|requestBody|bodyText|html|Users|session|sk-secret/i,
  );
  assert.equal(Object.isFrozen(safe), true);
  assert.equal(Object.isFrozen(safe.blockedResourceCounts), true);
});

test("sanitizer rejects an unknown surface and normalizes every invalid allowlisted value", () => {
  assert.equal(sanitizeWebSurfaceEvidence(null), null);
  assert.equal(sanitizeWebSurfaceEvidence([]), null);
  assert.equal(sanitizeWebSurfaceEvidence({ surface: "browser" }), null);

  const safe = sanitizeWebSurfaceEvidence({
    surface: "desktop-shell",
    state: "totally-fine",
    originClass: "https://evil.invalid",
    readyState: "finished",
    netErrorClass: "ERR_CONNECTION_REFUSED",
    processReason: "secret-process-message",
    bodyPresent: 1,
    elementCountBucket: "10000",
    firstContentfulPaintObserved: "true",
    blockedResourceCounts: Object.create({ script: 900 }),
    recoveryStage: "delete-user-data",
    recoveryResult: "maybe",
  });

  assert.deepEqual(safe, {
    schemaVersion: 1,
    surface: "desktop-shell",
    state: "unknown",
    originClass: "unknown",
    readyState: "unknown",
    netErrorClass: "unknown",
    processReason: "unknown",
    bodyPresent: null,
    elementCountBucket: "unknown",
    firstContentfulPaintObserved: null,
    blockedResourceCounts: { script: 0, xhr: 0, websocket: 0, subframe: 0, other: 0 },
    recoveryStage: "none",
    recoveryResult: "none",
  });
});

test("service recovery is ordered, concurrent observations deduplicate, and exhaustion is bounded", () => {
  const gate = new WebSurfaceRecoveryGate();
  const first = gate.acquire("service-view", 1_000);
  assert.deepEqual(
    { kind: first.kind, stage: first.stage, attempt: first.attempt },
    { kind: "run", stage: "spa-route-nudge", attempt: 1 },
  );
  assert.equal(first.kind, "run");

  const duplicate = gate.acquire("service-view", 1_001);
  assert.deepEqual(
    { kind: duplicate.kind, stage: duplicate.stage, attempt: duplicate.attempt },
    { kind: "deduplicated", stage: "spa-route-nudge", attempt: 1 },
  );
  assert.equal(gate.complete("service-view", first.leaseId + 100, "failed", 1_002), false);
  assert.equal(gate.complete("service-view", first.leaseId, "failed", 1_003), true);

  const second = gate.acquire("service-view", 1_004);
  assert.equal(second.kind, "run");
  assert.equal(second.stage, "reload-ignoring-cache");
  assert.equal(second.attempt, 2);
  assert.equal(gate.complete("service-view", second.leaseId, "failed", 1_005), true);

  const third = gate.acquire("service-view", 1_006);
  assert.equal(third.kind, "run");
  assert.equal(third.stage, "recreate-service-view");
  assert.equal(third.attempt, 3);
  assert.equal(gate.complete("service-view", third.leaseId, "failed", 1_007), true);

  const exhausted = gate.acquire("service-view", 1_008);
  assert.deepEqual(
    { kind: exhausted.kind, stage: exhausted.stage, attempt: exhausted.attempt },
    { kind: "exhausted", stage: "exhausted", attempt: 3 },
  );
});

test("shell recovery uses its shorter sequence and successful recovery resets the gate", () => {
  const gate = new WebSurfaceRecoveryGate();
  const first = gate.acquire("desktop-shell", 2_000);
  assert.equal(first.kind, "run");
  assert.equal(first.stage, "reload-shell");
  assert.equal(gate.complete("desktop-shell", first.leaseId, "failed", 2_001), true);

  const second = gate.acquire("desktop-shell", 2_002);
  assert.equal(second.kind, "run");
  assert.equal(second.stage, "recreate-shell");
  assert.equal(gate.complete("desktop-shell", second.leaseId, "succeeded", 2_003), true);

  const afterSuccess = gate.acquire("desktop-shell", 2_004);
  assert.equal(afterSuccess.kind, "run");
  assert.equal(afterSuccess.stage, "reload-shell");
  assert.equal(afterSuccess.attempt, 1);
  assert.equal(afterSuccess.windowStartedAt, 2_004);
});

test("a five-minute expiry starts a new sequence and invalidates an old concurrent lease", () => {
  const gate = new WebSurfaceRecoveryGate();
  const old = gate.acquire("service-view", 10_000);
  assert.equal(old.kind, "run");

  const fresh = gate.acquire("service-view", 10_000 + WEB_SURFACE_RECOVERY_WINDOW_MS);
  assert.equal(fresh.kind, "run");
  assert.equal(fresh.stage, "spa-route-nudge");
  assert.equal(fresh.attempt, 1);
  assert.notEqual(fresh.leaseId, old.leaseId);
  assert.equal(gate.complete("service-view", old.leaseId, "succeeded", 10_001), false);
  assert.equal(gate.complete("service-view", fresh.leaseId, "failed", 10_000 + WEB_SURFACE_RECOVERY_WINDOW_MS + 1), true);
  assert.equal(gate.acquire("service-view", 10_000 + WEB_SURFACE_RECOVERY_WINDOW_MS + 2).stage, "reload-ignoring-cache");
});

test("desktop and service recovery sequences are independent", () => {
  const gate = new WebSurfaceRecoveryGate();
  const service = gate.acquire("service-view", 50_000);
  const shell = gate.acquire("desktop-shell", 50_000);
  assert.equal(service.kind, "run");
  assert.equal(service.stage, "spa-route-nudge");
  assert.equal(shell.kind, "run");
  assert.equal(shell.stage, "reload-shell");
  assert.throws(() => gate.acquire("unknown", 50_000), /web-surface-invalid/);
  assert.throws(() => gate.acquire("service-view", Number.NaN), /recovery-time-invalid/);
});
