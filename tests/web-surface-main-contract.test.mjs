import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mainSource = await fs.readFile(path.join(project, "electron", "main.ts"), "utf8");

function topLevelFunctionSource(name) {
  const signature = new RegExp(`^(?:async\\s+)?function\\s+${name}\\s*\\(`, "m");
  const match = signature.exec(mainSource);
  assert.ok(match, `${name} is missing`);
  const start = match.index;
  const remainder = mainSource.slice(start + match[0].length);
  const next = /^(?:async\s+)?function\s+[A-Za-z0-9_]+\s*\(/m.exec(remainder);
  return mainSource.slice(start, next ? start + match[0].length + next.index : mainSource.length);
}

test("service and shell navigation failures ignore subframes", () => {
  for (const name of ["attachServiceViewEvents", "attachShellEvents"]) {
    const source = topLevelFunctionSource(name);
    assert.match(source, /webContents\.on\(\s*"did-fail-load"/);
    assert.match(source, /isMainFrame/);
    assert.match(source, /if\s*\(\s*!isMainFrame\b/);
    assert.doesNotMatch(source, /desktop\.webview-load-failed/);
  }

  assert.doesNotMatch(mainSource, /function\s+createWindowLegacy\b/);
});

test("same-document service navigation is ignored before resetting blank-page state", () => {
  const events = topLevelFunctionSource("attachServiceViewEvents");
  const handler = /webContents\.on\(\s*"did-start-navigation",\s*\(([^)]*)\)\s*=>\s*\{([\s\S]*?)^\s*\}\);/m.exec(events);
  assert.ok(handler, "service did-start-navigation handler is missing");
  assert.match(handler[1], /\b_?is(?:InPlace|SameDocument)\b/);

  const body = handler[2];
  const guardEnd = body.indexOf("return;");
  assert.ok(guardEnd >= 0, "same-document navigation needs an early-return guard");
  const firstGuard = body.slice(0, guardEnd + "return;".length);
  assert.match(firstGuard, /\b_?is(?:InPlace|SameDocument)\b/);
  assert.doesNotMatch(firstGuard, /!\s*_?is(?:InPlace|SameDocument)\b/);

  for (const mutation of [
    "serviceNavigationGeneration += 1",
    "serviceLoaded = false",
  ]) {
    const mutationIndex = body.indexOf(mutation);
    assert.ok(mutationIndex > guardEnd, `${mutation} must happen after the same-document guard`);
  }
});

test("changing the service endpoint or page proxy invalidates old navigation and reloads", () => {
  const loadService = topLevelFunctionSource("loadService");
  assert.match(loadService, /const requestEpoch\s*=\s*serviceRuntimeEpoch/);
  assert.match(loadService, /requestEpoch\s*!==\s*serviceRuntimeEpoch/);
  assert.match(loadService, /settingsStore\.get\(\)\.serviceUrl\s*!==\s*url/);

  const saveStart = mainSource.indexOf('ipcMain.handle("desktop:saveSettings"');
  const saveEnd = mainSource.indexOf('ipcMain.handle("desktop:run"', saveStart);
  assert.ok(saveStart >= 0 && saveEnd > saveStart, "settings save handler is missing");
  const save = mainSource.slice(saveStart, saveEnd);
  assert.match(save, /const serviceConfigurationChanged\s*=\s*previous\.serviceUrl\s*!==\s*saved\.serviceUrl/);
  assert.match(save, /const serviceSessionNetworkChanged\s*=\s*previous\.networkMode\s*!==\s*saved\.networkMode/);
  assert.match(save, /previous\.proxyPort\s*!==\s*saved\.proxyPort/);
  assert.match(save, /const servicePageConfigurationChanged\s*=\s*serviceConfigurationChanged\s*\|\|\s*serviceSessionNetworkChanged/);
  assert.match(save, /configureServiceSessionProxy\(activeView\.webContents\.session\)/);
  assert.match(save, /serviceRuntimeEpoch\s*\+=\s*1/);
  assert.match(save, /serviceNavigationGeneration\s*\+=\s*1/);
  assert.match(save, /serviceNavigationToken\s*=\s*null/);
  assert.match(save, /clearServiceNavigationTimer\(\)/);
  const reload = save.lastIndexOf("await loadService(true)");
  assert.ok(reload >= 0, "changed service configuration must force a service reload");
  assert.match(save.slice(Math.max(0, reload - 240), reload + 80), /currentStatus\.serviceReady/);
});

test("the shared service session keeps loopback direct and routes official external assets through Clash", () => {
  const proxy = topLevelFunctionSource("serviceSessionProxyConfiguration");
  const applyProxy = topLevelFunctionSource("configureServiceSessionProxy");
  const configure = topLevelFunctionSource("configureServiceSession");

  assert.match(proxy, /networkMode\s*!==\s*"clash"[\s\S]*?config:\s*\{\s*mode:\s*"direct"/);
  assert.match(proxy, /mode:\s*"fixed_servers"/);
  assert.match(proxy, /proxyRules:\s*`127\.0\.0\.1:\$\{settings\.proxyPort\}`/);
  assert.match(proxy, /proxyBypassRules:\s*"<local>"/);
  assert.match(applyProxy, /serviceSessionProxyFingerprints\.get\(serviceSession\)/);
  assert.match(applyProxy, /serviceSessionProxyQueues\.get\(serviceSession\)/);
  assert.match(applyProxy, /previousTask\.catch\(\(\) => undefined\)\.then/);
  assert.match(applyProxy, /serviceSession\.setProxy\(config\)/);
  assert.match(applyProxy, /serviceSession\.closeAllConnections\(\)/);
  assert.match(configure, /configuredServiceSessions\.has\(serviceSession\)/);
  assert.match(configure, /configuredServiceSessions\.add\(serviceSession\)/);
  assert.match(configure, /webRequest\.onHeadersReceived\(/);
  assert.match(configure, /webRequest\.onBeforeRequest\(/);
});

test("service CSP metadata is bound to the exact current main-frame request", () => {
  const configure = topLevelFunctionSource("configureServiceSession");
  const beforeRequest = configure.indexOf("webRequest.onBeforeRequest");
  const bindRequest = configure.indexOf(
    "serviceMainFrameRequestIds.set(details.webContentsId, details.id)",
    beforeRequest,
  );
  assert.ok(beforeRequest >= 0 && bindRequest > beforeRequest);

  assert.match(
    configure,
    /serviceMainFrameRequestIds\.get\(details\.webContentsId\)\s*===\s*details\.id/,
  );
  assert.match(
    configure,
    /details\.statusCode\s*===\s*304[\s\S]*?headers\.length\s*>\s*0[\s\S]*?createServiceDocumentPolicy\(/,
  );
  assert.doesNotMatch(configure, /createCachedServiceDocumentPolicy/);
  assert.match(configure, /details\.statusCode\s*>=\s*200\s*&&\s*details\.statusCode\s*<\s*300/);
  assert.match(configure, /createServiceDocumentPolicy\(details\.url,\s*headers\)/);
  assert.match(configure, /const intermediateRedirect\s*=\s*details\.statusCode\s*>=\s*300/);
  assert.match(configure, /if\s*\(!intermediateRedirect\)/);
  assert.match(configure, /pendingServiceDocumentPolicies\.set\(details\.webContentsId/);
  assert.match(configure, /pendingServiceDocumentPolicies\.has\(details\.webContentsId\)/);
  const commit = topLevelFunctionSource("commitPendingServiceDocumentPolicy");
  assert.match(commit, /serviceMainFrameRequestIds\.get\(webContentsId\)\s*!==\s*pending\.requestId/);
  assert.match(commit, /sameServiceDocumentUrl\(pending\.documentUrl,\s*documentUrl\)/);
  assert.match(commit, /serviceDocumentPolicies\.set\(webContentsId,\s*pending\.policy\)/);
  assert.match(commit, /serviceDocumentPolicies\.delete\(webContentsId\)/);
  assert.match(commit, /pendingServiceDocumentPolicies\.delete\(webContentsId\)/);
  assert.match(
    topLevelFunctionSource("clearServiceDocumentState"),
    /serviceMainFrameRequestIds\.delete\(view\.webContents\.id\)/,
  );
  const beforeRequestSource = configure.slice(beforeRequest);
  assert.match(beforeRequestSource, /const localMainFrame\s*=[^;]+isLocalServiceUrl\(details\.url\)/);
  assert.match(beforeRequestSource, /if\s*\(localMainFrame\s*&&\s*details\.webContentsId\s*!==\s*undefined\)/);
  const bindingBlock = /if\s*\(localMainFrame[\s\S]*?^\s*\}/m.exec(beforeRequestSource)?.[0] || "";
  assert.doesNotMatch(bindingBlock, /serviceDocumentPolicies\.delete/);
});

test("main-frame service navigation has a bounded timeout that every terminal path clears", () => {
  const events = topLevelFunctionSource("attachServiceViewEvents");
  const clearTimer = topLevelFunctionSource("clearServiceNavigationTimer");
  const markFailure = topLevelFunctionSource("markServiceSurfaceFailure");
  const recreate = topLevelFunctionSource("recreateServiceView");

  const timeoutMatch = /const SERVICE_NAVIGATION_TIMEOUT_MS\s*=\s*([0-9_]+)/.exec(mainSource);
  assert.ok(timeoutMatch, "service navigation timeout is missing");
  const timeoutMs = Number(timeoutMatch[1].replaceAll("_", ""));
  assert.ok(timeoutMs > 0 && timeoutMs <= 30_000, "service navigation timeout must be positive and bounded");
  assert.match(clearTimer, /clearTimeout\(serviceNavigationTimer\)/);
  assert.match(clearTimer, /serviceNavigationTimer\s*=\s*null/);

  const eventRegion = (eventName, nextEventName) => {
    const start = events.indexOf(`"${eventName}"`);
    const end = events.indexOf(`"${nextEventName}"`, start + eventName.length + 2);
    assert.ok(start >= 0 && end > start, `${eventName} handler region is missing`);
    return events.slice(start, end);
  };
  const didStart = eventRegion("did-start-navigation", "dom-ready");
  const didFinish = eventRegion("did-finish-load", "did-navigate-in-page");
  const didFail = eventRegion("did-fail-load", "render-process-gone");
  const rendererGone = eventRegion("render-process-gone", "unresponsive");
  const readyStart = events.indexOf("const acceptCurrentMainDocument");
  const readyEnd = events.indexOf("view.webContents.setWindowOpenHandler", readyStart);
  assert.ok(readyStart >= 0 && readyEnd > readyStart, "main-document readiness helper is missing");
  const ready = events.slice(readyStart, readyEnd);

  assert.match(didStart, /clearServiceNavigationTimer\(\)/);
  assert.match(didStart, /serviceNavigationTimer\s*=\s*setTimeout\(/);
  assert.match(didStart, /markServiceSurfaceFailure\([\s\S]*?desktop\.service-view\.navigation-failed/);
  assert.match(didStart, /netErrorClass:\s*"timeout"/);
  assert.match(didStart, /SERVICE_NAVIGATION_TIMEOUT_MS/);
  assert.match(ready, /clearServiceNavigationTimer\(\)/);
  assert.match(didFinish, /acceptCurrentMainDocument\("complete"\)/);
  assert.doesNotMatch(didFinish, /isLoadingMainFrame/);
  for (const [name, source] of [
    ["did-fail-load", didFail],
    ["render-process-gone", rendererGone],
  ]) {
    assert.match(source, /clearServiceNavigationTimer\(\)/, `${name} must clear the navigation timeout`);
  }

  assert.match(markFailure, /setWebSurfaceUiState\(\s*"failed"[\s\S]*?canRecover:\s*true/);
  assert.match(markFailure, /recoverServicePage\(false\)/);
  assert.match(recreate, /clearServiceNavigationTimer\(\)/);

  const quitStart = mainSource.indexOf('app.on("before-quit"');
  const quitEnd = mainSource.indexOf("// Safe integration runs", quitStart);
  assert.ok(quitStart >= 0 && quitEnd > quitStart, "before-quit cleanup is missing");
  assert.match(mainSource.slice(quitStart, quitEnd), /clearServiceNavigationTimer\(\)/);
});

test("service view keeps its persistent login partition and validates rendering after load", () => {
  const createView = topLevelFunctionSource("createServiceViewForWindow");
  const events = topLevelFunctionSource("attachServiceViewEvents");
  const visibility = topLevelFunctionSource("updateServiceVisibility");

  assert.match(mainSource, /const SERVICE_PARTITION\s*=\s*"persist:sub2api-web"/);
  assert.match(createView, /new WebContentsView\(/);
  assert.match(createView, /partition:\s*SERVICE_PARTITION/);
  assert.match(events, /webContents\.on\(\s*"dom-ready"[\s\S]*?acceptCurrentMainDocument\("interactive"\)/);
  assert.match(events, /webContents\.on\(\s*"did-finish-load"/);
  assert.match(events, /scheduleServiceSurfaceValidation\(view,\s*navigationGeneration,\s*"initial-load"\)/);
  assert.doesNotMatch(events, /did-finish-load"[\s\S]{0,160}?serviceLoaded\s*=\s*true/);

  assert.match(visibility, /shellRendererReady/);
  assert.match(visibility, /webSurfaceUiState\.state\s*===\s*"ready"/);
});

test("recovery accepts DOM readiness without waiting forever for optional resources", () => {
  const wait = topLevelFunctionSource("waitForServiceNavigation");
  assert.match(wait, /contents\.on\("dom-ready",\s*onReady\)/);
  assert.match(wait, /contents\.on\("did-finish-load",\s*onReady\)/);
  assert.match(wait, /contents\.on\("will-redirect",\s*onStart\)/);
  assert.match(wait, /removeListener\("dom-ready",\s*onReady\)/);
  assert.match(wait, /removeListener\("did-finish-load",\s*onReady\)/);
  assert.match(wait, /removeListener\("will-redirect",\s*onStart\)/);
  assert.doesNotMatch(wait, /contents\.once\("did-stop-loading"/);
  assert.doesNotMatch(wait, /isLoadingMainFrame/);
  assert.match(wait, /!\s*isLocalServiceUrl\(url\)/);
  assert.doesNotMatch(wait, /serviceNavigationToken\s*!==\s*expectedToken/);
  assert.match(wait, /!\s*validatedUrl\s*\|\|\s*validatedUrl\s*===\s*expectedToken\.url/);
  assert.match(wait, /isCurrentServiceNavigation\(view,\s*expectedToken\)/);
});

test("same-document navigation and the 60-second monitor revalidate without hiding a healthy service view", () => {
  const events = topLevelFunctionSource("attachServiceViewEvents");
  const revalidate = topLevelFunctionSource("revalidateWebSurfaces");
  const startMonitor = topLevelFunctionSource("startSurfaceRevalidationMonitor");
  const stopMonitor = topLevelFunctionSource("stopSurfaceRevalidationMonitor");

  const inPageStart = events.indexOf('"did-navigate-in-page"');
  const inPageEnd = events.indexOf('"did-fail-load"', inPageStart);
  assert.ok(inPageStart >= 0 && inPageEnd > inPageStart, "did-navigate-in-page handler is missing");
  const inPage = events.slice(inPageStart, inPageEnd);
  assert.match(inPage, /isMainFrame/);
  assert.match(inPage, /serviceLoaded/);
  assert.match(inPage, /webSurfaceUiState\.state\s*!==\s*"ready"/);
  assert.match(inPage, /scheduleServiceSurfaceValidation\(view,\s*serviceNavigationGeneration,\s*"in-page"\)/);

  const nonDestructive = [inPage, revalidate].join("\n");
  assert.doesNotMatch(nonDestructive, /serviceLoaded\s*=\s*false/);
  assert.doesNotMatch(nonDestructive, /\.setVisible\(\s*false\s*\)/);
  assert.doesNotMatch(nonDestructive, /setWebSurfaceUiState\(\s*"(?:loading|blank|failed)"/);
  assert.doesNotMatch(nonDestructive, /\.loadURL\(/);

  assert.match(mainSource, /const SURFACE_REVALIDATION_INTERVAL_MS\s*=\s*60_000/);
  assert.match(revalidate, /serviceLoaded/);
  assert.match(revalidate, /currentStatus\.serviceReady/);
  assert.match(revalidate, /webSurfaceUiState\.state\s*===\s*"ready"/);
  assert.match(revalidate, /scheduleServiceSurfaceValidation\(view,\s*serviceNavigationGeneration,\s*"periodic"\)/);
  assert.match(startMonitor, /setInterval\(\s*revalidateWebSurfaces,\s*SURFACE_REVALIDATION_INTERVAL_MS/);
  assert.match(stopMonitor, /clearInterval\(surfaceRevalidationTimer\)/);

  const boot = topLevelFunctionSource("boot");
  assert.match(boot, /startSurfaceRevalidationMonitor\(\)/);
  const quitStart = mainSource.indexOf('app.on("before-quit"');
  const quitEnd = mainSource.indexOf("// Safe integration runs", quitStart);
  assert.match(mainSource.slice(quitStart, quitEnd), /stopSurfaceRevalidationMonitor\(\)/);
});

test("a ready shell is revalidated on focus and at low frequency using metadata only", () => {
  const renderProbe = topLevelFunctionSource("serviceRenderProbeScript");
  const shellProbe = topLevelFunctionSource("probeShellSurface");
  const shellValidation = topLevelFunctionSource("requestShellSurfaceValidation");
  const revalidate = topLevelFunctionSource("revalidateWebSurfaces");
  const createWindow = topLevelFunctionSource("createWindow");

  for (const metadata of [
    "document.readyState",
    "Boolean(document.body)",
    "createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT)",
    "elementCount: visibleRects.size",
    'getEntriesByType("paint")',
  ]) {
    assert.ok(renderProbe.includes(metadata), `render probe metadata is missing: ${metadata}`);
  }
  assert.doesNotMatch(
    renderProbe,
    /\b(?:innerHTML|outerHTML|innerText|textContent|title|cookie|localStorage|sessionStorage|indexedDB|location|href)\b/,
  );
  assert.match(shellProbe, /executeJavaScript\(serviceRenderProbeScript\(\),\s*false\)/);
  assert.match(shellValidation, /!shellRendererReady/);
  assert.match(shellValidation, /for\s*\(const waitMs of SERVICE_RENDER_PROBE_DELAYS_MS\)/);
  assert.match(shellValidation, /blankObservations\s*\+=\s*1/);
  assert.match(shellValidation, /blankObservations\s*!==\s*SERVICE_RENDER_PROBE_DELAYS_MS\.length/);
  assert.match(shellValidation, /desktop\.shell\.blank-after-ready/);
  assert.doesNotMatch(shellValidation, /\.hide\(\)|shellRendererReady\s*=\s*false/);

  assert.match(createWindow, /host\.on\(\s*"focus"[\s\S]{0,180}?revalidateWebSurfaces\(\)/);
  assert.match(revalidate, /requestShellSurfaceValidation\(\)/);
});

test("service and shell probes recheck their captured generation after every probe await", () => {
  const serviceValidation = topLevelFunctionSource("validateServiceSurface");
  const serviceAwait = serviceValidation.indexOf("await probeServiceSurface(view)");
  const serviceConsume = serviceValidation.indexOf("if (!probe)", serviceAwait);
  assert.ok(serviceAwait >= 0 && serviceConsume > serviceAwait);
  const servicePostAwaitGuard = serviceValidation.slice(serviceAwait, serviceConsume);
  assert.match(servicePostAwaitGuard, /navigationGeneration\s*!==\s*serviceNavigationGeneration/);
  assert.match(servicePostAwaitGuard, /expectedProbeGeneration\s*!==\s*serviceProbeGeneration/);
  assert.match(servicePostAwaitGuard, /view\s*!==\s*serviceView/);

  const shellValidation = topLevelFunctionSource("requestShellSurfaceValidation");
  const shellAwait = shellValidation.indexOf("await probeShellSurface(host)");
  const shellConsume = shellValidation.indexOf("if (!probe)", shellAwait);
  assert.ok(shellAwait >= 0 && shellConsume > shellAwait);
  const shellPostAwaitGuard = shellValidation.slice(shellAwait, shellConsume);
  assert.match(shellPostAwaitGuard, /hostGeneration\s*!==\s*shellGeneration/);
  assert.match(shellPostAwaitGuard, /validationGeneration\s*!==\s*shellSurfaceValidationGeneration/);
  assert.match(shellPostAwaitGuard, /host\s*!==\s*window/);
});

test("runtime readiness invalidates stale probes and a false-to-true edge reloads the service page", () => {
  const setStatus = topLevelFunctionSource("setStatus");
  const transitionIndex = setStatus.indexOf("const serviceBecameReady");
  const assignmentIndex = setStatus.indexOf("currentStatus = status");
  assert.ok(transitionIndex >= 0 && assignmentIndex > transitionIndex);
  assert.match(
    setStatus.slice(transitionIndex, assignmentIndex),
    /!currentStatus\?\.serviceReady\s*&&\s*status\.serviceReady/,
  );

  const notReadyStart = setStatus.indexOf("if (!status.serviceReady)");
  const sendIndex = setStatus.indexOf('send("desktop:status"', notReadyStart);
  assert.ok(notReadyStart >= 0 && sendIndex > notReadyStart);
  const notReady = setStatus.slice(notReadyStart, sendIndex);
  assert.match(notReady, /serviceLoaded\s*=\s*false/);
  assert.match(notReady, /serviceNavigationGeneration\s*\+=\s*1/);
  assert.match(notReady, /clearServiceProbeTimers\(\)/);
  assert.match(notReady, /clearServiceNavigationTimer\(\)/);

  const readyEdge = setStatus.slice(sendIndex);
  assert.match(readyEdge, /if\s*\(serviceBecameReady[\s\S]*?!quitCleanupStarted\)/);
  assert.match(readyEdge, /void loadService\(false\)\.catch\(\(\) => undefined\)/);
});

test("web-page loading failures cannot replace runtime action or health-check results", () => {
  const applyAction = topLevelFunctionSource("applyActionResult");
  const monitorRuntime = topLevelFunctionSource("monitorRuntime");

  assert.match(applyAction, /setStatus\(result\.status\)/);
  assert.match(applyAction, /void loadService\(forceReload\)\.catch\(\(\) => undefined\)/);
  assert.doesNotMatch(applyAction, /await loadService\(/);
  assert.match(applyAction, /return result/);

  assert.match(monitorRuntime, /setStatus\(result\.status\)/);
  assert.match(monitorRuntime, /void loadService\(false\)\.catch\(\(\) => undefined\)/);
  assert.doesNotMatch(monitorRuntime, /await loadService\(/);
  const loadIndex = monitorRuntime.indexOf("void loadService(false)");
  const healthDecisionIndex = monitorRuntime.indexOf("const unhealthy", loadIndex);
  assert.ok(loadIndex >= 0 && healthDecisionIndex > loadIndex);
});

test("same-origin window-open navigation is serialized and handles a rejected loadURL promise", () => {
  const events = topLevelFunctionSource("attachServiceViewEvents");
  const handlerStart = events.indexOf("setWindowOpenHandler");
  const handlerEnd = events.indexOf('webContents.on("will-navigate"', handlerStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const handler = events.slice(handlerStart, handlerEnd);

  assert.match(handler, /isLocalServiceUrl\(url\)/);
  assert.match(handler, /serializeServiceNavigation\(async \(\) => \{/);
  assert.match(handler, /await loadServiceUrl\(view, url\)/);
  assert.match(handler, /\}\)\.catch\(\(\) => undefined\)/);
  assert.match(handler, /return\s*\{\s*action:\s*"deny"\s*\}/);
});

test("failed shell replacement restores every previous global before disposing the candidate", () => {
  const createWindow = topLevelFunctionSource("createWindow");
  for (const capture of [
    "const previousWindow = window",
    "const previousView = serviceView",
    "const previousServiceLoaded = serviceLoaded",
    "const previousGeneration = shellGeneration",
    "const previousRendererReady = shellRendererReady",
  ]) {
    assert.ok(createWindow.includes(capture), `missing replacement snapshot: ${capture}`);
  }

  const readiness = createWindow.indexOf("await waitForShellRendererReady(host, generation)");
  const rejectionCandidates = [
    createWindow.indexOf('throw new Error("desktop-shell-replacement-not-ready")', readiness),
    createWindow.indexOf('throw new Error("desktop-shell-replacement-not-healthy")', readiness),
  ].filter((index) => index >= 0);
  const rejectNotReady = rejectionCandidates.length ? Math.min(...rejectionCandidates) : -1;
  const destroyPrevious = createWindow.indexOf("destroyShell(replaceWindow)", readiness);
  assert.ok(readiness >= 0 && rejectNotReady > readiness && destroyPrevious > rejectNotReady);

  const catchStart = createWindow.indexOf("} catch (error)");
  assert.ok(catchStart > destroyPrevious);
  const catchBlock = createWindow.slice(catchStart);
  const restorations = [
    "window = rollbackWindow",
    "serviceView = rollbackView",
    "serviceLoaded = Boolean(rollbackView && previousServiceLoaded)",
    "shellGeneration = previousGeneration",
    "shellRendererReady = Boolean(rollbackWindow && previousRendererReady)",
  ];
  const restorationIndexes = restorations.map((restoration) => {
    const index = catchBlock.indexOf(restoration);
    assert.ok(index >= 0, `failed replacement does not restore: ${restoration}`);
    return index;
  });
  const disposeView = catchBlock.indexOf("closeServiceView(view)");
  const disposeHost = catchBlock.indexOf("destroyShell(host)");
  assert.ok(disposeView > Math.max(...restorationIndexes));
  assert.ok(disposeHost > Math.max(...restorationIndexes));
  assert.match(catchBlock, /updateServiceVisibility\(\)/);
});

test("application quit bypasses the old replacement window close guard", () => {
  const createWindow = topLevelFunctionSource("createWindow");
  const closeStart = createWindow.indexOf('host.on("close"');
  const closedStart = createWindow.indexOf('host.on("closed"', closeStart);
  assert.ok(closeStart >= 0 && closedStart > closeStart, "candidate close handler is missing");
  const closeHandler = createWindow.slice(closeStart, closedStart);

  const replacementGuard = /if\s*\(([^)]*replacementSourceWindow[^)]*)\)\s*\{/.exec(closeHandler);
  assert.ok(replacementGuard, "replacement-source close guard is missing");
  assert.match(replacementGuard[1], /host\s*===\s*replacementSourceWindow/);
  assert.match(
    replacementGuard[1],
    /!\s*quitCleanupStarted/,
    "an application quit must not be cancelled by the old replacement-source guard",
  );
  assert.match(closeHandler.slice(replacementGuard.index), /event\.preventDefault\(\)/);
});

test("a failed shell candidate rolls globals back only while its transaction is still current", () => {
  const createWindow = topLevelFunctionSource("createWindow");
  const catchStart = createWindow.indexOf("} catch (error)");
  assert.ok(catchStart >= 0, "candidate rollback block is missing");
  const catchBlock = createWindow.slice(catchStart);

  const transactionDeclaration = [...catchBlock.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+);/g)]
    .find((match) => (
      /window\s*===\s*host/.test(match[2])
      && /shellGeneration\s*===\s*generation/.test(match[2])
    ));
  assert.ok(
    transactionDeclaration,
    "rollback needs a transaction predicate bound to both candidate window and generation",
  );
  const transactionName = transactionDeclaration[1];
  const guardStart = catchBlock.indexOf(`if (${transactionName})`, transactionDeclaration.index);
  const disposeStart = catchBlock.indexOf("if (view && !ownerWebContentsDestroyed(view))", guardStart);
  assert.ok(guardStart > transactionDeclaration.index && disposeStart > guardStart);
  const guardedRollback = catchBlock.slice(guardStart, disposeStart);

  for (const restoration of [
    "window = rollbackWindow",
    "serviceView = rollbackView",
    "serviceLoaded = Boolean(rollbackView && previousServiceLoaded)",
    "shellGeneration = previousGeneration",
    "shellRendererReady = Boolean(rollbackWindow && previousRendererReady)",
  ]) {
    assert.ok(
      guardedRollback.includes(restoration),
      `transaction-current rollback is missing: ${restoration}`,
    );
  }
  assert.doesNotMatch(
    catchBlock.slice(disposeStart),
    /(?:window|serviceView|serviceLoaded|shellGeneration|shellRendererReady)\s*=\s*(?:rollback|previous)/,
  );
});

test("shell did-start-loading records loading evidence and immediately hides the service view", () => {
  const shellEvents = topLevelFunctionSource("attachShellEvents");
  const start = shellEvents.indexOf('"did-start-loading"');
  const end = shellEvents.indexOf('"did-finish-load"', start);
  assert.ok(start >= 0 && end > start, "shell did-start-loading handler is missing");
  const didStart = shellEvents.slice(start, end);

  assert.match(didStart, /shellRendererReady\s*=\s*false/);
  assert.match(
    didStart,
    /recordWebSurfaceEvidence\(\s*"desktop-shell",\s*"pending"[\s\S]*?readyState:\s*"loading"/,
  );
  assert.doesNotMatch(didStart, /readyState:\s*"complete"/);
  const notReady = didStart.indexOf("shellRendererReady = false");
  const hide = didStart.indexOf("updateServiceVisibility()");
  const watchdog = didStart.indexOf("armShellRendererReadyWatchdog");
  assert.ok(notReady >= 0 && hide > notReady && watchdog > hide);
});

test("periodic and same-document blank checks use blank-after-ready rather than stale resource-policy evidence", () => {
  const events = topLevelFunctionSource("attachServiceViewEvents");
  const revalidate = topLevelFunctionSource("revalidateWebSurfaces");
  const schedule = topLevelFunctionSource("scheduleServiceSurfaceValidation");
  const inPageStart = events.indexOf('"did-navigate-in-page"');
  const inPageEnd = events.indexOf('"did-fail-load"', inPageStart);
  assert.ok(inPageStart >= 0 && inPageEnd > inPageStart);
  const inPage = events.slice(inPageStart, inPageEnd);

  assert.match(inPage, /scheduleServiceSurfaceValidation\([^;]+"in-page"\)/);
  assert.match(revalidate, /scheduleServiceSurfaceValidation\([^;]+"periodic"\)/);
  assert.doesNotMatch([inPage, revalidate].join("\n"), /serviceRecoveryTriggerForBlank|resource-policy-blocked/);
  assert.match(
    schedule,
    /desktop\.service-view\.blank-after-ready/,
    "scheduled revalidation must accept and emit the post-ready blank trigger",
  );
});

test("visible-element probes require viewport intersection and count an SVG tree only once", () => {
  const probe = topLevelFunctionSource("serviceRenderProbeScript");
  for (const boundary of [
    /rect\.bottom\s*<=\s*0/,
    /rect\.right\s*<=\s*0/,
    /rect\.top\s*>=\s*viewportHeight/,
    /rect\.left\s*>=\s*viewportWidth/,
  ]) {
    assert.match(probe, boundary, `viewport boundary is missing: ${boundary}`);
  }

  const svgDescendantsExcluded = (
    /ownerSVGElement/.test(probe)
    || /closest\(\s*["']svg["']\s*\)/.test(probe)
    || /querySelectorAll\(\s*["'][^"']*:not\(\s*svg\s+\*[^"']*["']\s*\)/.test(probe)
  );
  assert.equal(svgDescendantsExcluded, true, "SVG descendants must not independently fill the five-element bucket");
  const svgFilter = Math.max(
    probe.indexOf("ownerSVGElement"),
    probe.indexOf('closest("svg")'),
    probe.indexOf("closest('svg')"),
    probe.indexOf(":not(svg *)"),
  );
  const increment = probe.indexOf("visibleRects.add(rectKey)");
  assert.ok(svgFilter >= 0 && increment > svgFilter, "SVG descendants must be filtered before counting");
  assert.match(probe, /appRoot\.childElementCount\s*>\s*0/);
  assert.match(probe, /viewportUsable:\s*window\.innerWidth\s*>\s*0\s*&&\s*window\.innerHeight\s*>\s*0/);
  assert.match(probe, /desktopSurfaceState/);
});

test("service recovery is staged, preserves authentication storage, and never mutates the runtime", () => {
  const perform = topLevelFunctionSource("performServiceRecoveryStage");
  const recover = topLevelFunctionSource("recoverServicePage");
  const recreate = topLevelFunctionSource("recreateServiceView");
  const createView = topLevelFunctionSource("createServiceViewForWindow");
  const recoveryPath = [perform, recover, recreate, createView].join("\n");

  for (const stage of [
    "spa-route-nudge",
    "reload-ignoring-cache",
    "recreate-service-view",
  ]) {
    assert.ok(recoveryPath.includes(`"${stage}"`), `${stage} is not connected to the main process`);
  }
  assert.match(perform, /nudgeServiceSpaRouter\(view\)/);
  assert.match(mainSource, /executeJavaScript\(serviceSpaRouteNudgeScript\(\), false\)/);
  assert.match(perform, /webContents\.loadURL\(settingsStore\.get\(\)\.serviceUrl\)/);
  assert.doesNotMatch(perform, /webContents\.reload\(\)/);
  assert.match(perform, /webContents\.reloadIgnoringCache\(\)/);
  assert.match(perform, /let validationDelays:[^=]+=\s*SERVICE_RENDER_PROBE_DELAYS_MS/);
  assert.match(perform, /if \(nudged\) validationDelays = SERVICE_RECOVERY_PROBE_DELAYS_MS/);
  assert.match(perform, /validateServiceSurface\([\s\S]*?validationDelays/);
  assert.doesNotMatch(
    perform,
    /clearCache\(|clearStorageData\(/,
    "automatic blank-page recovery must not erase a working SPA cache or service worker",
  );

  assert.doesNotMatch(
    recoveryPath,
    /\b(?:manager|keepalive|runAction|WslManager|Docker)\b/,
    "page recovery must not restart or reconfigure the managed runtime",
  );
  assert.doesNotMatch(
    recoveryPath,
    /\b(?:cookies?|localStorage|indexedDB|clearAuthCache)\b/i,
    "page recovery must preserve login and application data",
  );
});

test("service SPA receives a thirty-second uninterrupted warm-up without covering the shell", () => {
  const createView = topLevelFunctionSource("createServiceViewForWindow");
  const layout = topLevelFunctionSource("layoutServiceView");
  const delays = /const SERVICE_RENDER_PROBE_DELAYS_MS = \[([^\]]+)\]/.exec(mainSource);
  assert.ok(delays, "production service probe delays are missing");
  const milliseconds = [...delays[1].matchAll(/(\d[\d_]*)/g)]
    .map((match) => Number(match[1].replaceAll("_", "")));
  assert.ok(milliseconds.length >= 4, "slow SPA warm-up needs repeated observations");
  assert.ok(milliseconds.reduce((sum, value) => sum + value, 0) >= 30_000);
  assert.ok(Math.max(...milliseconds) <= 10_000, "a mounted SPA must be noticed promptly");

  assert.match(createView, /backgroundThrottling:\s*false/);
  assert.match(layout, /\["loading",\s*"recovering"\]\.includes\(webSurfaceUiState\.state\)/);
  assert.match(layout, /x:\s*display\s*\?\s*0\s*:\s*width\s*\+\s*8/);
  assert.match(layout, /view\.setVisible\(display \|\| warm\)/);
});

test("service-view recreation keeps the previous view until the candidate exists and can restore it", () => {
  const recreate = topLevelFunctionSource("recreateServiceView");
  const createCandidate = recreate.indexOf("await createServiceViewForWindow(host)");
  const disposePrevious = recreate.indexOf("disposeCandidate(previous)");
  assert.ok(createCandidate >= 0, "service-view candidate creation is missing");
  assert.ok(disposePrevious > createCandidate, "the previous view must outlive candidate creation");
  assert.match(recreate, /const restorePrevious = \(\) =>/);
  assert.match(recreate, /restorePrevious\(\);\s*return null;/);
  assert.match(recreate, /serviceView = previous/);
  assert.match(recreate, /serviceLoaded = previousLoaded/);
});

test("service-view replacement commits only after healthy validation and rolls back otherwise", () => {
  const stage = topLevelFunctionSource("performServiceRecoveryStage");
  const recreateCall = stage.indexOf("const recreated = await recreateServiceView()");
  const capture = stage.indexOf("replacement = recreated", recreateCall);
  const postCreateQuitGuard = stage.indexOf("if (quitCleanupStarted) return false", capture);
  assert.ok(recreateCall >= 0 && capture > recreateCall && postCreateQuitGuard > capture);
  const validation = stage.indexOf("const validation = await validateServiceSurface");
  const commit = stage.indexOf("replacement.commit()", validation);
  const rollback = stage.indexOf("replacement.rollback()", validation);
  const finallyBlock = stage.indexOf("} finally {", validation);
  assert.ok(validation >= 0, "candidate validation is missing");
  assert.ok(commit > validation, "the old view must not be disposed before validation");
  assert.ok(rollback > validation, "failed candidate validation must roll back");
  assert.ok(finallyBlock > validation && stage.slice(finallyBlock).includes("replacement.rollback()"));

  const recreate = topLevelFunctionSource("recreateServiceView");
  assert.match(recreate, /pendingServiceViewReplacement\s*=\s*\{/);
  assert.match(recreate, /const commitReplacement = \(\) =>/);
  assert.match(recreate, /const rollbackReplacement = \(\) =>/);
  assert.match(recreate, /serviceNavigationGeneration \+= 1/);
});

test("service and shell recovery stop at every await boundary once application cleanup starts", () => {
  const serviceRecovery = topLevelFunctionSource("recoverServicePage");
  const serviceStage = topLevelFunctionSource("performServiceRecoveryStage");
  const recreateView = topLevelFunctionSource("recreateServiceView");
  const createView = topLevelFunctionSource("createServiceViewForWindow");
  const shellRecovery = topLevelFunctionSource("recoverShellSurface");
  const createWindow = topLevelFunctionSource("createWindow");

  const assertBefore = (source, firstNeedle, secondNeedle, message, start = 0) => {
    const first = source.indexOf(firstNeedle, start);
    const second = source.indexOf(secondNeedle, start);
    assert.ok(first >= start && second > first, message);
    return { first, second };
  };

  assertBefore(
    serviceRecovery,
    "if (quitCleanupStarted)",
    'webSurfaceRecoveryGate.acquire("service-view")',
    "service recovery must check cleanup before acquiring the next stage",
  );
  const serviceAwait = serviceRecovery.indexOf("await performServiceRecoveryStage");
  assert.ok(serviceAwait >= 0);
  const serviceAfterAwait = serviceRecovery.slice(serviceAwait);
  assert.match(
    serviceAfterAwait,
    /if\s*\(\s*quitCleanupStarted[\s\S]{0,100}?\)\s*\{[\s\S]{0,260}?webSurfaceRecoveryGate\.complete\([\s\S]{0,500}?return/,
  );

  const recreateStage = serviceStage.indexOf('stage === "recreate-service-view"');
  assertBefore(
    serviceStage,
    "if (quitCleanupStarted) return false",
    "await recreateServiceView()",
    "service recovery must not recreate its view after cleanup starts",
    recreateStage,
  );
  assertBefore(
    recreateView,
    "if (quitCleanupStarted) return null",
    "const host = window",
    "service-view recreation needs an entry cleanup guard",
  );
  const createViewAwait = createView.indexOf("await ");
  assert.ok(createViewAwait >= 0, "service-view creation must have an asynchronous boundary");
  assertBefore(
    createView,
    "if (quitCleanupStarted)",
    "attachServiceViewEvents(view)",
    "service-view creation must recheck cleanup before attaching the new view",
    createViewAwait,
  );
  assertBefore(
    createView,
    "if (quitCleanupStarted)",
    "new WebContentsView(",
    "service-view creation must not allocate a new view after cleanup starts",
  );

  assertBefore(
    shellRecovery,
    "if (quitCleanupStarted)",
    'webSurfaceRecoveryGate.acquire("desktop-shell")',
    "shell recovery must check cleanup before acquiring the next stage",
  );
  const recreateShell = shellRecovery.indexOf('decision.stage === "recreate-shell"');
  assertBefore(
    shellRecovery,
    "if (quitCleanupStarted)",
    "await createWindow(",
    "shell recovery must not recreate its window after cleanup starts",
    recreateShell,
  );
  const shellStageEnd = shellRecovery.indexOf("webSurfaceRecoveryGate.complete(", recreateShell);
  const shellQuitAfterStage = shellRecovery.lastIndexOf("if (quitCleanupStarted)", shellStageEnd);
  assert.ok(
    shellQuitAfterStage > recreateShell && shellQuitAfterStage < shellStageEnd,
    "shell recovery must stop before advancing after an asynchronous stage",
  );

  assertBefore(
    createWindow,
    "if (quitCleanupStarted)",
    "new BrowserWindow(",
    "shell creation must not allocate a new window after cleanup starts",
  );
  const viewAwait = createWindow.indexOf("await createServiceViewForWindow(host)");
  assert.ok(viewAwait >= 0);
  assertBefore(
    createWindow,
    "if (quitCleanupStarted)",
    "serviceView = view",
    "shell creation must recheck cleanup before publishing the new view",
    viewAwait,
  );
});

test("renderer crashes, hangs, readiness timeout, and GPU loss have bounded recovery paths", () => {
  const serviceEvents = topLevelFunctionSource("attachServiceViewEvents");
  const shellEvents = topLevelFunctionSource("attachShellEvents");
  const watchdog = topLevelFunctionSource("armShellRendererReadyWatchdog");
  const shellRecovery = topLevelFunctionSource("recoverShellSurface");
  const ipc = topLevelFunctionSource("registerIpc");

  for (const source of [serviceEvents, shellEvents]) {
    assert.match(source, /webContents\.on\(\s*"render-process-gone"/);
    assert.match(source, /webContents\.on\(\s*"unresponsive"/);
    assert.match(source, /webContents\.on\(\s*"responsive"/);
  }

  assert.match(mainSource, /const SHELL_RENDERER_READY_TIMEOUT_MS\s*=\s*12_000/);
  assert.match(watchdog, /setTimeout\(/);
  assert.match(watchdog, /SHELL_RENDERER_READY_TIMEOUT_MS/);
  assert.match(watchdog, /desktop\.shell\.ready-timeout/);
  assert.match(ipc, /ipcMain\.handle\(\s*"desktop:rendererReady"/);
  assert.match(ipc, /shellRendererReady\s*=\s*true/);
  assert.match(ipc, /clearShellReadyTimer\(\)/);

  for (const stage of ["reload-shell", "recreate-shell"]) {
    assert.ok(shellRecovery.includes(`"${stage}"`), `${stage} is not connected to shell recovery`);
  }

  const gpuStart = mainSource.indexOf('app.on("child-process-gone"');
  assert.ok(gpuStart >= 0, "GPU child-process-gone handler is missing");
  const gpuBlock = mainSource.slice(gpuStart, mainSource.indexOf("\napp.on(", gpuStart + 1));
  assert.match(gpuBlock, /details\.type\s*!==\s*"GPU"/);
  assert.match(gpuBlock, /desktop\.gpu-process-gone/);
  assert.doesNotMatch(mainSource, /disableHardwareAcceleration\(/);
});

test("destroyed renderer targets trigger recovery only for the active surface", () => {
  const serviceEvents = topLevelFunctionSource("attachServiceViewEvents");
  const shellEvents = topLevelFunctionSource("attachShellEvents");
  const serviceStart = serviceEvents.indexOf('webContents.on("destroyed"');
  const serviceEnd = serviceEvents.indexOf('webContents.on("render-process-gone"', serviceStart);
  assert.ok(serviceStart >= 0 && serviceEnd > serviceStart, "service destroyed handler is missing");
  const serviceDestroyed = serviceEvents.slice(serviceStart, serviceEnd);
  assert.match(serviceDestroyed, /view\s*!==\s*serviceView/);
  assert.match(serviceDestroyed, /quitCleanupStarted/);
  assert.match(serviceDestroyed, /expectedServiceViewRetirements\.has\(view\)/);
  assert.match(serviceDestroyed, /desktop\.service-view\.renderer-gone/);
  assert.match(serviceEvents, /render-process-gone[\s\S]*?expectedServiceViewRetirements\.has\(view\)/);
  assert.match(topLevelFunctionSource("closeServiceView"), /markServiceViewRetiring\(view\)/);
  assert.match(topLevelFunctionSource("closeServiceView"), /clearServiceDocumentState\(view\)/);
  assert.doesNotMatch(
    topLevelFunctionSource("markServiceViewRetiring"),
    /serviceDocumentPolicies|serviceMainFrameRequestIds/,
  );
  assert.match(
    topLevelFunctionSource("markServiceViewRetiringForHostClose"),
    /expectedServiceViewRetirements\.delete\(view\)/,
  );
  const unresponsiveStart = serviceEvents.indexOf('webContents.on("unresponsive"');
  const responsiveStart = serviceEvents.indexOf('webContents.on("responsive"', unresponsiveStart);
  assert.ok(unresponsiveStart >= 0 && responsiveStart > unresponsiveStart);
  const unresponsive = serviceEvents.slice(unresponsiveStart, responsiveStart);
  const retirementChecks = unresponsive.match(/expectedServiceViewRetirements\.has\(view\)/g) || [];
  assert.ok(retirementChecks.length >= 2, "retirement must suppress both immediate and delayed hang reports");

  const shellStart = shellEvents.indexOf('webContents.on("destroyed"');
  const shellEnd = shellEvents.indexOf('webContents.on("render-process-gone"', shellStart);
  assert.ok(shellStart >= 0 && shellEnd > shellStart, "shell destroyed handler is missing");
  const shellDestroyed = shellEvents.slice(shellStart, shellEnd);
  assert.match(shellDestroyed, /host\s*!==\s*window/);
  assert.match(shellDestroyed, /quitCleanupStarted/);
  assert.match(shellDestroyed, /expectedShellRetirements\.has\(host\)/);
  assert.match(shellDestroyed, /desktop\.shell\.renderer-gone/);
  assert.match(shellEvents, /render-process-gone[\s\S]*?expectedShellRetirements\.has\(host\)/);
  assert.match(topLevelFunctionSource("destroyShell"), /expectedShellRetirements\.add\(host\)/);
  assert.match(
    topLevelFunctionSource("markShellRetiringForHostClose"),
    /expectedShellRetirements\.delete\(host\)/,
  );
});

test("blank-window recovery remains reachable from the native application menu", () => {
  const menu = topLevelFunctionSource("installApplicationMenu");
  const boot = topLevelFunctionSource("boot");
  const labels = [
    "\u754c\u9762",
    "\u6062\u590d Sub2API \u9875\u9762\uff08\u4fdd\u7559\u767b\u5f55\uff09",
    "\u91cd\u65b0\u52a0\u8f7d\u5ba2\u6237\u7aef\u754c\u9762",
    "\u6253\u5f00\u7ef4\u4fee\u5305\u76ee\u5f55",
  ];
  for (const label of labels) assert.ok(menu.includes(label), `menu label is missing: ${label}`);

  assert.match(menu, /accelerator:\s*"F5"[\s\S]{0,180}?recoverServicePage\(true\)/);
  assert.match(menu, /accelerator:\s*"CommandOrControl\+Shift\+R"[\s\S]{0,180}?recoverShellSurface\(true\)/);
  assert.match(menu, /accelerator:\s*"CommandOrControl\+Shift\+D"[\s\S]{0,180}?openDiagnosticDirectoryNative\(\)/);
  assert.match(menu, /Menu\.setApplicationMenu\(Menu\.buildFromTemplate\(template\)\)/);
  assert.match(boot, /installApplicationMenu\(\)/);
});

test("bootstrap and repair bundles carry metadata-only web-surface evidence", () => {
  const ipc = topLevelFunctionSource("registerIpc");
  const bundle = topLevelFunctionSource("supportBundleInput");

  assert.match(ipc, /ipcMain\.handle\(\s*"desktop:bootstrap"[\s\S]*?webSurface:\s*webSurfaceUiState/);
  assert.match(ipc, /ipcMain\.handle\(\s*"desktop:recoverServicePage"/);
  assert.match(bundle, /const webSurfaceEvidence = supportWebSurfaceEvidence\(triggerCode\)/);
  assert.match(bundle, /webSurface:\s*webSurfaceEvidence/);
  assert.match(bundle, /const webSurfaceTriggered = triggerCode\.startsWith\("desktop\.service-view\."\)/);
  assert.match(bundle, /const capturedRuntime = \(setupTriggered \|\| webSurfaceTriggered\)/);
  assert.match(bundle, /const runtimeEvidence = selfCheckRuntime \?\? capturedRuntime/);
  assert.match(bundle, /faultLayer:\s*"sub2api-service"/);
  assert.match(bundle, /"sub2api\.frontend\.router-empty"/);
  assert.match(bundle, /"sub2api\.frontend\.bootstrap-empty"/);
  assert.match(
    bundle,
    /!frontendEmpty\s*&&\s*\(fault\.faultLayer === "service-http" \|\| fault\.faultLayer === "sub2api-service"\)/,
  );
});
