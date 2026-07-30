const ACTIVE_RESOURCE_TYPES = new Set(["subFrame", "script", "xhr", "ping", "webSocket"]);
const MAX_CSP_HEADER_BYTES = 32 * 1024;
const MAX_CSP_POLICIES = 8;

/**
 * This marker intentionally does not contain CSP source values. Chromium is
 * the CSP implementation and remains responsible for exact directive/source
 * matching and future CSP syntax. A parent document's CSP does not govern the
 * active resources loaded inside a cross-origin iframe: Chromium applies that
 * embedded document's own response CSP, origin isolation and Electron sandbox.
 * The desktop gate is only a coarse prerequisite before an active cross-origin
 * HTTPS request reaches Chromium; it is not a second CSP implementation.
 */
export interface ServiceDocumentPolicy {
  readonly source: "response";
  readonly documentOrigin: string;
  readonly enforcedPolicyCount: number;
  readonly restrictsScript: boolean;
  readonly restrictsConnect: boolean;
  readonly restrictsFrame: boolean;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function parseLocalServiceDocumentUrl(documentUrl: string): URL | null {
  try {
    const document = new URL(documentUrl);
    if (!isLoopbackHostname(document.hostname) || !["http:", "https:"].includes(document.protocol)) return null;
    return document;
  } catch {
    return null;
  }
}

export function isSameLocalServiceOrigin(serviceUrl: string, candidateUrl: string): boolean {
  try {
    return new URL(serviceUrl).origin === new URL(candidateUrl).origin;
  } catch {
    return false;
  }
}

export function readContentSecurityPolicyHeaders(
  responseHeaders: Record<string, string | string[] | undefined> | undefined,
): string[] {
  if (!responseHeaders) return [];
  const values: string[] = [];
  for (const [name, headerValue] of Object.entries(responseHeaders)) {
    if (name.toLowerCase() !== "content-security-policy") continue;
    for (const value of Array.isArray(headerValue) ? headerValue : [headerValue]) {
      if (typeof value === "string" && value.trim()) values.push(value.trim());
    }
  }
  return values;
}

function enforcedDirectiveNames(value: string): ReadonlySet<string> | null {
  if (!value || /[\u0000\r\n]/u.test(value)) return null;
  const names = value
    .split(";")
    .map((rawDirective) => /^([a-z][a-z0-9-]*)(?:\s|$)/iu.exec(rawDirective.trim())?.[1]?.toLowerCase())
    .filter((name): name is string => Boolean(name));
  return names.length > 0 ? new Set(names) : null;
}

export function createServiceDocumentPolicy(
  documentUrl: string,
  headerValues: readonly string[],
): ServiceDocumentPolicy | null {
  const document = parseLocalServiceDocumentUrl(documentUrl);
  if (!document) return null;
  if (headerValues.length === 0 || headerValues.length > MAX_CSP_POLICIES) return null;
  if (headerValues.reduce((total, value) => total + Buffer.byteLength(value, "utf8"), 0) > MAX_CSP_HEADER_BYTES) {
    return null;
  }
  const directiveSets = headerValues.map(enforcedDirectiveNames);
  if (directiveSets.some((directives) => !directives)) return null;
  const hasDirective = (...names: string[]) => directiveSets.some(
    (directives) => names.some((name) => directives?.has(name)),
  );
  return {
    source: "response",
    documentOrigin: document.origin,
    enforcedPolicyCount: headerValues.length,
    restrictsScript: hasDirective("default-src", "script-src", "script-src-elem"),
    restrictsConnect: hasDirective("default-src", "connect-src"),
    restrictsFrame: hasDirective("default-src", "frame-src", "child-src"),
  };
}

export function shouldAllowServiceResource(input: {
  serviceUrl: string;
  requestUrl: string;
  resourceType: string;
  documentPolicy: ServiceDocumentPolicy | null | undefined;
}): boolean {
  const { serviceUrl, requestUrl, resourceType, documentPolicy } = input;
  if (!ACTIVE_RESOURCE_TYPES.has(resourceType)) return true;
  if (isSameLocalServiceOrigin(serviceUrl, requestUrl)) return true;
  if (!documentPolicy || !isSameLocalServiceOrigin(serviceUrl, documentPolicy.documentOrigin)) return false;
  if (resourceType === "script" && !documentPolicy.restrictsScript) return false;
  if (resourceType === "subFrame" && !documentPolicy.restrictsFrame) return false;
  if (
    (resourceType === "xhr" || resourceType === "ping" || resourceType === "webSocket")
    && !documentPolicy.restrictsConnect
  ) return false;

  try {
    const candidate = new URL(requestUrl);
    if (candidate.username || candidate.password) return false;
    return candidate.protocol === "https:" || candidate.protocol === "wss:";
  } catch {
    return false;
  }
}
