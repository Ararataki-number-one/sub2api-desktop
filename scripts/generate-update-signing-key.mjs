import { createHash, generateKeyPairSync } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write("Usage: node scripts/generate-update-signing-key.mjs --private-output <outside-project.pem>\n");
  process.exit(0);
}
if (args.length !== 2 || args[0] !== "--private-output" || !args[1] || args[1].startsWith("--")) {
  throw new Error("Usage: node scripts/generate-update-signing-key.mjs --private-output <outside-project.pem>");
}
const privateOutput = path.resolve(args[1]);
const relative = path.relative(root, privateOutput);
if (!relative.startsWith("..") && !path.isAbsolute(relative)) throw new Error("Private key must be stored outside the project directory");

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicDer = publicKey.export({ type: "spki", format: "der" });
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const keyId = `ed25519-${createHash("sha256").update(publicDer).digest("hex").slice(0, 16)}`;
const publicOutput = path.join(root, "resources", "trusted-update-keys.json");

await fs.mkdir(path.dirname(privateOutput), { recursive: true, mode: 0o700 });
let privateCreated = false;
try {
  await fs.writeFile(privateOutput, privatePem, { encoding: "utf8", mode: 0o600, flag: "wx" });
  privateCreated = true;
  await fs.writeFile(publicOutput, `${JSON.stringify({
    schemaVersion: 1,
    keys: [{ id: keyId, algorithm: "ed25519", publicKeyPem: publicPem }],
  }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
} catch (error) {
  if (privateCreated) await fs.rm(privateOutput, { force: true }).catch(() => undefined);
  throw error;
}
process.stdout.write(`Update signing key created. Key id: ${keyId}\nPrivate key: ${privateOutput}\nPublic key: ${publicOutput}\n`);
