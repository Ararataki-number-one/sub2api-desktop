import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const module = await import(pathToFileURL(path.join(compiledRoot, "setup-failure-codebook.js")).href);
const { resolveSetupFailure, setupFailureFromError } = module;

test("known setup codes resolve to novice Chinese text and fixed repair actions", () => {
  const failure = resolveSetupFailure("docker-package-install-failed");
  assert.equal(failure.code, "docker-package-install-failed");
  assert.equal(failure.layer, "docker");
  assert.match(failure.titleZh, /Docker/);
  assert.match(failure.messageZh, /安装失败/);
  assert.deepEqual(failure.remediationActionIds, [
    "restart-docker-engine",
    "run-full-self-check",
    "export-support-bundle",
  ]);
  assert.doesNotMatch(`${failure.titleZh}${failure.messageZh}${failure.nextStepZh}`, /docker-package-install-failed/);
});

test("dynamic postcondition codes keep safe metadata without exposing the code as UI prose", () => {
  const failure = resolveSetupFailure("verify-services-postcondition-failed", { retryable: false });
  assert.equal(failure.code, "verify-services-postcondition-failed");
  assert.equal(failure.layer, "sub2api-service");
  assert.equal(failure.retryable, false);
  assert.match(failure.messageZh, /Sub2API/);
  assert.doesNotMatch(failure.messageZh, /postcondition/);
});

test("unknown codes and exception bodies collapse to a fixed metadata-only failure", () => {
  for (const unsafe of [
    "sk-secret-value-123456789",
    "C:\\Users\\Alice\\private\\setup-v1.json",
    new Error("password=do-not-leak"),
    { code: "token-secret-value" },
  ]) {
    const failure = unsafe instanceof Error || typeof unsafe === "object"
      ? setupFailureFromError(unsafe)
      : resolveSetupFailure(unsafe);
    const serialized = JSON.stringify(failure);
    assert.equal(failure.code, "setup-runtime-error");
    assert.doesNotMatch(serialized, /secret|Alice|password|token-secret/i);
  }
});

test("restart and retry flags can be supplied from the authoritative journal", () => {
  const failure = resolveSetupFailure("uac-cancelled", { retryable: false, requiresReboot: true });
  assert.equal(failure.retryable, false);
  assert.equal(failure.requiresReboot, true);
});

test("first-install proxy failures use stable novice network guidance", () => {
  for (const code of [
    "network-dns-failed",
    "network-tcp-failed",
    "network-tls-failed",
    "network-proxy-port-unreachable",
    "network-proxy-handshake-failed",
    "network-wsl-topology-unavailable",
    "network-wsl-topology-unsupported",
    "network-wsl-gateway-invalid",
    "network-wsl-interface-unverified",
    "network-relay-port-in-use",
    "network-relay-start-failed",
    "network-docker-registry-unreachable",
    "network-github-unreachable",
  ]) {
    const failure = resolveSetupFailure(code);
    assert.equal(failure.code, code);
    assert.equal(failure.retryable, true);
    assert.ok(["windows-network", "proxy-local", "proxy-network"].includes(failure.layer));
    assert.ok(failure.remediationActionIds.includes("retest-proxy"));
    assert.doesNotMatch(`${failure.messageZh}${failure.nextStepZh}`, /network-|unreachable|failed|invalid|unsupported/);
  }
});

test("Windows prerequisite blockers have Chinese guidance and never expose raw probe codes", () => {
  for (const code of [
    "unsupported-windows-architecture",
    "firmware-virtualization-disabled",
    "slat-not-supported",
    "windows-virtualization-status-unavailable",
    "windows-hypervisor-not-running",
    "system-drive-space-unavailable",
    "system-drive-space-insufficient",
    "userdata-drive-space-unavailable",
    "userdata-drive-space-insufficient",
    "windows-policy-blocked",
  ]) {
    const failure = resolveSetupFailure(code);
    assert.equal(failure.code, code);
    assert.ok(failure.messageZh.length > 4);
    assert.ok(failure.nextStepZh.length > 4);
    assert.doesNotMatch(`${failure.titleZh}${failure.messageZh}${failure.nextStepZh}`, new RegExp(code));
  }
});

test("settings integrity and owned Docker proxy failures have explicit safe guidance", () => {
  for (const code of [
    "settings-generations-unavailable",
    "docker-engine-required",
    "docker-proxy-config-conflict",
    "docker-proxy-config-write-failed",
    "docker-proxy-apply-failed",
    "docker-proxy-rollback-failed",
  ]) {
    const failure = resolveSetupFailure(code);
    assert.equal(failure.code, code);
    assert.ok(failure.titleZh.length > 4);
    assert.ok(failure.messageZh.length > 4);
    assert.ok(failure.nextStepZh.length > 4);
    assert.doesNotMatch(`${failure.titleZh}${failure.messageZh}${failure.nextStepZh}`, new RegExp(code));
  }
  assert.equal(resolveSetupFailure("settings-generations-unavailable").retryable, false);
  assert.equal(resolveSetupFailure("docker-proxy-config-conflict").retryable, false);
  assert.equal(resolveSetupFailure("docker-proxy-rollback-failed").retryable, false);
});

test("distro setup lock failures give fixed novice guidance without suggesting lock deletion", () => {
  const busy = resolveSetupFailure("setup-action-busy");
  assert.equal(busy.code, "setup-action-busy");
  assert.equal(busy.layer, "windows-wsl");
  assert.equal(busy.retryable, true);
  assert.match(`${busy.messageZh}${busy.nextStepZh}`, /等待|正在/);

  const unavailable = resolveSetupFailure("setup-lock-unavailable");
  assert.equal(unavailable.code, "setup-lock-unavailable");
  assert.equal(unavailable.layer, "windows-wsl");
  assert.equal(unavailable.retryable, false);
  assert.match(unavailable.nextStepZh, /不要手动删除锁文件/);
  assert.ok(unavailable.remediationActionIds.includes("export-support-bundle"));

  for (const failure of [busy, unavailable]) {
    assert.doesNotMatch(`${failure.titleZh}${failure.messageZh}${failure.nextStepZh}`, new RegExp(failure.code));
  }
});
