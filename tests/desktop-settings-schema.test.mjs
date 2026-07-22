import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compiledRoot = path.resolve(project, process.env.SUB2API_DESKTOP_COMPILED_DIR || "dist-electron");
const module = await import(pathToFileURL(path.join(compiledRoot, "desktop-settings-schema.js")).href);
const { migrateDesktopSettingsToV6, normalizeManagedDistroClaim } = module;

const installId = "11111111-1111-4111-8111-111111111111";
const registrationId = "22222222-2222-4222-8222-222222222222";

test("schema 5 migration preserves ordinary settings but never inherits managed ownership", () => {
  const migrated = migrateDesktopSettingsToV6({
    schemaVersion: 5,
    setupComplete: true,
    setupMode: "managed-wsl",
    managedDistroOwned: true,
    distro: "Ubuntu-24.04",
    projectDir: "~/custom-project",
  });

  assert.equal(migrated.schemaVersion, 6);
  assert.equal(migrated.setupComplete, true);
  assert.equal(migrated.setupMode, "existing-wsl");
  assert.equal(migrated.distro, "Ubuntu-24.04");
  assert.equal(migrated.projectDir, "~/custom-project");
  assert.equal(migrated.managedDistroClaimState, "unclaimed");
  assert.equal(migrated.managedDistroInstallId, "");
  assert.equal(migrated.managedDistroRegistrationId, "");
});

test("an intermediate schema 6 boolean cannot promote a distro to owned", () => {
  const migrated = migrateDesktopSettingsToV6({
    schemaVersion: 6,
    setupMode: "managed-wsl",
    distro: "Ubuntu-24.04",
    managedDistroOwned: true,
  });

  assert.equal(migrated.managedDistroClaimState, "unclaimed");
  assert.equal(migrated.managedDistroInstallId, "");
  assert.equal(migrated.managedDistroRegistrationId, "");
});

test("pending and owned claims require their exact immutable evidence", () => {
  assert.deepEqual(normalizeManagedDistroClaim({
    setupMode: "managed-wsl",
    distro: "Ubuntu-24.04",
    managedDistroClaimState: "pending",
    managedDistroInstallId: installId,
    managedDistroRegistrationId: "",
  }), { state: "pending", installId, registrationId: "" });

  assert.deepEqual(normalizeManagedDistroClaim({
    setupMode: "managed-wsl",
    distro: "Ubuntu-24.04",
    managedDistroClaimState: "owned",
    managedDistroInstallId: installId,
    managedDistroRegistrationId: `{${registrationId.toUpperCase()}}`,
  }), { state: "owned", installId, registrationId });

  for (const invalid of [
    { setupMode: "existing-wsl", distro: "Ubuntu-24.04", managedDistroClaimState: "owned", managedDistroInstallId: installId, managedDistroRegistrationId: registrationId },
    { setupMode: "managed-wsl", distro: "Debian", managedDistroClaimState: "owned", managedDistroInstallId: installId, managedDistroRegistrationId: registrationId },
    { setupMode: "managed-wsl", distro: "Ubuntu-24.04", managedDistroClaimState: "owned", managedDistroInstallId: installId, managedDistroRegistrationId: "" },
    { setupMode: "managed-wsl", distro: "Ubuntu-24.04", managedDistroClaimState: "pending", managedDistroInstallId: installId, managedDistroRegistrationId: registrationId },
  ]) {
    assert.deepEqual(normalizeManagedDistroClaim(invalid), { state: "unclaimed", installId: "", registrationId: "" });
  }
});
