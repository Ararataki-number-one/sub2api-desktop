import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const {
  REMEDIATION_ACTION_IDS,
  createRemediationPolicy,
  validateAiRemediationSuggestion,
  RemediationPolicyError,
} = await import(pathToFileURL(path.join(compiledRoot, "remediation-policy.js")).href);

test("loads a complete declarative policy and exposes only fixed action identifiers", async () => {
  const policyJson = JSON.parse(await fs.readFile(path.join(project, "resources", "remediation-policy.json"), "utf8"));
  const policy = createRemediationPolicy(policyJson);
  assert.equal(policy.document.schemaVersion, 1);
  assert.equal(policy.document.privacyLevel, "metadata-only");
  assert.deepEqual(policy.document.actions.map((item) => item.actionId).sort(), [...REMEDIATION_ACTION_IDS].sort());
  assert.deepEqual(policy.actionsForFault("conversation.proxy.unavailable"), ["retest-proxy", "switch-network-mode", "export-support-bundle"]);
  assert.deepEqual(policy.actionsForFault("unknown.fault"), []);
  assert.equal("command" in policy.document.actions[0], false);
  assert.equal("script" in policy.document.actions[0], false);
});

test("external AI suggestions accept only the fixed actionIds shape", () => {
  const suggestion = validateAiRemediationSuggestion({
    schemaVersion: 1,
    actionIds: ["run-full-self-check", "export-support-bundle"],
  });
  assert.deepEqual(suggestion.actionIds, ["run-full-self-check", "export-support-bundle"]);

  for (const invalid of [
    { schemaVersion: 1, actionIds: ["rm-rf"] },
    { schemaVersion: 1, actionIds: ["run-full-self-check"], command: "wsl --shutdown" },
    { schemaVersion: 1, actionIds: ["run-full-self-check"], explanation: "do this" },
    { schemaVersion: 2, actionIds: ["run-full-self-check"] },
    { schemaVersion: 1, actionIds: ["run-full-self-check", "run-full-self-check"] },
    { schemaVersion: 1, actionIds: Array.from({ length: 9 }, () => "run-full-self-check") },
  ]) {
    assert.throws(() => validateAiRemediationSuggestion(invalid), RemediationPolicyError);
  }
});

test("rejects tampered packaged policies before they can be used", () => {
  const base = {
    schemaVersion: 1,
    policyId: "sub2api-desktop-remediation-v1",
    privacyLevel: "metadata-only",
    actions: REMEDIATION_ACTION_IDS.map((actionId) => ({
      actionId,
      kind: "guided",
      title: actionId,
      description: "fixed",
      requiresConfirmation: false,
    })),
    faultMappings: [],
  };
  assert.throws(() => createRemediationPolicy({ ...base, actions: base.actions.slice(1) }), /every fixed action/);
  assert.throws(() => createRemediationPolicy({ ...base, actions: base.actions.map((item, index) => index === 0 ? { ...item, command: "whoami" } : item) }), /unsupported fields/);
  assert.throws(() => createRemediationPolicy({ ...base, faultMappings: [{ faultCode: "conversation.test", actionIds: ["unknown"] }] }), /Unknown remediation actionId/);
});
