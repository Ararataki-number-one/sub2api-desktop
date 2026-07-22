import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const module = await import(pathToFileURL(path.join(compiledRoot, "setup-network.js")).href);
const {
  SetupNetworkController,
  isPrivateIpv4,
  managerProxyEndpoint,
  managedWslNetworkArguments,
  parseWslDefaultGateway,
  parseWslNetworkingMode,
  verifiedWslInterfaceAddress,
} = module;

test("manager proxy endpoint is derived only from a validated main-process context", () => {
  assert.deepEqual(managerProxyEndpoint("direct", { mode: "direct" }), { host: "none", port: 0 });
  assert.deepEqual(
    managerProxyEndpoint("clash", { mode: "clash", topology: "mirrored", proxyHost: "127.0.0.1", proxyPort: 7897 }),
    { host: "127.0.0.1", port: 7897 },
  );
  assert.deepEqual(
    managerProxyEndpoint("clash", { mode: "clash", topology: "nat", proxyHost: "172.22.64.1", proxyPort: 17897 }),
    { host: "172.22.64.1", port: 17897 },
  );
  assert.throws(() => managerProxyEndpoint("clash", { mode: "direct" }), /context/i);
  assert.throws(
    () => managerProxyEndpoint("clash", { mode: "clash", topology: "nat", proxyHost: "8.8.8.8", proxyPort: 17897 }),
    /nat/i,
  );
});

test("setup network parsers accept only known topology and one RFC1918 gateway", () => {
  assert.equal(parseWslNetworkingMode("mirrored\n"), "mirrored");
  assert.equal(parseWslNetworkingMode("nat\n"), "nat");
  assert.equal(parseWslNetworkingMode("virtioproxy\n"), null);
  assert.equal(parseWslDefaultGateway("default via 172.22.64.1 dev eth0\n"), "172.22.64.1");
  assert.equal(parseWslDefaultGateway("default via 8.8.8.8 dev eth0\n"), null);
  assert.equal(parseWslDefaultGateway("default via 172.22.64.1 dev eth0\ndefault via 172.22.64.2 dev eth1\n"), null);
  assert.equal(isPrivateIpv4("10.0.0.1"), true);
  assert.equal(isPrivateIpv4("172.31.255.254"), true);
  assert.equal(isPrivateIpv4("192.168.50.1"), true);
  assert.equal(isPrivateIpv4("127.0.0.1"), false);
  assert.equal(isPrivateIpv4("203.0.113.1"), false);
});

test("network context serialization rejects non-loopback mirrored and public NAT endpoints", () => {
  assert.deepEqual(managedWslNetworkArguments({ mode: "direct" }), ["direct", "none", "0"]);
  assert.deepEqual(managedWslNetworkArguments({ mode: "clash", topology: "mirrored", proxyHost: "127.0.0.1", proxyPort: 7897 }), ["clash", "127.0.0.1", "7897"]);
  assert.deepEqual(managedWslNetworkArguments({ mode: "clash", topology: "nat", proxyHost: "172.20.16.1", proxyPort: 17897 }), ["clash", "172.20.16.1", "17897"]);
  assert.throws(() => managedWslNetworkArguments({ mode: "clash", topology: "mirrored", proxyHost: "localhost", proxyPort: 7897 }), /mirrored/);
  assert.throws(() => managedWslNetworkArguments({ mode: "clash", topology: "nat", proxyHost: "8.8.8.8", proxyPort: 17897 }), /nat/);
});

test("default direct mode falls back only when the validated local Clash port is reachable", async () => {
  const unavailable = new SetupNetworkController({
    directProbe: async () => ({ ready: false, failureCode: "network-dns-failed" }),
    portProbe: async (host, port) => host === "127.0.0.1" && port === 7897,
  });
  assert.deepEqual(await unavailable.selectInitialMode({ mode: "direct", proxyPort: 7897, relayPort: 17897 }), {
    requestedMode: "direct",
    effectiveMode: "clash",
    automaticFallback: true,
    directFailureCode: "network-dns-failed",
  });

  const noProxy = new SetupNetworkController({
    directProbe: async () => ({ ready: false, failureCode: "network-tls-failed" }),
    portProbe: async () => false,
  });
  assert.deepEqual(await noProxy.selectInitialMode({ mode: "direct", proxyPort: 7897, relayPort: 17897 }), {
    requestedMode: "direct",
    effectiveMode: "direct",
    automaticFallback: false,
    directFailureCode: "network-tls-failed",
  });
});

test("explicit Clash checks the Windows loopback port before invoking WSL", async () => {
  let commands = 0;
  const controller = new SetupNetworkController({
    portProbe: async (host) => {
      assert.equal(host, "127.0.0.1");
      return false;
    },
    runner: { run: async () => { commands += 1; throw new Error("must not run"); } },
  });
  await assert.rejects(
    () => controller.resolve("ubuntu-24.04", { mode: "clash", proxyPort: 7897, relayPort: 17897 }),
    (error) => error.code === "network-proxy-port-unreachable",
  );
  assert.equal(commands, 0);
});

test("mirrored WSL uses Windows loopback and never starts a relay listener", async () => {
  let created = false;
  const controller = new SetupNetworkController({
    portProbe: async () => true,
    runner: { run: async () => ({ exitCode: 0, stdout: "mirrored\n", timedOut: false }) },
    createServer: () => { created = true; throw new Error("must not create relay"); },
  });
  assert.deepEqual(await controller.resolve("ubuntu-24.04", { mode: "clash", proxyPort: 7897, relayPort: 17897 }), {
    mode: "clash",
    topology: "mirrored",
    proxyHost: "127.0.0.1",
    proxyPort: 7897,
  });
  assert.equal(created, false);
});

test("NAT relay binds only the unique verified WSL private interface and targets loopback Clash", async () => {
  const commands = [];
  let listenOptions = null;
  let connectOptions = null;
  let connectionHandler = null;
  class FakeServer extends EventEmitter {
    listen(options) { listenOptions = options; queueMicrotask(() => this.emit("listening")); }
    close(callback) { callback?.(); }
    unref() {}
  }
  class FakeSocket extends EventEmitter {
    destroy() {}
    setTimeout() {}
    pipe() { return this; }
  }
  const controller = new SetupNetworkController({
    portProbe: async () => true,
    runner: { run: async (request) => {
      commands.push(request.arguments);
      return commands.length === 1
        ? { exitCode: 127, stdout: "", timedOut: false }
        : { exitCode: 0, stdout: "default via 172.22.64.1 dev eth0 proto kernel\n", timedOut: false };
    } },
    networkInterfaces: () => ({
      "vEthernet (WSL (Hyper-V firewall))": [{ address: "172.22.64.1", netmask: "255.255.240.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "172.22.64.1/20" }],
      Ethernet: [{ address: "192.168.1.10", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:01", internal: false, cidr: "192.168.1.10/24" }],
    }),
    createServer: (_options, handler) => { connectionHandler = handler; return new FakeServer(); },
    connect: (options) => { connectOptions = options; return new FakeSocket(); },
  });
  assert.equal(verifiedWslInterfaceAddress("172.22.64.1", {
    "vEthernet (WSL)": [{ address: "172.22.64.1", netmask: "255.255.240.0", family: "IPv4", mac: "", internal: false, cidr: "172.22.64.1/20" }],
  }), true);
  const context = await controller.resolve("ubuntu-24.04", { mode: "clash", proxyPort: 7897, relayPort: 17897 });
  assert.deepEqual(context, { mode: "clash", topology: "nat", proxyHost: "172.22.64.1", proxyPort: 17897 });
  assert.deepEqual(listenOptions, { host: "172.22.64.1", port: 17897, exclusive: true });
  assert.deepEqual(commands, [
    ["-d", "Ubuntu-24.04", "--", "wslinfo", "--networking-mode"],
    ["-d", "Ubuntu-24.04", "-u", "root", "--", "ip", "-4", "route", "show", "default"],
  ]);
  assert.equal(typeof connectionHandler, "function");
  connectionHandler(new FakeSocket());
  assert.deepEqual(connectOptions, { host: "127.0.0.1", port: 7897 });
  await controller.stop();
});

test("NAT resolution rejects a private route that is not a local WSL or Hyper-V interface", async () => {
  const controller = new SetupNetworkController({
    portProbe: async () => true,
    runner: { run: async (request) => request.arguments.includes("wslinfo")
      ? { exitCode: 127, stdout: "", timedOut: false }
      : { exitCode: 0, stdout: "default via 192.168.1.1 dev eth0\n", timedOut: false } },
    networkInterfaces: () => ({
      Ethernet: [{ address: "192.168.1.1", netmask: "255.255.255.0", family: "IPv4", mac: "", internal: false, cidr: "192.168.1.1/24" }],
    }),
  });
  await assert.rejects(
    () => controller.resolve("ubuntu-24.04", { mode: "clash", proxyPort: 7897, relayPort: 17897 }),
    (error) => error.code === "network-wsl-interface-unverified",
  );
});
