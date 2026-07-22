import * as electron from "electron";
import { createHash, randomBytes, verify as verifySignature } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { UpdateManifest } from "./types.js";

const DEFAULT_MAX_UPDATE_BYTES = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_CHANNEL_BYTES = 16 * 1024;
const MAX_NOTES_BYTES = 32 * 1024;
const CHECK_TTL_MS = 30 * 60 * 1000;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const GITHUB_ASSET_HOSTS = new Set([
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);
const STABLE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

type FetchImplementation = typeof fetch;

export interface UpdateServiceOptions {
  getCurrentVersion?: () => string;
  fetchImpl?: FetchImplementation;
  channelFile?: string;
  maxUpdateBytes?: number;
  now?: () => number;
  trustedKeys?: Record<string, string>;
  trustedKeysFile?: string;
}

interface ReleaseChannel {
  manifestUrl: string;
  requireSignature: boolean;
  keyId?: string;
}

interface CheckedManifest {
  manifest: UpdateManifest;
  key: string;
  checkedAt: number;
}

interface DownloadFlight {
  key: string;
  promise: Promise<string>;
}

interface GithubReleasePath {
  owner: string;
  repository: string;
  asset: string;
  kind: "latest" | "versioned";
}

function validateStableVersion(value: unknown, label = "version"): string {
  if (typeof value !== "string" || !STABLE_SEMVER.test(value)) {
    throw new Error(`${label} must be a stable SemVer in x.y.z form`);
  }
  return value;
}

function versionParts(value: string): [bigint, bigint, bigint] {
  validateStableVersion(value);
  const [major, minor, patch] = value.split(".").map((part) => BigInt(part));
  return [major, minor, patch];
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const left = versionParts(candidate);
  const right = versionParts(current);
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] > right[index]) return true;
    if (left[index] < right[index]) return false;
  }
  return false;
}

function validateHttpsUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  if (url.protocol !== "https:") throw new Error(`${label} must use HTTPS`);
  if (url.username || url.password) throw new Error(`${label} must not contain credentials`);
  if (url.hash) throw new Error(`${label} must not contain a fragment`);
  if (url.port) throw new Error(`${label} must not use a non-default port`);
  return url;
}

function canonicalizeManifest(value: unknown): UpdateManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Update manifest must be an object");
  }

  const record = value as Record<string, unknown>;
  const allowedKeys = new Set(["version", "url", "sha256", "notes", "keyId", "signature"]);
  if (Object.keys(record).some((key) => !allowedKeys.has(key))) {
    throw new Error("Update manifest contains unsupported fields");
  }

  const version = validateStableVersion(record.version, "Manifest version");
  if (typeof record.url !== "string") throw new Error("Manifest URL must be a string");
  const url = validateHttpsUrl(record.url, "Update package URL");
  const extension = path.extname(url.pathname).toLowerCase();
  if (extension !== ".exe" && extension !== ".msi") {
    throw new Error("Update package must be an EXE or MSI file");
  }
  if (typeof record.sha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(record.sha256)) {
    throw new Error("Manifest SHA-256 must contain exactly 64 hexadecimal characters");
  }
  if (record.notes !== undefined && typeof record.notes !== "string") {
    throw new Error("Manifest notes must be a string");
  }
  if (typeof record.notes === "string" && Buffer.byteLength(record.notes, "utf8") > MAX_NOTES_BYTES) {
    throw new Error("Manifest notes are too large");
  }
  const hasKeyId = record.keyId !== undefined;
  const hasSignature = record.signature !== undefined;
  if (hasKeyId !== hasSignature) throw new Error("Manifest keyId and signature must be provided together");
  if (hasKeyId && (typeof record.keyId !== "string" || !/^[A-Za-z0-9._-]{3,80}$/.test(record.keyId))) {
    throw new Error("Manifest keyId is invalid");
  }
  if (hasSignature && (typeof record.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(record.signature))) {
    throw new Error("Manifest signature must be a base64-encoded Ed25519 signature");
  }

  const canonical: UpdateManifest = {
    version,
    url: url.toString(),
    sha256: record.sha256.toLowerCase(),
  };
  if (record.notes !== undefined) canonical.notes = record.notes as string;
  if (hasKeyId) {
    canonical.keyId = record.keyId as string;
    canonical.signature = record.signature as string;
  }
  return canonical;
}

export function updateManifestSignaturePayload(manifest: UpdateManifest): Buffer {
  return Buffer.from(JSON.stringify([
    manifest.version,
    manifest.url,
    manifest.sha256,
    manifest.notes ?? "",
    manifest.keyId ?? "",
  ]), "utf8");
}

function manifestKey(manifest: UpdateManifest): string {
  return JSON.stringify([
    manifest.version,
    manifest.url,
    manifest.sha256,
    manifest.notes ?? null,
    manifest.keyId ?? null,
    manifest.signature ?? null,
  ]);
}

function parseGithubReleasePath(url: URL): GithubReleasePath | null {
  if (url.hostname !== "github.com") return null;
  const latest = /^\/([^/]+)\/([^/]+)\/releases\/latest\/download\/([^/]+)$/.exec(url.pathname);
  if (latest) {
    return { owner: latest[1], repository: latest[2], asset: latest[3], kind: "latest" };
  }
  const versioned = /^\/([^/]+)\/([^/]+)\/releases\/download\/[^/]+\/([^/]+)$/.exec(url.pathname);
  if (versioned) {
    return { owner: versioned[1], repository: versioned[2], asset: versioned[3], kind: "versioned" };
  }
  return null;
}

function sameRepository(left: GithubReleasePath, right: GithubReleasePath): boolean {
  return left.owner.toLowerCase() === right.owner.toLowerCase()
    && left.repository.toLowerCase() === right.repository.toLowerCase();
}

function validateRedirect(current: URL, next: URL): void {
  const source = parseGithubReleasePath(current);
  if (!source) throw new Error("Only GitHub Release redirects are allowed");

  if (GITHUB_ASSET_HOSTS.has(next.hostname)) return;

  const destination = parseGithubReleasePath(next);
  const isLatestToVersioned = source.kind === "latest"
    && destination?.kind === "versioned"
    && sameRepository(source, destination)
    && source.asset === destination.asset;
  if (!isLatestToVersioned) {
    throw new Error("GitHub redirect did not stay within the same release asset");
  }
}

function contentLength(response: Response): number | null {
  const raw = response.headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

async function readLimitedBody(response: Response, limit: number, label: string): Promise<Buffer> {
  const declaredLength = contentLength(response);
  if (declaredLength !== null && declaredLength > limit) throw new Error(`${label} is too large`);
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
        throw new Error(`${label} is too large`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function defaultChannelFile(): string {
  if (electron.app?.isPackaged) return path.join(process.resourcesPath, "release-channel.json");
  const appPath = electron.app?.getAppPath?.() ?? process.cwd();
  return path.join(appPath, "resources", "release-channel.json");
}

function defaultTrustedKeysFile(): string {
  if (electron.app?.isPackaged) return path.join(process.resourcesPath, "trusted-update-keys.json");
  const appPath = electron.app?.getAppPath?.() ?? process.cwd();
  return path.join(appPath, "resources", "trusted-update-keys.json");
}

export class UpdateService {
  private readonly getCurrentVersion: () => string;
  private readonly fetchImpl: FetchImplementation;
  private readonly channelFile: string;
  private readonly maxUpdateBytes: number;
  private readonly now: () => number;
  private readonly trustedKeysFile: string;
  private trustedKeys: Record<string, string> | null;
  private checkedManifest: CheckedManifest | null = null;
  private downloadFlight: DownloadFlight | null = null;

  constructor(private readonly dataDir: string, options: UpdateServiceOptions = {}) {
    this.getCurrentVersion = options.getCurrentVersion ?? (() => electron.app.getVersion());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.channelFile = options.channelFile ?? defaultChannelFile();
    this.trustedKeysFile = options.trustedKeysFile ?? defaultTrustedKeysFile();
    this.trustedKeys = options.trustedKeys ? { ...options.trustedKeys } : null;
    this.now = options.now ?? Date.now;
    const maxUpdateBytes = options.maxUpdateBytes ?? DEFAULT_MAX_UPDATE_BYTES;
    if (!Number.isSafeInteger(maxUpdateBytes) || maxUpdateBytes <= 0) {
      throw new Error("maxUpdateBytes must be a positive integer");
    }
    this.maxUpdateBytes = maxUpdateBytes;
  }

  async configuration(urlValue: string): Promise<{
    configured: boolean;
    source: "custom" | "embedded" | "none";
  }> {
    const explicitUrl = urlValue.trim();
    if (explicitUrl) {
      validateHttpsUrl(explicitUrl, "Update manifest URL");
      return { configured: true, source: "custom" };
    }
    const channel = await this.readEmbeddedChannel();
    return channel.manifestUrl
      ? { configured: true, source: "embedded" }
      : { configured: false, source: "none" };
  }

  async check(urlValue: string): Promise<{
    configured: boolean;
    available: boolean;
    currentVersion: string;
    message: string;
    manifest?: UpdateManifest;
  }> {
    const currentVersion = validateStableVersion(this.getCurrentVersion(), "Current app version");
    this.checkedManifest = null;
    const explicitUrl = urlValue.trim();
    const channel = explicitUrl
      ? { manifestUrl: explicitUrl, requireSignature: false } satisfies ReleaseChannel
      : await this.readEmbeddedChannel();
    if (!channel.manifestUrl) {
      return {
        configured: false,
        available: false,
        currentVersion,
        message: "尚未配置客户端更新地址",
      };
    }

    const manifestUrl = validateHttpsUrl(channel.manifestUrl, "Update manifest URL");
    const response = await this.fetchWithControlledRedirects(manifestUrl, 15_000);
    if (!response.ok) throw new Error(`Update check failed: HTTP ${response.status}`);
    const body = await readLimitedBody(response, MAX_MANIFEST_BYTES, "Update manifest");
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      throw new Error("Update manifest is not valid JSON");
    }
    const canonical = canonicalizeManifest(parsed);
    if (channel.requireSignature || canonical.signature || canonical.keyId) {
      await this.verifyManifest(canonical, channel);
    }
    const available = isNewerVersion(canonical.version, currentVersion);
    const cached = Object.freeze({ ...canonical });
    this.checkedManifest = {
      manifest: cached,
      key: manifestKey(cached),
      checkedAt: this.now(),
    };
    return {
      configured: true,
      available,
      currentVersion,
      manifest: { ...cached },
      message: available ? `发现客户端新版本 ${canonical.version}` : "客户端已经是最新版本",
    };
  }

  download(manifest: UpdateManifest): Promise<string> {
    let requested: UpdateManifest;
    try {
      requested = canonicalizeManifest(manifest);
    } catch (error) {
      return Promise.reject(error);
    }

    const cached = this.checkedManifest;
    const age = cached ? this.now() - cached.checkedAt : Number.POSITIVE_INFINITY;
    if (!cached || age < 0 || age > CHECK_TTL_MS) {
      this.checkedManifest = null;
      return Promise.reject(new Error("Update manifest is missing or stale; check for updates again"));
    }
    const key = manifestKey(requested);
    if (key !== cached.key) {
      return Promise.reject(new Error("Update manifest does not match the last successful check"));
    }

    let currentVersion: string;
    try {
      currentVersion = validateStableVersion(this.getCurrentVersion(), "Current app version");
      if (!isNewerVersion(cached.manifest.version, currentVersion)) {
        return Promise.reject(new Error("Update package version is not newer than the current app"));
      }
    } catch (error) {
      return Promise.reject(error);
    }

    if (this.downloadFlight) {
      if (this.downloadFlight.key === key) return this.downloadFlight.promise;
      return Promise.reject(new Error("Another update download is already in progress"));
    }

    const promise = this.performDownload(cached.manifest).finally(() => {
      if (this.downloadFlight?.promise === promise) this.downloadFlight = null;
    });
    this.downloadFlight = { key, promise };
    return promise;
  }

  private async readEmbeddedChannel(): Promise<ReleaseChannel> {
    let body: Buffer;
    try {
      const stat = await fs.stat(this.channelFile);
      if (stat.size > MAX_CHANNEL_BYTES) throw new Error("Embedded release channel is too large");
      body = await fs.readFile(this.channelFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { manifestUrl: "", requireSignature: false };
      throw error;
    }
    if (body.byteLength > MAX_CHANNEL_BYTES) throw new Error("Embedded release channel is too large");

    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      throw new Error("Embedded release channel is not valid JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Embedded release channel must be an object");
    }
    const manifestUrl = (parsed as Record<string, unknown>).manifestUrl;
    if (typeof manifestUrl !== "string") {
      throw new Error("Embedded release channel must contain manifestUrl");
    }
    const record = parsed as Record<string, unknown>;
    const requireSignature = record.requireSignature === true;
    const keyId = record.keyId;
    if (keyId !== undefined && (typeof keyId !== "string" || !/^[A-Za-z0-9._-]{3,80}$/.test(keyId))) {
      throw new Error("Embedded release channel keyId is invalid");
    }
    if (requireSignature && !keyId) throw new Error("Signed release channel must contain keyId");
    return { manifestUrl: manifestUrl.trim(), requireSignature, ...(keyId ? { keyId } : {}) };
  }

  private async verifyManifest(manifest: UpdateManifest, channel: ReleaseChannel): Promise<void> {
    if (!manifest.keyId || !manifest.signature) throw new Error("Update manifest is not signed");
    if (channel.keyId && manifest.keyId !== channel.keyId) throw new Error("Update manifest keyId does not match the release channel");
    const keys = await this.loadTrustedKeys();
    const publicKey = keys[manifest.keyId];
    if (!publicKey) throw new Error(`Update manifest key is not trusted: ${manifest.keyId}`);
    let signature: Buffer;
    try {
      signature = Buffer.from(manifest.signature, "base64");
    } catch {
      throw new Error("Update manifest signature is not valid base64");
    }
    if (signature.byteLength !== 64 || !verifySignature(null, updateManifestSignaturePayload(manifest), publicKey, signature)) {
      throw new Error("Update manifest signature verification failed");
    }
  }

  private async loadTrustedKeys(): Promise<Record<string, string>> {
    if (this.trustedKeys) return this.trustedKeys;
    const body = await fs.readFile(this.trustedKeysFile);
    if (body.byteLength > MAX_CHANNEL_BYTES) throw new Error("Trusted update key file is too large");
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      throw new Error("Trusted update key file is not valid JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Trusted update key file must be an object");
    const entries = (parsed as Record<string, unknown>).keys;
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > 10) throw new Error("Trusted update key file has no valid keys");
    const keys: Record<string, string> = {};
    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Trusted update key entry is invalid");
      const record = entry as Record<string, unknown>;
      if (typeof record.id !== "string" || !/^[A-Za-z0-9._-]{3,80}$/.test(record.id)) throw new Error("Trusted update key id is invalid");
      if (record.algorithm !== "ed25519" || typeof record.publicKeyPem !== "string" || record.publicKeyPem.length > 2048) {
        throw new Error("Trusted update public key is invalid");
      }
      keys[record.id] = record.publicKeyPem;
    }
    this.trustedKeys = keys;
    return keys;
  }

  private async fetchWithControlledRedirects(start: URL, timeoutMs: number): Promise<Response> {
    let current = start;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const response = await this.fetchImpl(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.redirected) throw new Error("HTTP client followed an update redirect automatically");
      if (response.url && new URL(response.url).toString() !== current.toString()) {
        throw new Error("HTTP response URL did not match the requested update URL");
      }
      if (!REDIRECT_STATUSES.has(response.status)) return response;
      if (redirects === MAX_REDIRECTS) throw new Error("Update redirect limit exceeded");

      const location = response.headers.get("location");
      if (!location) throw new Error("Update redirect did not include a Location header");
      const next = validateHttpsUrl(new URL(location, current).toString(), "Update redirect URL");
      validateRedirect(current, next);
      current = next;
    }
    throw new Error("Update redirect limit exceeded");
  }

  private async performDownload(manifest: UpdateManifest): Promise<string> {
    const packageUrl = validateHttpsUrl(manifest.url, "Update package URL");
    const response = await this.fetchWithControlledRedirects(packageUrl, 180_000);
    if (!response.ok) throw new Error(`Update download failed: HTTP ${response.status}`);
    const declaredLength = contentLength(response);
    if (declaredLength !== null && declaredLength > this.maxUpdateBytes) {
      throw new Error("Update package exceeds the download size limit");
    }
    if (!response.body) throw new Error("Update package response body is empty");

    const directory = path.resolve(this.dataDir, "updates");
    await fs.mkdir(directory, { recursive: true });
    const extension = path.extname(packageUrl.pathname).toLowerCase();
    const target = path.resolve(
      directory,
      `Sub2API-Desktop-${manifest.version}-${manifest.sha256.slice(0, 12)}${extension}`,
    );
    const relative = path.relative(directory, target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Update file path escaped the updates directory");
    }
    const temporary = `${target}.${process.pid}-${randomBytes(8).toString("hex")}.tmp`;

    let file: Awaited<ReturnType<typeof fs.open>> | null = null;
    try {
      file = await fs.open(temporary, "wx", 0o600);
      const reader = response.body.getReader();
      const hash = createHash("sha256");
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.byteLength) continue;
          total += value.byteLength;
          if (total > this.maxUpdateBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error("Update package exceeds the download size limit");
          }
          const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          hash.update(chunk);
          let offset = 0;
          while (offset < chunk.byteLength) {
            const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset, null);
            if (bytesWritten <= 0) throw new Error("Failed to write the update package");
            offset += bytesWritten;
          }
        }
      } finally {
        reader.releaseLock();
      }

      await file.sync();
      await file.close();
      file = null;
      const digest = hash.digest("hex");
      if (digest !== manifest.sha256) throw new Error("Update package SHA-256 verification failed");

      await fs.rm(target, { force: true });
      await fs.rename(temporary, target);
      return target;
    } finally {
      if (file) await file.close().catch(() => undefined);
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}
