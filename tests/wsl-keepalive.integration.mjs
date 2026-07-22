import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WslKeepalive } from "../dist-electron/wsl-keepalive.js";

const execFileAsync = promisify(execFile);
if (process.env.SUB2API_TEST_ALLOW_RUNTIME !== "1") {
  throw new Error("Refusing to start a real WSL keepalive without SUB2API_TEST_ALLOW_RUNTIME=1");
}
const distro = process.env.SUB2API_TEST_DISTRO?.trim();
if (!distro) throw new Error("SUB2API_TEST_DISTRO must be set for the WSL keepalive integration test");
const pattern = "^sub2api-desktop-keepalive$";

async function findKeepalive() {
  try {
    const { stdout } = await execFileAsync(
      "wsl.exe",
      ["-d", distro, "--", "pgrep", "-af", pattern],
      { windowsHide: true, timeout: 10_000 },
    );
    return stdout.trim();
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 1) return "";
    throw error;
  }
}

const keepalive = new WslKeepalive();
try {
  await keepalive.start(distro);
  const running = await findKeepalive();
  assert.match(running, /sub2api-desktop-keepalive/);
  process.stdout.write(JSON.stringify({ hiddenKeepaliveStarted: true, process: running }) + "\n");
} finally {
  await keepalive.stop();
}

await new Promise((resolve) => setTimeout(resolve, 300));
assert.equal(await findKeepalive(), "");
process.stdout.write(JSON.stringify({ hiddenKeepaliveReleased: true }) + "\n");
