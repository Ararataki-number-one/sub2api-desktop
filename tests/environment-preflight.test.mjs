import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const policyModule = await import(pathToFileURL(path.join(compiledRoot, "environment-policy.js")).href);
const preflight = await import(pathToFileURL(path.join(compiledRoot, "preflight-service.js")).href);
const { ENVIRONMENT_POLICY } = policyModule;
const { evaluateEnvironmentPreflight, hasCompleteWslPreflightProtocol, parsePreflightOutput } = preflight;

function check(id, status = "ready") {
  return { id, label: id, status, detail: `${id}:${status}` };
}

function completeChecks({ project = "ready", composeServices = "ready", networkMode = "direct" } = {}) {
  return ENVIRONMENT_POLICY.checks.map((definition) => {
    if (definition.id === "project") return check(definition.id, project);
    if (definition.id === "compose-services") return check(definition.id, composeServices);
    if (["network-tools", "socat", "user-systemd", "clash-app", "clash-port"].includes(definition.id)) {
      return check(definition.id, networkMode === "clash" ? "ready" : "skipped");
    }
    return check(definition.id);
  });
}

test("direct existing deployment exposes distinct capability results", () => {
  const result = evaluateEnvironmentPreflight(completeChecks(), "direct", "ubuntu");
  assert.equal(result.policyVersion, 1);
  assert.equal(result.distroId, "ubuntu");
  assert.equal(result.ready, true);
  assert.equal(result.canProvision, false);
  assert.equal(result.capabilities.diagnose.state, "ready");
  assert.equal(result.capabilities.runExisting.state, "ready");
  assert.equal(result.capabilities.update.state, "ready");
  assert.equal(result.capabilities.provision.state, "blocked");
  assert.deepEqual(result.capabilities.provision.blockingCheckIds, ["project"]);
  assert.equal(result.capabilities.clash.state, "not-required");
});

test("provision is available only when every prerequisite is ready", () => {
  const provisionable = completeChecks({ project: "warning", composeServices: "skipped" });
  const ready = evaluateEnvironmentPreflight(provisionable, "direct", "debian");
  assert.equal(ready.canProvision, true);
  assert.equal(ready.capabilities.provision.available, true);
  assert.equal(ready.capabilities.runExisting.available, false);

  const daemonIndex = provisionable.findIndex((item) => item.id === "docker-daemon");
  provisionable[daemonIndex] = check("docker-daemon", "warning");
  const blocked = evaluateEnvironmentPreflight(provisionable, "direct", "debian");
  assert.equal(blocked.canProvision, false);
  assert.ok(blocked.capabilities.provision.blockingCheckIds.includes("docker-daemon"));
});

test("Clash failures block runtime capabilities but not base diagnosis", () => {
  const checks = completeChecks({ networkMode: "clash" });
  checks[checks.findIndex((item) => item.id === "socat")] = check("socat", "error");
  const result = evaluateEnvironmentPreflight(checks, "clash", "ubuntu");
  assert.equal(result.capabilities.diagnose.available, true);
  assert.equal(result.capabilities.clash.available, false);
  assert.equal(result.capabilities.runExisting.available, false);
  assert.equal(result.capabilities.update.available, false);
  assert.deepEqual(result.capabilities.clash.blockingCheckIds, ["socat"]);
});

test("a non-loopback service binding is reported without silently blocking the existing deployment", () => {
  const checks = completeChecks();
  checks[checks.findIndex((item) => item.id === "service-bind")] = check("service-bind", "warning");
  const result = evaluateEnvironmentPreflight(checks, "direct", "ubuntu");
  assert.equal(result.capabilities.runExisting.available, true);
  assert.equal(result.capabilities.update.available, true);
  assert.equal(result.checks.find((item) => item.id === "service-bind")?.status, "warning");
});

test("WSL protocol requires one strict distroId metadata record and every policy check", () => {
  const wslChecks = ENVIRONMENT_POLICY.checks.filter((item) => item.source === "wsl");
  const output = [
    "@@META@@distroId\tubuntu",
    ...wslChecks.map((item) => `@@CHECK@@${item.id}\tready\tdetail\t`),
  ].join("\n");
  const parsed = parsePreflightOutput(output);
  assert.equal(parsed.metadataValid, true);
  assert.equal(parsed.distroId, "ubuntu");
  assert.equal(hasCompleteWslPreflightProtocol(parsed.checks, parsed.metadataValid), true);

  const duplicateMetadata = parsePreflightOutput(`${output}\n@@META@@distroId\tdebian`);
  assert.equal(duplicateMetadata.metadataValid, false);
  assert.equal(duplicateMetadata.distroId, "unknown");
  assert.equal(hasCompleteWslPreflightProtocol(duplicateMetadata.checks, duplicateMetadata.metadataValid), false);

  const injected = parsePreflightOutput(output.replace("ubuntu", "ubuntu\textra"));
  assert.equal(injected.metadataValid, false);
  const incomplete = parsed.checks.slice(1);
  assert.equal(hasCompleteWslPreflightProtocol(incomplete, true), false);
});
