import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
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

async function prepareCdpTargets(origin, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`${origin}/json/list`, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`Electron CDP target list returned HTTP ${response.status}`);
    const targets = await response.json();
    if (!Array.isArray(targets)) throw new Error("Electron CDP target list has an invalid shape");
    const rendererReady = targets.some((target) =>
      target?.type === "page"
      && typeof target.url === "string"
      && target.url.startsWith("file:")
      && target.url.endsWith("/dist-renderer/index.html"),
    );
    if (!rendererReady) {
      await delay(100);
      continue;
    }
    const blankTargets = targets.filter((target) =>
      target?.type === "page"
      && typeof target.id === "string"
      && (target.url === "" || target.url === "about:blank"),
    );
    for (const target of blankTargets) {
      const closed = await fetch(`${origin}/json/close/${encodeURIComponent(target.id)}`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!closed.ok) throw new Error(`Failed to close isolated blank CDP target ${target.id}`);
    }
    if (blankTargets.length === 0) return;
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

async function launchWithUserData(name, settings) {
  const userData = path.join(testRoot, name);
  await fs.mkdir(userData, { recursive: true });
  if (settings) await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify(settings, null, 2), "utf8");
  const env = {
    ...process.env,
    SUB2API_DESKTOP_SAFE_TEST: "1",
    SUB2API_DESKTOP_TEST_USER_DATA: userData,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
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
    await prepareCdpTargets(cdpOrigin);
    browser = await chromium.connectOverCDP(cdpOrigin, { timeout: 120_000 });
    const window = await waitForDesktopWindow(browser);
    return {
      child,
      browser,
      window,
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

async function verifyLayout(window, name) {
  const metrics = await window.evaluate(() => ({
    viewportWidth: document.documentElement.clientWidth,
    contentWidth: document.documentElement.scrollWidth,
    viewportHeight: document.documentElement.clientHeight,
    contentHeight: document.documentElement.scrollHeight,
  }));
  assert.ok(metrics.contentWidth <= metrics.viewportWidth, `${name} has horizontal overflow: ${JSON.stringify(metrics)}`);
  if (!screenshotDirectory) return;
  await fs.mkdir(screenshotDirectory, { recursive: true });
  await window.screenshot({ path: path.join(screenshotDirectory, `${name}.png`), fullPage: true });
}

try {
  const fresh = await launchWithUserData("fresh");
  try {
    const state = await fresh.window.evaluate(() => window.sub2apiDesktop.bootstrap());
    assert.equal(state.firstRun, true);
    assert.equal(state.settings.schemaVersion, 5);
    assert.equal(state.settings.setupComplete, false);
    assert.equal(state.settings.networkMode, "direct");
    assert.equal(state.settings.aggregateRequestDiagnostics, true);
    await fresh.window.waitForSelector("#first-run-form");
    assert.equal(await fresh.window.locator("#first-run-form").count(), 1);
    assert.equal(await fresh.window.locator("#network-mode").inputValue(), "direct");
    await fresh.window.waitForFunction(() => !document.querySelector(".preflight-empty.is-loading"), null, { timeout: 60_000 });
    const selectedDistro = await fresh.window.locator("#distro-select").inputValue();
    const preflightText = await fresh.window.locator("#preflight-panel").innerText();
    if (state.distros.length) {
      assert.ok(state.distros.includes(selectedDistro));
      assert.equal(preflightText.includes(`未检测到 ${selectedDistro}`), false);
    }
    const preflight = await fresh.window.evaluate(
      ({ settings, distro }) => window.sub2apiDesktop.preflight({ ...settings, distro }),
      { settings: state.settings, distro: selectedDistro },
    );
    assert.ok(preflight.checks.every((check) => check.label && check.detail), JSON.stringify(preflight.checks));
    const renderedChecks = await fresh.window.locator(".preflight-item").evaluateAll((items) => items.map((item) => ({
      label: item.querySelector("strong")?.textContent?.trim() || "",
      detail: item.querySelector(":scope > div > span")?.textContent?.trim() || "",
    })));
    assert.ok(renderedChecks.length > 0);
    assert.ok(renderedChecks.every((check) => check.label && check.detail), JSON.stringify(renderedChecks));
    await verifyLayout(fresh.window, "first-run");
    const saved = await fresh.window.evaluate((settings) => window.sub2apiDesktop.saveSettings({
      ...settings,
      setupComplete: true,
    }), state.settings);
    assert.equal(saved.settings.setupComplete, false);
    assert.equal(saved.settings.schemaVersion, 5);
    assert.equal(saved.settings.aggregateRequestDiagnostics, true);
    assert.equal(saved.startup, null);
    assert.equal(saved.preflight.ready, false);
  } finally {
    await fresh.close();
  }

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
    const state = await existing.window.evaluate(() => window.sub2apiDesktop.bootstrap());
    assert.equal(state.firstRun, false);
    assert.equal(state.settings.schemaVersion, 5);
    assert.equal(state.settings.setupComplete, true);
    assert.equal(state.settings.networkMode, "clash");
    assert.equal(state.settings.aggregateRequestDiagnostics, true);
    assert.equal(state.settings.serviceUrl, "http://127.0.0.1:8080/admin/ops");
    assert.equal(await existing.window.locator("#first-run-form").count(), 0);
    await existing.window.waitForFunction(async () => {
      const current = await window.sub2apiDesktop.bootstrap();
      return current.status.phase !== "checking" && current.status.phase !== "starting";
    }, null, { timeout: 60_000 });
    const settled = await existing.window.evaluate(() => window.sub2apiDesktop.bootstrap());
    if (settled.status.phase === "error") {
      await existing.window.waitForSelector(".recovery-card");
      assert.ok(await existing.window.locator('[data-recovery-action="report"]').count() >= 1);
    }
    await verifyLayout(existing.window, "existing-settings");
    await existing.window.locator("#selfcheck-button").click();
    await existing.window.waitForSelector(".selfcheck-summary");
    await existing.window.waitForFunction(() => {
      const button = document.querySelector("#selfcheck-quick");
      return button instanceof HTMLButtonElement && !button.disabled;
    }, null, { timeout: 60_000 });
    assert.ok(await existing.window.locator(".selfcheck-row").count() > 0);
    assert.equal(await existing.window.locator(".account-count-grid").count(), 0);
    await verifyLayout(existing.window, "selfcheck");
    if (process.env.SUB2API_DESKTOP_CHECK_OFFICIAL === "1") {
      const official = await existing.window.evaluate(() => window.sub2apiDesktop.checkOfficialRelease(true));
      assert.match(official.tag, /^v\d+\.\d+\.\d+$/);
      assert.equal(official.repository, "Wei-Shaw/sub2api");
      assert.equal(official.url, `https://github.com/Wei-Shaw/sub2api/releases/tag/${official.tag}`);
      officialVersion = official.version;
    }
  } finally {
    await existing.close();
  }

  process.stdout.write(JSON.stringify({
    freshInstall: true,
    existingSettingsLoaded: true,
    localhostNormalized: true,
    ...(officialVersion ? { officialVersion } : {}),
  }) + "\n");
} finally {
  const resolved = path.resolve(testRoot);
  assert.equal(resolved.startsWith(testDirectory + path.sep), true);
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
