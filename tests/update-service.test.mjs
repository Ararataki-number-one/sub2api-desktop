import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  isNewerVersion,
  UpdateService,
  updateManifestSignaturePayload,
} from "../dist-electron/update-service.js";

const MANIFEST_URL = "https://updates.example.com/update-manifest.json";
const PACKAGE_URL = "https://downloads.example.com/Sub2API-Desktop-Setup-1.2.0-x64.exe";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function manifestFor(body, overrides = {}) {
  return {
    version: "1.2.0",
    url: PACKAGE_URL,
    sha256: sha256(body),
    notes: "Security and reliability update",
    ...overrides,
  };
}

function signer(keyId = "ed25519-test-release-key") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    keyId,
    privateKey,
    trustedKeys: {
      [keyId]: publicKey.export({ type: "spki", format: "pem" }).toString(),
    },
  };
}

function signManifest(manifest, signingKey) {
  const unsigned = { ...manifest, keyId: signingKey.keyId };
  return {
    ...unsigned,
    signature: sign(null, updateManifestSignaturePayload(unsigned), signingKey.privateKey).toString("base64"),
  };
}

function jsonResponse(value, init = {}) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    ...init,
  });
}

function queuedFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fetchImpl = async (input, init) => {
    calls.push({ url: new URL(input).toString(), init });
    if (queue.length === 0) throw new Error("Unexpected fetch call");
    const next = queue.shift();
    return typeof next === "function" ? next(input, init) : next;
  };
  return { calls, fetchImpl };
}

async function fixture(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sub2api-update-test-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const channelFile = path.join(dataDir, "release-channel.json");
  return {
    dataDir,
    channelFile,
    service: new UpdateService(dataDir, {
      getCurrentVersion: () => "1.1.0",
      channelFile,
      ...options,
    }),
  };
}

async function updateFiles(dataDir) {
  const directory = path.join(dataDir, "updates");
  try {
    return await fs.readdir(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

test("compares only strict stable SemVer values", () => {
  assert.equal(isNewerVersion("1.2.0", "1.1.99"), true);
  assert.equal(isNewerVersion("2.0.0", "2.0.0"), false);
  assert.equal(isNewerVersion("1.9.9", "2.0.0"), false);
  assert.equal(isNewerVersion("9007199254740993.0.0", "9007199254740992.9.9"), true);

  for (const invalid of ["v1.2.0", "1.2", "1.2.0-rc.1", "1.2.0+build", "01.2.0", "1.02.0", "1.2.00"]) {
    assert.throws(() => isNewerVersion(invalid, "1.0.0"), /stable SemVer/);
  }
});

test("checks a direct custom HTTPS manifest", async (t) => {
  const packageBody = Buffer.from("installer bytes");
  const expected = manifestFor(packageBody);
  const mock = queuedFetch([jsonResponse(expected)]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl });

  const result = await service.check(MANIFEST_URL);

  assert.equal(result.configured, true);
  assert.equal(result.available, true);
  assert.deepEqual(result.manifest, expected);
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].url, MANIFEST_URL);
  assert.equal(mock.calls[0].init.redirect, "manual");
});

test("uses the embedded release channel when the settings URL is empty", async (t) => {
  const packageBody = Buffer.from("installer bytes");
  const expected = manifestFor(packageBody);
  const mock = queuedFetch([jsonResponse(expected)]);
  const { service, channelFile } = await fixture(t, { fetchImpl: mock.fetchImpl });
  await fs.writeFile(channelFile, `${JSON.stringify({ manifestUrl: MANIFEST_URL })}\n`);

  assert.deepEqual(await service.configuration(""), { configured: true, source: "embedded" });

  const result = await service.check("");

  assert.equal(result.configured, true);
  assert.equal(result.manifest.version, "1.2.0");
  assert.equal(mock.calls[0].url, MANIFEST_URL);
});

test("reports update source configuration without a network request", async (t) => {
  const mock = queuedFetch([]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl });

  assert.deepEqual(await service.configuration(""), { configured: false, source: "none" });
  assert.deepEqual(await service.configuration(MANIFEST_URL), { configured: true, source: "custom" });
  assert.equal(mock.calls.length, 0);
});

test("accepts a valid Ed25519 signature from the embedded stable channel", async (t) => {
  const packageBody = Buffer.from("signed installer bytes");
  const signingKey = signer();
  const expected = signManifest(manifestFor(packageBody), signingKey);
  const mock = queuedFetch([jsonResponse(expected)]);
  const { service, channelFile } = await fixture(t, {
    fetchImpl: mock.fetchImpl,
    trustedKeys: signingKey.trustedKeys,
  });
  await fs.writeFile(channelFile, `${JSON.stringify({
    manifestUrl: MANIFEST_URL,
    requireSignature: true,
    keyId: signingKey.keyId,
  })}\n`);

  const result = await service.check("");

  assert.equal(result.available, true);
  assert.deepEqual(result.manifest, expected);
});

test("rejects a signed stable manifest after its contents are tampered", async (t) => {
  const signingKey = signer();
  const signed = signManifest(manifestFor(Buffer.from("installer bytes")), signingKey);
  const tampered = { ...signed, notes: "Tampered release notes" };
  const mock = queuedFetch([jsonResponse(tampered)]);
  const { service, channelFile } = await fixture(t, {
    fetchImpl: mock.fetchImpl,
    trustedKeys: signingKey.trustedKeys,
  });
  await fs.writeFile(channelFile, `${JSON.stringify({
    manifestUrl: MANIFEST_URL,
    requireSignature: true,
    keyId: signingKey.keyId,
  })}\n`);

  await assert.rejects(service.check(""), /signature verification failed/);
});

test("rejects a stable manifest signed by an unknown key", async (t) => {
  const unknownKey = signer("ed25519-unknown-release-key");
  const expected = signManifest(manifestFor(Buffer.from("installer bytes")), unknownKey);
  const mock = queuedFetch([jsonResponse(expected)]);
  const { service, channelFile } = await fixture(t, {
    fetchImpl: mock.fetchImpl,
    trustedKeys: {},
  });
  await fs.writeFile(channelFile, `${JSON.stringify({
    manifestUrl: MANIFEST_URL,
    requireSignature: true,
    keyId: unknownKey.keyId,
  })}\n`);

  await assert.rejects(service.check(""), /key is not trusted/);
});

test("rejects an unsigned manifest from a signature-required stable channel", async (t) => {
  const signingKey = signer();
  const expected = manifestFor(Buffer.from("installer bytes"));
  const mock = queuedFetch([jsonResponse(expected)]);
  const { service, channelFile } = await fixture(t, {
    fetchImpl: mock.fetchImpl,
    trustedKeys: signingKey.trustedKeys,
  });
  await fs.writeFile(channelFile, `${JSON.stringify({
    manifestUrl: MANIFEST_URL,
    requireSignature: true,
    keyId: signingKey.keyId,
  })}\n`);

  await assert.rejects(service.check(""), /manifest is not signed/);
});

test("accepts the controlled GitHub latest-to-release-to-CDN redirect chain", async (t) => {
  const packageBody = Buffer.from("installer bytes");
  const expected = manifestFor(packageBody);
  const latest = "https://github.com/acme/sub2api-desktop/releases/latest/download/update-manifest.json";
  const versioned = "https://github.com/acme/sub2api-desktop/releases/download/v1.2.0/update-manifest.json";
  const cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/123/asset?token=short-lived";
  const mock = queuedFetch([
    new Response(null, { status: 302, headers: { location: versioned } }),
    new Response(null, { status: 302, headers: { location: cdn } }),
    jsonResponse(expected),
  ]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl });

  const result = await service.check(latest);

  assert.equal(result.available, true);
  assert.deepEqual(mock.calls.map((call) => call.url), [latest, versioned, cdn]);
});

test("rejects an arbitrary redirect", async (t) => {
  const evil = "https://evil.example/update-manifest.json";
  const mock = queuedFetch([
    new Response(null, { status: 302, headers: { location: evil } }),
  ]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl });

  await assert.rejects(service.check(MANIFEST_URL), /Only GitHub Release redirects/);
  assert.equal(mock.calls.length, 1);
});

test("rejects a renderer-tampered manifest without fetching", async (t) => {
  const packageBody = Buffer.from("installer bytes");
  const expected = manifestFor(packageBody);
  const mock = queuedFetch([jsonResponse(expected)]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl });
  const result = await service.check(MANIFEST_URL);
  const tampered = { ...result.manifest, sha256: "0".repeat(64) };

  await assert.rejects(service.download(tampered), /does not match/);
  assert.equal(mock.calls.length, 1);
});

test("downloads the exact cached manifest through a stream", async (t) => {
  const packageBody = Buffer.from("verified installer bytes");
  const expected = manifestFor(packageBody);
  const mock = queuedFetch([
    jsonResponse(expected),
    new Response(packageBody, { status: 200 }),
  ]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl });
  const result = await service.check(MANIFEST_URL);

  const target = await service.download(result.manifest);

  assert.deepEqual(await fs.readFile(target), packageBody);
  assert.match(path.basename(target), /^Sub2API-Desktop-1\.2\.0-[a-f0-9]{12}\.exe$/);
  assert.deepEqual((await updateFiles(path.dirname(path.dirname(target)))).filter((name) => name.endsWith(".tmp")), []);
  assert.equal(mock.calls.length, 2);
});

test("rejects a cached manifest after thirty minutes", async (t) => {
  let now = 10_000;
  const packageBody = Buffer.from("installer bytes");
  const expected = manifestFor(packageBody);
  const mock = queuedFetch([jsonResponse(expected)]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl, now: () => now });
  const result = await service.check(MANIFEST_URL);
  now += 30 * 60 * 1000 + 1;

  await assert.rejects(service.download(result.manifest), /missing or stale/);
  assert.equal(mock.calls.length, 1);
});

test("enforces the streaming size limit without Content-Length", async (t) => {
  const packageBody = Buffer.from("12345");
  const expected = manifestFor(packageBody);
  const oversizedStream = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from("123"));
      controller.enqueue(Buffer.from("45"));
      controller.close();
    },
  });
  const mock = queuedFetch([
    jsonResponse(expected),
    new Response(oversizedStream, { status: 200 }),
  ]);
  const { service, dataDir } = await fixture(t, { fetchImpl: mock.fetchImpl, maxUpdateBytes: 4 });
  const result = await service.check(MANIFEST_URL);

  await assert.rejects(service.download(result.manifest), /size limit/);
  assert.deepEqual(await updateFiles(dataDir), []);
});

test("removes the temporary file after SHA-256 verification fails", async (t) => {
  const expectedBody = Buffer.from("expected installer");
  const tamperedBody = Buffer.from("tampered installer");
  const expected = manifestFor(expectedBody);
  const mock = queuedFetch([
    jsonResponse(expected),
    new Response(tamperedBody, { status: 200 }),
  ]);
  const { service, dataDir } = await fixture(t, { fetchImpl: mock.fetchImpl });
  const result = await service.check(MANIFEST_URL);

  await assert.rejects(service.download(result.manifest), /SHA-256 verification failed/);
  assert.deepEqual(await updateFiles(dataDir), []);
});

test("shares one operation between concurrent downloads", async (t) => {
  const packageBody = Buffer.from("installer bytes");
  const expected = manifestFor(packageBody);
  let releasePackage;
  const packageResponse = new Promise((resolve) => {
    releasePackage = resolve;
  });
  const mock = queuedFetch([
    jsonResponse(expected),
    () => packageResponse,
  ]);
  const { service } = await fixture(t, { fetchImpl: mock.fetchImpl });
  const result = await service.check(MANIFEST_URL);

  const first = service.download(result.manifest);
  const second = service.download({ ...result.manifest });
  assert.strictEqual(second, first);
  assert.equal(mock.calls.length, 2);
  releasePackage(new Response(packageBody, { status: 200 }));

  const [firstTarget, secondTarget] = await Promise.all([first, second]);
  assert.equal(secondTarget, firstTarget);
  assert.equal(mock.calls.length, 2);
});
