import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import test from "node:test";

const managerScript = await fs.readFile(new URL("../resources/sub2api-manager.sh", import.meta.url), "utf8");
const wslManager = await fs.readFile(new URL("../electron/wsl-manager.ts", import.meta.url), "utf8");
const managerTypes = await fs.readFile(new URL("../electron/types.ts", import.meta.url), "utf8");

function section(source, start, end) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(startIndex, -1, `missing section start: ${start}`);
  assert.notEqual(endIndex, -1, `missing section end: ${end}`);
  return source.slice(startIndex, endIndex);
}

test("backup protocol is explicit, path-contained, and integrity checked", () => {
  assert.match(managerScript, /BACKUP_SELECTOR="\$\{8:-\}"/);
  assert.match(managerScript, /valid_backup_id\(\)/);
  assert.match(managerScript, /realpath -e -- "\$candidate"/);
  assert.match(managerScript, /dirname -- "\$resolved"/);
  assert.match(managerScript, /write_backup_manifest\(\)/);
  assert.match(managerScript, /verify_backup_static\(\)/);
  assert.match(managerScript, /cmp -s -- "\$COMPOSE_FILE"/);
  assert.match(managerScript, /cmp -s -- \.env/);
  assert.match(managerScript, /pg_dump --format=custom --no-owner --no-privileges/);
  assert.match(managerScript, /pg_restore --list/);
  assert.match(managerScript, /@@BACKUP@@/);
  assert.match(managerScript, /list-backups\) action_list_backups/);
  assert.match(managerScript, /verify-backup\) action_verify_backup/);
  assert.match(managerScript, /restore\) action_restore/);
});

test("restore verifies first and creates a safety backup before destructive work", () => {
  const restore = section(managerScript, "action_restore() {", "action_update() {");
  const verify = restore.indexOf("prepare_backup_verification");
  const safetyBackup = restore.indexOf("create_backup pre-restore");
  const targetReverified = restore.indexOf("journal_stage target-reverified");
  const stopApplication = restore.indexOf("stop sub2api");
  const restoreDatabase = restore.indexOf("restore_database_archive");

  assert.ok(verify >= 0 && verify < safetyBackup);
  assert.ok(safetyBackup < targetReverified);
  assert.ok(targetReverified < stopApplication);
  assert.ok(stopApplication < restoreDatabase);
  assert.match(restore, /acquire_operation_lock/);
  assert.match(restore, /critical-begin database-restore/);
  assert.match(restore, /compose_base_timed 120 stop sub2api/);
  assert.match(managerScript, /compose_base_timed 900 exec/);
  assert.match(restore, /--pull never --no-deps --force-recreate sub2api/);
  assert.doesNotMatch(managerScript, /docker compose down(?:\s|$)/);
  assert.doesNotMatch(managerScript, /down -v/);
});

test("updates persist a journal and retain the pre-update image", () => {
  const update = section(managerScript, "action_update() {", "action_logs() {");
  assert.match(managerScript, /OPERATION_JOURNAL_FILE=/);
  assert.match(managerScript, /operationJournalSafetyBackupPath/);
  assert.match(managerScript, /operationWarning/);
  assert.match(managerScript, /sub2api-desktop-backup:\$backup_id/);
  assert.match(update, /journal_begin update pulling/);
  assert.match(update, /journal_stage backup-ready/);
  assert.match(update, /journal_stage switching/);
  assert.match(managerScript, /docker_timed 900 pull "\$UPDATE_DOCKER_REFERENCE"/);
  assert.match(managerScript, /verify_local_update_candidate\(\)/);
  assert.match(managerScript, /org\.opencontainers\.image\.version/);
  assert.match(managerScript, /org\.opencontainers\.image\.revision/);
  assert.match(managerScript, /org\.opencontainers\.image\.source/);
  assert.match(update, /write_update_image_lock/);
  assert.match(update, /rollback_image "\$old_image_id" "\$base_image_ref"/);
  assert.ok(update.indexOf("pull_and_verify_update_candidate") < update.indexOf("create_backup pre-update"));
  assert.ok(update.indexOf("create_backup pre-update") < update.indexOf("write_update_image_lock"));
  assert.match(update, /compose_managed_timed 300 up -d --pull never/);
});

test("unfinished journals block update and cleanup while restore preserves prior recovery paths", () => {
  const cleanup = section(managerScript, "action_cleanup_backups() {", "prepare_backup_verification() {");
  const restore = section(managerScript, "action_restore() {", "action_update() {");
  const update = section(managerScript, "action_update() {", "action_logs() {");
  assert.match(cleanup, /prepare_operation_journal cleanup/);
  assert.match(update, /prepare_operation_journal update/);
  assert.match(restore, /prepare_operation_journal restore/);
  assert.match(managerScript, /priorBackupPath/);
  assert.match(managerScript, /priorSafetyBackupPath/);
  assert.match(managerScript, /活动操作 journal 引用/);
});

test("proxy availability uses HTTPS 204 and country lookup is display-only", () => {
  const proxyProbe = section(managerScript, "proxy_outbound_ready() {", "container_country() {");
  const containerProbe = section(managerScript, "container_outbound_ready() {", "prepare_container_network() {");
  const matching = section(managerScript, "container_proxy_matches() {", "network_path_ready() {");
  const runtime = section(managerScript, "ensure_runtime() {", "collect_status() {");

  assert.match(proxyProbe, /PROXY_CHECK_URL/);
  assert.match(proxyProbe, /"204"/);
  assert.match(containerProbe, /PROXY_CHECK_URL/);
  assert.match(containerProbe, /(?:"204"|= 204)/);
  assert.doesNotMatch(matching, /country/i);
  assert.ok(runtime.indexOf("proxy_outbound_ready") < runtime.indexOf("proxy_country || true"));
  assert.doesNotMatch(runtime, /\[\[ -n "\$country" \]\] \|\| fail/);
  assert.match(managerScript, /kv networkReachable "\$network_reachable"/);
});

test("WSL manager exposes typed backup APIs and protects restore critical phases", () => {
  assert.match(managerTypes, /export interface BackupInfo/);
  for (const field of ["id", "createdAt", "path", "image", "databaseBytes", "restorable"]) {
    assert.match(managerTypes, new RegExp(`\\b${field}:`));
  }
  assert.match(wslManager, /async listBackups\(/);
  assert.match(wslManager, /async verifyBackup\(/);
  assert.match(wslManager, /async restoreBackup\(/);
  assert.match(wslManager, /operationInput/);
  assert.match(wslManager, /image: image \|\| ""/);
  assert.match(wslManager, /\["update", "restore"\]\.includes\(action\) && criticalPhase/);
});
