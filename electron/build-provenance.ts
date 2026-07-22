import { promises as fs, readFileSync } from "node:fs";

/** The only source repository accepted by support bundles and release metadata. */
export const BUILD_REPOSITORY_URL = "https://github.com/Ararataki-number-one/sub2api-desktop";
export const BUILD_INFO_SCHEMA_VERSION = 1 as const;
export const BUILD_INFO_FILE_NAME = "build-info.json";

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type BuildChannel = "development" | "release";

/**
 * The checked-in resource is intentionally a development template. Release
 * automation must replace the nullable fields with the commit being built.
 */
export interface BuildInfoResource {
  schemaVersion: typeof BUILD_INFO_SCHEMA_VERSION;
  repositoryUrl: typeof BUILD_REPOSITORY_URL;
  appVersion: string;
  channel: BuildChannel;
  commit: string | null;
  tag: string | null;
  releaseUrl: string | null;
  sourceUrl: string | null;
  builtAt: string | null;
}

export interface BuildProvenance extends BuildInfoResource {
  verified: boolean;
  missingEvidence: string[];
  validationIssues: string[];
}

export interface ReleaseBuildInfoOptions {
  appVersion: string;
  commit: string;
  builtAt?: string;
}

export interface ResolveBuildProvenanceOptions {
  /** The application version from Electron's package metadata. */
  expectedVersion?: string;
  /** Packaged builds must carry release provenance; development builds may not. */
  packaged?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION_PATTERN.test(value);
}

function isCommit(value: unknown): value is string {
  return typeof value === "string" && COMMIT_PATTERN.test(value);
}

function isIso(value: unknown): value is string {
  return typeof value === "string" && ISO_PATTERN.test(value) && Number.isFinite(Date.parse(value));
}

function expectedTag(appVersion: string): string {
  return `v${appVersion}`;
}

function expectedReleaseUrl(appVersion: string): string {
  return `${BUILD_REPOSITORY_URL}/releases/tag/${expectedTag(appVersion)}`;
}

function expectedSourceUrl(commit: string): string {
  return `${BUILD_REPOSITORY_URL}/tree/${commit}`;
}

function normalizedBuiltAt(value?: string): string {
  if (value === undefined) return new Date().toISOString();
  if (!isIso(value)) throw new Error("builtAt must be an ISO-8601 UTC timestamp with milliseconds");
  return value;
}

/**
 * Create release metadata without consulting git. Callers must explicitly
 * provide the commit that was actually built; this prevents a development
 * build from silently claiming the current branch or a guessed tag.
 */
export function createReleaseBuildInfo(options: ReleaseBuildInfoOptions): BuildInfoResource {
  if (!isVersion(options.appVersion)) throw new Error("appVersion is not a stable semantic version");
  if (!isCommit(options.commit)) throw new Error("commit must be a 40-character lowercase git SHA");
  return {
    schemaVersion: BUILD_INFO_SCHEMA_VERSION,
    repositoryUrl: BUILD_REPOSITORY_URL,
    appVersion: options.appVersion,
    channel: "release",
    commit: options.commit,
    tag: expectedTag(options.appVersion),
    releaseUrl: expectedReleaseUrl(options.appVersion),
    sourceUrl: expectedSourceUrl(options.commit),
    builtAt: normalizedBuiltAt(options.builtAt),
  };
}

function emptyDevelopmentInfo(appVersion: string): BuildInfoResource {
  return {
    schemaVersion: BUILD_INFO_SCHEMA_VERSION,
    repositoryUrl: BUILD_REPOSITORY_URL,
    appVersion,
    channel: "development",
    commit: null,
    tag: null,
    releaseUrl: null,
    sourceUrl: null,
    builtAt: null,
  };
}

/** Return a safe, honest fallback for an un-stamped development build. */
export function developmentBuildInfo(appVersion = "0.0.0-dev"): BuildInfoResource {
  if (!isVersion(appVersion)) throw new Error("appVersion is invalid");
  return emptyDevelopmentInfo(appVersion);
}

/**
 * Validate a raw build-info object. The returned issue names are stable codes,
 * not raw parser errors, so they are safe to put in metadata-only reports.
 */
export function validateBuildInfo(
  value: unknown,
  options: ResolveBuildProvenanceOptions = {},
): { valid: boolean; info: BuildInfoResource | null; issues: string[] } {
  const issues: string[] = [];
  if (!isRecord(value)) return { valid: false, info: null, issues: ["build-info.invalid-shape"] };

  const schemaVersion = value.schemaVersion;
  const repositoryUrl = value.repositoryUrl;
  const appVersion = value.appVersion;
  const channel = value.channel;
  const commit = value.commit;
  const tag = value.tag;
  const releaseUrl = value.releaseUrl;
  const sourceUrl = value.sourceUrl;
  const builtAt = value.builtAt;

  if (schemaVersion !== BUILD_INFO_SCHEMA_VERSION) issues.push("build-info.schema-version");
  if (repositoryUrl !== BUILD_REPOSITORY_URL) issues.push("build-info.repository");
  if (!isVersion(appVersion)) issues.push("build-info.version");
  if (options.expectedVersion && appVersion !== options.expectedVersion) issues.push("build-info.version-mismatch");
  if (channel !== "development" && channel !== "release") issues.push("build-info.channel");

  if (channel === "development") {
    if (commit !== null) issues.push("build-info.development-commit");
    if (tag !== null) issues.push("build-info.development-tag");
    if (releaseUrl !== null) issues.push("build-info.development-release-url");
    if (sourceUrl !== null) issues.push("build-info.development-source-url");
    if (builtAt !== null) issues.push("build-info.development-built-at");
  } else if (channel === "release") {
    if (!isCommit(commit)) issues.push("build-info.commit");
    if (!isVersion(appVersion)) {
      issues.push("build-info.release-version");
    } else {
      if (tag !== expectedTag(appVersion)) issues.push("build-info.tag");
      if (releaseUrl !== expectedReleaseUrl(appVersion)) issues.push("build-info.release-url");
      if (!isCommit(commit) || sourceUrl !== expectedSourceUrl(commit)) issues.push("build-info.source-url");
    }
    if (!isIso(builtAt)) issues.push("build-info.built-at");
  }

  const info = issues.length === 0 && isVersion(appVersion) && (channel === "development" || channel === "release")
    ? {
      schemaVersion: BUILD_INFO_SCHEMA_VERSION,
      repositoryUrl: BUILD_REPOSITORY_URL,
      appVersion,
      channel,
      commit: commit as string | null,
      tag: tag as string | null,
      releaseUrl: releaseUrl as string | null,
      sourceUrl: sourceUrl as string | null,
      builtAt: builtAt as string | null,
    } satisfies BuildInfoResource
    : null;

  return {
    valid: issues.length === 0,
    info,
    issues,
  };
}

/**
 * Convert untrusted resource data to the report-safe provenance shape. It
 * never throws for malformed or missing resources, which keeps diagnostics
 * available when a packaged installation is damaged.
 */
export function resolveBuildProvenance(
  value: unknown,
  options: ResolveBuildProvenanceOptions = {},
): BuildProvenance {
  const result = validateBuildInfo(value, options);
  const raw = isRecord(value) ? value : {};
  const appVersion = isVersion(raw.appVersion)
    ? raw.appVersion
    : options.expectedVersion && isVersion(options.expectedVersion)
      ? options.expectedVersion
      : "0.0.0-dev";
  const channel: BuildChannel = raw.channel === "release" ? "release" : "development";
  const info = result.info ?? emptyDevelopmentInfo(appVersion);
  const missingEvidence = [...result.issues];
  if (channel === "development") {
    missingEvidence.push(
      "build-info.commit",
      "build-info.tag",
      "build-info.release-url",
      "build-info.source-url",
      "build-info.built-at",
    );
  }
  if (options.packaged && channel !== "release") missingEvidence.push("build-info.release-provenance");
  if (channel === "release" && !result.valid) {
    // Never preserve partially trusted release URLs or hashes.
    return {
      ...emptyDevelopmentInfo(appVersion),
      verified: false,
      missingEvidence: [...new Set(missingEvidence)],
      validationIssues: [...result.issues],
    };
  }
  return {
    ...info,
    verified: result.valid && channel === "release",
    missingEvidence: [...new Set(missingEvidence)],
    validationIssues: [...result.issues],
  };
}

export function readBuildInfo(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

export async function readBuildInfoFile(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

export async function readBuildProvenance(
  filePath: string,
  options: ResolveBuildProvenanceOptions = {},
): Promise<BuildProvenance> {
  return resolveBuildProvenance(await readBuildInfoFile(filePath), options);
}
