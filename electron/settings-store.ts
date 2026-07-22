import { app } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { DesktopSettings } from "./types.js";
import { migrateDesktopSettingsToV6, normalizeManagedDistroClaim } from "./desktop-settings-schema.js";
import {
  commitAtomicTextGeneration,
  loadTextGeneration,
  SerialMutationQueue,
  type TextGeneration,
} from "./atomic-settings-file.js";

export type SettingsIntegrityState = "healthy" | "backup-recovered" | "generations-unavailable";

function defaults(): DesktopSettings {
  return {
    schemaVersion: 6,
    setupComplete: false,
    setupMode: "managed-wsl",
    managedDistroClaimState: "unclaimed",
    managedDistroInstallId: "",
    managedDistroRegistrationId: "",
    distro: "Ubuntu",
    projectDir: "~/sub2api-deploy",
    serviceUrl: "http://127.0.0.1:8080/admin/ops",
    servicePort: 8080,
    apiGatewayEnabled: true,
    apiGatewayPort: 18080,
    networkMode: "direct",
    proxyPort: 7897,
    relayPort: 17897,
    autoStart: true,
    autoLaunchClash: true,
    clashPath: "C:\\Program Files\\Clash Verge\\clash-verge.exe",
    autoCheckUpdates: true,
    aggregateRequestDiagnostics: true,
    updateManifestUrl: "",
  };
}

function validatePort(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${label}必须是 1 到 65535 之间的整数`);
  }
  return value;
}

function validateServiceUrl(value: string): string {
  const url = new URL(value.trim());
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error("Sub2API 服务地址必须指向本机");
  }
  if (url.username || url.password) {
    throw new Error("Sub2API 服务地址不能包含登录凭据");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Sub2API 服务地址必须使用 HTTP 或 HTTPS");
  }
  if (url.hostname !== "127.0.0.1") url.hostname = "127.0.0.1";
  return url.toString();
}

export class SettingsStore {
  readonly dataDir: string;
  private readonly file: string;
  private readonly backupFile: string;
  private settings: DesktopSettings = defaults();
  private integrityState: SettingsIntegrityState = "healthy";
  private readonly mutationQueue = new SerialMutationQueue();

  constructor() {
    this.dataDir = app.getPath("userData");
    this.file = path.join(this.dataDir, "settings.json");
    this.backupFile = path.join(this.dataDir, "settings.json.bak");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    const primaryExists = await fs.stat(this.file).then(() => true, () => false);
    const backupExists = await fs.stat(this.backupFile).then(() => true, () => false);
    if (!primaryExists && !backupExists) {
      this.settings = defaults();
      await this.persist(this.settings);
      return;
    }
    let loaded: TextGeneration<{ settings: DesktopSettings; migrationRequired: boolean }>;
    try {
      loaded = await loadTextGeneration(this.file, this.backupFile, (raw) => {
        const parsed = JSON.parse(raw) as Partial<DesktopSettings> & Record<string, unknown>;
        return {
          settings: this.normalize(migrateDesktopSettingsToV6(parsed)),
          migrationRequired: parsed.schemaVersion !== 6,
        };
      });
    } catch {
      // Preserve both failed generations for diagnostics. Defaults are read-only
      // in this state, so they can never become a new ownership claim by accident.
      this.integrityState = "generations-unavailable";
      this.settings = defaults();
      return;
    }
    this.settings = loaded.value.settings;
    this.integrityState = loaded.source === "backup" ? "backup-recovered" : "healthy";
    if (loaded.value.migrationRequired) {
      await this.persist(this.settings, this.settings);
    }
  }

  get(): DesktopSettings {
    return { ...this.settings };
  }

  isFirstRun(): boolean {
    return !this.settings.setupComplete;
  }

  wasRecovered(): boolean {
    return this.integrityState !== "healthy";
  }

  getIntegrityState(): SettingsIntegrityState {
    return this.integrityState;
  }

  assertMutationsAllowed(): void {
    if (this.integrityState === "generations-unavailable") {
      throw new Error("settings-generations-unavailable");
    }
  }

  async save(input: DesktopSettings): Promise<DesktopSettings> {
    return this.enqueueMutation(() => this.normalize({ ...input, setupComplete: true }));
  }

  async saveDraft(input: DesktopSettings): Promise<DesktopSettings> {
    return this.enqueueMutation(() => this.normalize({ ...input, setupComplete: false }));
  }

  async completeSetup(): Promise<DesktopSettings> {
    return this.enqueueMutation((current) => current.setupComplete
      ? null
      : this.normalize({ ...current, setupComplete: true }));
  }

  validate(input: DesktopSettings): DesktopSettings {
    return this.normalize(input);
  }

  private normalize(input: Partial<DesktopSettings>): DesktopSettings {
    const merged = { ...defaults(), ...input };
    const distro = String(merged.distro).trim();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(distro)) throw new Error("WSL 发行版名称无效");
    const projectDir = String(merged.projectDir).trim();
    if (!projectDir || projectDir.length > 300 || /[\r\n\0]/.test(projectDir)) {
      throw new Error("WSL 项目目录无效");
    }
    const clashValue = String(merged.clashPath).trim();
    if ((merged.networkMode === "clash" && !clashValue) || /[\r\n\0]/.test(clashValue)) {
      throw new Error("Clash Verge 路径无效");
    }
    if (!(["direct", "clash"] as const).includes(merged.networkMode)) throw new Error("网络模式无效");
    const servicePort = validatePort(Number(merged.servicePort || 8080), "Sub2API 服务端口");
    const apiGatewayPort = validatePort(Number(merged.apiGatewayPort || 18080), "对话观察端口");
    if (servicePort === apiGatewayPort) throw new Error("Sub2API 服务端口和对话观察端口不能相同");
    const setupMode = merged.setupMode === "managed-wsl" ? "managed-wsl" : "existing-wsl";
    const claim = normalizeManagedDistroClaim({
      setupMode,
      distro,
      managedDistroClaimState: merged.managedDistroClaimState,
      managedDistroInstallId: merged.managedDistroInstallId,
      managedDistroRegistrationId: merged.managedDistroRegistrationId,
    });
    return {
      schemaVersion: 6,
      setupComplete: merged.setupComplete === true,
      setupMode,
      managedDistroClaimState: claim.state,
      managedDistroInstallId: claim.installId,
      managedDistroRegistrationId: claim.registrationId,
      distro,
      projectDir,
      serviceUrl: validateServiceUrl(String(merged.serviceUrl)),
      servicePort,
      apiGatewayEnabled: merged.apiGatewayEnabled === true,
      apiGatewayPort,
      networkMode: merged.networkMode,
      proxyPort: validatePort(Number(merged.proxyPort), "Clash 端口"),
      relayPort: validatePort(Number(merged.relayPort), "中转端口"),
      autoStart: merged.autoStart === true,
      autoLaunchClash: merged.autoLaunchClash === true,
      clashPath: clashValue ? path.resolve(clashValue) : "",
      autoCheckUpdates: merged.autoCheckUpdates === true,
      aggregateRequestDiagnostics: merged.aggregateRequestDiagnostics !== false,
      updateManifestUrl: "",
    };
  }

  private async persist(next: DesktopSettings, previous?: DesktopSettings): Promise<void> {
    const serialized = `${JSON.stringify(next, null, 2)}\n`;
    JSON.parse(serialized);
    const previousSerialized = previous ? `${JSON.stringify(previous, null, 2)}\n` : undefined;
    await commitAtomicTextGeneration(this.file, this.backupFile, serialized, previousSerialized);
  }

  private enqueueMutation(
    createNext: (current: Readonly<DesktopSettings>) => DesktopSettings | null,
  ): Promise<DesktopSettings> {
    return this.mutationQueue.run(async () => {
      this.assertMutationsAllowed();
      const previous = this.settings;
      const next = createNext(Object.freeze({ ...previous }));
      if (!next) return this.get();
      await this.persist(next, previous);
      this.settings = next;
      this.integrityState = "healthy";
      return this.get();
    });
  }
}
