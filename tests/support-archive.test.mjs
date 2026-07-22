import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { createSupportArchive } = await import("../dist-electron/support-archive.js");

test("creates a single-file ZIP from the exact support bundle allowlist", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-support-archive-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "Sub2API-Desktop-Support-20260722-010203Z-a1b2c3");
  const output = path.join(root, "downloads");
  await fs.mkdir(source);
  await Promise.all([
    fs.writeFile(path.join(source, "manifest.json"), "{}\n"),
    fs.writeFile(path.join(source, "report.md"), "# Safe report\n"),
    fs.writeFile(path.join(source, "snapshot.json"), '{"privacyLevel":"metadata-only"}\n'),
  ]);

  const archive = await createSupportArchive(source, output);
  const bytes = await fs.readFile(archive.path);
  assert.equal(path.extname(archive.path), ".zip");
  assert.equal(bytes.subarray(0, 2).toString("ascii"), "PK");
  assert.equal(archive.bytes, bytes.byteLength);
  assert.match(archive.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual((await fs.readdir(source)).sort(), ["manifest.json", "report.md", "snapshot.json"]);
});

test("rejects extra files and symlink-like source names before invoking PowerShell", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-support-archive-invalid-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "Sub2API-Desktop-Support-20260722-010203Z-a1b2c3");
  await fs.mkdir(source);
  await Promise.all([
    fs.writeFile(path.join(source, "manifest.json"), "{}\n"),
    fs.writeFile(path.join(source, "report.md"), "# Safe report\n"),
    fs.writeFile(path.join(source, "snapshot.json"), "{}\n"),
    fs.writeFile(path.join(source, "unexpected.txt"), "not allowed\n"),
  ]);
  await assert.rejects(createSupportArchive(source, path.join(root, "downloads")), /files-invalid/);
  await assert.rejects(createSupportArchive(path.join(root, "other"), path.join(root, "downloads")), /source-invalid|ENOENT/);
});
