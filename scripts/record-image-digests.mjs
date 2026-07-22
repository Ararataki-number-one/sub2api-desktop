import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compatibilityPath = path.join(projectRoot, "resources", "upstream-compatibility.json");

function parseOutputArgument(values) {
  if (values.length !== 2 || values[0] !== "--output" || !values[1]) {
    throw new Error("Usage: node scripts/record-image-digests.mjs --output <report.json>");
  }
  return path.resolve(process.cwd(), values[1]);
}

function repositoryFromReference(reference) {
  const withoutDigest = reference.split("@", 1)[0];
  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");
  return lastColon > lastSlash ? withoutDigest.slice(0, lastColon) : withoutDigest;
}

async function inspectDigest(reference) {
  if (typeof reference !== "string" || !/^[A-Za-z0-9._:@/-]{3,300}$/.test(reference)) {
    throw new Error(`Invalid image reference in compatibility policy: ${reference}`);
  }
  const { stdout } = await execFileAsync(
    "docker",
    ["buildx", "imagetools", "inspect", reference],
    { encoding: "utf8", timeout: 120_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
  );
  const digest = /^Digest:\s+(sha256:[a-f0-9]{64})\s*$/im.exec(stdout)?.[1];
  if (!digest) throw new Error(`Docker registry did not return a manifest digest for ${reference}`);
  const repository = repositoryFromReference(reference);
  return {
    reference,
    digest,
    resolvedReference: `${repository}@${digest}`,
  };
}

const outputPath = parseOutputArgument(process.argv.slice(2));
const compatibility = JSON.parse(await fs.readFile(compatibilityPath, "utf8"));
if (!Array.isArray(compatibility?.provision?.images) || compatibility.provision.images.length === 0) {
  throw new Error("Compatibility policy does not contain image references");
}

const images = [];
for (const reference of compatibility.provision.images) images.push(await inspectDigest(reference));

const report = {
  schemaVersion: 1,
  reportKind: "docker-registry-metadata-only",
  metadataOnly: true,
  changesApplied: false,
  checkedAt: new Date().toISOString(),
  inspectionCommand: "docker buildx imagetools inspect",
  images,
};
await fs.mkdir(path.dirname(outputPath), { recursive: true });
await fs.writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
