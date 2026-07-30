import assert from "node:assert/strict";
import test from "node:test";

const {
  createServiceDocumentPolicy,
  isSameLocalServiceOrigin,
  readContentSecurityPolicyHeaders,
  shouldAllowServiceResource,
} = await import("../dist-electron/service-resource-policy.js");

const serviceUrl = "http://127.0.0.1:8080/admin/ops";
const officialCsp = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com https://*.stripe.com",
  "connect-src 'self' https:",
  "frame-src https://challenges.cloudflare.com https://*.stripe.com",
].join("; ");

test("only enforced CSP response headers are read and raw values never enter the marker", () => {
  assert.deepEqual(readContentSecurityPolicyHeaders({
    "Content-Security-Policy": [officialCsp],
    "content-security-policy-report-only": ["default-src *"],
    "x-other": ["ignored"],
  }), [officialCsp]);

  const marker = createServiceDocumentPolicy(serviceUrl, [officialCsp]);
  assert.deepEqual(marker, {
    source: "response",
    documentOrigin: "http://127.0.0.1:8080",
    enforcedPolicyCount: 1,
    restrictsScript: true,
    restrictsConnect: true,
    restrictsFrame: true,
  });
  assert.doesNotMatch(JSON.stringify(marker), /cloudflare|stripe|default-src|connect-src|admin\/ops/i);
});

test("CSP markers are accepted only from a bounded local HTTP(S) main document", () => {
  assert.equal(createServiceDocumentPolicy("https://127.0.0.1:8443/admin", [officialCsp])?.documentOrigin,
    "https://127.0.0.1:8443");
  assert.equal(createServiceDocumentPolicy("https://example.com/admin", [officialCsp]), null);
  assert.equal(createServiceDocumentPolicy(serviceUrl, []), null);
  assert.equal(createServiceDocumentPolicy(serviceUrl, [`default-src 'self'\r\nx-bad: value`]), null);
  assert.equal(createServiceDocumentPolicy(serviceUrl, ["x".repeat(32 * 1024 + 1)]), null);
  assert.equal(createServiceDocumentPolicy(serviceUrl, Array(9).fill("default-src 'self'")), null);
});

test("non-fetch CSP directives cannot unlock active cross-origin resources", () => {
  const marker = createServiceDocumentPolicy(serviceUrl, ["report-uri /csp; upgrade-insecure-requests"]);
  assert.ok(marker);
  assert.equal(marker.restrictsScript, false);
  assert.equal(marker.restrictsConnect, false);
  assert.equal(marker.restrictsFrame, false);

  for (const resourceType of ["script", "xhr", "ping", "webSocket", "subFrame"]) {
    assert.equal(shouldAllowServiceResource({
      serviceUrl,
      requestUrl: "https://example.com/resource",
      resourceType,
      documentPolicy: marker,
    }), false);
  }
});

test("the desktop gate delegates exact HTTPS source matching to Chromium after a relevant CSP restriction", () => {
  const marker = createServiceDocumentPolicy(serviceUrl, [officialCsp]);
  assert.ok(marker);

  for (const [resourceType, requestUrl] of [
    ["script", "https://challenges.cloudflare.com/script.js"],
    ["script", "https://future-official-cdn.example/script.js"],
    ["xhr", "https://api.example.com/v1/status"],
    ["ping", "https://metrics.example.com/ping"],
    ["webSocket", "wss://stream.example.com/socket"],
    ["subFrame", "https://checkout.example.com/frame"],
  ]) {
    assert.equal(shouldAllowServiceResource({
      serviceUrl,
      requestUrl,
      resourceType,
      documentPolicy: marker,
    }), true);
  }

  for (const requestUrl of [
    "http://example.com/insecure.js",
    "data:text/javascript,alert(1)",
    "https://user:secret@example.com/script.js",
    "not a url",
  ]) {
    assert.equal(shouldAllowServiceResource({
      serviceUrl,
      requestUrl,
      resourceType: "script",
      documentPolicy: marker,
    }), false);
  }
});

test("same-origin resources remain available but loopback aliases and ports are not treated as the same origin", () => {
  assert.equal(isSameLocalServiceOrigin(serviceUrl, "http://127.0.0.1:8080/assets/app.js"), true);
  assert.equal(isSameLocalServiceOrigin(serviceUrl, "http://localhost:8080/assets/app.js"), false);
  assert.equal(isSameLocalServiceOrigin(serviceUrl, "http://[::1]:8080/assets/app.js"), false);
  assert.equal(isSameLocalServiceOrigin(serviceUrl, "http://127.0.0.1:8081/assets/app.js"), false);

  assert.equal(shouldAllowServiceResource({
    serviceUrl,
    requestUrl: "http://127.0.0.1:8080/assets/app.js",
    resourceType: "script",
    documentPolicy: null,
  }), true);
  assert.equal(shouldAllowServiceResource({
    serviceUrl,
    requestUrl: "https://cdn.example.com/theme.css",
    resourceType: "stylesheet",
    documentPolicy: null,
  }), true);
});

test("a marker from another local origin cannot authorize the current page", () => {
  const staleMarker = createServiceDocumentPolicy("http://127.0.0.1:9090/admin", [officialCsp]);
  assert.ok(staleMarker);
  assert.equal(shouldAllowServiceResource({
    serviceUrl,
    requestUrl: "https://example.com/script.js",
    resourceType: "script",
    documentPolicy: staleMarker,
  }), false);
});
