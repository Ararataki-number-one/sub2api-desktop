import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manager = await fs.readFile(path.join(project, "resources", "sub2api-manager.sh"), "utf8");
const runtime = await fs.readFile(path.join(project, "resources", "setup-runtime.sh"), "utf8");
const wslManager = await fs.readFile(path.join(project, "electron", "wsl-manager.ts"), "utf8");

test("manager receives a main-process validated WSL proxy endpoint", () => {
  assert.match(wslManager, /networkContextProvider/);
  assert.match(wslManager, /managerProxyEndpoint/);
  assert.match(wslManager, /proxyEndpoint\.host/);
  assert.match(wslManager, /String\(proxyEndpoint\.port\)/);
  assert.match(manager, /UPSTREAM_PROXY_HOST="\$\{17:-none\}"/);
  assert.match(manager, /UPSTREAM_PROXY_PORT="\$\{18:-0\}"/);
});

test("missing Clash context degrades only local read or stop actions and stays visible", () => {
  assert.match(wslManager, /LOCAL_CONTEXT_OPTIONAL_ACTIONS/);
  for (const action of ["status", "logs", "list-backups", "cleanup-backups", "verify-backup", "stop"]) {
    assert.match(wslManager, new RegExp(`\\b${action}\\b`));
  }
  assert.match(wslManager, /contextUnavailable/);
  assert.match(wslManager, /status\.networkReachable = false/);
  assert.match(wslManager, /status\.phase = "degraded"/);
  assert.match(wslManager, /未修改网络设置/);
  assert.doesNotMatch(
    wslManager.match(/LOCAL_CONTEXT_OPTIONAL_ACTIONS[\s\S]*?\]\);/)?.[0] || "",
    /"(?:startup|ensure|repair|restart|provision|update|restore)"/,
  );
});

test("provisioning and the managed relay use the validated endpoint instead of WSL loopback assumptions", () => {
  assert.match(manager, /UPSTREAM_PROXY_URL="http:\/\/\$UPSTREAM_PROXY_HOST:\$UPSTREAM_PROXY_PORT"/);
  assert.match(manager, /proxy_args=\(-x "\$UPSTREAM_PROXY_URL"\)/);
  assert.match(manager, /TCP:\$UPSTREAM_PROXY_HOST:\$UPSTREAM_PROXY_PORT/);
  assert.doesNotMatch(manager, /-x "http:\/\/127\.0\.0\.1:\$PROXY_PORT"/);
  assert.doesNotMatch(manager, /TCP:127\.0\.0\.1:\$PROXY_PORT/);
});

test("the owned setup runtime atomically applies and rolls back only its Docker daemon proxy drop-in", () => {
  assert.match(runtime, /90-sub2api-desktop-proxy\.conf/);
  assert.match(runtime, /SUB2API_DESKTOP_DOCKER_PROXY_V1/);
  assert.match(runtime, /docker_proxy_config_owned/);
  assert.match(runtime, /\(8#\$mode & 0022\) == 0/);
  assert.match(runtime, /\^0\?\[46\]\[04\]\[04\]\$/);
  assert.match(runtime, /"\$\{#lines\[@\]\}" -eq 5/);
  assert.match(runtime, /HTTP_PROXY=http:\/\//);
  assert.match(runtime, /HTTPS_PROXY=http:\/\//);
  assert.match(runtime, /NO_PROXY=localhost,127\.0\.0\.1,::1/);
  assert.match(runtime, /private_ipv4 "\$proxy_host"/);
  assert.match(runtime, /valid_port "\$proxy_port"/);
  assert.match(runtime, /restore_docker_proxy_config/);
  assert.match(runtime, /systemctl daemon-reload/);
  assert.match(runtime, /systemctl restart docker/);
  assert.doesNotMatch(runtime, /rm\s+-rf\s+[^\n]*docker\.service\.d/);
  assert.doesNotMatch(runtime, /https?:\/\/[^\s"']+@/);
});

test("an unowned or malformed Docker proxy file is rejected before any copy or removal", () => {
  const functionStart = runtime.indexOf("configure_docker_daemon_proxy() {");
  const ownershipCheck = runtime.indexOf("docker_proxy_config_owned || fail docker-proxy-config-conflict", functionStart);
  const backupCopy = runtime.indexOf('cp -- "$DOCKER_PROXY_DROPIN" "$backup"', functionStart);
  const removal = runtime.indexOf('rm -f -- "$DOCKER_PROXY_DROPIN"', functionStart);
  assert.ok(functionStart >= 0 && ownershipCheck > functionStart);
  assert.ok(backupCopy > ownershipCheck);
  assert.ok(removal > ownershipCheck);
});
