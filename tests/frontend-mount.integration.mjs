import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(testDirectory, "..");
const testRoot = path.join(testDirectory, `.frontend-mount-${process.pid}`);
const testDistro = "Frontend-Mount-Test";
const mountDelayMs = 12_000;

async function loadPlaywrightChromium() {
  const configured = process.env.SUB2API_DESKTOP_PLAYWRIGHT_MODULE?.trim();
  const configuredSpecifier = configured?.startsWith("file:")
    ? configured
    : configured && path.isAbsolute(configured)
      ? pathToFileURL(configured).href
      : configured;
  const specifiers = configuredSpecifier ? [configuredSpecifier] : ["playwright-core", "playwright"];
  let lastError;
  for (const specifier of specifiers) {
    try {
      const module = await import(specifier);
      if (!module.chromium) throw new Error("module does not export chromium");
      return module.chromium;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `Playwright Chromium is required for the frontend mount integration test. `
    + `Install project dependencies or set SUB2API_DESKTOP_PLAYWRIGHT_MODULE. `
    + `(${lastError?.message || "module unavailable"})`,
  );
}

const chromium = await loadPlaywrightChromium();
const packagedExecutableValue = process.env.SUB2API_DESKTOP_TEST_EXECUTABLE?.trim();
const electronPackage = path.join(project, "node_modules", "electron");
const electronExecutable = packagedExecutableValue
  ? ""
  : (await fs.readFile(path.join(electronPackage, "path.txt"), "utf8")).trim();
const electronPath = packagedExecutableValue
  ? path.resolve(project, packagedExecutableValue)
  : path.join(electronPackage, "dist", electronExecutable);

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function progress(stage) {
  process.stderr.write(`[frontend-mount] ${stage}\n`);
}

async function startFrontendFixture() {
  const sockets = new Set();
  let documentRequests = 0;
  let moduleRequests = 0;
  let healthRequests = 0;
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url || "/", "http://127.0.0.1");
    if (requestUrl.pathname === "/health") {
      healthRequests += 1;
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end('{"status":"ok"}');
      return;
    }
    if (requestUrl.pathname === "/admin/ops") {
      documentRequests += 1;
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; frame-src 'self'",
        "cache-control": "no-store",
      });
      response.end(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Isolated frontend mount fixture</title>
  </head>
  <body>
    <main id="app"></main>
    <script type="module" src="/assets/frontend-mount.js"></script>
  </body>
</html>`);
      return;
    }
    if (requestUrl.pathname === "/assets/frontend-mount.js") {
      moduleRequests += 1;
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(`
        const root = document.getElementById("app");
        const startedAt = performance.now();
        const mountAt = startedAt + ${mountDelayMs};
        let timer = null;
        let mounted = false;

        document.documentElement.dataset.fixtureModuleStarted = "true";
        document.documentElement.dataset.initialVisibility = document.visibilityState;
        document.documentElement.dataset.initialAppChildren = String(root?.childElementCount ?? -1);
        window.addEventListener("load", () => {
          document.documentElement.dataset.windowLoadObserved = "true";
        });

        const recordRunnableVisibility = () => {
          if (
            document.visibilityState === "visible"
            && !document.documentElement.dataset.firstRunnableElapsedMs
          ) {
            document.documentElement.dataset.firstRunnableElapsedMs = String(
              Math.round(performance.now() - startedAt),
            );
          }
        };
        const tryMount = () => {
          if (mounted || !root) return;
          recordRunnableVisibility();
          const remaining = mountAt - performance.now();
          if (remaining > 0) {
            clearTimeout(timer);
            timer = setTimeout(tryMount, Math.ceil(remaining));
            return;
          }
          if (document.visibilityState !== "visible") {
            document.documentElement.dataset.waitingForVisibility = "true";
            return;
          }

          mounted = true;
          document.documentElement.dataset.visibilityAtMount = document.visibilityState;
          document.documentElement.dataset.mountElapsedMs = String(Math.round(performance.now() - startedAt));
          const panel = document.createElement("section");
          panel.id = "mounted-panel";
          panel.textContent = "Frontend mounted after the visibility gate";
          root.replaceChildren(panel);
          document.documentElement.dataset.frontendMounted = "true";
        };

        document.addEventListener("visibilitychange", () => {
          recordRunnableVisibility();
          tryMount();
        });
        recordRunnableVisibility();
        timer = setTimeout(tryMount, ${mountDelayMs});
        tryMount();
      `);
      return;
    }
    response.writeHead(404, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end("not found");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    counts: () => ({ documentRequests, moduleRequests, healthRequests }),
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.race([
        new Promise((resolve) => server.close(() => resolve())),
        delay(5_000).then(() => {
          throw new Error("Timed out closing the isolated frontend fixture");
        }),
      ]);
    },
  };
}

function requestCdp(origin, pathname, timeoutMs = 5_000) {
  const target = new URL(pathname, origin);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    const request = http.get({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      agent: false,
      headers: { connection: "close" },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => finish(null, {
        status: response.statusCode ?? 0,
        body,
      }));
      response.on("error", (error) => finish(error));
    });
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error("Electron CDP HTTP request timed out"));
    });
    request.on("error", (error) => finish(error));
  });
}

function waitForCdpEndpoint(child, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    const finish = (error, endpoint) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onData);
      child.off("error", onError);
      child.off("exit", onExit);
      if (error) reject(error);
      else resolve(endpoint);
    };
    const onData = (chunk) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-16 * 1024);
      const match = output.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
      if (match) finish(null, match[1]);
    };
    const onError = (error) => finish(error);
    const onExit = (code, signal) => finish(new Error(
      `Electron exited before exposing its local CDP endpoint (code=${code}, signal=${signal})`,
    ));
    const timeout = setTimeout(
      () => finish(new Error("Timed out waiting for Electron's local CDP endpoint")),
      timeoutMs,
    );
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}

async function prepareCdpTargets(origin, requiredUrlPrefix, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let blankFreePolls = 0;
  while (Date.now() < deadline) {
    let targets;
    try {
      const response = await requestCdp(origin, "/json/list");
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Electron CDP target list returned HTTP ${response.status}`);
      }
      targets = JSON.parse(response.body);
      if (!Array.isArray(targets)) throw new Error("Electron CDP target list has an invalid shape");
    } catch {
      await delay(100);
      continue;
    }
    const rendererReady = targets.some((target) =>
      target?.type === "page"
      && typeof target.url === "string"
      && target.url.startsWith("file:")
      && target.url.endsWith("/dist-renderer/index.html"),
    );
    const serviceReady = targets.some((target) =>
      target?.type === "page"
      && typeof target.url === "string"
      && target.url.startsWith(requiredUrlPrefix),
    );
    if (!rendererReady || !serviceReady) {
      blankFreePolls = 0;
      await delay(100);
      continue;
    }
    const blankTargets = targets.filter((target) =>
      target?.type === "page"
      && typeof target.id === "string"
      && (target.url === "" || target.url === "about:blank"),
    );
    for (const target of blankTargets) {
      await requestCdp(origin, `/json/close/${encodeURIComponent(target.id)}`).catch(() => undefined);
    }
    if (blankTargets.length > 0) {
      blankFreePolls = 0;
      await delay(100);
      continue;
    }
    blankFreePolls += 1;
    if (blankFreePolls >= 5) return;
    await delay(100);
  }
  throw new Error("Timed out preparing isolated Electron CDP targets");
}

async function waitForDesktopWindow(browser, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        const ready = await page.evaluate(() => typeof window.sub2apiDesktop?.bootstrap === "function")
          .catch(() => false);
        if (ready) return page;
      }
    }
    await delay(100);
  }
  throw new Error("Timed out waiting for the Sub2API Desktop renderer over CDP");
}

async function waitForServiceWindow(browser, urlPrefix, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (page.url().startsWith(urlPrefix)) return page;
      }
    }
    await delay(100);
  }
  throw new Error("Timed out waiting for the isolated service view over CDP");
}

async function waitForStableReadyState(window, timeoutMs = 40_000, stableMs = 1_500) {
  const deadline = Date.now() + timeoutMs;
  let stableSince = null;
  let latest = null;
  while (Date.now() < deadline) {
    latest = await window.evaluate(() => window.sub2apiDesktop.bootstrap());
    const ready = latest.status.phase === "ready"
      && latest.status.serviceReady
      && latest.serviceVisible
      && latest.webSurface.state === "ready"
      && latest.webSurface.failureCode === null
      && latest.webSurface.recoveryAttempt === 0;
    if (ready) {
      stableSince ??= Date.now();
      if (Date.now() - stableSince >= stableMs) return latest;
    } else {
      stableSince = null;
    }
    await delay(100);
  }
  throw new Error(
    `Timed out waiting for a stable visible frontend state: ${JSON.stringify({
      phase: latest?.status?.phase,
      serviceReady: latest?.status?.serviceReady,
      serviceVisible: latest?.serviceVisible,
      webSurface: latest?.webSurface,
    })}`,
  );
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await Promise.race([exited, delay(5_000)]);
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    await execFileAsync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      timeout: 10_000,
    }).catch(() => undefined);
  } else {
    child.kill("SIGKILL");
  }
  await Promise.race([exited, delay(5_000)]);
}

async function launchIsolatedClient(settings, serviceUrl) {
  const userData = path.join(testRoot, "user-data");
  const commandQuarantine = path.join(testRoot, "command-quarantine");
  await fs.mkdir(userData, { recursive: true });
  await fs.mkdir(commandQuarantine, { recursive: true });
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify(settings, null, 2), "utf8");
  const env = {
    ...process.env,
    PATH: commandQuarantine,
    Path: commandQuarantine,
    SUB2API_DESKTOP_SAFE_TEST: "1",
    SUB2API_DESKTOP_SAFE_TEST_SERVICE_READY: "1",
    SUB2API_DESKTOP_TEST_USER_DATA: userData,
    SUB2API_TEST_DISTRO: testDistro,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    ...(packagedExecutableValue ? [] : [project]),
  ];
  const child = spawn(electronPath, args, {
    cwd: project,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let browser;
  try {
    const endpoint = await waitForCdpEndpoint(child);
    const endpointUrl = new URL(endpoint);
    const cdpOrigin = `http://${endpointUrl.host}`;
    await delay(750);
    await prepareCdpTargets(cdpOrigin, serviceUrl);
    browser = await chromium.connectOverCDP(endpoint, { timeout: 120_000 });
    const window = await waitForDesktopWindow(browser);
    return {
      browser,
      child,
      userData,
      window,
      commandQuarantine,
      async closeNormally() {
        const exited = new Promise((resolve) => child.once("exit", () => resolve(true)));
        await window.evaluate(() => window.sub2apiDesktop.safeTestCloseWindow());
        const exitedNormally = child.exitCode !== null || child.signalCode !== null
          ? true
          : await Promise.race([exited, delay(15_000).then(() => false)]);
        await Promise.race([browser.close().catch(() => undefined), delay(3_000)]);
        if (!exitedNormally) await stopChild(child);
        return exitedNormally;
      },
      async close() {
        await Promise.race([browser.close().catch(() => undefined), delay(3_000)]);
        await stopChild(child);
      },
    };
  } catch (error) {
    await browser?.close().catch(() => undefined);
    await stopChild(child);
    throw error;
  }
}

async function automaticDiagnosticDirectories(userData) {
  const entries = await fs.readdir(path.join(userData, "diagnostics"), {
    withFileTypes: true,
  }).catch(() => []);
  return entries
    .filter((entry) =>
      entry.isDirectory()
      && /^Sub2API-Desktop-Support-\d{8}-\d{6}Z-[0-9a-f]{6}$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
}

let fixture;
let client;
let closedNormally = false;
let testFailure = null;

try {
  progress("starting isolated delayed-mount frontend");
  fixture = await startFrontendFixture();
  const serviceUrl = `${fixture.origin}/admin/ops`;
  const apiGatewayPort = fixture.port === 18080 ? 18081 : 18080;
  const settings = {
    schemaVersion: 6,
    setupComplete: true,
    setupMode: "existing-wsl",
    managedDistroClaimState: "unclaimed",
    managedDistroInstallId: "",
    managedDistroRegistrationId: "",
    distro: testDistro,
    projectDir: "~/sub2api-deploy",
    serviceUrl,
    servicePort: fixture.port,
    apiGatewayEnabled: false,
    apiGatewayPort,
    networkMode: "direct",
    proxyPort: 7897,
    relayPort: 17897,
    autoStart: false,
    autoLaunchClash: false,
    clashPath: "",
    autoCheckUpdates: false,
    aggregateRequestDiagnostics: true,
    updateManifestUrl: "",
  };

  progress("launching Electron with quarantined external commands");
  client = await launchIsolatedClient(settings, serviceUrl);
  try {
    assert.equal(path.resolve(client.userData).startsWith(path.resolve(testRoot) + path.sep), true);
    const bootstrap = await client.window.evaluate(() => window.sub2apiDesktop.bootstrap());
    assert.equal(bootstrap.safeTestMode, true);
    assert.equal(bootstrap.status.serviceReady, true);
    assert.equal(bootstrap.status.phase, "ready");

    const servicePage = await waitForServiceWindow(client.browser, serviceUrl);
    await servicePage.waitForFunction(
      () => document.documentElement.dataset.fixtureModuleStarted === "true",
      null,
      { timeout: 5_000 },
    );
    const initial = await servicePage.evaluate(() => ({
      childCount: document.querySelector("#app")?.childElementCount ?? -1,
      fixtureRecordedChildCount: document.documentElement.dataset.initialAppChildren,
      moduleStarted: document.documentElement.dataset.fixtureModuleStarted === "true",
      mounted: document.documentElement.dataset.frontendMounted === "true",
    }));
    assert.equal(initial.moduleStarted, true);
    assert.equal(initial.childCount, 0);
    assert.equal(initial.fixtureRecordedChildCount, "0");
    assert.equal(initial.mounted, false);

    progress("waiting for the delayed frontend to mount from a runnable visibility state");
    await servicePage.waitForFunction(
      () => document.documentElement.dataset.frontendMounted === "true",
      null,
      { timeout: 35_000 },
    );
    const mountedGeometry = await servicePage.evaluate(() => {
      const root = document.querySelector("#app");
      const panel = document.querySelector("#mounted-panel");
      const rootRect = root?.getBoundingClientRect();
      const panelRect = panel?.getBoundingClientRect();
      return {
        visibilityState: document.visibilityState,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        rootChildren: root?.childElementCount ?? -1,
        rootWidth: Math.round(rootRect?.width ?? -1),
        rootHeight: Math.round(rootRect?.height ?? -1),
        panelWidth: Math.round(panelRect?.width ?? -1),
        panelHeight: Math.round(panelRect?.height ?? -1),
      };
    });
    progress(`mounted geometry ${JSON.stringify(mountedGeometry)}`);
    const finalBootstrap = await waitForStableReadyState(client.window);
    const finalPage = await servicePage.evaluate(() => ({
      childCount: document.querySelector("#app")?.childElementCount ?? -1,
      mounted: document.documentElement.dataset.frontendMounted === "true",
      firstRunnableElapsedMs: Number(document.documentElement.dataset.firstRunnableElapsedMs),
      mountElapsedMs: Number(document.documentElement.dataset.mountElapsedMs),
      visibilityAtMount: document.documentElement.dataset.visibilityAtMount || "",
      visibilityState: document.visibilityState,
    }));
    const counts = fixture.counts();
    assert.equal(finalBootstrap.safeTestMode, true);
    assert.equal(finalBootstrap.status.phase, "ready");
    assert.equal(finalBootstrap.status.serviceReady, true);
    assert.equal(finalBootstrap.webSurface.state, "ready");
    assert.equal(finalBootstrap.webSurface.failureCode, null);
    assert.equal(finalBootstrap.webSurface.recoveryAttempt, 0);
    assert.equal(finalBootstrap.serviceVisible, true);
    assert.equal(finalPage.mounted, true);
    assert.equal(finalPage.childCount, 1);
    assert.equal(finalPage.visibilityAtMount, "visible");
    assert.equal(finalPage.visibilityState, "visible");
    assert.ok(
      Number.isFinite(finalPage.firstRunnableElapsedMs)
      && finalPage.firstRunnableElapsedMs >= 0
      && finalPage.firstRunnableElapsedMs <= finalPage.mountElapsedMs,
      `frontend did not observe a runnable visibility state before mount: ${JSON.stringify(finalPage)}`,
    );
    assert.ok(
      Number.isFinite(finalPage.mountElapsedMs)
      && finalPage.mountElapsedMs >= mountDelayMs - 250
      && finalPage.mountElapsedMs <= mountDelayMs + 5_000,
      `frontend mounted outside the expected delay window: ${finalPage.mountElapsedMs}`,
    );
    assert.ok(counts.healthRequests >= 1, JSON.stringify(counts));
    assert.equal(counts.documentRequests, 1, JSON.stringify(counts));
    assert.equal(counts.moduleRequests, 1, JSON.stringify(counts));
    assert.deepEqual(await fs.readdir(client.commandQuarantine), []);

    progress("closing through the normal safe-test window path");
    assert.equal(await client.closeNormally(), true);
    closedNormally = true;
  } catch (error) {
    testFailure = error;
  } finally {
    if (!closedNormally) {
      closedNormally = await client.closeNormally().catch(() => false);
      if (!closedNormally) await client.close();
    }
  }

  const diagnosticDirectories = await automaticDiagnosticDirectories(client.userData);
  if (diagnosticDirectories.length > 0) {
    const diagnosticFailure = new Error(
      `Delayed frontend mount generated automatic diagnostic bundles: ${diagnosticDirectories.join(", ")}`,
    );
    testFailure = testFailure
      ? new AggregateError([testFailure, diagnosticFailure], "Frontend mount integration failed")
      : diagnosticFailure;
  }
  const quarantineEntries = await fs.readdir(client.commandQuarantine);
  if (quarantineEntries.length > 0) {
    const quarantineFailure = new Error(
      `The external-command quarantine was modified: ${quarantineEntries.join(", ")}`,
    );
    testFailure = testFailure
      ? new AggregateError([testFailure, quarantineFailure], "Frontend mount integration failed")
      : quarantineFailure;
  }
  if (testFailure) throw testFailure;

  process.stdout.write(`${JSON.stringify({
    frontendMountVerified: true,
    mountDelayMs,
    visibilityGateVerified: true,
    recoveryAttempt: 0,
    serviceVisible: true,
    automaticDiagnosticBundles: 0,
    safeTestMode: true,
    externalCommandPathQuarantined: true,
  })}\n`);
} finally {
  if (client && !closedNormally && client.child.exitCode === null && client.child.signalCode === null) {
    await client.close().catch(() => undefined);
  }
  await fixture?.close().catch(() => undefined);
  const resolved = path.resolve(testRoot);
  assert.equal(resolved.startsWith(testDirectory + path.sep), true);
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
