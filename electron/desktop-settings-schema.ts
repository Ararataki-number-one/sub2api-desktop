import type { DesktopSettings, ManagedDistroClaimState } from "./types.js";

export interface ManagedDistroClaim {
  state: ManagedDistroClaimState;
  installId: string;
  registrationId: string;
}

export const MANAGED_DISTRO_INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MANAGED_DISTRO_REGISTRATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeManagedDistroClaim(input: {
  setupMode?: unknown;
  distro?: unknown;
  managedDistroClaimState?: unknown;
  managedDistroInstallId?: unknown;
  managedDistroRegistrationId?: unknown;
}): ManagedDistroClaim {
  const eligible = input.setupMode === "managed-wsl" && input.distro === "Ubuntu-24.04";
  const state = input.managedDistroClaimState;
  const installId = typeof input.managedDistroInstallId === "string"
    ? input.managedDistroInstallId.trim().toLowerCase()
    : "";
  const registrationId = typeof input.managedDistroRegistrationId === "string"
    ? input.managedDistroRegistrationId.trim().replace(/^\{|\}$/g, "").toLowerCase()
    : "";
  if (
    eligible
    && state === "pending"
    && MANAGED_DISTRO_INSTALL_ID.test(installId)
    && registrationId === ""
  ) {
    return { state, installId, registrationId: "" };
  }
  if (
    eligible
    && state === "owned"
    && MANAGED_DISTRO_INSTALL_ID.test(installId)
    && MANAGED_DISTRO_REGISTRATION_ID.test(registrationId)
  ) {
    return { state, installId, registrationId };
  }
  return { state: "unclaimed", installId: "", registrationId: "" };
}

export function migrateDesktopSettingsToV6(parsed: Partial<DesktopSettings> & Record<string, unknown>): Partial<DesktopSettings> {
  if (parsed.schemaVersion === 6) {
    const claim = normalizeManagedDistroClaim(parsed);
    return {
      ...parsed,
      managedDistroClaimState: claim.state,
      managedDistroInstallId: claim.installId,
      managedDistroRegistrationId: claim.registrationId,
    };
  }
  return {
    ...parsed,
    schemaVersion: 6,
    setupComplete: parsed.setupComplete ?? true,
    setupMode: "existing-wsl",
    managedDistroClaimState: "unclaimed",
    managedDistroInstallId: "",
    managedDistroRegistrationId: "",
    servicePort: parsed.servicePort ?? 8080,
    apiGatewayEnabled: parsed.apiGatewayEnabled ?? false,
    apiGatewayPort: parsed.apiGatewayPort ?? 18080,
    networkMode: parsed.networkMode ?? "clash",
    autoCheckUpdates: parsed.autoCheckUpdates ?? true,
    aggregateRequestDiagnostics: true,
    autoStart: parsed.autoStart ?? true,
    updateManifestUrl: "",
  };
}
