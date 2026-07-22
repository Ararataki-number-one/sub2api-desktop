import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const installer = await import(pathToFileURL(path.join(compiledRoot, "environment-installer.js")).href);
const policyModule = await import(pathToFileURL(path.join(compiledRoot, "environment-policy.js")).href);
const { createEnvironmentInstallPlan, listEnvironmentInstallActionIds } = installer;
const { ENVIRONMENT_POLICY } = policyModule;

test("embedded environment policy matches the maintained JSON document", async () => {
  const diskPolicy = JSON.parse(await fs.readFile(path.join(project, "resources", "environment-policy.json"), "utf8"));
  assert.deepEqual(JSON.parse(JSON.stringify(ENVIRONMENT_POLICY)), diskPolicy);
  assert.ok(ENVIRONMENT_POLICY.supported.minimumFreeBytes >= 5 * 1024 * 1024 * 1024);
});

test("only fixed official URL actions can produce external links", () => {
  const ids = listEnvironmentInstallActionIds();
  assert.deepEqual(ids, ENVIRONMENT_POLICY.actions.map((action) => action.id));
  assert.throws(() => createEnvironmentInstallPlan("https://attacker.invalid/setup.exe"), /不支持/);
  assert.throws(() => createEnvironmentInstallPlan("run-command"), /不支持/);

  for (const action of ENVIRONMENT_POLICY.actions.filter((candidate) => candidate.kind === "openOfficialUrl")) {
    const plan = createEnvironmentInstallPlan(action.id);
    const url = new URL(plan.url);
    assert.equal(plan.kind, "openOfficialUrl");
    assert.equal(url.protocol, "https:");
    assert.ok(["learn.microsoft.com", "docs.docker.com", "github.com"].includes(url.hostname));
    assert.equal(url.username, "");
    assert.equal(url.password, "");
    assert.equal(url.hash, "");
    assert.equal(plan.capturesCredentials, false);
    assert.equal(plan.automaticRollback, false);
    assert.equal(plan.url.toLowerCase().includes("docker-desktop"), false);
  }
});

test("apt helpers are visible, fixed, distro-gated plans and never accept shell input", () => {
  const plan = createEnvironmentInstallPlan("install-apt-runtime-tools", {
    distro: "Ubuntu-24.04",
    distroId: "ubuntu",
  });
  assert.equal(plan.kind, "visibleWslTool");
  assert.equal(plan.executable, "wsl.exe");
  assert.equal(plan.windowMode, "visible");
  assert.equal(plan.requiresUserInteraction, true);
  assert.equal(plan.requiresSudo, true);
  assert.equal(plan.capturesCredentials, false);
  assert.equal(plan.automaticRollback, false);
  assert.deepEqual(plan.arguments.slice(0, 5), ["-d", "Ubuntu-24.04", "--", "bash", "-lc"]);
  assert.match(plan.arguments[5], /^set -eu; sudo -- apt-get update; exec sudo -- apt-get install -y --no-install-recommends [a-z0-9+ .-]+$/);
  assert.deepEqual(plan.packages, [...plan.packages].sort());
  assert.equal(plan.packages.some((name) => /docker/i.test(name)), false);

  assert.throws(() => createEnvironmentInstallPlan("install-apt-runtime-tools"), /发行版信息/);
  assert.throws(() => createEnvironmentInstallPlan("install-apt-runtime-tools", {
    distro: "Ubuntu; calc.exe",
    distroId: "ubuntu",
  }), /名称无效/);
  assert.throws(() => createEnvironmentInstallPlan("install-apt-runtime-tools", {
    distro: "Fedora",
    distroId: "fedora",
  }), /不支持/);
});

test("installer module is plan-only and contains no process or credential executor", async () => {
  const source = await fs.readFile(path.join(project, "electron", "environment-installer.ts"), "utf8");
  assert.doesNotMatch(source, /node:child_process|\bspawn\s*\(|\bexecFile\s*\(|shell\.openExternal/);
  assert.doesNotMatch(source, /sudo\s+-S|password-stdin|process\.stdin|node:readline/i);
});
