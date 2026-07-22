import assert from "node:assert/strict";
import test from "node:test";
import { SelfCheckService } from "../dist-electron/self-check-service.js";

function clock() {
  let value = Date.parse("2026-07-22T08:00:00.000Z");
  return () => {
    value += 5;
    return value;
  };
}

function probe(overrides = {}) {
  return {
    id: "desktop",
    capability: "desktop-runtime",
    faultLayer: "desktop",
    source: "electron-main",
    recoveryPolicy: "manual-recovery",
    probe: () => ({ status: "pass", code: "ok", summary: "Desktop runtime is available" }),
    ...overrides,
  };
}

function service(definitions) {
  return new SelfCheckService(definitions, { now: clock(), createId: () => "self-check-test" });
}

test("returns an immutable healthy run when all selected capabilities pass", async () => {
  const progress = [];
  const result = await service([
    probe(),
    probe({
      id: "wsl",
      capability: "wsl-command",
      faultLayer: "wsl",
      source: "wsl.exe",
      dependsOn: ["desktop"],
      recoveryPolicy: "safe-local-recovery",
    }),
    probe({
      id: "deep-image",
      capability: "docker-image",
      faultLayer: "update-integrity",
      source: "docker-registry",
      depth: "full",
      recoveryPolicy: "report-only",
    }),
  ]).run({ onProgress: (check) => progress.push([check.id, check.status]) });

  assert.equal(result.status, "healthy");
  assert.deepEqual(result.checks.map((check) => check.id), ["desktop", "wsl"]);
  assert.equal(result.primaryFault, null);
  assert.equal(result.recoveryPolicy, "none");
  assert.equal(result.automaticRecoveryAllowed, false);
  assert.deepEqual(progress, [
    ["desktop", "running"], ["desktop", "pass"],
    ["wsl", "running"], ["wsl", "pass"],
  ]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.checks), true);
});

test("uses dependency skipping to keep Docker daemon failure as the primary root cause", async () => {
  let downstreamCalls = 0;
  const result = await service([
    probe({
      id: "docker-daemon",
      capability: "docker-daemon",
      faultLayer: "docker",
      source: "docker-info",
      recoveryPolicy: "safe-local-recovery",
      probe: () => ({ status: "fail", code: "docker.daemon-unreachable", summary: "Docker daemon is unavailable" }),
    }),
    probe({
      id: "compose",
      capability: "docker-compose",
      faultLayer: "compose",
      source: "docker-compose",
      dependsOn: ["docker-daemon"],
      recoveryPolicy: "safe-local-recovery",
      probe: () => { downstreamCalls += 1; return { status: "pass", summary: "Compose is available" }; },
    }),
    probe({
      id: "sub2api",
      capability: "sub2api-health",
      faultLayer: "service-http",
      source: "health-endpoint",
      dependsOn: ["compose"],
      recoveryPolicy: "safe-local-recovery",
      probe: () => { downstreamCalls += 1; return { status: "pass", summary: "Sub2API is healthy" }; },
    }),
  ]).run();

  assert.equal(downstreamCalls, 0);
  assert.equal(result.status, "failed");
  assert.equal(result.primaryFaultLayer, "docker");
  assert.equal(result.primaryFault.code, "docker.daemon-unreachable");
  assert.equal(result.recoveryPolicy, "safe-local-recovery");
  assert.equal(result.automaticRecoveryAllowed, true);
  assert.deepEqual(result.checks.map(({ id, status, code }) => ({ id, status, code })), [
    { id: "docker-daemon", status: "fail", code: "docker.daemon-unreachable" },
    { id: "compose", status: "skipped", code: "dependency-blocked" },
    { id: "sub2api", status: "skipped", code: "dependency-blocked" },
  ]);
});

test("authentication, proxy, upstream, and update failures are structurally report-only", async () => {
  for (const [id, capability, faultLayer] of [
    ["ops-auth", "ops-session", "auth-ops"],
    ["proxy", "proxy-egress", "proxy-egress"],
    ["provider", "upstream-quality", "upstream"],
    ["image-lock", "update-lock", "update-integrity"],
  ]) {
    const result = await service([probe({
      id,
      capability,
      faultLayer,
      source: id,
      recoveryPolicy: "report-only",
      probe: () => ({ status: "fail", code: `${id}.failed`, summary: "Metadata-only evidence reported a failure" }),
    })]).run();

    assert.equal(result.primaryFaultLayer, faultLayer);
    assert.equal(result.recoveryPolicy, "report-only");
    assert.equal(result.automaticRecoveryAllowed, false);
  }

  assert.throws(() => service([probe({
    id: "unsafe-upstream",
    capability: "upstream-quality",
    faultLayer: "upstream",
    source: "ops",
    recoveryPolicy: "safe-local-recovery",
  })]), /must use report-only recovery/);
});

test("probe execution errors are unavailable evidence and never authorize recovery", async () => {
  const result = await service([probe({
    id: "wsl-command",
    capability: "wsl-command",
    faultLayer: "wsl",
    source: "wsl.exe",
    recoveryPolicy: "safe-local-recovery",
    probe: () => { throw new Error("secret-token-must-not-be-retained"); },
  })]).run();

  assert.equal(result.status, "unavailable");
  assert.equal(result.primaryFault.status, "unavailable");
  assert.equal(result.primaryFault.confidence, "medium");
  assert.equal(result.automaticRecoveryAllowed, false);
  assert.doesNotMatch(JSON.stringify(result), /secret-token/);
});

test("malformed probe output becomes unavailable evidence instead of rejecting the run", async () => {
  const result = await service([probe({
    id: "docker",
    capability: "docker-daemon",
    faultLayer: "docker",
    source: "docker-info",
    recoveryPolicy: "safe-local-recovery",
    probe: () => ({ status: "invented", summary: "invalid" }),
  })]).run();

  assert.equal(result.status, "unavailable");
  assert.equal(result.primaryFault.code, "docker.invalid-result");
  assert.equal(result.automaticRecoveryAllowed, false);
});

test("stable fault ordering resolves equal-severity independent failures deterministically", async () => {
  const result = await service([
    probe({
      id: "provider",
      capability: "upstream-quality",
      faultLayer: "upstream",
      source: "ops",
      recoveryPolicy: "report-only",
      probe: () => ({ status: "fail", code: "upstream.5xx", summary: "Upstream failures exceeded the threshold" }),
    }),
    probe({
      id: "local-service",
      capability: "sub2api-health",
      faultLayer: "service-http",
      source: "health-endpoint",
      recoveryPolicy: "safe-local-recovery",
      probe: () => ({ status: "fail", code: "service.health-failed", summary: "Local service health failed" }),
    }),
  ]).run();

  assert.equal(result.primaryFault.checkId, "local-service");
  assert.equal(result.primaryFaultLayer, "service-http");
  assert.equal(result.automaticRecoveryAllowed, true);
});

test("non-applicable skipped checks do not block their dependents", async () => {
  const result = await service([
    probe({
      id: "relay",
      capability: "proxy-relay",
      faultLayer: "proxy-egress",
      source: "socat",
      recoveryPolicy: "report-only",
      probe: () => ({ status: "skipped", code: "not-applicable", summary: "Direct mode does not use a relay" }),
    }),
    probe({
      id: "service-health",
      capability: "sub2api-health",
      faultLayer: "service-http",
      source: "health-endpoint",
      dependsOn: ["relay"],
      recoveryPolicy: "safe-local-recovery",
      probe: () => ({ status: "pass", summary: "Service health is available" }),
    }),
  ]).run();

  assert.deepEqual(result.checks.map(({ status }) => status), ["skipped", "pass"]);
  assert.equal(result.status, "healthy");
});

test("cancellation skips remaining probes without selecting a false root cause", async () => {
  const controller = new AbortController();
  const result = await service([
    probe({ probe: () => { controller.abort(); return { status: "pass", summary: "Desktop completed" }; } }),
    probe({
      id: "wsl",
      capability: "wsl-command",
      faultLayer: "wsl",
      source: "wsl.exe",
      recoveryPolicy: "safe-local-recovery",
    }),
  ]).run({ signal: controller.signal });

  assert.equal(result.status, "cancelled");
  assert.deepEqual(result.checks.map(({ status }) => status), ["pass", "skipped"]);
  assert.equal(result.primaryFault, null);
  assert.equal(result.automaticRecoveryAllowed, false);
});

test("rejects unknown, cyclic, and quick-to-full dependencies", () => {
  assert.throws(() => service([probe({ dependsOn: ["missing"] })]), /unknown check/);
  assert.throws(() => service([
    probe({ id: "one", dependsOn: ["two"] }),
    probe({ id: "two", dependsOn: ["one"] }),
  ]), /dependency cycle/);
  assert.throws(() => service([
    probe({ id: "full", depth: "full" }),
    probe({ id: "quick", dependsOn: ["full"] }),
  ]), /cannot depend on full check/);
});
