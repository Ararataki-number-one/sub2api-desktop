import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadRefreshModule() {
  const sourceUrl = new URL("../src/setup-completion-refresh.ts", import.meta.url);
  const source = await fs.readFile(sourceUrl, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: sourceUrl.pathname,
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

test("setup completion refresh tolerates a stale bootstrap and a transient IPC failure", async () => {
  const { readSetupCompletionWithRetry } = await loadRefreshModule();
  const snapshots = [
    new Error("temporary IPC failure"),
    { firstRun: true, settings: { setupComplete: false } },
    { firstRun: false, settings: { setupComplete: true } },
  ];
  const waits = [];
  let reads = 0;

  const result = await readSetupCompletionWithRetry({
    read: async () => {
      const value = snapshots[reads++];
      if (value instanceof Error) throw value;
      return value;
    },
    isComplete: (snapshot) => snapshot.settings.setupComplete && !snapshot.firstRun,
    delaysMs: [0, 10, 20],
    wait: async (milliseconds) => { waits.push(milliseconds); },
  });

  assert.equal(reads, 3);
  assert.deepEqual(waits, [10, 20]);
  assert.equal(result.complete, true);
  assert.deepEqual(result.snapshot, snapshots[2]);
});

test("setup completion refresh returns the latest authoritative snapshot when retries expire", async () => {
  const { readSetupCompletionWithRetry } = await loadRefreshModule();
  let sequence = 0;

  const result = await readSetupCompletionWithRetry({
    read: async () => ({ sequence: ++sequence, firstRun: true, settings: { setupComplete: false } }),
    isComplete: (snapshot) => snapshot.settings.setupComplete && !snapshot.firstRun,
    delaysMs: [0, 0, 0],
  });

  assert.equal(result.complete, false);
  assert.deepEqual(result.snapshot, { sequence: 3, firstRun: true, settings: { setupComplete: false } });
});

test("renderer applies the refreshed bootstrap after a succeeded setup progress event", async () => {
  const source = await fs.readFile(new URL("../src/main.ts", import.meta.url), "utf8");

  assert.match(source, /if \(next\.journal\.status === "succeeded"\) void refreshBootstrapAfterSetupCompletion\(\)/);
  assert.match(source, /isComplete: \(next\) => next\.settings\.setupComplete && !next\.firstRun/);
  assert.match(source, /function applyBootstrapSnapshot[\s\S]*?bootstrap = next;[\s\S]*?settings = next\.settings;[\s\S]*?status = next\.status;/);
});
