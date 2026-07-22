import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STABLE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]+$/;
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");

function usage() {
  return [
    "Generate an update manifest:",
    "  node scripts/generate-update-manifest.mjs --asset <setup.exe> --repository <owner/repo> --tag <v1.2.3> --output <manifest.json> [--notes <text>] [--require-signature --key-id <id>]",
    "",
    "Generate only the embedded stable release channel:",
    "  node scripts/generate-update-manifest.mjs --channel-only --repository <owner/repo> --channel-output <release-channel.json> --require-signature --key-id <id>",
    "",
    "Signing uses UPDATE_SIGNING_PRIVATE_KEY or UPDATE_SIGNING_PRIVATE_KEY_BASE64.",
    "The key id may be supplied with --key-id or UPDATE_SIGNING_KEY_ID.",
  ].join("\n");
}

function parseArguments(values) {
  const result = { channelOnly: false, requireSignature: false };
  for (let index = 0; index < values.length; index += 1) {
    const argument = values[index];
    if (argument === "--help" || argument === "-h") {
      result.help = true;
      continue;
    }
    if (argument === "--channel-only") {
      result.channelOnly = true;
      continue;
    }
    if (argument === "--require-signature") {
      result.requireSignature = true;
      continue;
    }
    const names = new Map([
      ["--asset", "asset"],
      ["--repository", "repository"],
      ["--tag", "tag"],
      ["--output", "output"],
      ["--notes", "notes"],
      ["--channel-output", "channelOutput"],
      ["--key-id", "keyId"],
    ]);
    const name = names.get(argument);
    if (!name) throw new Error(`Unknown argument: ${argument}\n\n${usage()}`);
    if (result[name] !== undefined) throw new Error(`Argument was provided more than once: ${argument}`);
    const value = values[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${argument}`);
    result[name] = value;
    index += 1;
  }
  return result;
}

function requireArgument(options, name, flag) {
  const value = options[name];
  if (typeof value !== "string" || !value) throw new Error(`Missing required argument: ${flag}`);
  return value;
}

function validateRepository(value) {
  const normalized = value.toLowerCase();
  if (!REPOSITORY.test(value) || value.endsWith(".") || normalized.endsWith(".git")) {
    throw new Error("Repository must use the GitHub owner/repository form");
  }
  return value;
}

async function writeJson(output, value) {
  const target = path.resolve(process.cwd(), output);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return target;
}

async function sha256File(filename) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

async function packageVersion() {
  const filename = path.join(projectDirectory, "package.json");
  const value = JSON.parse(await fs.readFile(filename, "utf8"));
  if (typeof value.version !== "string" || !STABLE_SEMVER.test(value.version)) {
    throw new Error("package.json version must be a stable SemVer in x.y.z form");
  }
  return value.version;
}

function privateKeyFromEnvironment() {
  const plain = process.env.UPDATE_SIGNING_PRIVATE_KEY ?? "";
  const encoded = (process.env.UPDATE_SIGNING_PRIVATE_KEY_BASE64 ?? "").trim();
  if (plain && encoded) {
    throw new Error("Set only one of UPDATE_SIGNING_PRIVATE_KEY or UPDATE_SIGNING_PRIVATE_KEY_BASE64");
  }
  if (!encoded) return plain;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error("UPDATE_SIGNING_PRIVATE_KEY_BASE64 is not valid base64");
  }
  return Buffer.from(encoded, "base64").toString("utf8");
}

function loadSigningKey(privatePem, keyId) {
  let privateKey;
  try {
    privateKey = createPrivateKey(privatePem);
  } catch {
    throw new Error("Update signing private key is invalid");
  }
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Update signing private key must be Ed25519");
  }
  const publicDer = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const derivedKeyId = `ed25519-${createHash("sha256").update(publicDer).digest("hex").slice(0, 16)}`;
  if (keyId !== derivedKeyId) {
    throw new Error(`Update signing key id does not match the private key (expected ${derivedKeyId})`);
  }
  return privateKey;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  const repository = validateRepository(requireArgument(options, "repository", "--repository"));
  const keyId = options.keyId ?? process.env.UPDATE_SIGNING_KEY_ID ?? "";
  if (keyId && !/^[A-Za-z0-9._-]{3,80}$/.test(keyId)) throw new Error("Update signing key id is invalid");
  if (options.channelOnly) {
    if (options.requireSignature && !keyId) {
      throw new Error("Signed release channel requires --key-id or UPDATE_SIGNING_KEY_ID");
    }
    if (!options.requireSignature && keyId) {
      throw new Error("Release channel --key-id requires --require-signature");
    }
    const channelOutput = requireArgument(options, "channelOutput", "--channel-output");
    const target = await writeJson(channelOutput, {
      manifestUrl: `https://github.com/${repository}/releases/latest/download/update-manifest.json`,
      requireSignature: options.requireSignature,
      ...(keyId ? { keyId } : {}),
    });
    console.log(`Release channel written to ${target}`);
    return;
  }

  const assetValue = requireArgument(options, "asset", "--asset");
  const tag = requireArgument(options, "tag", "--tag");
  const output = requireArgument(options, "output", "--output");
  if (!/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) {
    throw new Error("Tag must be a stable version with an optional v prefix");
  }
  const version = tag.startsWith("v") ? tag.slice(1) : tag;
  const expectedVersion = await packageVersion();
  if (version !== expectedVersion) {
    throw new Error(`Tag ${tag} does not match package.json version ${expectedVersion}`);
  }

  const asset = path.resolve(process.cwd(), assetValue);
  const stat = await fs.stat(asset).catch((error) => {
    if (error.code === "ENOENT") throw new Error(`Update asset does not exist: ${asset}`);
    throw error;
  });
  if (!stat.isFile()) throw new Error(`Update asset is not a file: ${asset}`);
  const assetName = path.basename(asset);
  if (!/\.(?:exe|msi)$/i.test(assetName)) throw new Error("Update asset must be an EXE or MSI file");
  const notes = options.notes ?? "";
  if (Buffer.byteLength(notes, "utf8") > 32 * 1024) throw new Error("Release notes are too large");

  const manifest = {
    version,
    url: `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`,
    sha256: await sha256File(asset),
    notes,
  };
  const privatePem = privateKeyFromEnvironment();
  if (options.requireSignature && (!privatePem || !keyId)) {
    throw new Error("Signed manifest requires an update signing private key and key id");
  }
  if (privatePem || keyId) {
    if (!privatePem || !keyId) throw new Error("Both update signing private key and key id are required");
    const privateKey = loadSigningKey(privatePem, keyId);
    manifest.keyId = keyId;
    const payload = Buffer.from(JSON.stringify([manifest.version, manifest.url, manifest.sha256, manifest.notes ?? "", keyId]), "utf8");
    manifest.signature = sign(null, payload, privateKey).toString("base64");
  }
  const target = await writeJson(output, manifest);
  console.log(`Update manifest written to ${target}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
