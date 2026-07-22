const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;
const ABSOLUTE_MAX_RESPONSE_BYTES = 256 * 1024;
const INCIDENT_SAMPLE_MINIMUM = 10;

const EVIDENCE_ENDPOINTS = [
  {
    source: "overview",
    path: "/admin/ops/dashboard/overview?time_range=5m",
  },
  {
    source: "metric_thresholds",
    path: "/admin/ops/settings/metric-thresholds",
  },
  {
    source: "error_distribution",
    path: "/admin/ops/dashboard/error-distribution?time_range=5m",
  },
  {
    source: "latency_histogram",
    path: "/admin/ops/dashboard/latency-histogram?time_range=5m",
  },
] as const;

export type OpsEvidenceSource = (typeof EVIDENCE_ENDPOINTS)[number]["source"];

export type OpsEvidenceIssueKind =
  | "timeout"
  | "network_error"
  | "http_status"
  | "redirected"
  | "cross_origin"
  | "invalid_content_type"
  | "response_too_large"
  | "malformed_json"
  | "invalid_shape";

export interface OpsEvidenceIssue {
  source: OpsEvidenceSource;
  kind: OpsEvidenceIssueKind;
  httpStatus?: number;
}

export type IncidentBreach =
  | "health_score"
  | "sla"
  | "ttft_p99"
  | "request_error_rate"
  | "upstream_error_rate";

export type ErrorDistributionCategory = "upstream" | "client" | "system" | "other";

export interface IncidentSnapshotV2 {
  schemaVersion: 2;
  incidentKind: "upstream-request-quality";
  privacyLevel: "metadata-only";
  selfCheckId?: string;
  observedAt: string;
  window: "5m";
  sample: {
    requestCount: number;
    slaRequestCount: number;
    successCount: number;
  };
  quality: {
    healthScore: number | null;
    slaPercent: number | null;
    requestErrorRatePercent: number | null;
    upstreamErrorRatePercent: number | null;
    ttftP99Ms: number | null;
    durationP99Ms: number | null;
  };
  errorCounts: {
    requestErrors: number;
    businessLimited: number;
    upstreamExcluding429And529: number;
    upstream429: number;
    upstream529: number;
  };
  thresholds: {
    slaPercentMin: number | null;
    ttftP99MsMax: number | null;
    requestErrorRatePercentMax: number | null;
    upstreamErrorRatePercentMax: number | null;
  };
  histogram?: {
    totalRequests: number;
    bucketCounts: number[];
  };
  errorDistribution?: Array<{
    category: ErrorDistributionCategory;
    count: number;
  }>;
  statusCodeDistribution?: Array<{
    statusCode: number;
    count: number;
  }>;
  missingEvidence: OpsEvidenceSource[];
  collectionIssues: OpsEvidenceIssue[];
  breaches: IncidentBreach[];
  triggered: boolean;
}

export interface OpsMetricsServiceOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  now?: () => number;
}

interface ParsedOverview {
  requestCount: number;
  slaRequestCount: number;
  successCount: number;
  requestErrors: number;
  businessLimited: number;
  upstreamExcluding429And529: number;
  upstream429: number;
  upstream529: number;
  healthScore: number | null;
  slaPercent: number | null;
  requestErrorRatePercent: number | null;
  upstreamErrorRatePercent: number | null;
  ttftP99Ms: number | null;
  durationP99Ms: number | null;
}

interface ParsedThresholds {
  slaPercentMin: number | null;
  ttftP99MsMax: number | null;
  requestErrorRatePercentMax: number | null;
  upstreamErrorRatePercentMax: number | null;
}

interface ParsedHistogram {
  totalRequests: number;
  bucketCounts: number[];
}

interface ParsedErrorDistributionItem {
  category: ErrorDistributionCategory;
  count: number;
}

interface ParsedErrorDistribution {
  categories: ParsedErrorDistributionItem[];
  statusCodes: Array<{ statusCode: number; count: number }>;
}

interface EvidenceResult<T> {
  source: OpsEvidenceSource;
  value?: T;
  issue?: OpsEvidenceIssue;
}

class EvidenceError extends Error {
  constructor(
    readonly kind: OpsEvidenceIssueKind,
    readonly httpStatus?: number,
  ) {
    super(kind);
  }
}

class ShapeError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ShapeError();
  return value;
}

function finiteNumber(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new ShapeError();
  }
  return value;
}

function count(value: unknown): number {
  const parsed = finiteNumber(value, 0, Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(parsed)) throw new ShapeError();
  return parsed;
}

function nullableNumber(
  value: unknown,
  minimum: number,
  maximum: number,
): number | null {
  if (value === undefined || value === null) return null;
  return finiteNumber(value, minimum, maximum);
}

function p99(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  return nullableNumber(record(value).p99_ms, 0, Number.MAX_SAFE_INTEGER);
}

function parseOverview(value: unknown): ParsedOverview {
  const input = record(value);
  const ratio = (field: string): number | null => {
    const parsed = nullableNumber(input[field], 0, 1);
    return parsed === null ? null : parsed * 100;
  };

  return {
    requestCount: count(input.request_count_total),
    slaRequestCount: count(input.request_count_sla),
    successCount: count(input.success_count),
    requestErrors: count(input.error_count_sla),
    businessLimited: count(input.business_limited_count),
    upstreamExcluding429And529: count(input.upstream_error_count_excl_429_529),
    upstream429: count(input.upstream_429_count),
    upstream529: count(input.upstream_529_count),
    healthScore: nullableNumber(input.health_score, 0, 100),
    slaPercent: ratio("sla"),
    requestErrorRatePercent: ratio("error_rate"),
    upstreamErrorRatePercent: ratio("upstream_error_rate"),
    ttftP99Ms: p99(input.ttft),
    durationP99Ms: p99(input.duration),
  };
}

function parseThresholds(value: unknown): ParsedThresholds {
  const input = record(value);
  return {
    slaPercentMin: nullableNumber(input.sla_percent_min, 0, 100),
    ttftP99MsMax: nullableNumber(input.ttft_p99_ms_max, 0, Number.MAX_SAFE_INTEGER),
    requestErrorRatePercentMax: nullableNumber(input.request_error_rate_percent_max, 0, 100),
    upstreamErrorRatePercentMax: nullableNumber(input.upstream_error_rate_percent_max, 0, 100),
  };
}

function unwrapSuccessEnvelope(value: unknown): unknown {
  const envelope = record(value);
  if (envelope.code !== 0 || !("data" in envelope)) throw new ShapeError();
  return envelope.data;
}

function parseHistogram(value: unknown): ParsedHistogram {
  const input = record(value);
  if (!Array.isArray(input.buckets) || input.buckets.length > 128) throw new ShapeError();
  const bucketCounts = input.buckets.map((item) => {
    const bucket = record(item);
    if (
      typeof bucket.range !== "string" ||
      bucket.range.length === 0 ||
      bucket.range.length > 64 ||
      /[\u0000-\u001f\u007f]/.test(bucket.range)
    ) {
      throw new ShapeError();
    }
    return count(bucket.count);
  });
  return {
    totalRequests: count(input.total_requests),
    bucketCounts,
  };
}

function parseErrorDistribution(value: unknown): ParsedErrorDistribution {
  const input = record(value);
  if (!Array.isArray(input.items) || input.items.length > 128) throw new ShapeError();
  const totals: Record<ErrorDistributionCategory, number> = {
    upstream: 0,
    client: 0,
    system: 0,
    other: 0,
  };
  const statuses = new Map<number, number>();

  for (const item of input.items) {
    const entry = record(item);
    const statusCode = count(entry.status_code);
    if (statusCode < 100 || statusCode > 599) throw new ShapeError();
    const slaCount = count(entry.sla);
    const category: ErrorDistributionCategory = [502, 503, 504].includes(statusCode)
      ? "upstream"
      : statusCode >= 400 && statusCode < 500
        ? "client"
        : statusCode === 500
          ? "system"
          : "other";
    totals[category] += slaCount;
    if (!Number.isSafeInteger(totals[category])) throw new ShapeError();
    const statusTotal = (statuses.get(statusCode) ?? 0) + slaCount;
    if (!Number.isSafeInteger(statusTotal)) throw new ShapeError();
    statuses.set(statusCode, statusTotal);
  }

  return {
    categories: (Object.entries(totals) as Array<[ErrorDistributionCategory, number]>)
      .filter(([, categoryCount]) => categoryCount > 0)
      .map(([category, categoryCount]) => ({ category, count: categoryCount })),
    statusCodes: [...statuses.entries()]
      .sort(([left], [right]) => left - right)
      .map(([statusCode, statusCount]) => ({ statusCode, count: statusCount })),
  };
}

function serviceOrigin(serviceUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(serviceUrl);
  } catch {
    throw new TypeError("Invalid Sub2API service URL");
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new TypeError("Sub2API service URL must be an HTTP(S) origin without credentials");
  }
  return parsed.origin;
}

function endpointUrl(origin: string, path: string): URL {
  const endpoint = new URL(path, `${origin}/`);
  if (endpoint.origin !== origin) throw new TypeError("Ops endpoint must use the Sub2API service origin");
  return endpoint;
}

function optionalSelfCheckId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new TypeError("Invalid SelfCheck identifier");
  }
  return value;
}

async function readLimitedBody(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) throw new EvidenceError("invalid_shape");
    if (Number(declaredLength) > maximumBytes) throw new EvidenceError("response_too_large");
  }

  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel().catch(() => undefined);
      throw new EvidenceError("response_too_large");
    }
    chunks.push(next.value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function issueFromError(source: OpsEvidenceSource, error: unknown): OpsEvidenceIssue {
  if (error instanceof EvidenceError) {
    return {
      source,
      kind: error.kind,
      ...(error.httpStatus === undefined ? {} : { httpStatus: error.httpStatus }),
    };
  }
  if (error instanceof ShapeError) return { source, kind: "invalid_shape" };
  if (error instanceof Error && error.name === "AbortError") return { source, kind: "timeout" };
  return { source, kind: "network_error" };
}

export class OpsMetricsService {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly now: () => number;

  constructor(options: OpsMetricsServiceOptions = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
      throw new RangeError("Ops metrics timeout must be between 1 and 60000 milliseconds");
    }
    if (
      !Number.isSafeInteger(maxResponseBytes) ||
      maxResponseBytes <= 0 ||
      maxResponseBytes > ABSOLUTE_MAX_RESPONSE_BYTES
    ) {
      throw new RangeError(`Ops metrics responses must be limited to ${ABSOLUTE_MAX_RESPONSE_BYTES} bytes`);
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = timeoutMs;
    this.maxResponseBytes = maxResponseBytes;
    this.now = options.now ?? Date.now;
  }

  async collect(serviceUrl: string, selfCheckId?: string): Promise<IncidentSnapshotV2> {
    const origin = serviceOrigin(serviceUrl);
    const checkedSelfCheckId = optionalSelfCheckId(selfCheckId);
    const [overviewResult, thresholdsResult, distributionResult, histogramResult] = await Promise.all([
      this.collectEvidence(origin, EVIDENCE_ENDPOINTS[0], parseOverview),
      this.collectEvidence(origin, EVIDENCE_ENDPOINTS[1], parseThresholds),
      this.collectEvidence(origin, EVIDENCE_ENDPOINTS[2], parseErrorDistribution),
      this.collectEvidence(origin, EVIDENCE_ENDPOINTS[3], parseHistogram),
    ]);
    const results = [overviewResult, thresholdsResult, distributionResult, histogramResult];
    const missingEvidence = results
      .filter((result) => result.value === undefined)
      .map((result) => result.source);
    const collectionIssues = results.flatMap((result) => result.issue ? [result.issue] : []);
    const overview = overviewResult.value;
    const thresholds = thresholdsResult.value;
    const breaches: IncidentBreach[] = [];

    if (overview?.healthScore !== null && overview?.healthScore !== undefined && overview.healthScore < 70) {
      breaches.push("health_score");
    }
    if (overview && thresholds) {
      if (
        overview.slaPercent !== null
        && thresholds.slaPercentMin !== null
        && overview.slaPercent < thresholds.slaPercentMin
      ) {
        breaches.push("sla");
      }
      if (
        overview.ttftP99Ms !== null
        && thresholds.ttftP99MsMax !== null
        && overview.ttftP99Ms >= thresholds.ttftP99MsMax
      ) {
        breaches.push("ttft_p99");
      }
      if (
        overview.requestErrorRatePercent !== null &&
        thresholds.requestErrorRatePercentMax !== null &&
        overview.requestErrorRatePercent >= thresholds.requestErrorRatePercentMax
      ) {
        breaches.push("request_error_rate");
      }
      if (
        overview.upstreamErrorRatePercent !== null &&
        thresholds.upstreamErrorRatePercentMax !== null &&
        overview.upstreamErrorRatePercent >= thresholds.upstreamErrorRatePercentMax
      ) {
        breaches.push("upstream_error_rate");
      }
    }

    const eligible = Boolean(
      overview
      && overview.requestCount >= INCIDENT_SAMPLE_MINIMUM
      && (thresholds || breaches.includes("health_score")),
    );

    return {
      schemaVersion: 2,
      incidentKind: "upstream-request-quality",
      privacyLevel: "metadata-only",
      ...(checkedSelfCheckId ? { selfCheckId: checkedSelfCheckId } : {}),
      observedAt: new Date(this.now()).toISOString(),
      window: "5m",
      sample: {
        requestCount: overview?.requestCount ?? 0,
        slaRequestCount: overview?.slaRequestCount ?? 0,
        successCount: overview?.successCount ?? 0,
      },
      quality: {
        healthScore: overview?.healthScore ?? null,
        slaPercent: overview?.slaPercent ?? null,
        requestErrorRatePercent: overview?.requestErrorRatePercent ?? null,
        upstreamErrorRatePercent: overview?.upstreamErrorRatePercent ?? null,
        ttftP99Ms: overview?.ttftP99Ms ?? null,
        durationP99Ms: overview?.durationP99Ms ?? null,
      },
      errorCounts: {
        requestErrors: overview?.requestErrors ?? 0,
        businessLimited: overview?.businessLimited ?? 0,
        upstreamExcluding429And529: overview?.upstreamExcluding429And529 ?? 0,
        upstream429: overview?.upstream429 ?? 0,
        upstream529: overview?.upstream529 ?? 0,
      },
      thresholds: {
        slaPercentMin: thresholds?.slaPercentMin ?? null,
        ttftP99MsMax: thresholds?.ttftP99MsMax ?? null,
        requestErrorRatePercentMax: thresholds?.requestErrorRatePercentMax ?? null,
        upstreamErrorRatePercentMax: thresholds?.upstreamErrorRatePercentMax ?? null,
      },
      ...(histogramResult.value ? { histogram: histogramResult.value } : {}),
      ...(distributionResult.value ? {
        errorDistribution: distributionResult.value.categories,
        statusCodeDistribution: distributionResult.value.statusCodes,
      } : {}),
      missingEvidence,
      collectionIssues,
      breaches,
      triggered: eligible && breaches.length > 0,
    };
  }

  private async collectEvidence<T>(
    origin: string,
    endpoint: (typeof EVIDENCE_ENDPOINTS)[number],
    parser: (value: unknown) => T,
  ): Promise<EvidenceResult<T>> {
    try {
      const value = parser(await this.fetchJson(endpointUrl(origin, endpoint.path), origin));
      return { source: endpoint.source, value };
    } catch (error) {
      return { source: endpoint.source, issue: issueFromError(endpoint.source, error) };
    }
  }

  private async fetchJson(url: URL, expectedOrigin: string): Promise<unknown> {
    const controller = new AbortController();
    let timeout: NodeJS.Timeout | undefined;
    const timeoutFailure = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new EvidenceError("timeout"));
      }, this.timeoutMs);
    });

    try {
      return await Promise.race([
        this.fetchJsonBeforeTimeout(url, expectedOrigin, controller.signal),
        timeoutFailure,
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async fetchJsonBeforeTimeout(
    url: URL,
    expectedOrigin: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "include",
      redirect: "error",
      signal,
    });
    if (response.redirected) throw new EvidenceError("redirected");
    if (response.url) {
      let responseOrigin: string;
      try {
        responseOrigin = new URL(response.url).origin;
      } catch {
        throw new EvidenceError("cross_origin");
      }
      if (responseOrigin !== expectedOrigin) throw new EvidenceError("cross_origin");
    }
    if (!response.ok) throw new EvidenceError("http_status", response.status);

    const contentType = (response.headers.get("content-type") ?? "")
      .split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (contentType !== "application/json" && !contentType.endsWith("+json")) {
      throw new EvidenceError("invalid_content_type");
    }

    const body = await readLimitedBody(response, this.maxResponseBytes);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    } catch {
      throw new EvidenceError("malformed_json");
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(text) as unknown;
    } catch {
      throw new EvidenceError("malformed_json");
    }
    return unwrapSuccessEnvelope(decoded);
  }
}

export class IncidentGate {
  private readonly emittedAt = new Map<string, number>();

  constructor(
    private readonly cooldownMs = 30 * 60_000,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isFinite(cooldownMs) || cooldownMs <= 0) {
      throw new RangeError("Incident cooldown must be greater than zero");
    }
  }

  shouldEmit(snapshot: IncidentSnapshotV2): boolean {
    if (!snapshot.triggered) return false;
    const currentTime = this.now();
    const key = JSON.stringify([snapshot.window, [...snapshot.breaches].sort()]);
    for (const [storedKey, timestamp] of this.emittedAt) {
      if (currentTime < timestamp || currentTime - timestamp >= this.cooldownMs) {
        this.emittedAt.delete(storedKey);
      }
    }
    const previous = this.emittedAt.get(key);
    if (previous !== undefined && currentTime - previous < this.cooldownMs) return false;
    this.emittedAt.set(key, currentTime);
    return true;
  }

  reset(): void {
    this.emittedAt.clear();
  }
}
