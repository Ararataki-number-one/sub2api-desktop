import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { OfficialReleaseService } from "../dist-electron/official-release.js";

const VERSION = "0.1.162";
const TAG = `v${VERSION}`;
const COMMIT = "a".repeat(40);
const TAG_OBJECT = "b".repeat(40);
const SOURCE = "https://github.com/Wei-Shaw/sub2api";
const RELEASE_API = "https://api.github.com/repos/Wei-Shaw/sub2api/releases/latest";
const REF_API = `https://api.github.com/repos/Wei-Shaw/sub2api/git/ref/tags/${TAG}`;
const TOKEN_API = "https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Aweishaw%2Fsub2api%3Apull";
const INDEX_API = `https://registry-1.docker.io/v2/weishaw/sub2api/manifests/${VERSION}`;

const INDEX_MEDIA_TYPE = "application/vnd.oci.image.index.v1+json";
const MANIFEST_MEDIA_TYPE = "application/vnd.oci.image.manifest.v1+json";
const CONFIG_MEDIA_TYPE = "application/vnd.oci.image.config.v1+json";

function digest(body) {
  return `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value));
}

function jsonResponse(value, init = {}) {
  return new Response(JSON.stringify(value), {
    status: 200,
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function registryResponse(body, mediaType, contentDigest) {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": mediaType,
      "docker-content-digest": contentDigest,
    },
  });
}

function release(overrides = {}) {
  return {
    draft: false,
    prerelease: false,
    tag_name: TAG,
    html_url: `https://github.com/Wei-Shaw/sub2api/releases/tag/${TAG}`,
    published_at: "2026-07-20T10:20:30Z",
    ...overrides,
  };
}

function gitObject(type, sha) {
  const kind = type === "commit" ? "commits" : "tags";
  return {
    type,
    sha,
    url: `https://api.github.com/repos/Wei-Shaw/sub2api/git/${kind}/${sha}`,
  };
}

function dockerFixture(overrides = {}) {
  const labels = {
    "org.opencontainers.image.version": overrides.version ?? VERSION,
    "org.opencontainers.image.revision": overrides.revision ?? COMMIT,
    "org.opencontainers.image.source": overrides.source ?? SOURCE,
  };
  const configBody = jsonBytes({
    architecture: "amd64",
    os: "linux",
    config: { Labels: labels },
  });
  const configDigest = digest(configBody);
  const manifestBody = jsonBytes({
    schemaVersion: 2,
    mediaType: MANIFEST_MEDIA_TYPE,
    config: {
      mediaType: CONFIG_MEDIA_TYPE,
      digest: configDigest,
      size: configBody.byteLength,
    },
    layers: [{
      mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
      digest: `sha256:${"c".repeat(64)}`,
      size: 123,
    }],
  });
  const actualManifestDigest = digest(manifestBody);
  const descriptorDigest = overrides.descriptorDigest ?? actualManifestDigest;
  const indexBody = jsonBytes({
    schemaVersion: 2,
    mediaType: INDEX_MEDIA_TYPE,
    manifests: [{
      mediaType: MANIFEST_MEDIA_TYPE,
      digest: descriptorDigest,
      size: manifestBody.byteLength,
      platform: { os: "linux", architecture: "amd64" },
    }, {
      mediaType: MANIFEST_MEDIA_TYPE,
      digest: `sha256:${"d".repeat(64)}`,
      size: 456,
      platform: { os: "linux", architecture: "arm64" },
    }],
  });
  const indexDigest = digest(indexBody);
  return {
    configBody,
    configDigest,
    manifestBody,
    actualManifestDigest,
    descriptorDigest,
    indexBody,
    indexDigest,
    responses: [
      jsonResponse({ token: "registry-token-value-for-tests" }),
      registryResponse(indexBody, INDEX_MEDIA_TYPE, indexDigest),
      registryResponse(manifestBody, MANIFEST_MEDIA_TYPE, actualManifestDigest),
      new Response(configBody, { status: 200, headers: { "content-type": "application/octet-stream" } }),
    ],
  };
}

function queuedFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fetchImpl = async (input, init) => {
    const url = new URL(input).toString();
    calls.push({ url, init });
    if (queue.length === 0) throw new Error(`Unexpected fetch call: ${url}`);
    const next = queue.shift();
    return typeof next === "function" ? next(url, init) : next;
  };
  return { calls, fetchImpl };
}

function serviceFor(responses, options = {}) {
  const mock = queuedFetch(responses);
  return {
    mock,
    service: new OfficialReleaseService({ fetchImpl: mock.fetchImpl, ...options }),
  };
}

function lightweightGithubResponses() {
  return [
    jsonResponse(release()),
    jsonResponse({
      ref: `refs/tags/${TAG}`,
      object: gitObject("commit", COMMIT),
    }),
  ];
}

function annotatedGithubResponses() {
  return [
    jsonResponse(release()),
    jsonResponse({
      ref: `refs/tags/${TAG}`,
      object: gitObject("tag", TAG_OBJECT),
    }),
    jsonResponse({
      tag: TAG,
      sha: TAG_OBJECT,
      object: gitObject("commit", COMMIT),
    }),
  ];
}

function successfulFixture({ annotated = false, docker = {} } = {}) {
  const image = dockerFixture(docker);
  return {
    image,
    responses: [
      ...(annotated ? annotatedGithubResponses() : lightweightGithubResponses()),
      ...image.responses,
    ],
  };
}

test("verifies a stable GitHub release and linux/amd64 OCI image", async () => {
  const fixture = successfulFixture();
  const { service, mock } = serviceFor(fixture.responses);

  const result = await service.latest();

  assert.equal(result.installable, true);
  assert.equal(result.blockingReason, "");
  assert.equal(result.tag, TAG);
  assert.equal(result.version, VERSION);
  assert.equal(result.commit, COMMIT);
  assert.equal(result.dockerTag, `weishaw/sub2api:${VERSION}`);
  assert.equal(result.dockerReference, `weishaw/sub2api:${VERSION}@${fixture.image.indexDigest}`);
  assert.equal(result.indexDigest, fixture.image.indexDigest);
  assert.equal(result.platformDigest, fixture.image.actualManifestDigest);
  assert.equal(result.configDigest, fixture.image.configDigest);
  assert.equal(result.ociVersion, VERSION);
  assert.equal(result.ociRevision, COMMIT);
  assert.equal(result.ociSource, SOURCE);
  assert.deepEqual(mock.calls.map((call) => call.url), [
    RELEASE_API,
    REF_API,
    TOKEN_API,
    INDEX_API,
    `https://registry-1.docker.io/v2/weishaw/sub2api/manifests/${fixture.image.actualManifestDigest}`,
    `https://registry-1.docker.io/v2/weishaw/sub2api/blobs/${fixture.image.configDigest}`,
  ]);
  assert.equal(mock.calls[3].init.headers.Authorization, "Bearer registry-token-value-for-tests");
  assert.equal(mock.calls.every((call) => call.init.redirect === "manual"), true);
});

test("resolves an annotated Git tag to its commit", async () => {
  const fixture = successfulFixture({ annotated: true });
  const { service, mock } = serviceFor(fixture.responses);

  const result = await service.latest();

  assert.equal(result.installable, true);
  assert.equal(result.commit, COMMIT);
  assert.equal(mock.calls[2].url, `https://api.github.com/repos/Wei-Shaw/sub2api/git/tags/${TAG_OBJECT}`);
});

test("rejects a latest release without a stable tag", async () => {
  const { service, mock } = serviceFor([jsonResponse(release({ tag_name: undefined }))]);

  await assert.rejects(service.latest(), /stable version/);
  assert.equal(mock.calls.length, 1);
});

test("blocks installation when the GitHub tag reference is missing", async () => {
  const { service, mock } = serviceFor([
    jsonResponse(release()),
    new Response(JSON.stringify({ message: "Not Found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    }),
  ]);

  const result = await service.latest();

  assert.equal(result.installable, false);
  assert.match(result.blockingReason, /HTTP 404/);
  assert.equal(result.commit, "");
  assert.equal(mock.calls.length, 2);
});

test("blocks installation when a platform manifest digest does not match the index", async () => {
  const fixture = successfulFixture({ docker: { descriptorDigest: `sha256:${"e".repeat(64)}` } });
  const { service } = serviceFor(fixture.responses);

  const result = await service.latest();

  assert.equal(result.installable, false);
  assert.match(result.blockingReason, /digest does not match its descriptor/);
});

for (const mismatch of [
  { name: "version", docker: { version: "0.1.161" }, pattern: /OCI version does not match/ },
  { name: "revision", docker: { revision: "f".repeat(40) }, pattern: /OCI revision does not match/ },
  { name: "source", docker: { source: "https://github.com/example/sub2api" }, pattern: /OCI source does not match/ },
]) {
  test(`blocks installation when OCI ${mismatch.name} differs from GitHub`, async () => {
    const fixture = successfulFixture({ docker: mismatch.docker });
    const { service } = serviceFor(fixture.responses);

    const result = await service.latest();

    assert.equal(result.installable, false);
    assert.match(result.blockingReason, mismatch.pattern);
    assert.equal(result.dockerTag, `weishaw/sub2api:${VERSION}`);
    assert.equal(result.dockerReference, "");
  });
}

test("rejects a redirected GitHub latest release request", async () => {
  const { service, mock } = serviceFor([
    new Response(null, {
      status: 302,
      headers: { location: "https://evil.example/releases/latest" },
    }),
  ]);

  await assert.rejects(service.latest(), /redirect is not allowed/);
  assert.equal(mock.calls.length, 1);
});

test("rejects an oversized GitHub response before parsing it", async () => {
  const { service, mock } = serviceFor([
    new Response(JSON.stringify(release()), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-length": "4096",
      },
    }),
  ], { maxResponseBytes: 512 });

  await assert.rejects(service.latest(), /response is too large/);
  assert.equal(mock.calls.length, 1);
});

test("blocks an oversized Docker index response", async () => {
  const { service } = serviceFor([
    ...lightweightGithubResponses(),
    jsonResponse({ token: "registry-token-value-for-tests" }),
    new Response("{}", {
      status: 200,
      headers: {
        "content-type": INDEX_MEDIA_TYPE,
        "content-length": "4096",
        "docker-content-digest": `sha256:${"f".repeat(64)}`,
      },
    }),
  ], { docker: { maxIndexBytes: 512 } });

  const result = await service.latest();

  assert.equal(result.installable, false);
  assert.match(result.blockingReason, /response is too large/);
});

test("blocks a Docker config redirect to an untrusted host", async () => {
  const fixture = successfulFixture();
  fixture.responses[fixture.responses.length - 1] = new Response(null, {
    status: 307,
    headers: { location: "https://evil.example/image-config.json" },
  });
  const { service } = serviceFor(fixture.responses);

  const result = await service.latest();

  assert.equal(result.installable, false);
  assert.match(result.blockingReason, /redirected to an untrusted host/);
});

for (const cdnHost of ["production.cloudflare.docker.com", "production.cloudfront.docker.com"]) {
  test(`allows a Docker config redirect to ${cdnHost} without forwarding authorization`, async () => {
    const fixture = successfulFixture();
    const configResponse = fixture.responses.pop();
    const cdnUrl = `https://${cdnHost}/registry-v2/docker/registry/v2/blobs/config/data?signature=test`;
    fixture.responses.push(
      new Response(null, { status: 307, headers: { location: cdnUrl } }),
      configResponse,
    );
    const { service, mock } = serviceFor(fixture.responses);

    const result = await service.latest();

    assert.equal(result.installable, true);
    const cdnCall = mock.calls.find((call) => call.url === cdnUrl);
    assert.ok(cdnCall);
    assert.deepEqual(cdnCall.init.headers, {});
  });
}

test("applies a bounded timeout to GitHub requests", async () => {
  const calls = [];
  const fetchImpl = (input, init) => {
    calls.push(new URL(input).toString());
    return new Promise((_resolve, reject) => {
      const abort = () => reject(init.signal.reason);
      if (init.signal.aborted) abort();
      else init.signal.addEventListener("abort", abort, { once: true });
    });
  };
  const service = new OfficialReleaseService({ fetchImpl, timeoutMs: 5 });

  await assert.rejects(service.latest(), (error) => error?.name === "TimeoutError");
  assert.deepEqual(calls, [RELEASE_API]);
});
