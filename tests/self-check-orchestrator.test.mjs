import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const { runDesktopSelfCheck } = await import(
  pathToFileURL(path.join(compiledRoot, "self-check-orchestrator.js")).href
);

const PREFLIGHT_IDS = [
  "wsl",
  "distro",
  "wsl-runtime",
  "wsl2",
  "manager-tools",
  "write-tools",
  "docker-cli",
  "docker-daemon",
  "compose",
  "project",
  "compose-services",
  "service-bind",
];

function capability(state = "ready") {
  return {
    state,
    available: state === "ready",
    required: true,
    blockingCheckIds: [],
  };
}

function preflight(overrides = {}) {
  const statuses = overrides.statuses ?? {};
  return {
    policyVersion: 1,
    distroId: "ubuntu",
    ready: true,
    canProvision: false,
    checks: PREFLIGHT_IDS.map((id) => ({
      id,
      label: id,
      status: statuses[id] ?? "ready",
      detail: statuses[id] && statuses[id] !== "ready" ? `${id} is unavailable` : `${id} is ready`,
    })),
    capabilities: {
      runExisting: capability(),
      provision: capability("blocked"),
      clash: capability("not-required"),
      update: capability(),
      diagnose: capability(),
    },
  };
}

function runtimeStatus(overrides = {}) {
  return {
    phase: "ready",
    message: "Sub2API is ready",
    distro: "Ubuntu-24.04",
    projectFound: true,
    dockerReady: true,
    postgresRunning: true,
    postgresHealth: "healthy",
    redisRunning: true,
    redisHealth: "healthy",
    containerRunning: true,
    containerHealth: "healthy",
    gateway: "172.20.0.1",
    relayReady: false,
    proxyCountry: "TW",
    networkReachable: true,
    serviceReady: true,
    image: "weishaw/sub2api:0.1.162",
    imageVersion: "0.1.162",
    imageRevision: "a".repeat(40),
    lockedVersion: "0.1.162",
    lockedReference: `weishaw/sub2api:0.1.162@sha256:${"b".repeat(64)}`,
    lockedDigest: `sha256:${"b".repeat(64)}`,
    lockedRevision: "a".repeat(40),
    updateConsistency: "consistent",
    operationWarning: "",
    operationJournalOperation: "",
    operationJournalPhase: "",
    operationJournalBackupPath: "",
    operationJournalSafetyBackupPath: "",
    updatedAt: "2026-07-22T08:00:00.000Z",
    ...overrides,
  };
}

function runtime(overrides = {}) {
  return {
    action: "status",
    exitCode: 0,
    status: runtimeStatus(overrides),
    events: [],
    logs: [],
  };
}

function incident(selfCheckId, overrides = {}) {
  return {
    schemaVersion: 2,
    incidentKind: "upstream-request-quality",
    privacyLevel: "metadata-only",
    selfCheckId,
    observedAt: "2026-07-22T08:00:00.000Z",
    window: "5m",
    sample: { requestCount: 20, slaRequestCount: 20, successCount: 20 },
    quality: {
      healthScore: 100,
      slaPercent: 100,
      requestErrorRatePercent: 0,
      upstreamErrorRatePercent: 0,
      ttftP99Ms: 300,
      durationP99Ms: 1_000,
    },
    errorCounts: {
      requestErrors: 0,
      businessLimited: 0,
      upstreamExcluding429And529: 0,
      upstream429: 0,
      upstream529: 0,
    },
    thresholds: {
      slaPercentMin: 99,
      ttftP99MsMax: 10_000,
      requestErrorRatePercentMax: 5,
      upstreamErrorRatePercentMax: 5,
    },
    histogram: { totalRequests: 20, bucketCounts: [4, 8, 8] },
    errorDistribution: [],
    statusCodeDistribution: [{ statusCode: 200, count: 20 }],
    missingEvidence: [],
    collectionIssues: [],
    breaches: [],
    triggered: false,
    ...overrides,
  };
}

function accountHealth(selfCheckId, overrides = {}) {
  return {
    schemaVersion: 1,
    privacyLevel: "counts-only",
    observedAt: "2026-07-22T08:00:00.000Z",
    selfCheckId,
    total: 2,
    active: 2,
    activeAndSchedulable: 2,
    error: 0,
    expired: 0,
    rateLimited: 0,
    overloaded: 0,
    tempUnschedulable: 0,
    quotaExhausted: 0,
    concurrencySaturated: 0,
    ...overrides,
  };
}

function verifiedRelease(overrides = {}) {
  const version = "0.1.163";
  return {
    tag: `v${version}`,
    version,
    url: `https://github.com/Wei-Shaw/sub2api/releases/tag/v${version}`,
    publishedAt: "2026-07-22T07:00:00.000Z",
    repository: "Wei-Shaw/sub2api",
    commit: "c".repeat(40),
    dockerTag: `weishaw/sub2api:${version}`,
    dockerReference: `weishaw/sub2api:${version}@sha256:${"d".repeat(64)}`,
    indexDigest: `sha256:${"d".repeat(64)}`,
    platformDigest: `sha256:${"e".repeat(64)}`,
    configDigest: `sha256:${"f".repeat(64)}`,
    ociVersion: version,
    ociRevision: "c".repeat(40),
    ociSource: "https://github.com/Wei-Shaw/sub2api",
    installable: true,
    blockingReason: "",
    ...overrides,
  };
}

function settings(overrides = {}) {
  return {
    schemaVersion: 5,
    setupComplete: true,
    distro: "Ubuntu-24.04",
    projectDir: "~/sub2api-deploy",
    serviceUrl: "http://127.0.0.1:8080",
    networkMode: "direct",
    proxyPort: 7890,
    relayPort: 17890,
    autoStart: true,
    autoLaunchClash: false,
    clashPath: "",
    autoCheckUpdates: true,
    aggregateRequestDiagnostics: true,
    updateManifestUrl: "",
    ...overrides,
  };
}

function dependencies(options = {}) {
  const calls = {
    preflight: 0,
    runtime: 0,
    windowsHealth: 0,
    ops: 0,
    accountHealth: 0,
    officialRelease: 0,
  };
  const result = {
    settings: settings(options.settings),
    async collectPreflight() {
      calls.preflight += 1;
      return options.preflight ?? preflight();
    },
    async collectRuntime() {
      calls.runtime += 1;
      return options.runtime ?? runtime();
    },
    async probeWindowsHealth() {
      calls.windowsHealth += 1;
      return options.windowsHealth ?? true;
    },
    async collectOps(selfCheckId) {
      calls.ops += 1;
      return incident(selfCheckId, options.incident);
    },
    async collectAccountHealth(selfCheckId) {
      calls.accountHealth += 1;
      return accountHealth(selfCheckId, options.accountHealth);
    },
    async collectOfficialRelease() {
      calls.officialRelease += 1;
      return options.verifiedRelease ?? verifiedRelease();
    },
  };
  return { calls, result };
}

function check(run, id) {
  const result = run.checks.find((item) => item.id === id);
  assert.ok(result, `Expected self-check result for ${id}`);
  return result;
}

test("quick self-check completes a healthy chain and reuses collected evidence", async () => {
  const fixture = dependencies();
  const progress = [];

  const artifacts = await runDesktopSelfCheck("quick", fixture.result, (item, selfCheckId) => {
    progress.push({ id: item.id, status: item.status, selfCheckId });
  });

  assert.equal(artifacts.run.status, "healthy");
  assert.equal(artifacts.run.primaryFault, null);
  assert.equal(artifacts.run.automaticRecoveryAllowed, false);
  assert.equal(artifacts.run.checks.length, 17);
  assert.equal(artifacts.run.checks.every((item) => item.status === "pass"), true);
  assert.equal(artifacts.incident.selfCheckId, artifacts.run.id);
  assert.equal(artifacts.accountHealth.selfCheckId, artifacts.run.id);
  assert.equal(artifacts.verifiedRelease, null);
  assert.deepEqual(fixture.calls, {
    preflight: 1,
    runtime: 1,
    windowsHealth: 1,
    ops: 1,
    accountHealth: 1,
    officialRelease: 0,
  });
  assert.equal(progress.every((item) => item.selfCheckId === artifacts.run.id), true);
  assert.equal(progress.filter((item) => item.status === "running").length, 17);
  assert.equal(progress.filter((item) => item.status === "pass").length, 17);
});

test("WSL self-check reports the stable Windows prerequisite cause before generic distro probes", async () => {
  const fixture = dependencies({ settings: { setupComplete: false } });
  fixture.result.collectWindowsPrerequisites = async () => ({
    blockingCodes: ["firmware-virtualization-disabled"],
    windowsRebootPending: false,
    wslFeaturesReady: false,
    wslRuntimeReady: false,
    wslVersionSupported: false,
    wslVersion: null,
  });

  const { run } = await runDesktopSelfCheck("quick", fixture.result);
  const wsl = check(run, "wsl-runtime");
  assert.equal(wsl.status, "fail");
  assert.equal(wsl.code, "windows.firmware-virtualization-disabled");
  assert.match(wsl.summary, /BIOS\/UEFI/);
  assert.equal(fixture.calls.preflight, 0);
});

test("Docker daemon failure is the root cause and blocks its dependent service chain", async () => {
  const fixture = dependencies({
    preflight: preflight({ statuses: { "docker-daemon": "error" } }),
  });

  const { run } = await runDesktopSelfCheck("quick", fixture.result);

  assert.equal(run.status, "failed");
  assert.equal(run.primaryFaultLayer, "docker");
  assert.equal(run.primaryFault.checkId, "docker-daemon");
  assert.equal(run.primaryFault.code, "environment.docker-daemon.failed");
  assert.equal(run.recoveryPolicy, "safe-local-recovery");
  assert.equal(run.automaticRecoveryAllowed, true);
  for (const id of [
    "docker-compose",
    "compose-project",
    "postgres-container",
    "redis-container",
    "sub2api-container",
    "sub2api-health",
    "windows-service-port",
    "ops-session",
    "account-pool",
    "upstream-quality",
  ]) {
    assert.equal(check(run, id).status, "skipped", `${id} should be dependency-blocked`);
    assert.equal(check(run, id).code, "dependency-blocked");
  }
  assert.equal(fixture.calls.windowsHealth, 0);
  assert.equal(fixture.calls.ops, 0);
  assert.equal(fixture.calls.accountHealth, 0);
});

test("a stopped PostgreSQL container is classified as the root cause and blocks Sub2API", async () => {
  const fixture = dependencies({
    runtime: runtime({ postgresRunning: false, postgresHealth: "not-running" }),
  });

  const { run } = await runDesktopSelfCheck("quick", fixture.result);

  assert.equal(run.status, "failed");
  assert.equal(run.primaryFaultLayer, "containers");
  assert.equal(run.primaryFault.checkId, "postgres-container");
  assert.equal(run.primaryFault.code, "containers.postgres-not-running");
  assert.equal(run.recoveryPolicy, "safe-local-recovery");
  assert.equal(run.automaticRecoveryAllowed, true);
  assert.equal(check(run, "redis-container").status, "pass");
  for (const id of [
    "sub2api-container",
    "sub2api-health",
    "windows-service-port",
    "ops-session",
    "account-pool",
    "upstream-quality",
  ]) {
    assert.equal(check(run, id).status, "skipped", `${id} should be dependency-blocked`);
    assert.equal(check(run, id).code, "dependency-blocked");
  }
  assert.equal(fixture.calls.runtime, 1);
  assert.equal(fixture.calls.windowsHealth, 0);
  assert.equal(fixture.calls.ops, 0);
  assert.equal(fixture.calls.accountHealth, 0);
});

test("an unhealthy Redis container is classified as the root cause and blocks Sub2API", async () => {
  const fixture = dependencies({
    runtime: runtime({ redisHealth: "unhealthy" }),
  });

  const { run } = await runDesktopSelfCheck("quick", fixture.result);

  assert.equal(run.status, "failed");
  assert.equal(run.primaryFaultLayer, "containers");
  assert.equal(run.primaryFault.checkId, "redis-container");
  assert.equal(run.primaryFault.code, "containers.redis-unhealthy");
  assert.equal(run.recoveryPolicy, "safe-local-recovery");
  assert.equal(run.automaticRecoveryAllowed, true);
  assert.equal(check(run, "postgres-container").status, "pass");
  for (const id of [
    "sub2api-container",
    "sub2api-health",
    "windows-service-port",
    "ops-session",
    "account-pool",
    "upstream-quality",
  ]) {
    assert.equal(check(run, id).status, "skipped", `${id} should be dependency-blocked`);
    assert.equal(check(run, id).code, "dependency-blocked");
  }
  assert.equal(fixture.calls.runtime, 1);
  assert.equal(fixture.calls.windowsHealth, 0);
  assert.equal(fixture.calls.ops, 0);
  assert.equal(fixture.calls.accountHealth, 0);
});

test("an account pool without schedulable accounts is report-only", async () => {
  const fixture = dependencies({
    accountHealth: {
      total: 3,
      active: 3,
      activeAndSchedulable: 0,
      quotaExhausted: 3,
    },
  });

  const artifacts = await runDesktopSelfCheck("quick", fixture.result);

  assert.equal(artifacts.run.status, "failed");
  assert.equal(artifacts.run.primaryFaultLayer, "account-pool");
  assert.equal(artifacts.run.primaryFault.code, "account-pool.no-schedulable");
  assert.equal(artifacts.run.recoveryPolicy, "report-only");
  assert.equal(artifacts.run.automaticRecoveryAllowed, false);
  assert.equal(check(artifacts.run, "sub2api-health").status, "pass");
  assert.equal(check(artifacts.run, "upstream-quality").status, "pass");
  assert.equal(artifacts.accountHealth.activeAndSchedulable, 0);
  assert.equal(artifacts.accountHealth.selfCheckId, artifacts.run.id);
});

test("ops-session preserves stable aggregate reasons when all read-only evidence is unavailable", async () => {
  const sources = ["overview", "metric_thresholds", "error_distribution", "latency_histogram"];
  const cases = [
    {
      expected: "ops.admin-session-invalid",
      issues: sources.map((source) => ({ source, kind: "http_status", httpStatus: 401 })),
    },
    {
      expected: "ops.admin-session-forbidden",
      issues: sources.map((source) => ({ source, kind: "http_status", httpStatus: 403 })),
    },
    {
      expected: "ops.api-unsupported",
      issues: sources.map((source, index) => ({ source, kind: "http_status", httpStatus: index % 2 ? 405 : 404 })),
    },
    {
      expected: "ops.network-unavailable",
      issues: sources.map((source, index) => ({ source, kind: index % 2 ? "timeout" : "network_error" })),
    },
    {
      expected: "ops.api-incompatible",
      issues: sources.map((source, index) => ({ source, kind: index % 2 ? "invalid_shape" : "malformed_json" })),
    },
    {
      expected: "ops.session-or-api-unavailable",
      issues: sources.map((source, index) => index === 0
        ? { source, kind: "http_status", httpStatus: 401 }
        : { source, kind: "network_error" }),
    },
  ];

  for (const scenario of cases) {
    const fixture = dependencies({
      incident: { missingEvidence: sources, collectionIssues: scenario.issues },
    });
    const { run } = await runDesktopSelfCheck("quick", fixture.result);
    const ops = check(run, "ops-session");
    assert.equal(ops.status, "unavailable");
    assert.equal(ops.code, scenario.expected);
    assert.equal(ops.blocksDependents, true);
  }
});

test("upstream threshold breaches never authorize automatic local recovery", async () => {
  const fixture = dependencies({
    incident: {
      sample: { requestCount: 24, slaRequestCount: 24, successCount: 21 },
      quality: {
        healthScore: 50,
        slaPercent: 87.5,
        requestErrorRatePercent: 12.5,
        upstreamErrorRatePercent: 8.33,
        ttftP99Ms: 11_500,
        durationP99Ms: 13_000,
      },
      errorCounts: {
        requestErrors: 3,
        businessLimited: 0,
        upstreamExcluding429And529: 2,
        upstream429: 0,
        upstream529: 0,
      },
      breaches: ["health_score", "sla", "ttft_p99", "request_error_rate", "upstream_error_rate"],
      triggered: true,
    },
  });

  const artifacts = await runDesktopSelfCheck("quick", fixture.result);

  assert.equal(artifacts.run.status, "failed");
  assert.equal(artifacts.run.primaryFaultLayer, "upstream");
  assert.equal(artifacts.run.primaryFault.code, "upstream.threshold-breached");
  assert.equal(artifacts.run.recoveryPolicy, "report-only");
  assert.equal(artifacts.run.automaticRecoveryAllowed, false);
  assert.equal(check(artifacts.run, "sub2api-health").status, "pass");
  assert.equal(check(artifacts.run, "proxy-egress").status, "pass");
  assert.equal(artifacts.incident.selfCheckId, artifacts.run.id);
});

test("full self-check reports an unverified release image as an update-integrity failure", async () => {
  const candidate = verifiedRelease({
    installable: false,
    dockerReference: "",
    blockingReason: "OCI revision does not match the GitHub tag commit",
  });
  const fixture = dependencies({ verifiedRelease: candidate });

  const artifacts = await runDesktopSelfCheck("full", fixture.result);

  assert.equal(artifacts.run.status, "failed");
  assert.equal(artifacts.run.depth, "full");
  assert.equal(check(artifacts.run, "github-release").status, "pass");
  assert.equal(check(artifacts.run, "docker-image").status, "fail");
  assert.equal(check(artifacts.run, "docker-image").code, "update.release-image-mismatch");
  assert.equal(check(artifacts.run, "update-lock").status, "pass");
  assert.equal(artifacts.run.primaryFaultLayer, "update-integrity");
  assert.equal(artifacts.run.recoveryPolicy, "report-only");
  assert.equal(artifacts.run.automaticRecoveryAllowed, false);
  assert.equal(artifacts.verifiedRelease, candidate);
  assert.equal(fixture.calls.officialRelease, 1);
});
