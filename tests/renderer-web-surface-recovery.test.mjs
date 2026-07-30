import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";

const read = (relativePath) => fs.readFile(new URL(`../${relativePath}`, import.meta.url), "utf8");

test("static boot fallback is visible before renderer JavaScript succeeds", async () => {
  const [html, css] = await Promise.all([read("index.html"), read("src/boot.css")]);

  assert.match(html, /<link rel="stylesheet" href="\/src\/boot\.css"\s*\/>/);
  assert.match(html, /<main class="boot-fallback"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /正在启动客户端界面…/);
  assert.match(html, /如果原 Sub2API 网页无法显示，这里仍会提供安全恢复入口。/);
  assert.ok(
    html.indexOf("/src/boot.css") < html.indexOf("/src/main.ts"),
    "boot stylesheet must load before the renderer module",
  );
  assert.match(css, /\.boot-fallback\s*\{/);
  assert.match(css, /\.boot-fallback__progress::after\s*\{/);
});

test("preload exposes the renderer-ready and web-surface recovery IPC contract", async () => {
  const [preload, rendererTypes] = await Promise.all([
    read("electron/preload.cts"),
    read("src/types.ts"),
  ]);

assert.match(preload, /rendererReady:\s*\(state: "ready" \| "fatal" = "ready"\): Promise<void> =>/);
  assert.match(preload, /recoverServicePage:\s*\(\): Promise<WebSurfaceRecoveryResult> => ipcRenderer\.invoke\("desktop:recoverServicePage"\)/);
  assert.match(preload, /onWebSurfaceState:[\s\S]*?ipcRenderer\.on\("desktop:webSurfaceState", listener\)[\s\S]*?removeListener\("desktop:webSurfaceState", listener\)/);

  assert.match(rendererTypes, /export interface WebSurfaceUiState\s*\{[\s\S]*?surface:\s*"service-view"/);
  assert.match(rendererTypes, /state:\s*"idle" \| "loading" \| "ready" \| "recovering" \| "blank" \| "failed"/);
  assert.match(rendererTypes, /export interface WebSurfaceRecoveryResult\s*\{[\s\S]*?recovered:\s*boolean;[\s\S]*?state:\s*WebSurfaceUiState/);
  assert.match(rendererTypes, /export interface BootstrapData\s*\{[\s\S]*?webSurface:\s*WebSurfaceUiState/);
});

test("renderer keeps a persistent novice-safe recovery surface for blank or failed pages", async () => {
  const source = await read("src/main.ts");

  assert.match(source, /webSurface = next\.webSurface/);
  assert.match(source, /bridge\.onWebSurfaceState\(\(next\) => \{[\s\S]*?webSurface = next;[\s\S]*?updateUi\(\)/);
assert.match(source, /await bridge\.rendererReady\(\)/);
assert.match(source, /bridge\.rendererReady\("fatal"\)/);
assert.match(source, /data-fatal-action="reload"/);
assert.match(source, /exportDiagnosticReport\("web-surface"\)/);
assert.match(source, /openDiagnosticDirectory\(\)/);
  assert.match(source, /Sub2API 网页没有显示内容/);
  assert.match(source, /按安全顺序唤醒网页前端、刷新并重建显示区域/);
  assert.doesNotMatch(source, /刷新网页缓存并重建显示区域/);
  assert.match(source, /一键恢复页面（保留登录）/);
  assert.match(source, /只读自检/);
  assert.match(source, /导出 AI 维修包/);
  assert.match(source, /不会改动数据库、账号、WSL、Docker 或容器/);
  assert.match(source, /data-web-surface-action="recover"/);
  assert.match(source, /data-web-surface-action="selfcheck"/);
  assert.match(source, /data-web-surface-action="report"/);
  assert.match(source, /const showService = serviceVisible && !webSurfaceNeedsRecovery\(\)/);
});

test("toolbar refresh and one-click recovery handle IPC failures without an unhandled promise", async () => {
  const source = await read("src/main.ts");

  assert.match(source, /#reload-button"\)\?\.addEventListener\("click", \(\) => void reloadServiceUi\(\)\)/);
  assert.match(source, /async function reloadServiceUi\(\): Promise<void> \{[\s\S]*?try \{[\s\S]*?await bridge\.reloadService\(\);[\s\S]*?\} catch \{[\s\S]*?markWebSurfaceFailure\("desktop\.webview-reload-failed"\)/);
  assert.match(source, /async function recoverServicePageUi\(\): Promise<void> \{[\s\S]*?await bridge\.recoverServicePage\(\)[\s\S]*?\} catch \{[\s\S]*?markWebSurfaceFailure\("desktop\.webview-recovery-failed"\)/);
  assert.match(source, /button\.dataset\.webSurfaceAction === "selfcheck"\) void recheckEvidence\(\)/);
  assert.match(source, /button\.dataset\.webSurfaceAction === "report"\) void exportDiagnosticReport\("web-surface"\)/);
});
