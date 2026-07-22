import { createHash } from "node:crypto";

export type FetchImplementation = (
  input: URL | RequestInfo,
  init?: RequestInit,
) => Promise<Response>;

export interface ExpectedDockerRelease {
  version: string;
  commit: string;
}

export interface VerifiedDockerImage {
  dockerTag: string;
  dockerReference: string;
  indexDigest: string;
  platformDigest: string;
  configDigest: string;
  ociVersion: string;
  ociRevision: string;
  ociSource: string;
}

export interface DockerRegistryVerifierOptions {
  fetchImpl: FetchImplementation;
  timeoutMs?: number;
  maxTokenBytes?: number;
  maxIndexBytes?: number;
  maxManifestBytes?: number;
  maxConfigBytes?: number;
}

const REGISTRY_ORIGIN = "https://registry-1.docker.io";
const AUTH_ORIGIN = "https://auth.docker.io";
const REPOSITORY = "weishaw/sub2api";
const IMAGE_NAME = "weishaw/sub2api";
const OCI_SOURCE = "https://github.com/Wei-Shaw/sub2api";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_TOKEN_BYTES = 64 * 1024;
const DEFAULT_MAX_INDEX_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;

const INDEX_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
]);
const MANIFEST_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
]);
const CONFIG_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.config.v1+json",
  "application/vnd.docker.container.image.v1+json",
]);

interface Descriptor {
  mediaType: string;
  digest: string;
  size: number;
  platform?: {
    os: string;
    architecture: string;
    variant?: string;
  };
}

interface BodyResponse {
  response: Response;
  body: Buffer;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function parseJson(body: Buffer, label: string): Record<string, unknown> {
  try {
    return record(JSON.parse(body.toString("utf8")), label);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${label} is not valid JSON`);
    throw error;
  }
}

function normalizeContentType(value: string | null): string {
  return (value ?? "").split(";", 1)[0].trim().toLowerCase();
}

function sha256(body: Buffer): string {
  return `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

function validateDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function validateDescriptor(
  value: unknown,
  label: string,
  mediaTypes: ReadonlySet<string>,
  maxBytes: number,
): Descriptor {
  const source = record(value, label);
  const mediaType = String(source.mediaType ?? "").toLowerCase();
  if (!mediaTypes.has(mediaType)) throw new Error(`${label} media type is not supported`);
  const digest = validateDigest(source.digest, `${label} digest`);
  const size = source.size;
  if (!Number.isSafeInteger(size) || (size as number) <= 0 || (size as number) > maxBytes) {
    throw new Error(`${label} size is invalid`);
  }
  return { mediaType, digest, size: size as number };
}

function validateHttpsUrl(value: string, allowedHost: string, label: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:"
    || url.hostname !== allowedHost
    || url.port
    || url.username
    || url.password
    || url.hash
  ) {
    throw new Error(`${label} must use the expected HTTPS host`);
  }
  return url;
}

function isAllowedBlobHost(hostname: string): boolean {
  return hostname === "production.cloudflare.docker.com"
    || hostname === "production.cloudfront.docker.com"
    || /^docker-images-prod\.[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(hostname);
}

async function readBoundedBody(response: Response, limit: number, label: string): Promise<Buffer> {
  const rawLength = response.headers.get("content-length");
  if (rawLength !== null) {
    if (!/^\d+$/.test(rawLength.trim())) throw new Error(`${label} Content-Length is invalid`);
    const declared = Number(rawLength);
    if (!Number.isSafeInteger(declared) || declared > limit) throw new Error(`${label} response is too large`);
  }
  if (!response.body) throw new Error(`${label} response body is empty`);

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`${label} response is too large`);
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function bearerToken(value: Record<string, unknown>): string {
  const token = value.token ?? value.access_token;
  if (typeof token !== "string" || token.length < 16 || token.length > 16 * 1024 || /\s/.test(token)) {
    throw new Error("Docker authorization response did not contain a valid token");
  }
  return token;
}

export class DockerRegistryVerifier {
  private readonly fetchImpl: FetchImplementation;
  private readonly timeoutMs: number;
  private readonly maxTokenBytes: number;
  private readonly maxIndexBytes: number;
  private readonly maxManifestBytes: number;
  private readonly maxConfigBytes: number;

  constructor(options: DockerRegistryVerifierOptions) {
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxTokenBytes = options.maxTokenBytes ?? DEFAULT_MAX_TOKEN_BYTES;
    this.maxIndexBytes = options.maxIndexBytes ?? DEFAULT_MAX_INDEX_BYTES;
    this.maxManifestBytes = options.maxManifestBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
    this.maxConfigBytes = options.maxConfigBytes ?? DEFAULT_MAX_CONFIG_BYTES;
    for (const [name, value] of Object.entries({
      timeoutMs: this.timeoutMs,
      maxTokenBytes: this.maxTokenBytes,
      maxIndexBytes: this.maxIndexBytes,
      maxManifestBytes: this.maxManifestBytes,
      maxConfigBytes: this.maxConfigBytes,
    })) {
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    }
  }

  async verify(expected: ExpectedDockerRelease): Promise<VerifiedDockerImage> {
    if (!/^\d+\.\d+\.\d+$/.test(expected.version)) throw new Error("Expected release version is invalid");
    if (!COMMIT.test(expected.commit)) throw new Error("Expected release commit is invalid");

    const dockerTag = `${IMAGE_NAME}:${expected.version}`;
    const token = await this.fetchToken();
    const authorization = `Bearer ${token}`;
    const indexUrl = validateHttpsUrl(
      `${REGISTRY_ORIGIN}/v2/${REPOSITORY}/manifests/${encodeURIComponent(expected.version)}`,
      "registry-1.docker.io",
      "Docker index URL",
    );
    const indexResult = await this.fetchBody(indexUrl, {
      headers: {
        Accept: [...INDEX_MEDIA_TYPES, ...MANIFEST_MEDIA_TYPES].join(", "),
        Authorization: authorization,
      },
    }, this.maxIndexBytes, "Docker image index");
    this.assertNoRedirect(indexResult.response, "Docker image index");
    this.assertOk(indexResult.response, "Docker image index");

    const indexDigest = this.verifyRegistryDigest(indexResult, "Docker image index");
    const index = parseJson(indexResult.body, "Docker image index");
    if (index.schemaVersion !== 2) throw new Error("Docker image index schemaVersion is invalid");
    const indexMediaType = String(index.mediaType ?? "").toLowerCase();
    if (!INDEX_MEDIA_TYPES.has(indexMediaType)) throw new Error("Docker image response is not a multi-platform index");
    if (normalizeContentType(indexResult.response.headers.get("content-type")) !== indexMediaType) {
      throw new Error("Docker image index Content-Type does not match its media type");
    }
    if (!Array.isArray(index.manifests) || index.manifests.length === 0 || index.manifests.length > 1_000) {
      throw new Error("Docker image index does not contain a bounded manifest list");
    }

    const candidates = index.manifests.map((entry, position) => {
      const descriptor = validateDescriptor(
        entry,
        `Docker platform descriptor ${position}`,
        MANIFEST_MEDIA_TYPES,
        this.maxManifestBytes,
      );
      const platform = record((entry as Record<string, unknown>).platform, `Docker platform descriptor ${position} platform`);
      descriptor.platform = {
        os: String(platform.os ?? ""),
        architecture: String(platform.architecture ?? ""),
        ...(platform.variant === undefined ? {} : { variant: String(platform.variant) }),
      };
      return descriptor;
    }).filter((entry) => (
      entry.platform?.os === "linux"
      && entry.platform.architecture === "amd64"
      && !entry.platform.variant
    ));
    if (candidates.length !== 1) throw new Error("Docker image index must contain exactly one linux/amd64 manifest");
    const platform = candidates[0];

    const manifestUrl = validateHttpsUrl(
      `${REGISTRY_ORIGIN}/v2/${REPOSITORY}/manifests/${platform.digest}`,
      "registry-1.docker.io",
      "Docker platform manifest URL",
    );
    const manifestResult = await this.fetchBody(manifestUrl, {
      headers: {
        Accept: [...MANIFEST_MEDIA_TYPES].join(", "),
        Authorization: authorization,
      },
    }, this.maxManifestBytes, "Docker platform manifest");
    this.assertNoRedirect(manifestResult.response, "Docker platform manifest");
    this.assertOk(manifestResult.response, "Docker platform manifest");
    const platformDigest = this.verifyRegistryDigest(manifestResult, "Docker platform manifest", platform.digest);
    if (manifestResult.body.byteLength !== platform.size) throw new Error("Docker platform manifest size does not match the index");

    const manifest = parseJson(manifestResult.body, "Docker platform manifest");
    if (manifest.schemaVersion !== 2) throw new Error("Docker platform manifest schemaVersion is invalid");
    const manifestMediaType = String(manifest.mediaType ?? "").toLowerCase();
    if (!MANIFEST_MEDIA_TYPES.has(manifestMediaType) || manifestMediaType !== platform.mediaType) {
      throw new Error("Docker platform manifest media type does not match the index");
    }
    if (normalizeContentType(manifestResult.response.headers.get("content-type")) !== manifestMediaType) {
      throw new Error("Docker platform manifest Content-Type does not match its media type");
    }
    const config = validateDescriptor(
      manifest.config,
      "Docker image config descriptor",
      CONFIG_MEDIA_TYPES,
      this.maxConfigBytes,
    );
    if (!Array.isArray(manifest.layers) || manifest.layers.length === 0 || manifest.layers.length > 1_000) {
      throw new Error("Docker platform manifest layers are invalid");
    }
    for (const [position, layer] of manifest.layers.entries()) {
      const layerRecord = record(layer, `Docker layer descriptor ${position}`);
      validateDigest(layerRecord.digest, `Docker layer descriptor ${position} digest`);
      if (!Number.isSafeInteger(layerRecord.size) || (layerRecord.size as number) <= 0) {
        throw new Error(`Docker layer descriptor ${position} size is invalid`);
      }
    }

    const configUrl = validateHttpsUrl(
      `${REGISTRY_ORIGIN}/v2/${REPOSITORY}/blobs/${config.digest}`,
      "registry-1.docker.io",
      "Docker image config URL",
    );
    const configResult = await this.fetchBlob(configUrl, authorization, this.maxConfigBytes, "Docker image config");
    if (configResult.body.byteLength !== config.size) throw new Error("Docker image config size does not match its descriptor");
    if (sha256(configResult.body) !== config.digest) throw new Error("Docker image config digest does not match its descriptor");
    const imageConfig = parseJson(configResult.body, "Docker image config");
    if (imageConfig.os !== "linux" || imageConfig.architecture !== "amd64") {
      throw new Error("Docker image config platform is not linux/amd64");
    }
    const runtimeConfig = record(imageConfig.config, "Docker image runtime config");
    const labels = record(runtimeConfig.Labels, "Docker image OCI labels");
    const ociVersion = String(labels["org.opencontainers.image.version"] ?? "");
    const ociRevision = String(labels["org.opencontainers.image.revision"] ?? "").toLowerCase();
    const ociSource = String(labels["org.opencontainers.image.source"] ?? "");
    if (ociVersion !== expected.version) throw new Error("Docker OCI version does not match the GitHub release");
    if (ociRevision !== expected.commit) throw new Error("Docker OCI revision does not match the GitHub tag commit");
    if (ociSource !== OCI_SOURCE) throw new Error("Docker OCI source does not match the official repository");

    return {
      dockerTag,
      dockerReference: `${dockerTag}@${indexDigest}`,
      indexDigest,
      platformDigest,
      configDigest: config.digest,
      ociVersion,
      ociRevision,
      ociSource,
    };
  }

  private async fetchToken(): Promise<string> {
    const url = validateHttpsUrl(`${AUTH_ORIGIN}/token`, "auth.docker.io", "Docker authorization URL");
    url.searchParams.set("service", "registry.docker.io");
    url.searchParams.set("scope", `repository:${REPOSITORY}:pull`);
    const result = await this.fetchBody(url, {
      headers: { Accept: "application/json" },
    }, this.maxTokenBytes, "Docker authorization");
    this.assertNoRedirect(result.response, "Docker authorization");
    this.assertOk(result.response, "Docker authorization");
    if (normalizeContentType(result.response.headers.get("content-type")) !== "application/json") {
      throw new Error("Docker authorization response Content-Type is invalid");
    }
    return bearerToken(parseJson(result.body, "Docker authorization response"));
  }

  private async fetchBlob(
    start: URL,
    authorization: string,
    limit: number,
    label: string,
  ): Promise<BodyResponse> {
    let current = start;
    let headers: HeadersInit = { Authorization: authorization };
    for (let redirect = 0; redirect <= 1; redirect += 1) {
      const result = await this.fetchBody(current, { headers }, limit, label);
      if (!REDIRECT_STATUSES.has(result.response.status)) {
        this.assertOk(result.response, label);
        return result;
      }
      if (redirect === 1) throw new Error(`${label} redirect limit exceeded`);
      const location = result.response.headers.get("location");
      if (!location) throw new Error(`${label} redirect did not contain a Location header`);
      const next = new URL(location, current);
      if (
        next.protocol !== "https:"
        || next.port
        || next.username
        || next.password
        || next.hash
        || !isAllowedBlobHost(next.hostname)
      ) {
        throw new Error(`${label} redirected to an untrusted host`);
      }
      current = next;
      headers = {};
    }
    throw new Error(`${label} redirect limit exceeded`);
  }

  private async fetchBody(
    url: URL,
    init: RequestInit,
    limit: number,
    label: string,
  ): Promise<BodyResponse> {
    const response = await this.fetchImpl(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (response.redirected) throw new Error(`${label} was followed through an automatic redirect`);
    if (response.url && new URL(response.url).toString() !== url.toString()) {
      throw new Error(`${label} response URL does not match the request`);
    }
    if (REDIRECT_STATUSES.has(response.status)) return { response, body: Buffer.alloc(0) };
    return { response, body: await readBoundedBody(response, limit, label) };
  }

  private assertNoRedirect(response: Response, label: string): void {
    if (REDIRECT_STATUSES.has(response.status)) throw new Error(`${label} redirect is not allowed`);
  }

  private assertOk(response: Response, label: string): void {
    if (!response.ok) throw new Error(`${label} request failed: HTTP ${response.status}`);
  }

  private verifyRegistryDigest(result: BodyResponse, label: string, expected?: string): string {
    const header = validateDigest(result.response.headers.get("docker-content-digest"), `${label} response digest`);
    const actual = sha256(result.body);
    if (header !== actual) throw new Error(`${label} response digest does not match its bytes`);
    if (expected && header !== expected) throw new Error(`${label} digest does not match its descriptor`);
    return header;
  }
}
