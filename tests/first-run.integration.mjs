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
const testRoot = path.join(testDirectory, `.runtime-${process.pid}`);
const testDistro = process.env.SUB2API_TEST_DISTRO?.trim() || "Ubuntu-Test";
const screenshotDirectoryValue = process.env.SUB2API_DESKTOP_SCREENSHOT_DIR?.trim();
const screenshotDirectory = screenshotDirectoryValue
  ? path.resolve(project, screenshotDirectoryValue)
  : "";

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
    `Playwright Chromium is required for the safe Electron integration test. Install project dependencies or set SUB2API_DESKTOP_PLAYWRIGHT_MODULE to its ESM entry point. (${lastError?.message || "module unavailable"})`,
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

async function startSlowSpaServer() {
  const sockets = new Set();
  const slowResponses = new Set();
  let slowRequestObserved = false;
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url || "/", "http://127.0.0.1");
    if (requestUrl.pathname === "/health") {
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end('{"status":"ok"}');
      return;
    }
    if (requestUrl.pathname === "/admin/ops") {
      response.writeHead(302, {
        location: "/admin/ops/view",
        "cache-control": "no-store",
      });
      response.end();
      return;
    }
    if (requestUrl.pathname === "/admin/ops/view") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; frame-src 'self'",
        "cache-control": "no-store",
      });
      response.end(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Safe slow SPA</title></head>
  <body>
    <main id="app"></main>
    <script src="/app.js"></script>
    <img src="/slow.png" alt="">
  </body>
</html>`);
      return;
    }
    if (requestUrl.pathname === "/app.js") {
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(`
        const root = document.getElementById("app");
        for (let index = 0; index < 6; index += 1) {
          const block = document.createElement("div");
          block.textContent = "safe-block-" + index;
          root.appendChild(block);
        }
        document.documentElement.dataset.spaRendered = "true";
        window.addEventListener("load", () => {
          document.documentElement.dataset.windowLoad = "true";
        });
        fetch("/api/ping").then(() => {
          document.documentElement.dataset.apiReady = "true";
        });
      `);
      return;
    }
    if (requestUrl.pathname === "/api/ping") {
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end('{"ok":true}');
      return;
    }
    if (requestUrl.pathname === "/slow.png") {
      slowRequestObserved = true;
      slowResponses.add(response);
      response.on("close", () => slowResponses.delete(response));
      response.writeHead(200, {
        "content-type": "image/png",
        "cache-control": "no-store",
      });
      response.write(Buffer.from([0x89]));
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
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
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    port: address.port,
    slowRequestObserved: () => slowRequestObserved,
    async close() {
      for (const response of slowResponses) response.destroy();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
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

function progress(stage) {
  process.stderr.write(`[safe-integration] ${stage}\n`);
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
    const timeout = setTimeout(() => finish(new Error("Timed out waiting for Electron's local CDP endpoint")), timeoutMs);
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("error", onError);
    child.once("exit", onExit);
  });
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
  throw new Error("Timed out waiting for the isolated Sub2API service view over CDP");
}

async function prepareCdpTargets(origin, timeoutMs = 30_000, requiredUrlPrefix = "") {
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
      // Electron announces the browser socket before its HTTP target list is
      // ready. Keep polling within the bounded preparation window.
      await delay(100);
      continue;
    }
    const rendererReady = targets.some((target) =>
      target?.type === "page"
      && typeof target.url === "string"
      && target.url.startsWith("file:")
      && target.url.endsWith("/dist-renderer/index.html"),
    );
    const requiredTargetReady = !requiredUrlPrefix || targets.some((target) =>
      target?.type === "page"
      && typeof target.url === "string"
      && target.url.startsWith(requiredUrlPrefix),
    );
    if (!rendererReady || !requiredTargetReady) {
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
      try {
        const closed = await requestCdp(origin, `/json/close/${encodeURIComponent(target.id)}`);
        if (closed.status < 200 || closed.status >= 300) {
          throw new Error(`Failed to close isolated blank CDP target ${target.id}`);
        }
      } catch {
        // A target can disappear between /json/list and /json/close. The next
        // bounded poll will confirm whether any blank target remains.
      }
    }
    if (blankTargets.length > 0) {
      blankFreePolls = 0;
      await delay(100);
      continue;
    }
    // Electron may create its default blank target just after the first
    // renderer target becomes visible. Require a short stable blank-free
    // window before handing the endpoint to Playwright.
    blankFreePolls += 1;
    if (blankFreePolls >= 5) return;
    await delay(100);
  }
  throw new Error("Timed out preparing Electron's isolated CDP targets");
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

async function launchWithUserData(name, settings, options = {}) {
  progress(`${name}: preparing isolated user data`);
  const userData = path.join(testRoot, name);
  await fs.mkdir(userData, { recursive: true });
  if (settings) await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify(settings, null, 2), "utf8");
  const env = {
    ...process.env,
    ...(options.extraEnv || {}),
    SUB2API_DESKTOP_SAFE_TEST: "1",
    SUB2API_DESKTOP_TEST_USER_DATA: userData,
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
    progress(`${name}: waiting for Electron CDP`);
    const endpoint = await waitForCdpEndpoint(child);
    const endpointUrl = new URL(endpoint);
    const cdpOrigin = `http://${endpointUrl.host}`;
    // Electron can announce the browser socket before its first page and
    // default blank target have settled. Let that initial target transition
    // finish before polling and closing the isolated blank target.
    await delay(750);
    progress(`${name}: preparing renderer target`);
    await prepareCdpTargets(cdpOrigin, 30_000, options.requiredUrlPrefix || "");
    const versionResponse = await fetch(`${cdpOrigin}/json/version`, { signal: AbortSignal.timeout(5_000) });
    const versionBody = (await versionResponse.text()).slice(0, 512).replace(/\s+/g, " ");
    progress(`${name}: CDP version ${versionResponse.status} ${versionBody}`);
    progress(`${name}: connecting browser`);
    // Use the websocket endpoint captured from Electron's own startup line.
    // The HTTP CDP server can briefly stop answering while its initial blank
    // target is being closed, even though the already-advertised socket is
    // healthy. Connecting directly avoids that startup race.
    browser = await chromium.connectOverCDP(endpoint, { timeout: 120_000 });
    progress(`${name}: waiting for desktop renderer`);
    const window = await waitForDesktopWindow(browser);
    progress(`${name}: desktop renderer ready`);
    return {
      child,
      browser,
      window,
      userData,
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

async function verifyLayout(window, name, viewport) {
  if (viewport) {
    await window.setViewportSize(viewport);
    await delay(100);
  }
  const metrics = await window.evaluate(() => ({
    viewportWidth: document.documentElement.clientWidth,
    contentWidth: document.documentElement.scrollWidth,
    viewportHeight: document.documentElement.clientHeight,
    contentHeight: document.documentElement.scrollHeight,
    overlappingButtons: (() => {
      const buttons = [...document.querySelectorAll("button")]
        .filter((button) => button instanceof HTMLElement && button.offsetParent !== null)
        .map((button) => ({ id: button.id || button.getAttribute("data-tab") || button.textContent?.trim() || "button", rect: button.getBoundingClientRect() }));
      const overlaps = [];
      for (let left = 0; left < buttons.length; left += 1) {
        for (let right = left + 1; right < buttons.length; right += 1) {
          const a = buttons[left];
          const b = buttons[right];
          const width = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
          const height = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
          if (width > 1 && height > 1) overlaps.push(`${a.id}|${b.id}`);
        }
      }
      return overlaps;
    })(),
  }));
  if (viewport) {
    assert.equal(metrics.viewportWidth, viewport.width, `${name} viewport width was not applied`);
    assert.equal(metrics.viewportHeight, viewport.height, `${name} viewport height was not applied`);
  }
  assert.ok(metrics.contentWidth <= metrics.viewportWidth, `${name} has horizontal overflow: ${JSON.stringify(metrics)}`);
  assert.deepEqual(metrics.overlappingButtons, [], `${name} has overlapping controls: ${JSON.stringify(metrics.overlappingButtons)}`);
  if (!screenshotDirectory) return;
  await fs.mkdir(screenshotDirectory, { recursive: true });
  await window.screenshot({ path: path.join(screenshotDirectory, `${name}.png`), fullPage: true });
}

try {
  const fresh = await launchWithUserData("fresh");
  try {
    progress("fresh: reading bootstrap state");
    const state = await fresh.window.evaluate(() => window.sub2apiDesktop.bootstrap());
    assert.equal(state.firstRun, true);
    assert.equal(state.settings.schemaVersion, 6);
    assert.equal(state.settings.setupComplete, false);
    assert.equal(state.settings.setupMode, "managed-wsl");
    assert.equal(state.settings.apiGatewayEnabled, true);
    assert.equal(state.settings.apiGatewayPort, 18080);
    assert.equal(state.settings.networkMode, "direct");
    assert.equal(state.settings.aggregateRequestDiagnostics, true);
    progress("fresh: waiting for setup assistant");
    await fresh.window.waitForSelector("#setup-assistant");
    assert.equal(await fresh.window.locator("#setup-assistant").count(), 1);
    assert.equal(await fresh.window.locator(".setup-step").count(), 6);
    assert.match(await fresh.window.locator("#setup-assistant").innerText(), /检查电脑[\s\S]*准备 WSL[\s\S]*安装 Docker[\s\S]*部署 Sub2API[\s\S]*添加账号[\s\S]*可以使用/);
    progress("fresh: running safe preflight");
    const preflight = await fresh.window.evaluate(
      (settings) => window.sub2apiDesktop.preflight(settings),
      state.settings,
    );
    assert.ok(preflight.checks.every((check) => check.label && check.detail), JSON.stringify(preflight.checks));
    progress("fresh: verifying 800x600 layout");
    await verifyLayout(fresh.window, "first-run-800x600", { width: 800, height: 600 });
    progress("fresh: verifying settings safety gate");
    const saved = await fresh.window.evaluate((settings) => window.sub2apiDesktop.saveSettings({
      ...settings,
      setupComplete: true,
    }), state.settings);
    assert.equal(saved.settings.setupComplete, false);
    assert.equal(saved.settings.schemaVersion, 6);
    assert.equal(saved.settings.aggregateRequestDiagnostics, true);
    assert.equal(saved.startup, null);
    assert.equal(saved.preflight.ready, false);
  } finally {
    progress("fresh: closing isolated client");
    await fresh.close();
  }

  progress("existing: launching migrated-settings client");
  const existing = await launchWithUserData("existing", {
    schemaVersion: 4,
    setupComplete: true,
    distro: testDistro,
    projectDir: "~/sub2api-deploy",
    serviceUrl: "http://localhost:8080/admin/ops",
    networkMode: "clash",
    proxyPort: 7897,
    relayPort: 17897,
    autoStart: false,
    autoLaunchClash: true,
    clashPath: "C:\\Program Files\\Clash Verge\\clash-verge.exe",
    autoCheckUpdates: true,
    updateManifestUrl: "",
  });
  let officialVersion;
  try {
    progress("existing: reading migrated bootstrap state");
    const state = await existing.window.evaluate(() => window.sub2apiDesktop.bootstrap());
    assert.equal(state.firstRun, false);
    assert.equal(state.settings.schemaVersion, 6);
    assert.equal(state.settings.setupComplete, true);
    assert.equal(state.settings.setupMode, "existing-wsl");
    assert.equal(state.settings.apiGatewayEnabled, false);
    assert.equal(state.settings.networkMode, "clash");
    assert.equal(state.settings.aggregateRequestDiagnostics, true);
    assert.equal(state.settings.serviceUrl, "http://127.0.0.1:8080/admin/ops");
    assert.equal(await existing.window.locator("#setup-assistant").count(), 0);
    progress("existing: waiting for settled status");
    await existing.window.waitForFunction(async () => {
      const current = await window.sub2apiDesktop.bootstrap();
      return current.status.phase !== "checking" && current.status.phase !== "starting";
    }, null, { timeout: 60_000 });
    const settled = await existing.window.evaluate(() => window.sub2apiDesktop.bootstrap());
    if (settled.status.phase === "error") {
      await existing.window.waitForSelector(".recovery-card");
      assert.ok(await existing.window.locator('[data-recovery-action="report"]').count() >= 1);
    }
    progress("existing: verifying 1366x768 layout");
    await verifyLayout(existing.window, "existing-settings-1366x768", { width: 1366, height: 768 });
    progress("existing: running safe self-check");
    await existing.window.locator("#selfcheck-button").click();
    await existing.window.waitForSelector(".selfcheck-summary");
    await existing.window.waitForFunction(() => {
      const button = document.querySelector("#selfcheck-quick");
      return button instanceof HTMLButtonElement && !button.disabled;
    }, null, { timeout: 60_000 });
    assert.ok(await existing.window.locator(".selfcheck-row").count() > 0);
    assert.equal(await existing.window.locator(".account-count-grid").count(), 0);
    progress("existing: verifying self-check layout");
    await verifyLayout(existing.window, "selfcheck-1366x768", { width: 1366, height: 768 });
    if (process.env.SUB2API_DESKTOP_CHECK_OFFICIAL === "1") {
      const official = await existing.window.evaluate(() => window.sub2apiDesktop.checkOfficialRelease(true));
      assert.match(official.tag, /^v\d+\.\d+\.\d+$/);
      assert.equal(official.repository, "Wei-Shaw/sub2api");
      assert.equal(official.url, `https://github.com/Wei-Shaw/sub2api/releases/tag/${official.tag}`);
      officialVersion = official.version;
    }
  } finally {
    progress("existing: closing isolated client");
    await existing.close();
  }

  progress("service-dom-ready: starting isolated slow SPA");
  const slowSpa = await startSlowSpaServer();
  let serviceDomReadyVerified = false;
  let normalCloseVerified = false;
  try {
    const serviceUrl = `${slowSpa.origin}/admin/ops`;
    const serviceClient = await launchWithUserData("service-dom-ready", {
      schemaVersion: 6,
      setupComplete: true,
      setupMode: "existing-wsl",
      managedDistroClaimState: "unclaimed",
      managedDistroInstallId: "",
      managedDistroRegistrationId: "",
      distro: testDistro,
      projectDir: "~/sub2api-deploy",
      serviceUrl,
      servicePort: slowSpa.port,
      apiGatewayEnabled: false,
      apiGatewayPort: slowSpa.port === 18080 ? 18081 : 18080,
      networkMode: "direct",
      proxyPort: 7897,
      relayPort: 17897,
      autoStart: false,
      autoLaunchClash: false,
      clashPath: "",
      autoCheckUpdates: false,
      aggregateRequestDiagnostics: true,
      updateManifestUrl: "",
    }, {
      extraEnv: {
        SUB2API_DESKTOP_SAFE_TEST_SERVICE_READY: "1",
      },
      requiredUrlPrefix: serviceUrl,
    });
    let closedNormally = false;
    try {
      progress("service-dom-ready: waiting for visible service surface");
      await serviceClient.window.waitForFunction(async () => {
        const current = await window.sub2apiDesktop.bootstrap();
        return current.status.serviceReady
          && current.serviceVisible
          && current.webSurface.state === "ready"
          && current.webSurface.failureCode === null
          && current.webSurface.recoveryAttempt === 0;
      }, null, { timeout: 12_000 });
      const servicePage = await waitForServiceWindow(serviceClient.browser, serviceUrl);
      await servicePage.waitForFunction(() =>
        document.documentElement.dataset.spaRendered === "true"
        && document.documentElement.dataset.apiReady === "true",
      null, { timeout: 5_000 });
      const pageState = await servicePage.evaluate(() => ({
        readyState: document.readyState,
        spaRendered: document.documentElement.dataset.spaRendered === "true",
        apiReady: document.documentElement.dataset.apiReady === "true",
        windowLoad: document.documentElement.dataset.windowLoad === "true",
        visibleBlocks: document.querySelectorAll("#app > div").length,
      }));
      assert.equal(slowSpa.slowRequestObserved(), true);
      assert.equal(pageState.readyState, "interactive");
      assert.equal(pageState.spaRendered, true);
      assert.equal(pageState.apiReady, true);
      assert.equal(pageState.windowLoad, false);
      assert.equal(pageState.visibleBlocks, 6);
      progress("service-dom-ready: closing through the normal window path");
      assert.equal(await serviceClient.closeNormally(), true);
      closedNormally = true;
      const diagnosticEntries = await fs.readdir(
        path.join(serviceClient.userData, "diagnostics"),
        { withFileTypes: true },
      ).catch(() => []);
      assert.deepEqual(
        diagnosticEntries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
        [],
      );
      normalCloseVerified = true;
      serviceDomReadyVerified = true;
    } finally {
      if (!closedNormally) {
        progress("service-dom-ready: closing isolated client");
        await serviceClient.close();
      }
    }
  } finally {
    await slowSpa.close();
  }

  process.stdout.write(JSON.stringify({
    freshInstall: true,
    existingSettingsLoaded: true,
    localhostNormalized: true,
    serviceDomReadyVerified,
    normalCloseVerified,
    ...(officialVersion ? { officialVersion } : {}),
  }) + "\n");
} finally {
  const resolved = path.resolve(testRoot);
  assert.equal(resolved.startsWith(testDirectory + path.sep), true);
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
