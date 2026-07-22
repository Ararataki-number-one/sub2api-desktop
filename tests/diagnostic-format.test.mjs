import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDiagnosticReport,
  redactDiagnosticText,
} from "../dist-electron/diagnostic-format.js";

test("redacts credentials and local profile names", () => {
  const input = [
    "Authorization: Bearer bearer-value-123",
    "https://localhost/callback?code=oauth-code&token=token-value",
    "OPENAI_API_KEY=sk-secret-value-123456789",
    "ADMIN_PASSWORD=plain-password",
    "Cookie: session=must-not-leak",
    "X-Api-Key: api-key-must-not-leak",
    "DATABASE_URL=postgres://admin:database-password@db.internal/sub2api",
    "REDIS_URL=redis://:redis-password@redis.internal/0",
    "request failed for https://oauth-user:oauth-password@accounts.example/callback",
    '{"databasePassword":"json-database-password","client_secret":"json-client-secret"}',
    "docker login --password cli-password registry.example",
    "github_pat_abcdefghijklmnopqrstuvwxyz123456",
    "eyJabcdefghijk.abcdefghijklmnop.abcdefghijklmnop",
    "-----BEGIN PRIVATE KEY-----\nprivate-key-material\n-----END PRIVATE KEY-----",
    "C:\\Users\\Alice\\Downloads\\report.txt",
    "C:/Users/Alice Smith/Downloads/report.txt",
    "/mnt/c/Users/Alice/Downloads/report.txt",
    "/home/alice/sub2api-deploy/.env",
  ].join("\n");
  const output = redactDiagnosticText(input);
  assert.doesNotMatch(output, /bearer-value|oauth-code|token-value|secret-value|plain-password|must-not-leak|database-password|redis-password|oauth-user|oauth-password|json-database-password|json-client-secret|cli-password|github_pat_|eyJabcdefghijk|private-key-material|Alice|\/home\/alice/i);
  assert.match(output, /\[REDACTED\]/);
  assert.match(output, /%USERPROFILE%/);
  assert.match(output, /~\/sub2api-deploy/);
});

test("builds a self-contained report without chat history", () => {
  const status = {
    phase: "error",
    message: "Docker daemon unavailable",
    distro: "Ubuntu",
    projectFound: true,
    dockerReady: false,
    containerRunning: false,
    containerHealth: "unknown",
    gateway: "",
    relayReady: false,
    proxyCountry: "JP",
    serviceReady: false,
    image: "weishaw/sub2api:latest",
    imageVersion: "0.1.162",
    imageRevision: "abc123",
    updatedAt: "2026-07-21T00:00:00.000Z",
  };
  const report = buildDiagnosticReport({
    reason: "startup failed",
    appVersion: "0.3.0",
    settings: {
      schemaVersion: 4,
      setupComplete: true,
      distro: "Ubuntu",
      projectDir: "~/sub2api-deploy",
      serviceUrl: "http://127.0.0.1:8080/admin/ops",
      networkMode: "clash",
      proxyPort: 7897,
      relayPort: 17897,
      autoStart: true,
      autoLaunchClash: true,
      clashPath: "C:\\Program Files\\Clash Verge\\clash-verge.exe",
      autoCheckUpdates: true,
      updateManifestUrl: "",
    },
    status,
    preflight: {
      ready: false,
      canProvision: false,
      checks: [{ id: "docker", label: "Docker", status: "error", detail: "daemon unavailable" }],
    },
    events: [{ type: "error", message: "ADMIN_PASSWORD=must-not-leak" }],
    lastAction: { action: "startup", exitCode: 22, status, events: [], logs: [] },
    activeAction: null,
    compatibility: { provision: { tag: "v0.1.162" } },
  });
  assert.match(report, /without any chat history/i);
  assert.match(report, /Do not request previous chat history/i);
  assert.match(report, /"reportSchemaVersion": 3/);
  assert.match(report, /## Request quality incident/);
  assert.match(report, /absence is not evidence that upstream requests were healthy/i);
  assert.match(report, /Any working exit country is accepted/i);
  assert.match(report, /Windows client -> WSL distribution -> Docker Compose/i);
  assert.match(report, /Docker daemon unavailable/);
  assert.match(report, /"proxyCountry": "JP"/);
  assert.doesNotMatch(report, /must-not-leak/);
});

test("includes only aggregate incident metadata for a new AI session", () => {
  const status = {
    phase: "running",
    message: "Service is ready",
    distro: "Ubuntu",
    projectFound: true,
    dockerReady: true,
    containerRunning: true,
    containerHealth: "healthy",
    gateway: "172.20.0.1",
    relayReady: true,
    proxyCountry: "US",
    serviceReady: true,
    image: "weishaw/sub2api:latest",
    imageVersion: "0.1.200",
    imageRevision: "revision",
    updatedAt: "2026-07-21T12:00:00.000Z",
  };
  const report = buildDiagnosticReport({
    reason: "request quality threshold exceeded",
    appVersion: "0.4.0",
    settings: {
      schemaVersion: 4,
      setupComplete: true,
      distro: "Ubuntu",
      projectDir: "~/sub2api-deploy",
      serviceUrl: "http://127.0.0.1:8080/admin/ops",
      networkMode: "clash",
      proxyPort: 7897,
      relayPort: 17897,
      autoStart: true,
      autoLaunchClash: true,
      clashPath: "",
      autoCheckUpdates: true,
      updateManifestUrl: "",
    },
    status,
    preflight: null,
    events: [],
    lastAction: null,
    activeAction: null,
    compatibility: null,
    selfCheck: {
      schemaVersion: 1,
      id: "self-check:request-quality",
      depth: "quick",
      status: "failed",
      startedAt: "2026-07-21T11:59:55.000Z",
      finishedAt: "2026-07-21T12:00:01.000Z",
      durationMs: 6000,
      confidence: "high",
      recoveryPolicy: "report-only",
      automaticRecoveryAllowed: false,
      primaryFaultLayer: "account-pool",
      primaryFault: {
        checkId: "account-pool",
        capability: "account-pool",
        faultLayer: "account-pool",
        status: "fail",
        code: "account-pool.no-schedulable",
        confidence: "high",
      },
      checks: [{
        id: "account-pool",
        capability: "account-pool",
        faultLayer: "account-pool",
        status: "fail",
        code: "account-pool.no-schedulable",
        summary: "账号池没有可调度账号",
        source: "authenticated-account-counts",
        depth: "quick",
        dependsOn: ["windows-service-port"],
        blocksDependents: true,
        recoveryPolicy: "report-only",
        startedAt: "2026-07-21T11:59:59.000Z",
        finishedAt: "2026-07-21T12:00:00.000Z",
        durationMs: 1000,
        token: "nested-self-check-secret-must-not-leak",
      }],
      authorization: "self-check-secret-must-not-leak",
    },
    accountHealth: {
      schemaVersion: 1,
      privacyLevel: "counts-only",
      observedAt: "2026-07-21T12:00:00.000Z",
      selfCheckId: "self-check:request-quality",
      total: 20,
      active: 16,
      activeAndSchedulable: 12,
      error: 2,
      expired: 1,
      rateLimited: 3,
      overloaded: 1,
      tempUnschedulable: 4,
      quotaExhausted: 2,
      concurrencySaturated: 1,
      accounts: [{ id: "account-summary-secret-must-not-leak" }],
    },
    incident: {
      schemaVersion: 2,
      selfCheckId: "self-check:request-quality",
      observedAt: "2026-07-21T12:00:00.000Z",
      window: "5m",
      sample: { requestCount: 20, slaRequestCount: 20, successCount: 16 },
      quality: {
        healthScore: 62,
        slaPercent: 98,
        requestErrorRatePercent: 8,
        upstreamErrorRatePercent: 6,
        ttftP99Ms: 700,
        durationP99Ms: 1200,
      },
      errorCounts: {
        requestErrors: 4,
        businessLimited: 0,
        upstreamExcluding429And529: 2,
        upstream429: 1,
        upstream529: 0,
      },
      thresholds: {
        slaPercentMin: 99.5,
        ttftP99MsMax: 500,
        requestErrorRatePercentMax: 5,
        upstreamErrorRatePercentMax: 5,
      },
      histogram: { totalRequests: 20, bucketCounts: [10, 6, 4] },
      errorDistribution: [{ category: "upstream", count: 2 }],
      missingEvidence: [],
      collectionIssues: [],
      breaches: ["health_score", "sla", "ttft_p99", "request_error_rate", "upstream_error_rate"],
      triggered: true,
      account_id: "account-value-must-not-leak",
      user_id: "user-value-must-not-leak",
      request_id: "request-value-must-not-leak",
      message: "message-value-must-not-leak",
      detail: "detail-value-must-not-leak",
      request_body: "prompt-value-must-not-leak",
      response_body: "response-value-must-not-leak",
      raw_logs: "raw-log-value-must-not-leak",
    },
  });

  assert.match(report, /aggregate request-quality metadata only/i);
  assert.match(report, /Local runtime health and upstream request quality are independent layers/i);
  assert.match(report, /"health_score"/);
  assert.match(report, /"slaPercentMin": 99.5/);
  assert.match(report, /"category": "upstream"/);
  assert.match(report, /## Account health summary/);
  assert.match(report, /"activeAndSchedulable": 12/);
  assert.match(report, /"incidentBinding": "matched"/);
  assert.match(report, /"accountHealthBinding": "matched"/);
  assert.match(report, /"incidentKind": "account-pool"/);
  assert.match(report, /"code": "account-pool.no-schedulable"/);
  assert.match(report, /账号池没有可调度账号/);
  assert.doesNotMatch(report, /value-must-not-leak/);
  assert.doesNotMatch(report, /self-check-secret|nested-self-check-secret|account-summary-secret|"accounts"/);
  const incidentSection = report.split("## Request quality incident", 2)[1];
  assert.doesNotMatch(incidentSection, /"account_id"|"user_id"|"request_id"|"request_body"|"response_body"|"raw_logs"|"message"|"detail"/);
});

test("excludes stale incidents and account summaries from a newer SelfCheck", () => {
  const status = {
    phase: "error",
    message: "Docker unavailable during current check",
    distro: "Ubuntu",
    projectFound: true,
    dockerReady: false,
    containerRunning: false,
    containerHealth: "unknown",
    gateway: "",
    relayReady: false,
    proxyCountry: "",
    networkReachable: false,
    serviceReady: false,
    image: "",
    imageVersion: "",
    imageRevision: "",
    updatedAt: "2026-07-21T12:05:00.000Z",
  };
  const report = buildDiagnosticReport({
    reason: "runtime self-check failed",
    appVersion: "0.4.0",
    settings: {
      distro: "Ubuntu",
      projectDir: "~/sub2api-deploy",
      serviceUrl: "http://127.0.0.1:8080/admin/ops",
      networkMode: "direct",
      proxyPort: 7897,
      relayPort: 17897,
      autoStart: true,
      autoLaunchClash: false,
      autoCheckUpdates: true,
    },
    status,
    preflight: null,
    events: [],
    lastAction: null,
    activeAction: null,
    compatibility: null,
    selfCheck: { id: "self-check:current", startedAt: "2026-07-21T12:04:50.000Z" },
    accountHealth: {
      schemaVersion: 1,
      privacyLevel: "counts-only",
      observedAt: "2026-07-21T11:00:00.000Z",
      selfCheckId: "self-check:old",
      total: 999,
      active: 999,
      activeAndSchedulable: 999,
      error: 0,
      expired: 0,
      rateLimited: 0,
      overloaded: 0,
      tempUnschedulable: 0,
      quotaExhausted: 0,
      concurrencySaturated: 0,
    },
    incident: {
      schemaVersion: 2,
      selfCheckId: "self-check:old",
      observedAt: "2026-07-21T11:00:00.000Z",
      window: "5m",
      sample: { requestCount: 999, slaRequestCount: 999, successCount: 0 },
      quality: {
        healthScore: 1,
        slaPercent: 1,
        requestErrorRatePercent: 99,
        upstreamErrorRatePercent: 99,
        ttftP99Ms: 999999,
        durationP99Ms: 999999,
      },
      errorCounts: {
        requestErrors: 999,
        businessLimited: 0,
        upstreamExcluding429And529: 999,
        upstream429: 0,
        upstream529: 0,
      },
      thresholds: {
        slaPercentMin: 99,
        ttftP99MsMax: 500,
        requestErrorRatePercentMax: 5,
        upstreamErrorRatePercentMax: 5,
      },
      missingEvidence: [],
      collectionIssues: [],
      breaches: ["health_score"],
      triggered: true,
    },
  });

  assert.match(report, /"incidentKind": "desktop-runtime"/);
  assert.match(report, /"incidentBinding": "stale-or-unbound"/);
  assert.match(report, /"accountHealthBinding": "stale-or-unbound"/);
  assert.match(report, /older incident from being misclassified as the current failure/i);
  assert.doesNotMatch(report, /"requestCount": 999|"total": 999|"healthScore": 1/);
});
