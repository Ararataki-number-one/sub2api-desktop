import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const journalModule = await import(pathToFileURL(path.join(compiledRoot, "setup-journal.js")).href);
const recoveryModule = await import(pathToFileURL(path.join(compiledRoot, "setup-journal-recovery.js")).href);
const { SetupJournalStore } = journalModule;
const { loadSetupJournalWithRecovery } = recoveryModule;

const target = { distro: "ubuntu-24.04", networkMode: "direct" };

async function tempDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-setup-recovery-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test("a corrupt journal is quarantined before read-only inventory and replaced atomically", async (t) => {
  const directory = await tempDirectory(t);
  const store = new SetupJournalStore(directory, {
    idFactory: () => "123e4567-e89b-42d3-a456-426614174000",
  });
  const secretFixture = "token=do-not-export C:\\Users\\Alice\\private";
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(store.journalPath, `{\"broken\":\"${secretFixture.replaceAll("\\", "\\\\")}\"`, "utf8");

  let inspected = false;
  const result = await loadSetupJournalWithRecovery({
    store,
    target,
    now: () => new Date("2026-07-22T02:03:04.000Z"),
    idFactory: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    inspectReadOnly: async (receivedTarget) => {
      assert.deepEqual(receivedTarget, target);
      assert.equal(await fs.stat(store.journalPath).then(() => true, () => false), false);
      inspected = true;
    },
  });

  assert.equal(inspected, true);
  assert.equal(result.recovered, true);
  assert.equal(result.recoveryCode, "setup-journal-corrupt");
  assert.equal(result.readOnlyInventorySucceeded, true);
  assert.equal(result.journal.state, "running");
  assert.equal((await store.load()).setupId, result.journal.setupId);
  assert.doesNotMatch(JSON.stringify(result), /do-not-export|Alice|private/);

  const quarantine = path.join(directory, "quarantine");
  const quarantinedFiles = await fs.readdir(quarantine);
  assert.equal(quarantinedFiles.length, 1);
  assert.match(quarantinedFiles[0], /^setup-v1\.corrupt\.\d{8}T\d{6}000Z\.[0-9a-f]{16}\.bin$/);
  assert.equal(await fs.readFile(path.join(quarantine, quarantinedFiles[0]), "utf8"), `{\"broken\":\"${secretFixture.replaceAll("\\", "\\\\")}\"`);
});

test("inventory failure is metadata-only and does not recreate the first-run deadlock", async (t) => {
  const directory = await tempDirectory(t);
  const store = new SetupJournalStore(directory, {
    idFactory: () => "123e4567-e89b-42d3-a456-426614174000",
  });
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(store.journalPath, "not-json", "utf8");

  const result = await loadSetupJournalWithRecovery({
    store,
    target,
    inspectReadOnly: async () => {
      throw new Error("Bearer secret-value");
    },
  });

  assert.equal(result.recovered, true);
  assert.equal(result.readOnlyInventorySucceeded, false);
  assert.equal(result.journal.currentStep, "inventory");
  assert.equal((await store.load()).state, "running");
  assert.doesNotMatch(JSON.stringify(result), /Bearer|secret-value/);
});

test("a valid or absent journal is never quarantined and does not trigger inventory", async (t) => {
  const directory = await tempDirectory(t);
  const store = new SetupJournalStore(directory);
  let inspections = 0;
  const absent = await loadSetupJournalWithRecovery({
    store,
    target,
    inspectReadOnly: async () => { inspections += 1; },
  });
  assert.equal(absent.journal, null);
  assert.equal(absent.recovered, false);

  await store.withLock((session) => session.create(target));
  const valid = await loadSetupJournalWithRecovery({
    store,
    target,
    inspectReadOnly: async () => { inspections += 1; },
  });
  assert.equal(valid.journal.state, "running");
  assert.equal(valid.recovered, false);
  assert.equal(inspections, 0);
  assert.equal(await fs.stat(path.join(directory, "quarantine")).then(() => true, () => false), false);
});
