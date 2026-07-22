import { spawn } from "node:child_process";
import { promises as dns } from "node:dns";
import https from "node:https";
import net from "node:net";
import os, { type NetworkInterfaceInfo } from "node:os";
import type { ManagedDistroId, SetupNetworkMode } from "./setup-journal.js";
import { MANAGED_DISTROS } from "./windows-prerequisites.js";

export type SetupNetworkFailureCode =
  | "network-dns-failed"
  | "network-tcp-failed"
  | "network-tls-failed"
  | "network-proxy-port-unreachable"
  | "network-proxy-handshake-failed"
  | "network-wsl-topology-unavailable"
  | "network-wsl-topology-unsupported"
  | "network-wsl-gateway-invalid"
  | "network-wsl-interface-unverified"
  | "network-relay-port-in-use"
  | "network-relay-start-failed"
  | "network-docker-registry-unreachable"
  | "network-github-unreachable";

export type ManagedWslNetworkContext =
  | Readonly<{ mode: "direct" }>
  | Readonly<{
    mode: "clash";
    topology: "mirrored" | "nat";
    /** Endpoint visible from WSL. It is never accepted from the renderer. */
    proxyHost: string;
    proxyPort: number;
  }>;

export interface ManagerProxyEndpoint {
  host: "none" | "127.0.0.1" | string;
  port: number;
}

export interface SetupNetworkConfiguration {
  mode: SetupNetworkMode;
  proxyPort: number;
  relayPort: number;
}

export interface SetupNetworkSelection {
  requestedMode: SetupNetworkMode;
  effectiveMode: SetupNetworkMode;
  automaticFallback: boolean;
  directFailureCode: SetupNetworkFailureCode | null;
}

export interface SetupNetworkCommandRequest {
  arguments: readonly string[];
  timeoutMs: number;
}

export interface SetupNetworkCommandResult {
  exitCode: number;
  stdout: string;
  timedOut: boolean;
}

export interface SetupNetworkCommandRunner {
  run(request: SetupNetworkCommandRequest): Promise<SetupNetworkCommandResult>;
}

export interface DirectNetworkProbeResult {
  ready: boolean;
  failureCode: SetupNetworkFailureCode | null;
}

export interface SetupNetworkControllerOptions {
  runner?: SetupNetworkCommandRunner;
  directProbe?: () => Promise<DirectNetworkProbeResult>;
  portProbe?: (host: "127.0.0.1", port: number) => Promise<boolean>;
  networkInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  createServer?: typeof net.createServer;
  connect?: typeof net.createConnection;
}

export interface ManagedWslNetworkContextRequest {
  reason: "configured" | "direct-fallback";
  directFailureCode?: string;
}

const LOOPBACK = "127.0.0.1" as const;
const MAX_RELAY_CONNECTIONS = 32;
const RELAY_SOCKET_TIMEOUT_MS = 60_000;
const NETWORK_MODE_OUTPUT = /^(?:nat|mirrored)$/;
const WSL_INTERFACE_NAME = /(?:^|[\s(])(?:wsl|hyper-v)(?:[\s)]|$)/i;

export class SetupNetworkError extends Error {
  constructor(readonly code: SetupNetworkFailureCode) {
    super(code);
    this.name = "SetupNetworkError";
  }
}

function port(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 65_535) throw new Error("invalid-setup-network-port");
  return value;
}

function ipv4Octets(value: string): number[] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return null;
  const octets = value.split(".").map(Number);
  return octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? octets : null;
}

export function isPrivateIpv4(value: string): boolean {
  const octets = ipv4Octets(value);
  if (!octets) return false;
  return octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
}

export function parseWslNetworkingMode(output: string): "mirrored" | "nat" | null {
  const normalized = output.replace(/\0/g, "").trim().toLowerCase();
  return NETWORK_MODE_OUTPUT.test(normalized) ? normalized as "mirrored" | "nat" : null;
}

export function parseWslDefaultGateway(output: string): string | null {
  const lines = output.replace(/\0/g, "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const gateways = new Set<string>();
  for (const line of lines) {
    const match = /^default\s+via\s+(\d{1,3}(?:\.\d{1,3}){3})(?:\s|$)/.exec(line);
    if (match && isPrivateIpv4(match[1])) gateways.add(match[1]);
  }
  return gateways.size === 1 ? [...gateways][0] : null;
}

export function verifiedWslInterfaceAddress(
  gateway: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): boolean {
  if (!isPrivateIpv4(gateway)) return false;
  let matches = 0;
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!WSL_INTERFACE_NAME.test(name) || !addresses) continue;
    for (const address of addresses) {
      if (address.family === "IPv4" && !address.internal && address.address === gateway) matches += 1;
    }
  }
  return matches === 1;
}

export function managedWslNetworkArguments(context: ManagedWslNetworkContext): readonly string[] {
  if (context.mode === "direct") return ["direct", "none", "0"];
  port(context.proxyPort);
  if (context.topology === "mirrored") {
    if (context.proxyHost !== LOOPBACK) throw new Error("invalid-mirrored-proxy-host");
  } else if (!isPrivateIpv4(context.proxyHost)) {
    throw new Error("invalid-nat-proxy-host");
  }
  return ["clash", context.proxyHost, String(context.proxyPort)];
}

/** Converts a main-process-created context into the only endpoint manager.sh may receive. */
export function managerProxyEndpoint(
  requestedMode: SetupNetworkMode,
  context: ManagedWslNetworkContext,
): Readonly<ManagerProxyEndpoint> {
  if (requestedMode === "direct") {
    if (context.mode !== "direct") throw new Error("setup-network-context-mode-mismatch");
    return Object.freeze({ host: "none", port: 0 });
  }
  if (context.mode !== "clash") throw new Error("setup-network-context-mode-mismatch");
  // Reuse the strict topology, address and port validation used by the setup runtime.
  managedWslNetworkArguments(context);
  return Object.freeze({ host: context.proxyHost, port: context.proxyPort });
}

function classifyHttpsError(error: unknown): SetupNetworkFailureCode {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"].includes(code)) {
    return "network-tls-failed";
  }
  if (/TLS|SSL|CERT/i.test(code) || (error instanceof Error && /TLS|SSL|certificate/i.test(error.message))) {
    return "network-tls-failed";
  }
  return "network-tcp-failed";
}

function requestHead(url: string, accepted: ReadonlySet<number>): Promise<DirectNetworkProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: DirectNetworkProbeResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const request = https.request(url, {
      method: "HEAD",
      headers: { "user-agent": "Sub2API-Desktop-Setup/0.6" },
      rejectUnauthorized: true,
      timeout: 8_000,
    }, (response) => {
      response.resume();
      finish({ ready: accepted.has(response.statusCode ?? 0), failureCode: null });
    });
    request.once("timeout", () => {
      request.destroy();
      finish({ ready: false, failureCode: "network-tcp-failed" });
    });
    request.once("error", (error) => finish({ ready: false, failureCode: classifyHttpsError(error) }));
    request.end();
  });
}

export async function probeDirectOfficialNetwork(): Promise<DirectNetworkProbeResult> {
  try {
    await Promise.all([
      dns.lookup("registry-1.docker.io", { family: 4 }),
      dns.lookup("github.com", { family: 4 }),
    ]);
  } catch {
    return { ready: false, failureCode: "network-dns-failed" };
  }
  const registry = await requestHead("https://registry-1.docker.io/v2/", new Set([200, 401]));
  if (!registry.ready) {
    return {
      ready: false,
      failureCode: registry.failureCode ?? "network-docker-registry-unreachable",
    };
  }
  const github = await requestHead("https://github.com/Wei-Shaw/sub2api", new Set([200, 301, 302]));
  if (!github.ready) {
    return {
      ready: false,
      failureCode: github.failureCode ?? "network-github-unreachable",
    };
  }
  return { ready: true, failureCode: null };
}

function probeLoopbackPort(host: "127.0.0.1", targetPort: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port: targetPort });
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ready);
    };
    socket.setTimeout(1_000);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export class NodeSetupNetworkCommandRunner implements SetupNetworkCommandRunner {
  run(request: SetupNetworkCommandRequest): Promise<SetupNetworkCommandResult> {
    return new Promise((resolve) => {
      const child = spawn("wsl.exe", [...request.arguments], {
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let settled = false;
      let timedOut = false;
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
        if (bytes >= 64 * 1024) return;
        const accepted = chunk.subarray(0, 64 * 1024 - bytes);
        chunks.push(accepted);
        bytes += accepted.length;
      });
      child.once("error", () => finish(127));
      child.once("close", (code) => finish(code ?? 1));
    });
  }
}

export class SetupNetworkController {
  private readonly runner: SetupNetworkCommandRunner;
  private readonly directProbe: () => Promise<DirectNetworkProbeResult>;
  private readonly portProbe: (host: "127.0.0.1", port: number) => Promise<boolean>;
  private readonly networkInterfaces: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  private readonly createServer: typeof net.createServer;
  private readonly connect: typeof net.createConnection;
  private bridge: net.Server | null = null;
  private bridgeKey = "";
  private readonly connections = new Set<net.Socket>();

  constructor(options: SetupNetworkControllerOptions = {}) {
    this.runner = options.runner ?? new NodeSetupNetworkCommandRunner();
    this.directProbe = options.directProbe ?? probeDirectOfficialNetwork;
    this.portProbe = options.portProbe ?? probeLoopbackPort;
    this.networkInterfaces = options.networkInterfaces ?? os.networkInterfaces;
    this.createServer = options.createServer ?? net.createServer;
    this.connect = options.connect ?? net.createConnection;
  }

  async selectInitialMode(configuration: SetupNetworkConfiguration): Promise<SetupNetworkSelection> {
    this.validateConfiguration(configuration);
    if (configuration.mode === "clash") {
      return { requestedMode: "clash", effectiveMode: "clash", automaticFallback: false, directFailureCode: null };
    }
    const direct = await this.directProbe().catch(() => ({ ready: false, failureCode: "network-tcp-failed" as const }));
    if (direct.ready) {
      return { requestedMode: "direct", effectiveMode: "direct", automaticFallback: false, directFailureCode: null };
    }
    const clashReachable = await this.portProbe(LOOPBACK, configuration.proxyPort).catch(() => false);
    return {
      requestedMode: "direct",
      effectiveMode: clashReachable ? "clash" : "direct",
      automaticFallback: clashReachable,
      directFailureCode: direct.failureCode ?? "network-tcp-failed",
    };
  }

  async resolve(distro: ManagedDistroId, configuration: SetupNetworkConfiguration): Promise<ManagedWslNetworkContext> {
    const wslName = MANAGED_DISTROS[distro]?.wslName;
    if (!wslName) throw new Error("unsupported-managed-distro");
    return this.resolveWslName(wslName, configuration);
  }

  /** Supports maintained existing-WSL mode without accepting shell fragments. */
  async resolveWslName(wslName: string, configuration: SetupNetworkConfiguration): Promise<ManagedWslNetworkContext> {
    this.validateConfiguration(configuration);
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(wslName)) throw new Error("invalid-wsl-distro-name");
    if (configuration.mode === "direct") {
      await this.stop();
      return Object.freeze({ mode: "direct" });
    }
    if (!(await this.portProbe(LOOPBACK, configuration.proxyPort).catch(() => false))) {
      throw new SetupNetworkError("network-proxy-port-unreachable");
    }
    const topologyResult = await this.runner.run({
      arguments: ["-d", wslName, "--", "wslinfo", "--networking-mode"],
      timeoutMs: 10_000,
    });
    const topology = topologyResult.exitCode === 0 ? parseWslNetworkingMode(topologyResult.stdout) : null;
    if (topology === "mirrored") {
      await this.stop();
      return Object.freeze({ mode: "clash", topology: "mirrored", proxyHost: LOOPBACK, proxyPort: configuration.proxyPort });
    }
    if (topologyResult.exitCode === 0 && topology === null) {
      throw new SetupNetworkError("network-wsl-topology-unsupported");
    }
    const route = await this.runner.run({
      arguments: ["-d", wslName, "-u", "root", "--", "ip", "-4", "route", "show", "default"],
      timeoutMs: 10_000,
    });
    if (route.exitCode !== 0 || route.timedOut) throw new SetupNetworkError("network-wsl-topology-unavailable");
    const gateway = parseWslDefaultGateway(route.stdout);
    if (!gateway) throw new SetupNetworkError("network-wsl-gateway-invalid");
    if (!verifiedWslInterfaceAddress(gateway, this.networkInterfaces())) {
      throw new SetupNetworkError("network-wsl-interface-unverified");
    }
    await this.ensureNatBridge(gateway, configuration.relayPort, configuration.proxyPort);
    return Object.freeze({ mode: "clash", topology: "nat", proxyHost: gateway, proxyPort: configuration.relayPort });
  }

  /** @deprecated Use resolveWslName. Kept for 0.6.0 preview source compatibility. */
  async resolveDistroName(wslName: string, configuration: SetupNetworkConfiguration): Promise<ManagedWslNetworkContext> {
    return this.resolveWslName(wslName, configuration);
  }

  async fallbackAfterDirectFailure(
    distro: ManagedDistroId,
    configuration: SetupNetworkConfiguration,
  ): Promise<ManagedWslNetworkContext | null> {
    this.validateConfiguration(configuration);
    if (!(await this.portProbe(LOOPBACK, configuration.proxyPort).catch(() => false))) return null;
    return this.resolve(distro, { ...configuration, mode: "clash" });
  }

  async stop(): Promise<void> {
    const server = this.bridge;
    this.bridge = null;
    this.bridgeKey = "";
    for (const socket of this.connections) socket.destroy();
    this.connections.clear();
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve())).catch(() => undefined);
  }

  private validateConfiguration(configuration: SetupNetworkConfiguration): void {
    if (configuration.mode !== "direct" && configuration.mode !== "clash") throw new Error("invalid-setup-network-mode");
    port(configuration.proxyPort);
    port(configuration.relayPort);
  }

  private async ensureNatBridge(host: string, relayPort: number, clashPort: number): Promise<void> {
    const key = `${host}:${relayPort}->${LOOPBACK}:${clashPort}`;
    if (this.bridge && this.bridgeKey === key) return;
    await this.stop();
    const server = this.createServer({ allowHalfOpen: false }, (downstream) => {
      if (this.connections.size >= MAX_RELAY_CONNECTIONS) {
        downstream.destroy();
        return;
      }
      const upstream = this.connect({ host: LOOPBACK, port: clashPort });
      this.connections.add(downstream);
      this.connections.add(upstream);
      const closePair = () => {
        downstream.destroy();
        upstream.destroy();
        this.connections.delete(downstream);
        this.connections.delete(upstream);
      };
      downstream.setTimeout(RELAY_SOCKET_TIMEOUT_MS, closePair);
      upstream.setTimeout(RELAY_SOCKET_TIMEOUT_MS, closePair);
      downstream.once("error", closePair);
      upstream.once("error", closePair);
      downstream.once("close", () => this.connections.delete(downstream));
      upstream.once("close", () => this.connections.delete(upstream));
      downstream.pipe(upstream);
      upstream.pipe(downstream);
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        reject(new SetupNetworkError(error.code === "EADDRINUSE" ? "network-relay-port-in-use" : "network-relay-start-failed"));
      };
      const onListening = () => {
        server.off("error", onError);
        server.on("error", () => void this.stop().catch(() => undefined));
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen({ host, port: relayPort, exclusive: true });
    }).catch((error) => {
      try { server.close(); } catch { /* The listener never became active. */ }
      throw error;
    });
    server.unref();
    this.bridge = server;
    this.bridgeKey = key;
  }
}
