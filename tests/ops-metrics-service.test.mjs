import assert from "node:assert/strict";
import test from "node:test";
import { IncidentGate, OpsMetricsService } from "../dist-electron/ops-metrics-service.js";

const endpointKeys = {
  overview: "/admin/ops/dashboard/overview?time_range=5m",
  metric_thresholds: "/admin/ops/settings/metric-thresholds",
  error_distribution: "/admin/ops/dashboard/error-distribution?time_range=5m",
  latency_histogram: "/admin/ops/dashboard/latency-histogram?time_range=5m",
};

function overview(overrides = {}) {
  return {
    start_time: "2026-07-21T11:55:00Z",
    end_time: "2026-07-21T12:00:00Z",
    platform: "",
    group_id: null,
    request_count_total: 20,
    request_count_sla: 20,
    success_count: 20,
    error_count_total: 0,
    error_count_sla: 0,
    business_limited_count: 0,
    upstream_error_count_excl_429_529: 0,
    upstream_429_count: 0,
    upstream_529_count: 0,
    token_consumed: 1000,
    sla: 1,
    error_rate: 0,
    upstream_error_rate: 0,
    health_score: 95,
    qps: { current: 0.1, peak: 0.2, avg: 0.1 },
    tps: { current: 10, peak: 20, avg: 10 },
    duration: { p50_ms: 300, p90_ms: 500, p95_ms: 600, p99_ms: 700, avg_ms: 350, max_ms: 900 },
    ttft: { p50_ms: 80, p90_ms: 120, p95_ms: 160, p99_ms: 200, avg_ms: 90, max_ms: 250 },
    ...overrides,
  };
}

function thresholds(overrides = {}) {
  return {
    sla_percent_min: 99.5,
    ttft_p99_ms_max: 500,
    request_error_rate_percent_max: 5,
    upstream_error_rate_percent_max: 5,
    ...overrides,
  };
}

function jsonResponse(value, init = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(value), { ...init, headers });
}

function successResponse(data, init = {}) {
  return jsonResponse({ code: 0, message: "success", data }, init);
}

function standardResponses(overrides = {}) {
  return {
    overview: successResponse(overview()),
    metric_thresholds: successResponse(thresholds()),
    error_distribution: successResponse({
      total: 10,
      items: [
        { status_code: 502, total: 2, sla: 2, business_limited: 0 },
        { status_code: 404, total: 3, sla: 3, business_limited: 0 },
        { status_code: 500, total: 1, sla: 1, business_limited: 0 },
        { status_code: 501, total: 4, sla: 4, business_limited: 0 },
      ],
    }),
    latency_histogram: successResponse({
      start_time: "2026-07-21T11:00:00Z",
      end_time: "2026-07-21T12:00:00Z",
      platform: "",
      group_id: null,
      total_requests: 20,
      buckets: [
        { range: "0-100ms", count: 12 },
        { range: "100-500ms", count: 8 },
      ],
    }),
    ...overrides,
  };
}

function fetchFromResponses(responses, requests = []) {
  return async (input, init) => {
    const url = new URL(input);
    requests.push({ url: url.toString(), init });
    const key = Object.entries(endpointKeys).find(([, path]) => `${url.pathname}${url.search}` === path)?.[0];
    if (!key || !responses[key]) throw new Error("unexpected endpoint");
    const response = responses[key];
    return typeof response === "function" ? response(input, init) : response;
  };
}

async function collect(overrides = {}, options = {}) {
  const responses = standardResponses(overrides);
  const { requests = [], ...serviceOptions } = options;
  return new OpsMetricsService({
    fetchImpl: fetchFromResponses(responses, requests),
    now: () => Date.parse("2026-07-21T12:00:00.000Z"),
    ...serviceOptions,
  }).collect("http://127.0.0.1:8080/admin/ops");
}

test("accepts the official v0.1.162 response envelopes and aggregates only metadata", async () => {
  const requests = [];
  const responses = standardResponses();
  const snapshot = await new OpsMetricsService({
    fetchImpl: fetchFromResponses(responses, requests),
    now: () => Date.parse("2026-07-21T12:00:00.000Z"),
  }).collect("http://127.0.0.1:8080/a/path/that/is/ignored?secret=ignored");

  assert.deepEqual(requests.map(({ url }) => url).sort(), [
    "http://127.0.0.1:8080/admin/ops/dashboard/error-distribution?time_range=5m",
    "http://127.0.0.1:8080/admin/ops/dashboard/latency-histogram?time_range=5m",
    "http://127.0.0.1:8080/admin/ops/dashboard/overview?time_range=5m",
    "http://127.0.0.1:8080/admin/ops/settings/metric-thresholds",
  ]);
  for (const request of requests) {
    assert.equal(request.init.method, "GET");
    assert.equal(request.init.redirect, "error");
    assert.equal(request.init.credentials, "include");
    assert.equal(request.init.headers.Accept, "application/json");
  }
  assert.deepEqual(snapshot.sample, { requestCount: 20, slaRequestCount: 20, successCount: 20 });
  assert.deepEqual(snapshot.quality, {
    healthScore: 95,
    slaPercent: 100,
    requestErrorRatePercent: 0,
    upstreamErrorRatePercent: 0,
    ttftP99Ms: 200,
    durationP99Ms: 700,
  });
  assert.deepEqual(snapshot.histogram, { totalRequests: 20, bucketCounts: [12, 8] });
  assert.deepEqual(snapshot.errorDistribution, [
    { category: "upstream", count: 2 },
    { category: "client", count: 3 },
    { category: "system", count: 1 },
    { category: "other", count: 4 },
  ]);
  assert.deepEqual(snapshot.missingEvidence, []);
  assert.deepEqual(snapshot.collectionIssues, []);
  assert.equal(snapshot.observedAt, "2026-07-21T12:00:00.000Z");
  assert.equal(snapshot.triggered, false);
});

test("uses a five-minute window for sampled evidence and the fixed threshold endpoint", async () => {
  const requests = [];
  await collect({}, { requests });
  assert.equal(requests.length, 4);
  const sampled = requests.filter(({ url }) => !new URL(url).pathname.endsWith("/metric-thresholds"));
  assert.equal(sampled.length, 3);
  assert.ok(sampled.every(({ url }) => new URL(url).searchParams.get("time_range") === "5m"));
  const thresholdRequest = requests.find(({ url }) => new URL(url).pathname.endsWith("/metric-thresholds"));
  assert.equal(new URL(thresholdRequest.url).search, "");
  assert.deepEqual(
    requests.map(({ url }) => `${new URL(url).pathname}${new URL(url).search}`).sort(),
    Object.values(endpointKeys).sort(),
  );
});

test("binds an incident snapshot only to a validated SelfCheck identifier", async () => {
  const service = new OpsMetricsService({
    fetchImpl: fetchFromResponses(standardResponses()),
    now: () => Date.parse("2026-07-22T01:02:03.000Z"),
  });
  const snapshot = await service.collect("http://127.0.0.1:8080/admin/ops", "self-check:metrics-1");
  assert.equal(snapshot.selfCheckId, "self-check:metrics-1");
  await assert.rejects(
    service.collect("http://127.0.0.1:8080/admin/ops", "bad\nself-check"),
    /Invalid SelfCheck identifier/,
  );
});

test("rejects unwrapped or unsuccessful API envelopes without retaining server messages", async () => {
  const unwrapped = await collect({ overview: jsonResponse(overview()) });
  assert.deepEqual(unwrapped.collectionIssues, [
    { source: "overview", kind: "invalid_shape" },
  ]);

  const unsuccessful = await collect({
    overview: jsonResponse({
      code: 409,
      message: "private-upstream-error-body",
      data: overview(),
    }),
  });
  assert.deepEqual(unsuccessful.collectionIssues, [
    { source: "overview", kind: "invalid_shape" },
  ]);
  assert.doesNotMatch(JSON.stringify(unsuccessful), /private-upstream-error-body/);
});

test("accepts the official nullable metric-threshold contract field by field", async () => {
  const snapshot = await collect({
    metric_thresholds: successResponse({ sla_percent_min: null }),
  });

  assert.deepEqual(snapshot.thresholds, {
    slaPercentMin: null,
    ttftP99MsMax: null,
    requestErrorRatePercentMax: null,
    upstreamErrorRatePercentMax: null,
  });
  assert.equal(snapshot.missingEvidence.includes("metric_thresholds"), false);
  assert.deepEqual(snapshot.collectionIssues, []);
  assert.equal(snapshot.triggered, false);
});

test("classifies the screenshot metrics as upstream request quality using read-only evidence only", async () => {
  const requests = [];
  const responses = standardResponses({
    overview: successResponse(overview({
      request_count_total: 24,
      request_count_sla: 24,
      success_count: 23,
      error_count_total: 1,
      error_count_sla: 1,
      upstream_error_count_excl_429_529: 1,
      sla: 23 / 24,
      error_rate: 1 / 24,
      upstream_error_rate: 1 / 24,
      health_score: 50,
      ttft: { p99_ms: 11_476 },
    })),
    error_distribution: successResponse({
      total: 1,
      items: [{ status_code: 503, total: 1, sla: 1, business_limited: 0 }],
    }),
    latency_histogram: successResponse({
      start_time: "2026-07-21T11:00:00Z",
      end_time: "2026-07-21T12:00:00Z",
      platform: "",
      group_id: null,
      total_requests: 24,
      buckets: [{ range: ">10s", count: 1 }],
    }),
  });
  const snapshot = await new OpsMetricsService({
    fetchImpl: fetchFromResponses(responses, requests),
    now: () => Date.parse("2026-07-21T12:00:00.000Z"),
  }).collect("http://127.0.0.1:8080");

  assert.equal(snapshot.incidentKind, "upstream-request-quality");
  assert.equal(snapshot.triggered, true);
  assert.equal(snapshot.sample.requestCount, 24);
  assert.equal(snapshot.quality.healthScore, 50);
  assert.ok(Math.abs(snapshot.quality.slaPercent - 95.83333333333334) < 1e-10);
  assert.ok(Math.abs(snapshot.quality.upstreamErrorRatePercent - 4.166666666666666) < 1e-10);
  assert.equal(snapshot.quality.ttftP99Ms, 11_476);
  assert.deepEqual(snapshot.breaches, ["health_score", "sla", "ttft_p99"]);
  assert.deepEqual(snapshot.errorDistribution, [{ category: "upstream", count: 1 }]);
  assert.ok(requests.every(({ init }) => init.method === "GET"));
  assert.equal("recovery" in snapshot, false);
  assert.equal("runtimeAction" in snapshot, false);
});

test("requires at least ten requests and applies the official threshold boundaries", async () => {
  const tooSmall = await collect({
    overview: successResponse(overview({
      request_count_total: 9,
      health_score: 1,
      sla: 0,
      error_rate: 1,
      upstream_error_rate: 1,
      ttft: { p99_ms: 10_000 },
    })),
  });
  assert.equal(tooSmall.triggered, false);
  assert.ok(tooSmall.breaches.includes("health_score"));

  const exactSla = await collect({ overview: successResponse(overview({ sla: 0.995 })) });
  assert.equal(exactSla.breaches.includes("sla"), false);

  const belowSla = await collect({ overview: successResponse(overview({ sla: 0.9949 })) });
  assert.equal(belowSla.triggered, true);
  assert.ok(belowSla.breaches.includes("sla"));

  const ttftBoundary = await collect({ overview: successResponse(overview({ ttft: { p99_ms: 500 } })) });
  assert.ok(ttftBoundary.breaches.includes("ttft_p99"));

  const requestErrorBoundary = await collect({ overview: successResponse(overview({ error_rate: 0.05 })) });
  assert.ok(requestErrorBoundary.breaches.includes("request_error_rate"));

  const upstreamErrorBoundary = await collect({ overview: successResponse(overview({ upstream_error_rate: 0.05 })) });
  assert.ok(upstreamErrorBoundary.breaches.includes("upstream_error_rate"));

  const unhealthy = await collect({ overview: successResponse(overview({ health_score: 69.99 })) });
  assert.ok(unhealthy.breaches.includes("health_score"));
  assert.equal(unhealthy.triggered, true);
});

test("deduplicates the same incident for thirty minutes without suppressing a new breach", async () => {
  const base = await collect({ overview: successResponse(overview({ health_score: 60 })) });
  let now = 1_000_000;
  const gate = new IncidentGate(30 * 60_000, () => now);

  assert.equal(gate.shouldEmit({ ...base, triggered: false }), false);
  assert.equal(gate.shouldEmit(base), true);
  assert.equal(gate.shouldEmit(base), false);
  assert.equal(gate.shouldEmit({ ...base, breaches: ["sla"], triggered: true }), true);
  now += 30 * 60_000;
  assert.equal(gate.shouldEmit(base), true);
  now -= 60 * 60_000;
  assert.equal(gate.shouldEmit(base), true, "clock rollback must not suppress incidents indefinitely");
  gate.reset();
  assert.equal(gate.shouldEmit(base), true);
});

test("records endpoint failures as bounded metadata instead of throwing", async () => {
  const unauthorized = jsonResponse(
    { code: "UNAUTHORIZED", message: "server-secret-message", detail: "server-secret-detail" },
    { status: 401 },
  );
  const snapshot = await collect({ overview: unauthorized });

  assert.equal(snapshot.triggered, false);
  assert.deepEqual(snapshot.missingEvidence, ["overview"]);
  assert.deepEqual(snapshot.collectionIssues, [
    { source: "overview", kind: "http_status", httpStatus: 401 },
  ]);
  const serialized = JSON.stringify(snapshot);
  assert.doesNotMatch(serialized, /server-secret|UNAUTHORIZED|message|detail/);
});

test("rejects redirects and cross-origin final responses as missing evidence", async () => {
  const redirected = successResponse(overview());
  Object.defineProperty(redirected, "redirected", { value: true });
  const redirectedSnapshot = await collect({ overview: redirected });
  assert.deepEqual(redirectedSnapshot.collectionIssues, [
    { source: "overview", kind: "redirected" },
  ]);

  const crossOrigin = successResponse(overview());
  Object.defineProperty(crossOrigin, "url", { value: "https://other.example/admin/ops/dashboard/overview" });
  const crossOriginSnapshot = await collect({ overview: crossOrigin });
  assert.deepEqual(crossOriginSnapshot.collectionIssues, [
    { source: "overview", kind: "cross_origin" },
  ]);
});

test("bounds content type, declared size, streamed size, timeout, and JSON parsing", async (t) => {
  await t.test("content type", async () => {
    const snapshot = await collect({
      overview: new Response("<html>login</html>", { headers: { "content-type": "text/html" } }),
    });
    assert.equal(snapshot.collectionIssues[0].kind, "invalid_content_type");
  });

  await t.test("declared response size", async () => {
    const snapshot = await collect({
      overview: successResponse(overview(), { headers: { "content-length": "65537" } }),
    });
    assert.equal(snapshot.collectionIssues[0].kind, "response_too_large");
  });

  await t.test("streamed response size", async () => {
    const snapshot = await collect({
      overview: new Response(`{"padding":"${"x".repeat(70_000)}"}`, {
        headers: { "content-type": "application/json" },
      }),
    });
    assert.equal(snapshot.collectionIssues[0].kind, "response_too_large");
  });

  await t.test("timeout", async () => {
    const responses = standardResponses({
      overview: () => new Promise(() => {}),
    });
    const snapshot = await new OpsMetricsService({
      fetchImpl: fetchFromResponses(responses),
      timeoutMs: 10,
    }).collect("http://127.0.0.1:8080/admin/ops");
    assert.equal(snapshot.collectionIssues[0].kind, "timeout");
  });

  await t.test("malformed JSON", async () => {
    const snapshot = await collect({
      overview: new Response("{", { headers: { "content-type": "application/json" } }),
    });
    assert.equal(snapshot.collectionIssues[0].kind, "malformed_json");
  });
});

test("strictly rejects invalid numeric shapes and never retains identity or body fields", async () => {
  const invalidCount = await collect({
    overview: successResponse(overview({ request_count_total: -1 })),
  });
  assert.equal(invalidCount.collectionIssues[0].kind, "invalid_shape");

  const nonFinite = await collect({
    overview: new Response(JSON.stringify({ code: 0, message: "success", data: overview() }).replace('"health_score":95', '"health_score":1e999'), {
      headers: { "content-type": "application/json" },
    }),
  });
  assert.equal(nonFinite.collectionIssues[0].kind, "invalid_shape");

  const dangerous = await collect({
    overview: successResponse({
      ...overview(),
      account_id: "account-value-must-not-survive",
      user_id: "user-value-must-not-survive",
      request_id: "request-value-must-not-survive",
      message: "message-value-must-not-survive",
      detail: "detail-value-must-not-survive",
      request_body: "prompt-value-must-not-survive",
      response_body: "response-value-must-not-survive",
    }),
    error_distribution: successResponse({
      total: 2,
      items: [{ status_code: 502, total: 2, sla: 2, business_limited: 0, account_id: "distribution-secret" }],
      message: "distribution-message",
    }),
    latency_histogram: successResponse({
      start_time: "2026-07-21T11:00:00Z",
      end_time: "2026-07-21T12:00:00Z",
      platform: "",
      group_id: null,
      total_requests: 20,
      buckets: [{ range: "0-100ms", count: 20, request_id: "histogram-secret" }],
      detail: "histogram-detail",
    }),
  });
  const serialized = JSON.stringify(dangerous);
  assert.doesNotMatch(serialized, /must-not-survive|distribution-secret|distribution-message|histogram-secret|histogram-detail/);
  assert.doesNotMatch(serialized, /account_id|user_id|request_id|request_body|response_body|"message"|"detail"/);
});

test("validates the service URL and hard response limits", async () => {
  const service = new OpsMetricsService({ fetchImpl: fetchFromResponses(standardResponses()) });
  await assert.rejects(service.collect("file:///tmp/sub2api"), /HTTP\(S\) origin/);
  await assert.rejects(service.collect("http://user:password@127.0.0.1:8080"), /without credentials/);
  assert.throws(() => new OpsMetricsService({ maxResponseBytes: 256 * 1024 + 1 }), /limited/);
});
