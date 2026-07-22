import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import test from "node:test";
import { normalizeCcSwitchUrl } from "../dist-electron/ccswitch-url.js";

const OFFICIAL_USAGE_SCRIPT = `({
    request: {
      url: "{{baseUrl}}/v1/usage",
      method: "GET",
      headers: { "Authorization": "Bearer {{apiKey}}" }
    },
    extractor: function(response) {
      const remaining = response?.remaining ?? response?.quota?.remaining ?? response?.balance;
      const unit = response?.unit ?? response?.quota?.unit ?? "USD";
      return {
        isValid: response?.is_active ?? response?.isValid ?? true,
        remaining,
        unit
      };
    }
  })`;

function validLink(overrides = {}) {
  const app = overrides.app ?? "claude";
  const params = new URLSearchParams([
    ["resource", "provider"],
    ["app", app],
    ["name", "Sub2API"],
    ["homepage", "http://localhost:8080"],
    ["endpoint", "http://localhost:8080"],
    ["apiKey", "sk-test-value"],
    ["configFormat", "json"],
    ["usageEnabled", "true"],
    ["usageScript", Buffer.from(OFFICIAL_USAGE_SCRIPT, "utf8").toString("base64")],
    ["usageAutoInterval", "30"],
  ]);
  if (app === "codex") params.set("model", "gpt-5.5");
  for (const [key, value] of Object.entries(overrides)) {
    if (key === "app") params.set(key, value);
    else if (value === null) params.delete(key);
    else params.set(key, value);
  }
  return `ccswitch://v1/import?${params.toString()}`;
}

test("accepts only the official provider import shape and normalizes localhost", () => {
  const normalized = new URL(normalizeCcSwitchUrl(validLink()));
  assert.equal(normalized.protocol, "ccswitch:");
  assert.equal(normalized.hostname, "v1");
  assert.equal(normalized.pathname, "/import");
  assert.equal(normalized.searchParams.get("homepage"), "http://127.0.0.1:8080/");
  assert.equal(normalized.searchParams.get("endpoint"), "http://127.0.0.1:8080/");
  assert.equal(
    Buffer.from(normalized.searchParams.get("usageScript"), "base64").toString("utf8"),
    OFFICIAL_USAGE_SCRIPT,
  );
});

test("accepts the supported app, model, and endpoint combinations", () => {
  assert.doesNotThrow(() => normalizeCcSwitchUrl(validLink({ app: "gemini" })));
  assert.doesNotThrow(() => normalizeCcSwitchUrl(validLink({
    app: "claude",
    endpoint: "http://127.0.0.1:8080/antigravity",
  })));
  assert.doesNotThrow(() => normalizeCcSwitchUrl(validLink({
    app: "codex",
    model: "gpt-5.5",
    homepage: "https://api.example.com/v1",
    endpoint: "https://api.example.com/v1",
  })));

  for (const candidate of [
    validLink({ app: "other" }),
    validLink({ app: "claude", model: "gpt-5.5" }),
    validLink({ app: "codex", model: null }),
    validLink({ app: "codex", model: "../unsafe model" }),
    validLink({ app: "codex", endpoint: "http://localhost:8080/antigravity" }),
  ]) {
    assert.throws(() => normalizeCcSwitchUrl(candidate));
  }
});

test("retargets only a validated local Codex endpoint through the observation gateway", () => {
  const normalized = new URL(normalizeCcSwitchUrl(validLink({ app: "codex", model: "gpt-5.5" }), {
    serviceOrigin: "http://127.0.0.1:8080",
    codexGatewayOrigin: "http://127.0.0.1:18080",
  }));
  assert.equal(normalized.searchParams.get("homepage"), "http://127.0.0.1:8080/");
  assert.equal(normalized.searchParams.get("endpoint"), "http://127.0.0.1:18080/");
  assert.equal(
    new URL(normalizeCcSwitchUrl(validLink({ app: "claude" }), {
      serviceOrigin: "http://127.0.0.1:8080",
      codexGatewayOrigin: "http://127.0.0.1:18080",
    })).searchParams.get("endpoint"),
    "http://127.0.0.1:8080/",
  );
  assert.throws(() => normalizeCcSwitchUrl(validLink({ app: "codex", model: "gpt-5.5" }), {
    serviceOrigin: "http://127.0.0.1:8080",
    codexGatewayOrigin: "http://192.168.1.20:18080",
  }), /本机安全要求/);
});

test("rejects alternate deep-link routes, unknown fields, duplicates, and fixed-value changes", () => {
  const duplicate = `${validLink()}&name=duplicate`;
  const unknown = `${validLink()}&command=run`;
  for (const candidate of [
    validLink().replace("ccswitch://v1/import", "ccswitch://v2/import"),
    validLink().replace("ccswitch://v1/import", "ccswitch://v1/export"),
    validLink().replace("ccswitch://v1/import", "https://v1/import"),
    `${validLink()}#fragment`,
    duplicate,
    unknown,
    validLink({ resource: "command" }),
    validLink({ configFormat: "yaml" }),
    validLink({ usageEnabled: "false" }),
    validLink({ usageAutoInterval: "5" }),
    validLink({ name: null }),
  ]) {
    assert.throws(() => normalizeCcSwitchUrl(candidate));
  }
});

test("rejects unsafe homepage and endpoint relationships", () => {
  for (const candidate of [
    validLink({ homepage: "file:///tmp/provider" }),
    validLink({ homepage: "https://user:password@example.com" }),
    validLink({ homepage: "https://api.example.com/#secret" }),
    validLink({
      homepage: "https://api.example.com",
      endpoint: "https://evil.example.com",
    }),
    validLink({
      homepage: "https://api.example.com/base",
      endpoint: "https://api.example.com/base/other",
    }),
  ]) {
    assert.throws(() => normalizeCcSwitchUrl(candidate));
  }
});

test("strictly validates base64, UTF-8, and the official usage script", () => {
  const invalidUtf8 = Buffer.from([0xc3, 0x28]).toString("base64");
  const changedScript = Buffer.from(`${OFFICIAL_USAGE_SCRIPT}\n`, "utf8").toString("base64");
  const oversizedScript = Buffer.alloc(8 * 1024 + 1, 0x61).toString("base64");
  for (const usageScript of ["not-base64!", "YQ", invalidUtf8, changedScript, oversizedScript]) {
    assert.throws(() => normalizeCcSwitchUrl(validLink({ usageScript })));
  }
});

test("enforces bounded names, API keys, and total links without leaking sensitive values", () => {
  const sensitiveApiKey = "sk-do-not-display-this-secret";
  const sensitiveScript = "secret-script-marker";
  const candidates = [
    validLink({ name: "n".repeat(121) }),
    validLink({ apiKey: "k".repeat(4 * 1024 + 1) }),
    validLink({ apiKey: `${sensitiveApiKey}\n` }),
    validLink({ usageScript: Buffer.from(sensitiveScript, "utf8").toString("base64") }),
    `${validLink()}&padding=${"x".repeat(16 * 1024)}`,
  ];
  for (const candidate of candidates) {
    assert.throws(
      () => normalizeCcSwitchUrl(candidate),
      (error) => {
        assert.equal(error.message.includes(sensitiveApiKey), false);
        assert.equal(error.message.includes(sensitiveScript), false);
        assert.equal(error.message.includes(candidate), false);
        return true;
      },
    );
  }
});

test("main process blocks invalid CC Switch imports with redacted warnings", async () => {
  const mainSource = await fs.readFile(new URL("../electron/main.ts", import.meta.url), "utf8");
  const start = mainSource.indexOf("function openExternalUrl");
  const end = mainSource.indexOf("async function ensureClash", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const handler = mainSource.slice(start, end);

  assert.match(handler, /target = normalizeCcSwitchUrl\(value,/);
  assert.match(handler, /CC Switch 导入链接未通过安全校验/);
  assert.match(handler, /catch \{[\s\S]*?type: "warning"[\s\S]*?return;/);
  assert.doesNotMatch(handler, /\$\{value\}|\$\{target\}|error as Error|apiKey|usageScript/);
});
