import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { WslKeepalive } from "../dist-electron/wsl-keepalive.js";

const READY_MARKER = "@@SUB2API_DESKTOP_KEEPALIVE_READY@@";

class FakeChild extends EventEmitter {
  constructor(autoReady = true) {
    super();
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
    this.stdin.once("finish", () => queueMicrotask(() => this.exit(0, null)));
    if (autoReady) queueMicrotask(() => this.stdout.write(`${READY_MARKER}\n`));
  }

  kill() {
    this.killed = true;
    queueMicrotask(() => this.exit(null, "SIGTERM"));
    return true;
  }

  exit(code, signal) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }
}

function fakeSpawner({ autoReady = true, exitBeforeReady = false } = {}) {
  const calls = [];
  const children = [];
  const spawnProcess = (command, args, options) => {
    const child = new FakeChild(autoReady);
    calls.push({ command, args, options });
    children.push(child);
    if (exitBeforeReady) queueMicrotask(() => child.exit(1, null));
    return child;
  };
  return { calls, children, spawnProcess };
}

test("keeps one hidden WSL process and releases it through stdin EOF", async () => {
  const fake = fakeSpawner();
  const keepalive = new WslKeepalive({ spawnProcess: fake.spawnProcess, stopTimeoutMs: 50 });

  await keepalive.start("Ubuntu-26.04");
  await keepalive.start("Ubuntu-26.04");

  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].command, "wsl.exe");
  assert.deepEqual(fake.calls[0].args.slice(0, 4), ["-d", "Ubuntu-26.04", "--", "bash"]);
  assert.equal(fake.calls[0].options.windowsHide, true);
  assert.deepEqual(fake.calls[0].options.stdio, ["pipe", "pipe", "pipe"]);
  assert.match(fake.calls[0].args.at(-1), /sub2api-desktop-keepalive/);

  await keepalive.stop();
  assert.equal(fake.children[0].stdin.writableEnded, true);
  assert.equal(fake.children[0].exitCode, 0);
  assert.equal(fake.children[0].killed, false);
});

test("switching distros releases the old keepalive before starting the new one", async () => {
  const fake = fakeSpawner();
  const keepalive = new WslKeepalive({ spawnProcess: fake.spawnProcess, stopTimeoutMs: 50 });

  await keepalive.start("Ubuntu-A");
  await keepalive.start("Ubuntu-B");

  assert.equal(fake.calls.length, 2);
  assert.equal(fake.children[0].exitCode, 0);
  assert.equal(fake.calls[1].args[1], "Ubuntu-B");
  await keepalive.stop();
});

test("reports an unexpected exit only after the keepalive became ready", async () => {
  const fake = fakeSpawner();
  const exits = [];
  const keepalive = new WslKeepalive({
    spawnProcess: fake.spawnProcess,
    onUnexpectedExit: (distro, detail) => exits.push({ distro, detail }),
  });

  await keepalive.start("Ubuntu-26.04");
  fake.children[0].stderr.write("WSL session ended");
  fake.children[0].exit(23, null);

  assert.deepEqual(exits, [{ distro: "Ubuntu-26.04", detail: "WSL session ended" }]);
  await keepalive.stop();
});

test("rejects when WSL exits before the ready marker", async () => {
  const fake = fakeSpawner({ autoReady: false, exitBeforeReady: true });
  const keepalive = new WslKeepalive({ spawnProcess: fake.spawnProcess, startupTimeoutMs: 50 });

  await assert.rejects(keepalive.start("Missing-Distro"), /后台保活启动失败/);
});
