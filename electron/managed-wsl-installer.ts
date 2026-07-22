import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { ManagedDistroId } from "./setup-journal.js";
import {
  managedWslNetworkArguments,
  type ManagedWslNetworkContext,
  type ManagedWslNetworkContextRequest,
} from "./setup-network.js";
import { MANAGED_DISTROS } from "./windows-prerequisites.js";

export type ManagedWslActionId =
  | "claim-ownership"
  | "verify-ownership"
  | "probe"
  | "initialize-distro"
  | "enable-systemd"
  | "install-base-tools"
  | "install-docker-engine"
  | "configure-docker-user"
  | "start-and-verify-docker"
  | "configure-docker-daemon-proxy"
  | "verify-network";

export interface WslProcessRequest {
  arguments: readonly string[];
  stdin: string;
  timeoutMs: number;
}

export interface WslProcessResult {
  exitCode: number;
  stdout: string;
  timedOut: boolean;
}

export interface WslProcessRunner {
  run(request: WslProcessRequest): Promise<WslProcessResult>;
}

export interface ManagedWslObservation {
  available: boolean;
  distroId: "ubuntu" | "debian" | "unknown";
  distroVersion: string;
  initialized: boolean;
  systemdConfigured: boolean;
  systemdRunning: boolean;
  baseToolsReady: boolean;
  dockerEngineReady: boolean;
  dockerUserConfigured: boolean;
  dockerReady: boolean;
  networkReady: boolean;
  ownershipMatches: boolean;
}

export interface ManagedWslActionResult {
  actionId: ManagedWslActionId;
  accepted: boolean;
  restartRequired: boolean;
  observation: ManagedWslObservation;
  failureCode?: string;
  effectiveNetworkMode?: "direct" | "clash";
  automaticNetworkFallback?: boolean;
  directNetworkFailureCode?: string;
}

export interface ManagedWslInstallerOptions {
  runtimeScript: string;
  networkContextProvider: (
    distro: ManagedDistroId,
    request: ManagedWslNetworkContextRequest,
  ) => ManagedWslNetworkContext | null | Promise<ManagedWslNetworkContext | null>;
  runner?: WslProcessRunner;
  expectedRuntimeSha256?: string;
}

const ACTIONS = new Set<ManagedWslActionId>([
  "claim-ownership", "verify-ownership", "probe", "initialize-distro", "enable-systemd", "install-base-tools", "install-docker-engine",
  "configure-docker-user", "start-and-verify-docker", "configure-docker-daemon-proxy", "verify-network",
]);
const PROTOCOL_KEYS = new Set([
  "result", "code", "distroId", "distroVersion", "initialized", "systemdConfigured", "systemdRunning",
  "baseToolsReady", "dockerEngineReady", "dockerUserConfigured", "dockerReady", "networkReady", "ownershipMatches", "restartRequired",
]);
const RAW_DIGEST = /^[a-f0-9]{64}$/;
const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_OUTPUT_BYTES = 256 * 1024;
const NETWORK_ACTIONS = new Set<ManagedWslActionId>([
  "install-base-tools",
  "install-docker-engine",
  "configure-docker-daemon-proxy",
  "verify-network",
]);
const DIRECT_NETWORK_FAILURES = new Set([
  "network-dns-failed",
  "network-tcp-failed",
  "network-tls-failed",
  "network-docker-registry-unreachable",
  "network-github-unreachable",
  "apt-update-failed",
  "docker-key-download-failed",
  "docker-repo-update-failed",
]);

/** Filled from resources/setup-runtime.sh by the release build. */
export const SETUP_RUNTIME_SHA256 = "771e488cd3d30dd5d148d0ae8f622222f2375180a0645054f382afd6bef3573a";

function digest(script: string): string {
  return createHash("sha256").update(Buffer.from(script, "utf8")).digest("hex");
}

export async function readManagedRuntimeScript(resourceDirectory: string): Promise<string> {
  const file = path.join(resourceDirectory, "setup-runtime.sh");
  return fs.readFile(file, "utf8");
}

function emptyObservation(): ManagedWslObservation {
  return {
    available: false,
    distroId: "unknown",
    distroVersion: "",
    initialized: false,
    systemdConfigured: false,
    systemdRunning: false,
    baseToolsReady: false,
    dockerEngineReady: false,
    dockerUserConfigured: false,
    dockerReady: false,
    networkReady: false,
    ownershipMatches: false,
  };
}

function parseBoolean(value: string | undefined): boolean {
  return value === "true";
}

export function parseManagedWslProtocol(output: string, exitCode = 0): ManagedWslObservation & { result: "ok" | "error"; code?: string; restartRequired: boolean } {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("@@SETUP@@")) continue;
    const parts = line.slice("@@SETUP@@".length).split("\t");
    if (parts.length !== 2 || !PROTOCOL_KEYS.has(parts[0])) throw new Error("setup-runtime-protocol-invalid");
    if (values.has(parts[0])) throw new Error("setup-runtime-protocol-duplicate-field");
    values.set(parts[0], parts[1]);
  }
  const result = values.get("result");
  if (result !== "ok" && result !== "error") throw new Error("setup-runtime-protocol-missing-result");
  const code = values.get("code");
  if (code !== undefined && !/^[a-z][a-z0-9-]{1,63}$/.test(code)) throw new Error("setup-runtime-protocol-invalid-code");
  const distroId = values.get("distroId");
  if (distroId !== undefined && distroId !== "ubuntu" && distroId !== "debian") throw new Error("setup-runtime-protocol-invalid-distro");
  const observation: ManagedWslObservation = {
    available: exitCode === 0 && result === "ok",
    distroId: (distroId as ManagedWslObservation["distroId"]) || "unknown",
    distroVersion: values.get("distroVersion") || "",
    initialized: parseBoolean(values.get("initialized")),
    systemdConfigured: parseBoolean(values.get("systemdConfigured")),
    systemdRunning: parseBoolean(values.get("systemdRunning")),
    baseToolsReady: parseBoolean(values.get("baseToolsReady")),
    dockerEngineReady: parseBoolean(values.get("dockerEngineReady")),
    dockerUserConfigured: parseBoolean(values.get("dockerUserConfigured")),
    dockerReady: parseBoolean(values.get("dockerReady")),
    networkReady: parseBoolean(values.get("networkReady")),
    ownershipMatches: parseBoolean(values.get("ownershipMatches")),
  };
  return {
    ...observation,
    result: result as "ok" | "error",
    ...(code ? { code } : {}),
    restartRequired: parseBoolean(values.get("restartRequired")),
  };
}

export class NodeWslProcessRunner implements WslProcessRunner {
  async run(request: WslProcessRequest): Promise<WslProcessResult> {
    return new Promise((resolve) => {
      const child = spawn("wsl.exe", [...request.arguments], {
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "pipe", "ignore"],
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let timedOut = false;
      let settled = false;
      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode, stdout: Buffer.concat(chunks).toString("utf8"), timedOut });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
        finish(124);
      }, request.timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => {
        if (bytes >= MAX_OUTPUT_BYTES) return;
        const accepted = chunk.subarray(0, MAX_OUTPUT_BYTES - bytes);
        chunks.push(accepted);
        bytes += accepted.length;
      });
      child.once("error", () => finish(127));
      child.once("close", (code) => finish(code ?? 1));
      child.stdin.end(request.stdin, "utf8");
    });
  }
}

function validateDistro(distro: ManagedDistroId): string {
  const policy = MANAGED_DISTROS[distro];
  if (!policy) throw new Error("unsupported-managed-distro");
  return policy.wslName;
}

function validateAction(actionId: string): asserts actionId is ManagedWslActionId {
  if (!ACTIONS.has(actionId as ManagedWslActionId)) throw new Error("unsupported-wsl-setup-action");
}

function validateInstallId(installId: string): string {
  const normalized = installId.trim().toLowerCase();
  if (!INSTALL_ID.test(normalized)) throw new Error("invalid-managed-install-id");
  return normalized;
}

export class ManagedWslInstaller {
  private readonly runner: WslProcessRunner;
  private readonly runtimeScript: string;
  private readonly expectedRuntimeSha256: string;
  private readonly networkContextProvider: ManagedWslInstallerOptions["networkContextProvider"];

  constructor(options: ManagedWslInstallerOptions) {
    if (!options.runtimeScript || options.runtimeScript.includes("\0")) throw new Error("setup-runtime-script-invalid");
    this.runtimeScript = options.runtimeScript;
    this.runner = options.runner ?? new NodeWslProcessRunner();
    if (typeof options.networkContextProvider !== "function") throw new Error("setup-network-context-provider-required");
    this.networkContextProvider = options.networkContextProvider;
    this.expectedRuntimeSha256 = options.expectedRuntimeSha256 ?? SETUP_RUNTIME_SHA256;
    if (!RAW_DIGEST.test(this.expectedRuntimeSha256)) throw new Error("setup-runtime-digest-invalid");
    if (digest(this.runtimeScript) !== this.expectedRuntimeSha256) throw new Error("setup-runtime-integrity-failed");
  }

  async probe(distro: ManagedDistroId, installId: string): Promise<ManagedWslObservation> {
    return this.run("probe", distro, validateInstallId(installId)).then((result) => result.observation);
  }

  async claimOwnership(distro: ManagedDistroId, installId: string): Promise<ManagedWslActionResult> {
    return this.run("claim-ownership", distro, validateInstallId(installId));
  }

  async verifyOwnership(distro: ManagedDistroId, installId: string): Promise<ManagedWslActionResult> {
    return this.run("verify-ownership", distro, validateInstallId(installId));
  }

  /** Reconciles only the marker-owned Docker daemon proxy drop-in. */
  async configureDockerDaemonProxy(distro: ManagedDistroId, installId: string): Promise<ManagedWslActionResult> {
    return this.run("configure-docker-daemon-proxy", distro, validateInstallId(installId));
  }

  async execute(actionId: string, distro: ManagedDistroId, installId: string): Promise<ManagedWslActionResult> {
    validateAction(actionId);
    return this.run(actionId, distro, validateInstallId(installId));
  }

  async terminate(distro: ManagedDistroId): Promise<boolean> {
    const wslName = validateDistro(distro);
    const result = await this.runner.run({
      arguments: ["--terminate", wslName],
      stdin: "",
      timeoutMs: 30_000,
    });
    return result.exitCode === 0;
  }

  private async run(actionId: ManagedWslActionId, distro: ManagedDistroId, installId: string): Promise<ManagedWslActionResult> {
    const wslName = validateDistro(distro);
    let context: ManagedWslNetworkContext;
    try {
      const configured = actionId === "probe" || NETWORK_ACTIONS.has(actionId)
        ? await this.networkContextProvider(distro, { reason: "configured" })
        : { mode: "direct" as const };
      if (!configured) throw new Error("setup-network-context-unavailable");
      context = configured;
    } catch (error) {
      const failureCode = error && typeof error === "object" && "code" in error && typeof error.code === "string"
        && /^[a-z][a-z0-9-]{1,63}$/.test(error.code)
        ? error.code
        : "setup-network-context-unavailable";
      if (actionId === "probe") {
        const offlineProbe = await this.runOnce(actionId, wslName, installId, { mode: "direct" });
        return {
          ...offlineProbe,
          observation: { ...offlineProbe.observation, networkReady: false },
        };
      }
      return {
        actionId,
        accepted: false,
        restartRequired: false,
        observation: emptyObservation(),
        failureCode,
      };
    }
    const initial = await this.runOnce(actionId, wslName, installId, context);
    if (
      context.mode !== "direct"
      || !NETWORK_ACTIONS.has(actionId)
      || !initial.failureCode
      || !DIRECT_NETWORK_FAILURES.has(initial.failureCode)
    ) return initial;
    let fallback: ManagedWslNetworkContext | null = null;
    try {
      fallback = await this.networkContextProvider(distro, {
        reason: "direct-fallback",
        directFailureCode: initial.failureCode,
      });
    } catch {
      fallback = null;
    }
    if (!fallback || fallback.mode !== "clash") return initial;
    const retried = await this.runOnce(actionId, wslName, installId, fallback);
    if (!retried.accepted) {
      // verify-network commits the daemon proxy before probing all endpoints.
      // Restore direct mode when the automatic fallback itself fails.
      if (actionId === "verify-network") {
        const restored = await this.runOnce("configure-docker-daemon-proxy", wslName, installId, { mode: "direct" });
        if (!restored.accepted) {
          return {
            actionId,
            accepted: false,
            restartRequired: restored.restartRequired,
            observation: restored.observation,
            failureCode: "docker-proxy-rollback-failed",
            effectiveNetworkMode: "direct",
            directNetworkFailureCode: initial.failureCode,
          };
        }
      }
      return {
        ...retried,
        effectiveNetworkMode: "direct",
        directNetworkFailureCode: initial.failureCode,
      };
    }
    return {
      ...retried,
      effectiveNetworkMode: "clash",
      automaticNetworkFallback: true,
      directNetworkFailureCode: initial.failureCode,
    };
  }

  private async runOnce(
    actionId: ManagedWslActionId,
    wslName: string,
    installId: string,
    context: ManagedWslNetworkContext,
  ): Promise<ManagedWslActionResult> {
    const networkArguments = managedWslNetworkArguments(context);
    const result = await this.runner.run({
      arguments: ["-d", wslName, "-u", "root", "--", "bash", "-s", "--", actionId, installId, ...networkArguments],
      stdin: this.runtimeScript,
      timeoutMs: actionId === "install-docker-engine"
        ? 30 * 60_000
        : actionId === "verify-network" || actionId === "configure-docker-daemon-proxy"
          ? 45_000
          : actionId === "claim-ownership" || actionId === "verify-ownership"
            ? 60_000
            : 10 * 60_000,
    });
    let parsed: ReturnType<typeof parseManagedWslProtocol>;
    try {
      parsed = parseManagedWslProtocol(result.stdout, result.exitCode);
    } catch {
      const observation = emptyObservation();
      return {
        actionId,
        accepted: false,
        restartRequired: false,
        observation,
        failureCode: result.timedOut ? "wsl-action-timeout" : "setup-runtime-protocol-invalid",
      };
    }
    const accepted = result.exitCode === 0 && parsed.result === "ok";
    return {
      actionId,
      accepted,
      restartRequired: parsed.restartRequired,
      observation: parsed,
      effectiveNetworkMode: context.mode,
      ...(accepted ? {} : { failureCode: parsed.code || (result.timedOut ? "wsl-action-timeout" : "wsl-action-failed") }),
    };
  }
}
