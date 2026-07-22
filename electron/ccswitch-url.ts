import { TextDecoder } from "node:util";

const MAX_DEEP_LINK_BYTES = 16 * 1024;
const MAX_HTTP_URL_BYTES = 2 * 1024;
const MAX_API_KEY_BYTES = 4 * 1024;
const MAX_NAME_CHARACTERS = 120;
const MAX_USAGE_SCRIPT_BYTES = 8 * 1024;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;
const ALLOWED_APPS = new Set(["claude", "gemini", "codex"]);
const ALLOWED_QUERY_KEYS = new Set([
  "resource",
  "app",
  "model",
  "name",
  "homepage",
  "endpoint",
  "apiKey",
  "configFormat",
  "usageEnabled",
  "usageScript",
  "usageAutoInterval",
]);
const REQUIRED_QUERY_KEYS = [
  "resource",
  "app",
  "name",
  "homepage",
  "endpoint",
  "apiKey",
  "configFormat",
  "usageEnabled",
  "usageScript",
  "usageAutoInterval",
] as const;

// Exact template emitted by Sub2API v0.1.162.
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

export interface CcSwitchNormalizationOptions {
  serviceOrigin?: string;
  codexGatewayOrigin?: string;
}

function reject(message: string): never {
  throw new Error(message);
}

function requiredParameter(params: URLSearchParams, key: string): string {
  const value = params.get(key);
  if (value === null) reject("CC Switch 导入链接缺少必要字段");
  return value;
}

function normalizeHttpUrl(value: string, label: "homepage" | "endpoint"): URL {
  if (Buffer.byteLength(value, "utf8") > MAX_HTTP_URL_BYTES) {
    reject(`CC Switch ${label} 地址过长`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    reject(`CC Switch ${label} 地址无效`);
  }
  if (
    !["http:", "https:"].includes(parsed.protocol)
    || parsed.username
    || parsed.password
    || parsed.hash
  ) {
    reject(`CC Switch ${label} 地址不符合安全要求`);
  }
  if (parsed.hostname === "localhost") parsed.hostname = "127.0.0.1";
  return parsed;
}

function antigravityEndpoint(homepage: URL): string {
  const expected = new URL(homepage.toString());
  expected.pathname = `${expected.pathname.replace(/\/+$/u, "")}/antigravity`;
  return expected.toString();
}

function normalizeUsageScript(script: string): string {
  return script.replace(/(https?:\/\/)localhost(?=[:/])/gi, "$1127.0.0.1");
}

function decodeUsageScript(value: string): string {
  if (!value || value.length % 4 !== 0 || !CANONICAL_BASE64.test(value)) {
    reject("CC Switch 用量脚本不是规范的 base64");
  }
  const bytes = Buffer.from(value, "base64");
  if (
    bytes.byteLength === 0
    || bytes.byteLength > MAX_USAGE_SCRIPT_BYTES
    || bytes.toString("base64") !== value
  ) {
    reject("CC Switch 用量脚本编码无效或过长");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    reject("CC Switch 用量脚本不是有效的 UTF-8");
  }
}

function loopbackOrigin(value: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    reject(`CC Switch ${label} 地址无效`);
  }
  if (
    parsed.protocol !== "http:"
    || parsed.hostname !== "127.0.0.1"
    || !parsed.port
    || parsed.username
    || parsed.password
    || parsed.pathname !== "/"
    || parsed.search
    || parsed.hash
  ) {
    reject(`CC Switch ${label} 地址不符合本机安全要求`);
  }
  return parsed;
}

export function normalizeCcSwitchUrl(value: string, options: CcSwitchNormalizationOptions = {}): string {
  if (
    !value
    || Buffer.byteLength(value, "utf8") > MAX_DEEP_LINK_BYTES
    || CONTROL_CHARACTERS.test(value)
  ) {
    reject("CC Switch 导入链接为空、过长或包含控制字符");
  }

  let deepLink: URL;
  try {
    deepLink = new URL(value);
  } catch {
    reject("CC Switch 导入链接格式无效");
  }
  if (
    deepLink.protocol !== "ccswitch:"
    || deepLink.hostname !== "v1"
    || deepLink.port
    || deepLink.username
    || deepLink.password
    || deepLink.pathname !== "/import"
    || deepLink.hash
  ) {
    reject("CC Switch 导入链接不是受支持的 v1/import 契约");
  }

  const seen = new Set<string>();
  for (const [key, parameterValue] of deepLink.searchParams) {
    if (CONTROL_CHARACTERS.test(key) || CONTROL_CHARACTERS.test(parameterValue)) {
      reject("CC Switch 导入参数包含控制字符");
    }
    if (!ALLOWED_QUERY_KEYS.has(key)) reject("CC Switch 导入链接包含未知字段");
    if (seen.has(key)) reject("CC Switch 导入链接包含重复字段");
    seen.add(key);
  }
  for (const key of REQUIRED_QUERY_KEYS) requiredParameter(deepLink.searchParams, key);

  if (
    requiredParameter(deepLink.searchParams, "resource") !== "provider"
    || requiredParameter(deepLink.searchParams, "configFormat") !== "json"
    || requiredParameter(deepLink.searchParams, "usageEnabled") !== "true"
    || requiredParameter(deepLink.searchParams, "usageAutoInterval") !== "30"
  ) {
    reject("CC Switch 导入链接的固定参数不符合官方契约");
  }

  const app = requiredParameter(deepLink.searchParams, "app");
  if (!ALLOWED_APPS.has(app)) reject("CC Switch 导入应用不受支持");
  const model = deepLink.searchParams.get("model");
  if (app === "codex") {
    if (model === null || !SAFE_MODEL.test(model)) reject("CC Switch Codex 模型字段无效");
  } else if (model !== null) {
    reject("CC Switch 模型字段只允许用于 Codex");
  }

  const name = requiredParameter(deepLink.searchParams, "name");
  if (!name || name !== name.trim() || Array.from(name).length > MAX_NAME_CHARACTERS) {
    reject("CC Switch 提供方名称为空、过长或包含首尾空白");
  }
  const apiKey = requiredParameter(deepLink.searchParams, "apiKey");
  if (!apiKey || apiKey !== apiKey.trim() || Buffer.byteLength(apiKey, "utf8") > MAX_API_KEY_BYTES) {
    reject("CC Switch API key 为空、过长或包含首尾空白");
  }

  const homepage = normalizeHttpUrl(requiredParameter(deepLink.searchParams, "homepage"), "homepage");
  const endpoint = normalizeHttpUrl(requiredParameter(deepLink.searchParams, "endpoint"), "endpoint");
  if (homepage.origin !== endpoint.origin) reject("CC Switch endpoint 与 homepage 来源不一致");
  const sameEndpoint = endpoint.toString() === homepage.toString();
  const antigravity = endpoint.toString() === antigravityEndpoint(homepage);
  if (!sameEndpoint && !antigravity) reject("CC Switch endpoint 不是 homepage 或其 antigravity 端点");
  if (app === "codex" && !sameEndpoint) reject("CC Switch Codex endpoint 必须与 homepage 相同");

  const usageScript = normalizeUsageScript(
    decodeUsageScript(requiredParameter(deepLink.searchParams, "usageScript")),
  );
  if (usageScript !== normalizeUsageScript(OFFICIAL_USAGE_SCRIPT)) {
    reject("CC Switch 用量脚本与受支持的 Sub2API 模板不一致");
  }

  deepLink.searchParams.set("homepage", homepage.toString());
  deepLink.searchParams.set("endpoint", endpoint.toString());
  deepLink.searchParams.set("usageScript", Buffer.from(usageScript, "utf8").toString("base64"));
  if (app === "codex" && options.codexGatewayOrigin && options.serviceOrigin) {
    const service = loopbackOrigin(options.serviceOrigin, "服务来源");
    const gateway = loopbackOrigin(options.codexGatewayOrigin, "诊断入口");
    if (homepage.origin !== service.origin || endpoint.origin !== service.origin) {
      reject("CC Switch Codex 导入来源与当前 Sub2API 不一致");
    }
    const observedEndpoint = new URL(endpoint.toString());
    observedEndpoint.protocol = gateway.protocol;
    observedEndpoint.hostname = gateway.hostname;
    observedEndpoint.port = gateway.port;
    deepLink.searchParams.set("endpoint", observedEndpoint.toString());
  }
  return deepLink.toString();
}
