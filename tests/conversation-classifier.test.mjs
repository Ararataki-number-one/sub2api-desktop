import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const { classifyConversationFailure, classifyConversationWithoutObservation, ConversationClassifier } = await import(
  pathToFileURL(path.join(compiledRoot, "conversation-classifier.js")).href,
);

function observation(code) {
  return {
    schemaVersion: 1,
    privacyLevel: "metadata-only",
    type: code.startsWith("http.") ? "http-response" : code === "transport.timeout" ? "timeout" : "connection",
    code,
    latencyBucket: code === "transport.timeout" ? "gte-60s" : "250ms-1s",
    requestBytesBucket: "1kib-16kib",
    responseBytesBucket: code.startsWith("http.") ? "1b-1kib" : "0",
    requestIdHmac: `hmac-sha256:${"a".repeat(64)}`,
  };
}

const healthyEnvironment = {
  wslInstalled: true,
  wslRunning: true,
  dockerDaemonReady: true,
  composeAvailable: true,
  containerRunning: true,
  serviceHealthy: true,
};

test("classifies all required HTTP statuses without requiring the gateway", () => {
  const expected = new Map([
    [400, "conversation.request.invalid"],
    [401, "conversation.auth.invalid-credential"],
    [403, "conversation.auth.forbidden"],
    [404, "conversation.request.endpoint-not-found"],
    [405, "conversation.request.method-not-allowed"],
    [413, "conversation.request.too-large"],
    [422, "conversation.request.unprocessable"],
    [500, "conversation.service.internal-error"],
  ]);
  for (const [status, faultCode] of expected) {
    const result = classifyConversationFailure({
      observation: observation(`http.${status}`),
      evidence: { environment: healthyEnvironment },
    });
    assert.equal(result.httpStatus, status);
    assert.equal(result.faultCode, faultCode);
    assert.equal(result.privacyLevel, "metadata-only");
    assert.ok(result.recommendedActionIds.length > 0);
  }
});

test("classifies other HTTP categories without inventing 499 or 599", () => {
  const other4xx = classifyConversationFailure({
    observation: observation("http.other-4xx"),
    evidence: { environment: healthyEnvironment },
  });
  assert.equal(other4xx.httpStatus, null);
  assert.equal(other4xx.faultCode, "conversation.request.invalid");
  assert.deepEqual(other4xx.reasonCodes, ["http-other-4xx"]);

  const other5xx = classifyConversationFailure({
    observation: observation("http.other-5xx"),
    evidence: { environment: healthyEnvironment },
  });
  assert.equal(other5xx.httpStatus, null);
  assert.equal(other5xx.faultCode, "conversation.service.internal-error");
  assert.deepEqual(other5xx.reasonCodes, ["http-other-5xx"]);
  assert.doesNotMatch(JSON.stringify([other4xx, other5xx]), /"httpStatus":(?:499|599)/);
});

test("separates 503 into service, account, proxy, upstream and ambiguous causes", () => {
  const service = classifyConversationFailure({
    observation: observation("http.503"),
    evidence: { environment: { ...healthyEnvironment, serviceHealthy: false } },
  });
  assert.equal(service.http503Kind, "service");
  assert.equal(service.faultLayer, "sub2api-service");

  const account = classifyConversationFailure({
    observation: observation("http.503"),
    evidence: {
      environment: healthyEnvironment,
      accountPool: { total: 2, active: 2, activeAndSchedulable: 0, quotaExhausted: 2 },
    },
  });
  assert.equal(account.http503Kind, "account");
  assert.equal(account.faultCode, "conversation.account.unavailable");

  const proxy = classifyConversationFailure({
    observation: observation("http.503"),
    evidence: {
      environment: healthyEnvironment,
      accountPool: { total: 2, active: 2, activeAndSchedulable: 2 },
      proxy: { mode: "clash", localReady: false, egressReady: false },
    },
  });
  assert.equal(proxy.http503Kind, "proxy");
  assert.equal(proxy.faultLayer, "proxy-network");

  const upstream = classifyConversationFailure({
    observation: observation("http.503"),
    evidence: {
      environment: healthyEnvironment,
      accountPool: { total: 2, active: 2, activeAndSchedulable: 2 },
      proxy: { mode: "direct", egressReady: true },
      upstream: { sampleSize: 20, errorCount: 6, status503Count: 5, healthScore: 50, thresholdBreached: true },
    },
  });
  assert.equal(upstream.http503Kind, "upstream");
  assert.equal(upstream.faultCode, "conversation.upstream.unavailable");

  const ambiguous = classifyConversationFailure({
    observation: observation("http.503"),
    evidence: { environment: healthyEnvironment },
  });
  assert.equal(ambiguous.http503Kind, "ambiguous");
  assert.equal(ambiguous.confidence, "low");

  const directEgressFailure = classifyConversationFailure({
    observation: observation("http.503"),
    evidence: {
      environment: healthyEnvironment,
      accountPool: { total: 2, active: 2, activeAndSchedulable: 2 },
      proxy: { mode: "direct", egressReady: false },
      upstream: { sampleSize: 20, errorCount: 6, status503Count: 5, healthScore: 50, thresholdBreached: true },
    },
  });
  assert.equal(directEgressFailure.http503Kind, "proxy");
  assert.equal(directEgressFailure.faultCode, "conversation.proxy.unavailable");
});

test("distinguishes account and upstream 429 evidence", () => {
  const account = classifyConversationFailure({
    observation: observation("http.429"),
    evidence: { accountPool: { total: 1, activeAndSchedulable: 0 } },
  });
  assert.equal(account.faultCode, "conversation.account.rate-limited");

  const upstream = classifyConversationFailure({
    observation: observation("http.429"),
    evidence: {
      environment: healthyEnvironment,
      accountPool: { total: 2, activeAndSchedulable: 2 },
      upstream: { sampleSize: 20, errorCount: 4, status429Count: 4 },
    },
  });
  assert.equal(upstream.faultCode, "conversation.upstream.rate-limited");
});

test("transport failures use environment and proxy evidence but never claim certainty without it", () => {
  const wsl = classifyConversationFailure({
    observation: observation("transport.timeout"),
    evidence: { environment: { wslInstalled: true, wslRunning: false } },
  });
  assert.equal(wsl.faultCode, "conversation.environment.wsl-unavailable");

  const proxy = classifyConversationFailure({
    observation: observation("transport.connection-refused"),
    evidence: { environment: healthyEnvironment, proxy: { mode: "clash", localReady: false } },
  });
  assert.equal(proxy.faultCode, "conversation.proxy.unavailable");

  const unknown = classifyConversationFailure({ observation: observation("transport.failure") });
  assert.equal(unknown.faultCode, "conversation.transport.unreachable");
  assert.equal(unknown.confidence, "low");

  const directEgressFailure = classifyConversationFailure({
    observation: observation("transport.timeout"),
    evidence: { environment: healthyEnvironment, proxy: { mode: "direct", egressReady: false } },
  });
  assert.equal(directEgressFailure.faultCode, "conversation.proxy.unavailable");
  assert.equal(directEgressFailure.faultLayer, "proxy-network");
});

test("an unobserved manual check reports local evidence without inventing HTTP or transport metadata", () => {
  const healthy = classifyConversationWithoutObservation({
    evidence: {
      environment: healthyEnvironment,
      accountPool: { total: 2, active: 2, activeAndSchedulable: 2 },
      proxy: { mode: "direct", egressReady: true },
      upstream: { sampleSize: 4, errorCount: 0, status429Count: 0, status503Count: 0, healthScore: 100, thresholdBreached: false },
    },
  });
  assert.equal(healthy.faultCode, "conversation.observation.not-captured");
  assert.equal(healthy.httpStatus, null);
  assert.equal(healthy.http503Kind, null);
  assert.match(healthy.summary, /本机链路检查结果/);
  assert.match(healthy.summary, /未捕获.*HTTP 状态码/);
  assert.ok(healthy.reasonCodes.includes("conversation-status-not-captured"));
  assert.doesNotMatch(JSON.stringify(healthy), /transport\.failure|requestId|http\.\d{3}/);

  const account = classifyConversationWithoutObservation({
    evidence: {
      environment: healthyEnvironment,
      accountPool: { total: 2, active: 2, activeAndSchedulable: 0, quotaExhausted: 2 },
    },
  });
  assert.equal(account.faultCode, "conversation.account.unavailable");
  assert.equal(account.faultLayer, "account-pool");
  assert.equal(account.httpStatus, null, "aggregate account evidence must not imply a request status");
  assert.equal(account.http503Kind, null, "aggregate account evidence must not imply an HTTP 503 subtype");
});

test("rejects observations containing raw identity/body fields and output stays metadata-only", () => {
  const classifier = new ConversationClassifier();
  assert.throws(() => classifier.classify({
    observation: { ...observation("http.503"), requestBody: "prompt-secret" },
  }), /valid metadata-only observation/);
  const result = classifier.classify({
    observation: observation("http.503"),
    evidence: {
      environment: healthyEnvironment,
      upstream: { sampleSize: 20, errorCount: 20, status503Count: 20 },
    },
  });
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /request|prompt|response|authorization|cookie|secret/i);
  assert.deepEqual(Object.keys(result).sort(), [
    "confidence",
    "faultCode",
    "faultLayer",
    "http503Kind",
    "httpStatus",
    "incidentKind",
    "privacyLevel",
    "reasonCodes",
    "recommendedActionIds",
    "schemaVersion",
    "summary",
  ].sort());
});

test("ships an AI-readable metadata-only codebook for every classifier result", async () => {
  const codebook = JSON.parse(await fs.readFile(path.join(project, "resources", "diagnostic-codebook.json"), "utf8"));
  assert.equal(codebook.schemaVersion, 1);
  assert.equal(codebook.privacyLevel, "metadata-only");
  assert.equal(codebook.source.repository, "https://github.com/Ararataki-number-one/sub2api-desktop");
  const known = new Set(codebook.codes.map((item) => item.faultCode));
  const scenarios = [
    { observation: observation("http.401") },
    { observation: observation("http.429") },
    { observation: observation("http.503"), evidence: { environment: healthyEnvironment } },
    { observation: observation("transport.timeout") },
    { observation: observation("transport.connection-refused") },
    { withoutObservation: true },
  ];
  for (const scenario of scenarios) {
    const diagnosis = scenario.withoutObservation
      ? classifyConversationWithoutObservation()
      : classifyConversationFailure(scenario);
    assert.equal(known.has(diagnosis.faultCode), true, diagnosis.faultCode);
  }
  const serialized = JSON.stringify(codebook);
  assert.doesNotMatch(serialized, /authorization|cookie|api[_ -]?key|prompt|reply|raw request id/i);
});
