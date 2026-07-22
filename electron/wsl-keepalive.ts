import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from "node:child_process";

const READY_MARKER = "@@SUB2API_DESKTOP_KEEPALIVE_READY@@";
const KEEPALIVE_NAME = "sub2api-desktop-keepalive";

type SpawnKeepalive = (
  command: string,
  args: string[],
  options: SpawnOptionsWithoutStdio & { stdio: ["pipe", "pipe", "pipe"] },
) => ChildProcessWithoutNullStreams;

export interface WslKeepaliveOptions {
  onUnexpectedExit?: (distro: string, detail: string) => void;
  spawnProcess?: SpawnKeepalive;
  startupTimeoutMs?: number;
  stopTimeoutMs?: number;
}

export class WslKeepalive {
  private child: ChildProcessWithoutNullStreams | null = null;
  private distro = "";
  private starting: Promise<void> | null = null;
  private stopping = false;
  private readonly onUnexpectedExit?: (distro: string, detail: string) => void;
  private readonly spawnProcess: SpawnKeepalive;
  private readonly startupTimeoutMs: number;
  private readonly stopTimeoutMs: number;

  constructor(options: WslKeepaliveOptions = {}) {
    this.onUnexpectedExit = options.onUnexpectedExit;
    this.spawnProcess = options.spawnProcess ?? ((command, args, spawnOptions) => spawn(command, args, spawnOptions));
    this.startupTimeoutMs = options.startupTimeoutMs ?? 20_000;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 3_000;
  }

  async start(distro: string): Promise<void> {
    if (this.child?.exitCode === null && this.distro === distro) {
      await (this.starting ?? Promise.resolve());
      return;
    }

    await this.stop();
    this.stopping = false;
    this.distro = distro;
    const startPromise = this.launch(distro);
    this.starting = startPromise;
    try {
      await startPromise;
    } finally {
      if (this.starting === startPromise) this.starting = null;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    this.child = null;
    this.distro = "";
    this.starting = null;
    if (!child || child.exitCode !== null) return;

    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.stdin.end();
    await Promise.race([exited, this.delay(this.stopTimeoutMs)]);
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([exited, this.delay(1_000)]);
    }
  }

  private launch(distro: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.spawnProcess(
        "wsl.exe",
        [
          "-d",
          distro,
          "--",
          "bash",
          "-c",
          `printf '${READY_MARKER}\\n'; exec -a ${KEEPALIVE_NAME} cat >/dev/null`,
        ],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
      this.child = child;

      let ready = false;
      let stderr = "";
      let stdout = "";
      let startSettled = false;
      let unexpectedExitReported = false;
      const timer = setTimeout(() => {
        if (startSettled) return;
        startSettled = true;
        child.stdin.end();
        child.kill();
        if (this.child === child) {
          this.child = null;
          this.distro = "";
        }
        reject(new Error(`WSL 后台保活启动超时 (${distro})`));
      }, this.startupTimeoutMs);

      const failStart = (detail: string) => {
        if (startSettled) return;
        startSettled = true;
        clearTimeout(timer);
        if (this.child === child) {
          this.child = null;
          this.distro = "";
        }
        reject(new Error(`WSL 后台保活启动失败 (${distro}): ${detail}`));
      };

      const reportUnexpectedExit = (detail: string) => {
        if (unexpectedExitReported || this.stopping) return;
        unexpectedExitReported = true;
        this.onUnexpectedExit?.(distro, detail);
      };

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout = (stdout + chunk).slice(-4096);
        if (!ready && stdout.includes(READY_MARKER)) {
          ready = true;
          startSettled = true;
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-4096);
      });
      child.once("error", (error) => {
        if (!ready) failStart(error.message);
        else if (this.child === child) reportUnexpectedExit(error.message);
      });
      child.once("exit", (code, signal) => {
        const wasCurrent = this.child === child;
        if (wasCurrent) {
          this.child = null;
          this.distro = "";
        }
        const detail = stderr.trim() || `exit=${code ?? "null"}, signal=${signal ?? "none"}`;
        if (!ready) {
          failStart(detail);
          return;
        }
        if (wasCurrent) reportUnexpectedExit(detail);
      });
    });
  }

  private delay(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }
}
