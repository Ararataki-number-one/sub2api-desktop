import { promises as fs } from "node:fs";

const repository = "https://github.com/Ararataki-number-one/sub2api-desktop";
const packageJson = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));
const version = String(packageJson.version || "");
const commit = String(process.env.GITHUB_SHA || process.argv[2] || "").toLowerCase();
const tag = String(process.env.GITHUB_REF_NAME || process.argv[3] || "");

if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)) {
  throw new Error("package version is not a stable semantic version");
}
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("release source commit must be a full 40-character SHA");
if (tag !== `v${version}`) throw new Error(`release tag ${tag || "(missing)"} does not match v${version}`);

const info = {
  schemaVersion: 1,
  repositoryUrl: repository,
  appVersion: version,
  channel: "release",
  commit,
  tag,
  releaseUrl: `${repository}/releases/tag/${tag}`,
  sourceUrl: `${repository}/tree/${commit}`,
  builtAt: new Date().toISOString(),
};

await fs.writeFile(new URL("../resources/build-info.json", import.meta.url), `${JSON.stringify(info, null, 2)}\n`, "utf8");
