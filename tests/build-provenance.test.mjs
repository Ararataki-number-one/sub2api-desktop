import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const {
  BUILD_REPOSITORY_URL,
  createReleaseBuildInfo,
  developmentBuildInfo,
  readBuildInfoFile,
  resolveBuildProvenance,
  validateBuildInfo,
} = await import("../dist-electron/build-provenance.js");

test("checked-in build metadata is honest about development builds", async () => {
  const resource = JSON.parse(await fs.readFile(path.join(project, "resources", "build-info.json"), "utf8"));
  assert.equal(resource.repositoryUrl, BUILD_REPOSITORY_URL);
  assert.equal(resource.channel, "development");
  assert.equal(resource.commit, null);
  assert.equal(resource.tag, null);
  assert.equal(resource.releaseUrl, null);
  assert.equal(resource.sourceUrl, null);
  assert.equal(resource.builtAt, null);

  const provenance = resolveBuildProvenance(resource, { expectedVersion: "0.6.0", packaged: false });
  assert.equal(provenance.verified, false);
  assert.equal(provenance.commit, null);
  assert.ok(provenance.missingEvidence.includes("build-info.commit"));
});

test("release metadata derives exact tag, release URL, and commit source URL", () => {
  const commit = "a".repeat(40);
  const info = createReleaseBuildInfo({
    appVersion: "0.6.0",
    commit,
    builtAt: "2026-07-22T00:00:00.000Z",
  });
  assert.deepEqual(info, {
    schemaVersion: 1,
    repositoryUrl: BUILD_REPOSITORY_URL,
    appVersion: "0.6.0",
    channel: "release",
    commit,
    tag: "v0.6.0",
    releaseUrl: `${BUILD_REPOSITORY_URL}/releases/tag/v0.6.0`,
    sourceUrl: `${BUILD_REPOSITORY_URL}/tree/${commit}`,
    builtAt: "2026-07-22T00:00:00.000Z",
  });
  const validated = validateBuildInfo(info, { expectedVersion: "0.6.0", packaged: true });
  assert.equal(validated.valid, true);
  assert.deepEqual(validated.issues, []);
  const provenance = resolveBuildProvenance(info, { expectedVersion: "0.6.0", packaged: true });
  assert.equal(provenance.verified, true);
  assert.equal(provenance.missingEvidence.length, 0);
});

test("rejects repository, tag, source, digest, and version mismatches without guessing", () => {
  const commit = "b".repeat(40);
  const info = createReleaseBuildInfo({ appVersion: "0.6.0", commit, builtAt: "2026-07-22T00:00:00.000Z" });
  const tampered = {
    ...info,
    repositoryUrl: "https://example.invalid/fake",
    tag: "v0.6.1",
    sourceUrl: `${BUILD_REPOSITORY_URL}/tree/${"c".repeat(40)}`,
  };
  const validation = validateBuildInfo(tampered, { expectedVersion: "0.6.0", packaged: true });
  assert.equal(validation.valid, false);
  assert.ok(validation.issues.includes("build-info.repository"));
  assert.ok(validation.issues.includes("build-info.tag"));
  assert.ok(validation.issues.includes("build-info.source-url"));
  const provenance = resolveBuildProvenance(tampered, { expectedVersion: "0.6.0", packaged: true });
  assert.equal(provenance.verified, false);
  assert.equal(provenance.commit, null);
  assert.equal(provenance.releaseUrl, null);
  assert.equal(provenance.sourceUrl, null);
});

test("malformed or absent build-info is safe for a packaged diagnostic", async () => {
  const missing = resolveBuildProvenance(null, { expectedVersion: "0.6.0", packaged: true });
  assert.equal(missing.verified, false);
  assert.equal(missing.commit, null);
  assert.ok(missing.missingEvidence.includes("build-info.invalid-shape"));
  assert.ok(missing.missingEvidence.includes("build-info.release-provenance"));

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-build-info-"));
  try {
    const loaded = await readBuildInfoFile(path.join(root, "missing.json"));
    assert.equal(loaded, null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("release generator refuses a guessed or malformed commit", () => {
  assert.throws(() => createReleaseBuildInfo({ appVersion: "0.6.0", commit: "HEAD" }), /40-character lowercase git SHA/);
  assert.throws(() => createReleaseBuildInfo({ appVersion: "0.6", commit: "a".repeat(40) }), /stable semantic version/);
  assert.deepEqual(developmentBuildInfo("0.6.0"), {
    schemaVersion: 1,
    repositoryUrl: BUILD_REPOSITORY_URL,
    appVersion: "0.6.0",
    channel: "development",
    commit: null,
    tag: null,
    releaseUrl: null,
    sourceUrl: null,
    builtAt: null,
  });
});
