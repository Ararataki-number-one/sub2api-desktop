import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const policyPath = path.join(project, "resources", "environment-policy.json");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const compiledPolicyPath = path.join(compiledRoot, "environment-policy.js");

await fs.access(compiledPolicyPath).catch(() => {
  throw new Error("编译后的 environment-policy.js 不存在；请先运行主进程 TypeScript 构建");
});

const diskPolicy = JSON.parse(await fs.readFile(policyPath, "utf8"));
const compiled = await import(`${pathToFileURL(compiledPolicyPath).href}?drift=${Date.now()}`);
const embeddedPolicy = JSON.parse(JSON.stringify(compiled.ENVIRONMENT_POLICY));

assert.deepEqual(embeddedPolicy, diskPolicy, "environment-policy.json 与编译进客户端的策略不一致");
process.stdout.write(`Environment policy drift check passed: schema=${diskPolicy.schemaVersion}\n`);
