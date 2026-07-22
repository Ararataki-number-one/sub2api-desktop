import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import * as http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const { ApiObservationGateway, isApiFailureObservation } = await import(
  pathToFileURL(path.join(compiledRoot, "api-observation-gateway.js")).href,
);

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
}

function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() >= deadline) return reject(new Error("timed out waiting for observation"));
      setTimeout(poll, 10);
    };
    poll();
  });
}

test("streams requests on loopback and records only bounded HMAC metadata for an HTTP failure", async () => {
  const key = "k".repeat(32);
  const observations = [];
  let receivedBody = "";
  let receivedAuth = "";
  let receivedCookie = "";
  const upstream = http.createServer((request, response) => {
    request.setEncoding("utf8");
    request.on("data", (chunk) => { receivedBody += chunk; });
    request.on("end", () => {
      receivedAuth = request.headers.authorization || "";
      receivedCookie = request.headers.cookie || "";
      response.writeHead(503, {
        "content-type": "text/plain",
        "x-request-id": "raw-request-id-secret",
      });
      response.end("raw upstream body must never enter observation");
    });
  });
  const upstreamPort = await listen(upstream);
  const gateway = new ApiObservationGateway({
    targetOrigin: `http://127.0.0.1:${upstreamPort}`,
    hmacKey: key,
    listenPort: 0,
    nonce: () => new Uint8Array(32).fill(7),
    onFailure: (observation) => observations.push(observation),
  });
  try {
    const address = await gateway.start();
    assert.equal(address.host, "127.0.0.1");
    assert.match(address.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(gateway.address().host, "127.0.0.1");
    const body = "x".repeat(20 * 1024);
    const response = await fetch(`${address.origin}/responses?prompt=do-not-record`, {
      method: "POST",
      headers: {
        authorization: "Bearer token-secret",
        cookie: "session=cookie-secret",
        "content-type": "application/json",
      },
      body,
    });
    await response.text();
    await waitFor(() => observations.length === 1);
    assert.equal(response.status, 503);
    assert.equal(receivedBody, body);
    assert.equal(receivedAuth, "Bearer token-secret");
    assert.equal(receivedCookie, "session=cookie-secret");
    const observation = observations[0];
    assert.equal(isApiFailureObservation(observation), true);
    assert.deepEqual(Object.keys(observation).sort(), [
      "code",
      "latencyBucket",
      "privacyLevel",
      "requestBytesBucket",
      "requestIdHmac",
      "responseBytesBucket",
      "schemaVersion",
      "type",
    ].sort());
    assert.equal(observation.code, "http.503");
    assert.equal(observation.type, "http-response");
    assert.equal(observation.requestBytesBucket, "16kib-256kib");
    assert.equal(observation.responseBytesBucket, "1b-1kib");
    const expectedHmac = `hmac-sha256:${createHmac("sha256", key).update("raw-request-id-secret").digest("hex")}`;
    assert.equal(observation.requestIdHmac, expectedHmac);
    const serialized = JSON.stringify(observation);
    assert.doesNotMatch(serialized, /token-secret|cookie-secret|prompt=|raw-request-id-secret|raw upstream body/i);

    const ignored = await fetch(`${address.origin}/models?secret=query`, { method: "GET" });
    await ignored.text();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(observations.length, 1, "only the configured conversation paths are observed");
  } finally {
    await gateway.stop();
    await close(upstream);
  }
});

test("maps an unreachable upstream and timeout to fixed transport codes", async () => {
  const observations = [];
  const sleeping = http.createServer(() => undefined);
  const port = await listen(sleeping);
  const gateway = new ApiObservationGateway({
    targetOrigin: `http://127.0.0.1:${port}`,
    hmacKey: new Uint8Array(32).fill(3),
    timeoutMs: 120,
    listenPort: 0,
    onFailure: (observation) => observations.push(observation),
  });
  try {
    const address = await gateway.start();
    const response = await fetch(`${address.origin}/responses`, { method: "POST", body: "{}" });
    await response.text();
    await waitFor(() => observations.length === 1, 2_000);
    assert.equal(response.status, 504);
    assert.equal(observations[0].code, "transport.timeout");
    assert.equal(observations[0].type, "timeout");
    assert.equal(observations[0].responseBytesBucket, "0");
  } finally {
    await gateway.stop();
    await close(sleeping);
  }

  const refused = http.createServer(() => undefined);
  const refusedPort = await listen(refused);
  await close(refused);
  const refusedGateway = new ApiObservationGateway({
    targetOrigin: `http://127.0.0.1:${refusedPort}`,
    hmacKey: "r".repeat(32),
    listenPort: 0,
    onFailure: (observation) => observations.push(observation),
  });
  try {
    const address = await refusedGateway.start();
    const response = await fetch(`${address.origin}/responses`, { method: "POST", body: "{}" });
    await response.text();
    await waitFor(() => observations.length === 2, 2_000);
    assert.equal(response.status, 502);
    assert.equal(observations[1].code, "transport.connection-refused");
    assert.equal(observations[1].type, "connection");
  } finally {
    await refusedGateway.stop();
  }
});

test("records a 2xx response that resets mid-stream as a transport failure", async () => {
  const observations = [];
  const upstream = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("data: partial\n\n");
    response.socket.destroy();
  });
  const upstreamPort = await listen(upstream);
  const gateway = new ApiObservationGateway({
    targetOrigin: `http://127.0.0.1:${upstreamPort}`,
    hmacKey: "s".repeat(32),
    listenPort: 0,
    onFailure: (observation) => observations.push(observation),
  });
  try {
    const address = await gateway.start();
    try {
      const response = await fetch(`${address.origin}/responses`, { method: "POST", body: "{}" });
      await response.text();
    } catch {
      // The client is expected to see the truncated stream.
    }
    await waitFor(() => observations.length === 1);
    assert.equal(observations[0].code, "transport.connection-reset");
    assert.equal(observations[0].type, "connection");
  } finally {
    await gateway.stop();
    await close(upstream);
  }
});

test("emits a payload-free success signal only after an observed 2xx response completes", async () => {
  let successes = 0;
  const observations = [];
  const upstream = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"ok":true}');
  });
  const upstreamPort = await listen(upstream);
  const gateway = new ApiObservationGateway({
    targetOrigin: `http://127.0.0.1:${upstreamPort}`,
    hmacKey: "u".repeat(32),
    listenPort: 0,
    onFailure: (observation) => observations.push(observation),
    onSuccess: (...args) => {
      assert.equal(args.length, 0);
      successes += 1;
    },
  });
  try {
    const address = await gateway.start();
    const observed = await fetch(`${address.origin}/responses`, { method: "POST", body: "{}" });
    await observed.text();
    await waitFor(() => successes === 1);

    const ignored = await fetch(`${address.origin}/models`);
    await ignored.text();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(successes, 1);
    assert.equal(observations.length, 0);
  } finally {
    await gateway.stop();
    await close(upstream);
  }
});

test("rejects unsafe target origins and short HMAC keys", () => {
  const common = { onFailure: () => undefined, listenPort: 0 };
  assert.throws(() => new ApiObservationGateway({ ...common, targetOrigin: "file:///tmp/sub2api", hmacKey: "x".repeat(32) }), /HTTP\(S\)/);
  assert.throws(() => new ApiObservationGateway({ ...common, targetOrigin: "http://user:pass@127.0.0.1:8080", hmacKey: "x".repeat(32) }), /without credentials/);
  assert.throws(() => new ApiObservationGateway({ ...common, targetOrigin: "http://127.0.0.1:8080?secret=1", hmacKey: "x".repeat(32) }), /query/);
  assert.throws(() => new ApiObservationGateway({ ...common, targetOrigin: "http://127.0.0.1:8080", hmacKey: "short" }), /at least 32/);
});
