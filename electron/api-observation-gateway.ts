import { createHmac, randomBytes } from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo } from "node:net";

export const API_OBSERVATION_CODES = [
  "http.400",
  "http.401",
  "http.403",
  "http.404",
  "http.405",
  "http.413",
  "http.422",
  "http.429",
  "http.500",
  "http.503",
  "http.other-4xx",
  "http.other-5xx",
  "transport.timeout",
  "transport.connection-refused",
  "transport.connection-reset",
  "transport.network-unreachable",
  "transport.aborted",
  "transport.failure",
] as const;

export type ApiObservationCode = (typeof API_OBSERVATION_CODES)[number];
export type ApiFailureType = "http-response" | "timeout" | "connection" | "aborted";
export type LatencyBucket = "lt-250ms" | "250ms-1s" | "1s-5s" | "5s-15s" | "15s-60s" | "gte-60s";
export type ByteBucket = "0" | "1b-1kib" | "1kib-16kib" | "16kib-256kib" | "256kib-1mib" | "gt-1mib";

/**
 * This is the complete observation schema.  It intentionally contains no
 * path, query, method, header, body, model, account, response text, or raw ID.
 */
export interface ApiFailureObservation {
  schemaVersion: 1;
  privacyLevel: "metadata-only";
  type: ApiFailureType;
  code: ApiObservationCode;
  latencyBucket: LatencyBucket;
  requestBytesBucket: ByteBucket;
  responseBytesBucket: ByteBucket;
  requestIdHmac: string;
}

export interface GatewayAddress {
  host: "127.0.0.1";
  port: number;
  origin: string;
}

export type ApiFailureObserver = (observation: Readonly<ApiFailureObservation>) => void | Promise<void>;
export type ApiSuccessObserver = () => void | Promise<void>;

export type UpstreamRequestFactory = (
  target: URL,
  options: http.RequestOptions,
  onResponse: (response: http.IncomingMessage) => void,
) => http.ClientRequest;

export interface ApiObservationGatewayOptions {
  targetOrigin: string;
  hmacKey: string | Uint8Array;
  onFailure: ApiFailureObserver;
  onSuccess?: ApiSuccessObserver;
  listenPort?: number;
  timeoutMs?: number;
  observedPaths?: readonly string[];
  now?: () => number;
  nonce?: () => Uint8Array;
  createServer?: (handler: http.RequestListener) => http.Server;
  requestUpstream?: UpstreamRequestFactory;
}

const EXACT_HTTP_CODES = new Set([400, 401, 403, 404, 405, 413, 422, 429, 500, 503]);
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const DEFAULT_OBSERVED_PATHS = Object.freeze(["/responses", "/v1/responses"]);
const MAX_COUNTER = Number.MAX_SAFE_INTEGER;

function latencyBucket(milliseconds: number): LatencyBucket {
  if (milliseconds < 250) return "lt-250ms";
  if (milliseconds < 1_000) return "250ms-1s";
  if (milliseconds < 5_000) return "1s-5s";
  if (milliseconds < 15_000) return "5s-15s";
  if (milliseconds < 60_000) return "15s-60s";
  return "gte-60s";
}

function byteBucket(bytes: number): ByteBucket {
  if (bytes <= 0) return "0";
  if (bytes <= 1_024) return "1b-1kib";
  if (bytes <= 16 * 1_024) return "1kib-16kib";
  if (bytes <= 256 * 1_024) return "16kib-256kib";
  if (bytes <= 1_024 * 1_024) return "256kib-1mib";
  return "gt-1mib";
}

function addBytes(current: number, chunk: unknown): number {
  const length = Buffer.isBuffer(chunk)
    ? chunk.byteLength
    : typeof chunk === "string"
      ? Buffer.byteLength(chunk)
      : chunk instanceof Uint8Array
        ? chunk.byteLength
        : 0;
  return Math.min(MAX_COUNTER, current + length);
}

function httpObservationCode(statusCode: number): ApiObservationCode | null {
  if (statusCode < 400 || statusCode > 599) return null;
  if (EXACT_HTTP_CODES.has(statusCode)) return `http.${statusCode}` as ApiObservationCode;
  return statusCode < 500 ? "http.other-4xx" : "http.other-5xx";
}

function transportObservation(error: unknown, timedOut: boolean): { type: ApiFailureType; code: ApiObservationCode } {
  if (timedOut) return { type: "timeout", code: "transport.timeout" };
  const errorCode = error && typeof error === "object" && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;
  if (errorCode === "ECONNREFUSED") return { type: "connection", code: "transport.connection-refused" };
  if (errorCode === "ECONNRESET" || errorCode === "EPIPE") {
    return { type: "connection", code: "transport.connection-reset" };
  }
  if (errorCode === "ENETUNREACH" || errorCode === "EHOSTUNREACH" || errorCode === "ENOTFOUND") {
    return { type: "connection", code: "transport.network-unreachable" };
  }
  return { type: "connection", code: "transport.failure" };
}

function validatedTargetOrigin(value: string): URL {
  let target: URL;
  try {
    target = new URL(value);
  } catch {
    throw new TypeError("Sub2API target origin is invalid");
  }
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) {
    throw new TypeError("Sub2API target must be an HTTP(S) origin without credentials");
  }
  if (target.search || target.hash) throw new TypeError("Sub2API target must not contain a query or fragment");
  return new URL(target.origin);
}

function validatedHmacKey(value: string | Uint8Array): Buffer {
  const key = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
  if (key.byteLength < 32) throw new RangeError("Observation HMAC key must contain at least 32 bytes");
  return key;
}

function validatedObservedPaths(paths: readonly string[] | undefined): ReadonlySet<string> {
  const values = paths ?? DEFAULT_OBSERVED_PATHS;
  if (values.length === 0 || values.length > 16) throw new RangeError("At least one observed API path is required");
  const result = new Set<string>();
  for (const path of values) {
    if (typeof path !== "string" || !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,255}$/.test(path)) {
      throw new TypeError("Observed API paths must be absolute paths without query strings");
    }
    result.add(path);
  }
  return result;
}

function filteredRequestHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && name !== "host" && !HOP_BY_HOP_HEADERS.has(name.toLowerCase())) result[name] = value;
  }
  return result;
}

function filteredResponseHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !HOP_BY_HOP_HEADERS.has(name.toLowerCase())) result[name] = value;
  }
  return result;
}

function rawRequestId(
  responseHeaders: http.IncomingHttpHeaders | undefined,
  requestHeaders: http.IncomingHttpHeaders,
  nonce: () => Uint8Array,
): string | Uint8Array {
  const candidates = [
    responseHeaders?.["x-request-id"],
    responseHeaders?.["request-id"],
    responseHeaders?.["x-correlation-id"],
    requestHeaders["x-request-id"],
    requestHeaders["request-id"],
    requestHeaders["x-correlation-id"],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
    if (Array.isArray(candidate) && typeof candidate[0] === "string" && candidate[0].length > 0) return candidate[0];
  }
  return nonce();
}

function hmacRequestId(key: Buffer, value: string | Uint8Array): string {
  return `hmac-sha256:${createHmac("sha256", key).update(value).digest("hex")}`;
}

function makeObservation(
  key: Buffer,
  type: ApiFailureType,
  code: ApiObservationCode,
  elapsedMs: number,
  requestBytes: number,
  responseBytes: number,
  rawId: string | Uint8Array,
): ApiFailureObservation {
  return Object.freeze({
    schemaVersion: 1,
    privacyLevel: "metadata-only",
    type,
    code,
    latencyBucket: latencyBucket(Math.max(0, elapsedMs)),
    requestBytesBucket: byteBucket(requestBytes),
    responseBytesBucket: byteBucket(responseBytes),
    requestIdHmac: hmacRequestId(key, rawId),
  });
}

function fixedGatewayError(response: http.ServerResponse, statusCode: 502 | 504): void {
  if (response.headersSent || response.destroyed) {
    response.destroy();
    return;
  }
  const body = statusCode === 504
    ? '{"error":{"type":"gateway_timeout","code":"upstream_timeout"}}'
    : '{"error":{"type":"gateway_connection","code":"upstream_unreachable"}}';
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  response.end(body);
}

/**
 * Loopback-only streaming proxy used to observe `/responses` failures.  Body
 * chunks are piped directly to their destination and are never retained.
 */
export class ApiObservationGateway {
  private readonly targetOrigin: URL;
  private readonly hmacKey: Buffer;
  private readonly onFailure: ApiFailureObserver;
  private readonly onSuccess: ApiSuccessObserver | null;
  private readonly listenPort: number;
  private readonly timeoutMs: number;
  private readonly observedPaths: ReadonlySet<string>;
  private readonly now: () => number;
  private readonly nonce: () => Uint8Array;
  private readonly server: http.Server;
  private readonly requestUpstream: UpstreamRequestFactory;
  private startedAddress: GatewayAddress | null = null;

  constructor(options: ApiObservationGatewayOptions) {
    if (!options || typeof options.onFailure !== "function") throw new TypeError("Failure observer is required");
    this.targetOrigin = validatedTargetOrigin(options.targetOrigin);
    this.hmacKey = validatedHmacKey(options.hmacKey);
    this.onFailure = options.onFailure;
    this.onSuccess = typeof options.onSuccess === "function" ? options.onSuccess : null;
    this.listenPort = options.listenPort ?? 0;
    if (!Number.isSafeInteger(this.listenPort) || this.listenPort < 0 || this.listenPort > 65_535) {
      throw new RangeError("Gateway listen port is invalid");
    }
    this.timeoutMs = options.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 10 * 60_000) {
      throw new RangeError("Gateway timeout must be between 100ms and 10 minutes");
    }
    this.observedPaths = validatedObservedPaths(options.observedPaths);
    this.now = options.now ?? Date.now;
    this.nonce = options.nonce ?? (() => randomBytes(32));
    this.requestUpstream = options.requestUpstream ?? ((target, requestOptions, onResponse) => {
      const request = target.protocol === "https:" ? https.request : http.request;
      return request(target, requestOptions, onResponse);
    });
    const createServer = options.createServer ?? http.createServer;
    this.server = createServer((request, response) => this.handle(request, response));
  }

  async start(): Promise<GatewayAddress> {
    if (this.startedAddress) return this.startedAddress;
    if (this.server.listening) throw new Error("Gateway server is already listening outside its lifecycle");
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      // The host is intentionally not configurable by the renderer or caller.
      this.server.listen(this.listenPort, "127.0.0.1");
    });
    const address = this.server.address();
    if (!address || typeof address === "string" || (address as AddressInfo).address !== "127.0.0.1") {
      await this.stop();
      throw new Error("Gateway failed to bind exclusively to IPv4 loopback");
    }
    const port = (address as AddressInfo).port;
    this.startedAddress = Object.freeze({ host: "127.0.0.1", port, origin: `http://127.0.0.1:${port}` });
    return this.startedAddress;
  }

  address(): GatewayAddress | null {
    return this.startedAddress;
  }

  async stop(): Promise<void> {
    this.startedAddress = null;
    if (!this.server.listening) return;
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => error ? reject(error) : resolve());
      this.server.closeIdleConnections?.();
    });
  }

  private emit(observation: ApiFailureObservation): void {
    try {
      void Promise.resolve(this.onFailure(observation)).catch(() => undefined);
    } catch {
      // Diagnostics must never break the API request path.
    }
  }

  private emitSuccess(): void {
    if (!this.onSuccess) return;
    try {
      void Promise.resolve(this.onSuccess()).catch(() => undefined);
    } catch {
      // Diagnostics must never break the API request path.
    }
  }

  private handle(request: http.IncomingMessage, response: http.ServerResponse): void {
    const startedAt = this.now();
    let requestBytes = 0;
    let responseBytes = 0;
    let completed = false;
    let timedOut = false;
    let target: URL;
    try {
      const requestTarget = request.url || "/";
      if (!requestTarget.startsWith("/") || requestTarget.startsWith("//")) throw new TypeError("Invalid request target");
      target = new URL(requestTarget, this.targetOrigin);
      if (target.origin !== this.targetOrigin.origin) throw new TypeError("Cross-origin request target");
    } catch {
      response.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      response.end('{"error":{"type":"invalid_request","code":"invalid_target"}}');
      return;
    }

    const observed = this.observedPaths.has(target.pathname);
    request.on("data", (chunk) => { requestBytes = addBytes(requestBytes, chunk); });

    let upstream: http.ClientRequest;
    try {
      upstream = this.requestUpstream(target, {
        method: request.method,
        headers: filteredRequestHeaders(request.headers),
        signal: undefined,
      }, (upstreamResponse) => {
        const statusCode = upstreamResponse.statusCode ?? 502;
        response.writeHead(statusCode, filteredResponseHeaders(upstreamResponse.headers));
        upstreamResponse.on("data", (chunk) => { responseBytes = addBytes(responseBytes, chunk); });
        const finishHttp = () => {
          if (completed) return;
          completed = true;
          const code = httpObservationCode(statusCode);
          if (!observed) return;
          if (!code) {
            if (statusCode >= 200 && statusCode < 300) this.emitSuccess();
            return;
          }
          this.emit(makeObservation(
            this.hmacKey,
            "http-response",
            code,
            this.now() - startedAt,
            requestBytes,
            responseBytes,
            rawRequestId(upstreamResponse.headers, request.headers, this.nonce),
          ));
        };
        const finishInterrupted = (error: unknown, aborted: boolean) => {
          if (completed) return;
          completed = true;
          if (!observed) return;
          const httpCode = httpObservationCode(statusCode);
          if (httpCode) {
            this.emit(makeObservation(
              this.hmacKey,
              "http-response",
              httpCode,
              this.now() - startedAt,
              requestBytes,
              responseBytes,
              rawRequestId(upstreamResponse.headers, request.headers, this.nonce),
            ));
            return;
          }
          const failure = aborted
            ? { type: "connection" as const, code: "transport.connection-reset" as const }
            : transportObservation(error, false);
          this.emit(makeObservation(
            this.hmacKey,
            failure.type,
            failure.code,
            this.now() - startedAt,
            requestBytes,
            responseBytes,
            rawRequestId(upstreamResponse.headers, request.headers, this.nonce),
          ));
        };
        upstreamResponse.once("end", finishHttp);
        upstreamResponse.once("aborted", () => finishInterrupted(undefined, true));
        upstreamResponse.once("error", (error) => finishInterrupted(error, false));
        upstreamResponse.pipe(response);
      });
    } catch (error) {
      fixedGatewayError(response, 502);
      if (observed) {
        const failure = transportObservation(error, false);
        this.emit(makeObservation(
          this.hmacKey,
          failure.type,
          failure.code,
          this.now() - startedAt,
          requestBytes,
          responseBytes,
          rawRequestId(undefined, request.headers, this.nonce),
        ));
      }
      return;
    }

    upstream.setTimeout(this.timeoutMs, () => {
      timedOut = true;
      upstream.destroy(new Error("upstream timeout"));
    });
    upstream.once("error", (error) => {
      if (completed) return;
      completed = true;
      fixedGatewayError(response, timedOut ? 504 : 502);
      if (!observed) return;
      const failure = transportObservation(error, timedOut);
      this.emit(makeObservation(
        this.hmacKey,
        failure.type,
        failure.code,
        this.now() - startedAt,
        requestBytes,
        responseBytes,
        rawRequestId(undefined, request.headers, this.nonce),
      ));
    });
    request.once("aborted", () => {
      if (completed) return;
      completed = true;
      upstream.destroy();
      if (!observed) return;
      this.emit(makeObservation(
        this.hmacKey,
        "aborted",
        "transport.aborted",
        this.now() - startedAt,
        requestBytes,
        responseBytes,
        rawRequestId(undefined, request.headers, this.nonce),
      ));
    });
    request.pipe(upstream);
  }
}

/** Short integration-friendly name used by the main-process wiring. */
export const ObservationGateway = ApiObservationGateway;

export function createApiObservationGateway(options: ApiObservationGatewayOptions): ApiObservationGateway {
  return new ApiObservationGateway(options);
}

export function isApiFailureObservation(value: unknown): value is ApiFailureObservation {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expected = [
    "schemaVersion",
    "privacyLevel",
    "type",
    "code",
    "latencyBucket",
    "requestBytesBucket",
    "responseBytesBucket",
    "requestIdHmac",
  ].sort();
  const types: readonly ApiFailureType[] = ["http-response", "timeout", "connection", "aborted"];
  const latencyBuckets: readonly LatencyBucket[] = ["lt-250ms", "250ms-1s", "1s-5s", "5s-15s", "15s-60s", "gte-60s"];
  const byteBuckets: readonly ByteBucket[] = ["0", "1b-1kib", "1kib-16kib", "16kib-256kib", "256kib-1mib", "gt-1mib"];
  return keys.length === expected.length
    && keys.every((key, index) => key === expected[index])
    && record.schemaVersion === 1
    && record.privacyLevel === "metadata-only"
    && typeof record.type === "string"
    && types.includes(record.type as ApiFailureType)
    && typeof record.code === "string"
    && (API_OBSERVATION_CODES as readonly string[]).includes(record.code)
    && typeof record.latencyBucket === "string"
    && latencyBuckets.includes(record.latencyBucket as LatencyBucket)
    && typeof record.requestBytesBucket === "string"
    && byteBuckets.includes(record.requestBytesBucket as ByteBucket)
    && typeof record.responseBytesBucket === "string"
    && byteBuckets.includes(record.responseBytesBucket as ByteBucket)
    && typeof record.requestIdHmac === "string"
    && /^hmac-sha256:[a-f0-9]{64}$/.test(record.requestIdHmac);
}
