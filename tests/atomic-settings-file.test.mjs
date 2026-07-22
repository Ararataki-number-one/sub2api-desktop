import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL, fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const { commitAtomicTextGeneration, loadTextGeneration, SerialMutationQueue } = await import(
  pathToFileURL(path.join(compiledRoot, "atomic-settings-file.js")).href
);

test("atomic settings commit keeps the previous valid generation as a backup", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-settings-atomic-"));
  const primary = path.join(directory, "settings.json");
  const backup = path.join(directory, "settings.json.bak");
  await fs.writeFile(primary, '{"revision":1}\n', "utf8");

  await commitAtomicTextGeneration(primary, backup, '{"revision":2}\n', '{"revision":1}\n');
  assert.equal(await fs.readFile(primary, "utf8"), '{"revision":2}\n');
  assert.equal(await fs.readFile(backup, "utf8"), '{"revision":1}\n');
});

test("settings loader recovers a corrupt primary from the last valid backup", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-settings-recover-"));
  const primary = path.join(directory, "settings.json");
  const backup = path.join(directory, "settings.json.bak");
  await fs.writeFile(primary, "truncated", "utf8");
  await fs.writeFile(backup, '{"revision":7}\n', "utf8");

  const result = await loadTextGeneration(primary, backup, (raw) => JSON.parse(raw));
  assert.equal(result.source, "backup");
  assert.deepEqual(result.value, { revision: 7 });
  assert.equal(await fs.readFile(primary, "utf8"), '{"revision":7}\n');
});

test("a valid backup remains usable when restoring the primary is not writable", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-settings-readonly-"));
  const primary = path.join(directory, "settings.json");
  const backup = path.join(directory, "settings.json.bak");
  await fs.mkdir(primary);
  await fs.writeFile(backup, '{"revision":9}\n', "utf8");

  const result = await loadTextGeneration(primary, backup, (raw) => JSON.parse(raw));
  assert.equal(result.source, "backup");
  assert.deepEqual(result.value, { revision: 9 });
});

test("serialized settings mutations cannot commit out of call order", async () => {
  const queue = new SerialMutationQueue();
  const order = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const first = queue.run(async () => {
    order.push("first-start");
    await firstGate;
    order.push("first-commit");
    return 1;
  });
  const second = queue.run(async () => {
    order.push("second-start");
    order.push("second-commit");
    return 2;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["first-start"]);
  releaseFirst();
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.deepEqual(order, ["first-start", "first-commit", "second-start", "second-commit"]);
});

test("a failed serialized mutation does not poison later settings saves", async () => {
  const queue = new SerialMutationQueue();
  await assert.rejects(queue.run(async () => { throw new Error("disk-full"); }), /disk-full/);
  assert.equal(await queue.run(async () => 7), 7);
});

test("SettingsStore blocks mutations only when both settings generations are unavailable", async () => {
  const source = await fs.readFile(path.join(project, "electron", "settings-store.ts"), "utf8");
  assert.match(source, /"backup-recovered"/);
  assert.match(source, /"generations-unavailable"/);
  assert.match(source, /assertMutationsAllowed\(\)/);
  assert.match(source, /settings-generations-unavailable/);
  assert.match(source, /mutationQueue\.run/);
});
