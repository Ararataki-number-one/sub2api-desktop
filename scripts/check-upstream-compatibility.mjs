import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compatibilityPath = path.join(root, "resources", "upstream-compatibility.json");
const outputIndex = process.argv.indexOf("--output");
const outputPath = outputIndex >= 0 ? path.resolve(process.argv[outputIndex + 1]) : "";
const compatibility = JSON.parse(await fs.readFile(compatibilityPath, "utf8"));

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function fetchLimited(url, maxBytes, accept = "application/octet-stream") {
  const token = process.env.GITHUB_TOKEN?.trim();
  const response = await fetch(url, {
    headers: {
      Accept: accept,
      "User-Agent": "Sub2API-Desktop-Compatibility-Check",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const body = Buffer.from(await response.arrayBuffer());
  if (body.byteLength > maxBytes) throw new Error(`Response exceeds ${maxBytes} bytes for ${url}`);
  return body;
}

async function fetchGithubJson(apiPath, maxBytes = 256 * 1024) {
  const body = await fetchLimited(
    `https://api.github.com${apiPath}`,
    maxBytes,
    "application/vnd.github+json",
  );
  return JSON.parse(body.toString("utf8"));
}

function validateGitObject(value, label) {
  if (!value || !["commit", "tag"].includes(value.type) || !/^[a-f0-9]{40,64}$/.test(value.sha)) {
    throw new Error(`${label} is not a supported GitHub Git object`);
  }
  return { type: value.type, sha: value.sha };
}

async function resolveTagCommit(repository, tag) {
  const reference = await fetchGithubJson(`/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`);
  const rootObject = validateGitObject(reference.object, "Release tag reference");
  let current = rootObject;
  const visited = new Set();
  for (let depth = 0; depth < 5; depth += 1) {
    if (current.type === "commit") {
      return {
        tagObjectType: rootObject.type,
        tagObjectSha: rootObject.sha,
        commitSha: current.sha,
      };
    }
    if (visited.has(current.sha)) throw new Error("Release tag object contains a cycle");
    visited.add(current.sha);
    const tagObject = await fetchGithubJson(`/repos/${repository}/git/tags/${current.sha}`);
    current = validateGitObject(tagObject.object, "Annotated release tag target");
  }
  throw new Error("Release tag annotation chain is too deep");
}

const repository = compatibility.upstreamRepository;
const release = await fetchGithubJson(`/repos/${repository}/releases/latest`);
if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) {
  throw new Error("Latest upstream release metadata is not a stable semantic version");
}
if (!Number.isSafeInteger(release.id) || typeof release.html_url !== "string" || typeof release.published_at !== "string") {
  throw new Error("Latest upstream release metadata is incomplete");
}
const releaseIdentity = await resolveTagCommit(repository, release.tag_name);

const checks = [];
for (const [name, relativePath, expected] of [
  ["compose", compatibility.provision.composePath, compatibility.provision.composeSha256],
  ["environment", compatibility.provision.environmentPath, compatibility.provision.environmentSha256],
]) {
  const body = await fetchLimited(
    `https://raw.githubusercontent.com/${repository}/${compatibility.provision.tag}/${relativePath}`,
    2 * 1024 * 1024,
  );
  const actual = sha256(body);
  checks.push({ name, path: relativePath, expectedSha256: expected, actualSha256: actual, matches: actual === expected });
}

const report = {
  schemaVersion: 2,
  reportKind: "metadata-only",
  metadataOnly: true,
  changesApplied: false,
  checkedAt: new Date().toISOString(),
  repository,
  latestStableTag: release.tag_name,
  latestStableRelease: {
    id: release.id,
    tag: release.tag_name,
    ...releaseIdentity,
    publishedAt: release.published_at,
    url: release.html_url,
  },
  verifiedProvisionTag: compatibility.provision.tag,
  latestTagSupported: release.tag_name === compatibility.provision.tag,
  templateChecks: checks,
  images: compatibility.provision.images,
};
const rendered = `${JSON.stringify(report, null, 2)}\n`;
if (outputPath) await fs.writeFile(outputPath, rendered, "utf8");
process.stdout.write(rendered);

if (!report.latestTagSupported || checks.some((check) => !check.matches)) process.exitCode = 2;
