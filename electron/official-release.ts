import {
  DockerRegistryVerifier,
  type DockerRegistryVerifierOptions,
  type FetchImplementation,
} from "./docker-registry.js";
import type { OfficialReleaseInfo, VerifiedUpstreamRelease } from "./types.js";

const REPOSITORY = "Wei-Shaw/sub2api" as const;
const RELEASE_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const API_ORIGIN = "https://api.github.com";
const DOCKER_IMAGE = "weishaw/sub2api";
const MAX_TAG_DEPTH = 4;
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const CACHE_MS = 30 * 60_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const GIT_SHA = /^[a-f0-9]{40}$/;

interface GitObject {
  type: "commit" | "tag";
  sha: string;
}

export interface OfficialReleaseServiceOptions {
  fetchImpl?: FetchImplementation;
  now?: () => number;
  timeoutMs?: number;
  maxResponseBytes?: number;
  docker?: Omit<Partial<DockerRegistryVerifierOptions>, "fetchImpl">;
}

function validatePositiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${label} must be a positive integer`);
  return value;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function validateTag(value: unknown): string {
  if (typeof value !== "string" || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) {
    throw new Error("Sub2API official release tag is not a stable version");
  }
  return value;
}

function validateGitSha(value: unknown, label: string): string {
  if (typeof value !== "string" || !GIT_SHA.test(value.toLowerCase())) throw new Error(`${label} is not a full Git commit SHA`);
  return value.toLowerCase();
}

function validateReleaseUrl(value: unknown, tag: string): string {
  const url = new URL(String(value ?? ""));
  if (
    url.protocol !== "https:"
    || url.hostname !== "github.com"
    || url.port
    || url.username
    || url.password
    || url.search
    || url.hash
    || url.pathname !== `/${REPOSITORY}/releases/tag/${tag}`
  ) {
    throw new Error("Sub2API official release URL is invalid");
  }
  return url.toString();
}

function validateApiUrl(value: string, expectedPath: string, label: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:"
    || url.hostname !== "api.github.com"
    || url.port
    || url.username
    || url.password
    || url.search
    || url.hash
    || url.pathname !== expectedPath
  ) {
    throw new Error(`${label} is not an expected GitHub API URL`);
  }
  return url;
}

function validateGitObject(value: unknown, label: string): GitObject {
  const source = record(value, label);
  if (source.type !== "commit" && source.type !== "tag") throw new Error(`${label} type is not commit or tag`);
  return { type: source.type, sha: validateGitSha(source.sha, `${label} SHA`) };
}

function validateGitObjectUrl(value: unknown, object: GitObject, label: string): void {
  const kind = object.type === "commit" ? "commits" : "tags";
  const path = `/repos/${REPOSITORY}/git/${kind}/${object.sha}`;
  validateApiUrl(String(value ?? ""), path, label);
}

function parsePublishedAt(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) {
    throw new Error("Sub2API official release publication time is invalid");
  }
  if (!Number.isFinite(Date.parse(value))) throw new Error("Sub2API official release publication time is invalid");
  return value;
}

function parseJson(body: Buffer, label: string): Record<string, unknown> {
  try {
    return record(JSON.parse(body.toString("utf8")), label);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${label} is not valid JSON`);
    throw error;
  }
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function blockedRelease(base: OfficialReleaseInfo, reason: string, commit = ""): VerifiedUpstreamRelease {
  const dockerTag = `${DOCKER_IMAGE}:${base.version}`;
  return {
    ...base,
    commit,
    dockerTag,
    dockerReference: "",
    indexDigest: "",
    platformDigest: "",
    configDigest: "",
    ociVersion: "",
    ociRevision: "",
    ociSource: "",
    installable: false,
    blockingReason: reason,
  };
}

export function compareStableVersions(leftValue: string, rightValue: string): number {
  const parse = (value: string) => {
    const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
    if (!match) return null;
    return match.slice(1).map((part) => BigInt(part));
  };
  const left = parse(leftValue);
  const right = parse(rightValue);
  if (!left || !right) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] > right[index]) return 1;
    if (left[index] < right[index]) return -1;
  }
  return 0;
}

export class OfficialReleaseService {
  private cached: { value: VerifiedUpstreamRelease; expiresAt: number } | null = null;
  private fetchImpl: FetchImplementation | null;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly dockerOptions: Omit<Partial<DockerRegistryVerifierOptions>, "fetchImpl">;

  constructor(options: OfficialReleaseServiceOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? null;
    this.now = options.now ?? Date.now;
    this.timeoutMs = validatePositiveInteger(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, "timeoutMs");
    this.maxResponseBytes = validatePositiveInteger(
      options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
      "maxResponseBytes",
    );
    this.dockerOptions = { timeoutMs: this.timeoutMs, ...options.docker };
  }

  async latest(force = false): Promise<VerifiedUpstreamRelease> {
    if (!force && this.cached && this.cached.expiresAt > this.now()) return this.cached.value;
    const fetchImpl = await this.resolveFetch();
    const base = await this.fetchLatestRelease(fetchImpl);
    let commit = "";
    let result: VerifiedUpstreamRelease;
    try {
      commit = await this.resolveTagCommit(fetchImpl, base.tag);
      const image = await new DockerRegistryVerifier({
        ...this.dockerOptions,
        fetchImpl,
      }).verify({ version: base.version, commit });
      result = {
        ...base,
        commit,
        ...image,
        installable: true,
        blockingReason: "",
      };
    } catch (error) {
      result = blockedRelease(base, errorMessage(error), commit);
    }
    this.cached = { value: result, expiresAt: this.now() + CACHE_MS };
    return result;
  }

  private async resolveFetch(): Promise<FetchImplementation> {
    if (this.fetchImpl) return this.fetchImpl;
    const { net } = await import("electron");
    this.fetchImpl = (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init);
    return this.fetchImpl;
  }

  private async fetchLatestRelease(fetchImpl: FetchImplementation): Promise<OfficialReleaseInfo> {
    const release = await this.fetchGithubJson(fetchImpl, new URL(RELEASE_API), "Sub2API official release");
    if (release.draft !== false || release.prerelease !== false) {
      throw new Error("Sub2API latest release is not a published stable release");
    }
    const tag = validateTag(release.tag_name);
    return {
      tag,
      version: tag.slice(1),
      url: validateReleaseUrl(release.html_url, tag),
      publishedAt: parsePublishedAt(release.published_at),
      repository: REPOSITORY,
    };
  }

  private async resolveTagCommit(fetchImpl: FetchImplementation, tag: string): Promise<string> {
    const refPath = `/repos/${REPOSITORY}/git/ref/tags/${encodeURIComponent(tag)}`;
    const ref = await this.fetchGithubJson(
      fetchImpl,
      validateApiUrl(`${API_ORIGIN}${refPath}`, refPath, "GitHub tag reference URL"),
      "Sub2API GitHub tag reference",
    );
    if (ref.ref !== `refs/tags/${tag}`) throw new Error("GitHub tag reference does not match the release tag");
    let object = validateGitObject(ref.object, "GitHub tag reference object");
    validateGitObjectUrl(record(ref.object, "GitHub tag reference object").url, object, "GitHub tag object URL");

    const visited = new Set<string>();
    for (let depth = 0; depth <= MAX_TAG_DEPTH; depth += 1) {
      if (object.type === "commit") return object.sha;
      if (depth === MAX_TAG_DEPTH || visited.has(object.sha)) throw new Error("GitHub annotated tag chain is invalid");
      visited.add(object.sha);
      const tagPath = `/repos/${REPOSITORY}/git/tags/${object.sha}`;
      const annotated = await this.fetchGithubJson(
        fetchImpl,
        validateApiUrl(`${API_ORIGIN}${tagPath}`, tagPath, "GitHub annotated tag URL"),
        "Sub2API annotated tag",
      );
      if (validateGitSha(annotated.sha, "GitHub annotated tag SHA") !== object.sha) {
        throw new Error("GitHub annotated tag SHA does not match its reference");
      }
      if (depth === 0 && annotated.tag !== tag) throw new Error("GitHub annotated tag name does not match the release tag");
      object = validateGitObject(annotated.object, "GitHub annotated tag target");
      validateGitObjectUrl(
        record(annotated.object, "GitHub annotated tag target").url,
        object,
        "GitHub annotated tag target URL",
      );
    }
    throw new Error("GitHub annotated tag chain is too deep");
  }

  private async fetchGithubJson(
    fetchImpl: FetchImplementation,
    url: URL,
    label: string,
  ): Promise<Record<string, unknown>> {
    if (url.protocol !== "https:" || url.hostname !== "api.github.com" || url.port || url.username || url.password || url.hash) {
      throw new Error(`${label} URL is not trusted`);
    }
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Sub2API-Desktop",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (response.redirected || REDIRECT_STATUSES.has(response.status)) throw new Error(`${label} redirect is not allowed`);
    if (response.url && new URL(response.url).toString() !== url.toString()) {
      throw new Error(`${label} response URL does not match the request`);
    }
    if (!response.ok) throw new Error(`${label} request failed: HTTP ${response.status}`);
    const contentType = (response.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
    if (contentType !== "application/json" && contentType !== "application/vnd.github+json") {
      throw new Error(`${label} response Content-Type is invalid`);
    }
    return parseJson(await readBoundedBody(response, this.maxResponseBytes, label), `${label} response`);
  }
}
