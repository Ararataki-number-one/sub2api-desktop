import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const journalModule = await import(pathToFileURL(path.join(compiledRoot, "setup-journal.js")).href);
const { SETUP_STEP_IDS, SetupJournalStore, SetupJournalBusyError, SetupJournalCorruptError, validateSetupJournal } = journalModule;

async function tempDirectory() {
  return fs.mkdtemp(path.join(os.tmpdir(), "sub2api-setup-journal-"));
}

const target = { distro: "ubuntu-24.04", networkMode: "direct" };

test("journal writes atomically, increments revisions, and contains no user paths", async () => {
  const directory = await tempDirectory();
  const store = new SetupJournalStore(directory, { idFactory: () => "123e4567-e89b-42d3-a456-426614174000" });
  let created;
  await store.withLock(async (session) => {
    created = await session.create(target);
    created = await session.save({ ...created, state: "waiting-account" });
  });
  assert.equal(created.revision, 1);
  assert.equal(created.steps.find((step) => step.id === "update-wsl")?.status, "pending");
  assert.equal(SETUP_STEP_IDS.length, 18);
  const raw = await fs.readFile(path.join(directory, "setup-v1.json"), "utf8");
  assert.doesNotMatch(raw, /projectDir|sub2api-deploy|[A-Za-z]:\\/i);
  const loaded = await store.load();
  assert.equal(loaded.state, "waiting-account");
  assert.equal(loaded.revision, 1);
});

test("a live lock is never stolen and a stale lock is recoverable", async () => {
  const directory = await tempDirectory();
  const store = new SetupJournalStore(directory, { lockStaleMs: 1 });
  let release;
  let markHeld;
  const lockHeld = new Promise((resolve) => { markHeld = resolve; });
  const held = store.withLock(async () => new Promise((resolve) => {
    release = resolve;
    markHeld();
  }));
  await lockHeld;
  await assert.rejects(() => store.withLock(async () => undefined), SetupJournalBusyError);
  release();
  await held;
  await fs.writeFile(store.lockPath, "not-json", "utf8");
  const old = new Date(Date.now() - 10_000);
  await fs.utimes(store.lockPath, old, old);
  await store.withLock(async () => undefined);
});

test("invalid or tampered journals are rejected", async () => {
  const directory = await tempDirectory();
  const store = new SetupJournalStore(directory);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "setup-v1.json"), JSON.stringify({ schemaVersion: 1, setupId: "bad" }));
  await assert.rejects(() => store.load(), SetupJournalCorruptError);
  assert.throws(() => validateSetupJournal({ schemaVersion: 1 }), SetupJournalCorruptError);
});
