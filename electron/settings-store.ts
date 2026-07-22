import { app } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { DesktopSettings } from "./types.js";

function defaults(): DesktopSettings {
  return {
    schemaVersion: 5,
    setupComplete: false,
    distro: "Ubuntu",
    projectDir: "~/sub2api-deploy",
    serviceUrl: "http://127.0.0.1:8080/admin/ops",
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
  private settings: DesktopSettings = defaults();
  private recovered = false;

  constructor() {
    this.dataDir = app.getPath("userData");
    this.file = path.join(this.dataDir, "settings.json");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, "utf8")) as Partial<DesktopSettings>;
      const migration: Partial<DesktopSettings> = parsed.schemaVersion === 5
        ? parsed
        : {
            ...parsed,
            schemaVersion: 5,
            setupComplete: parsed.setupComplete ?? true,
            networkMode: parsed.networkMode ?? "clash",
            autoCheckUpdates: parsed.autoCheckUpdates ?? true,
            aggregateRequestDiagnostics: true,
            autoStart: parsed.autoStart ?? true,
            updateManifestUrl: "",
          };
      this.settings = this.normalize(migration);
      if (parsed.schemaVersion !== 5) {
        await this.persist();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        await this.persist();
        return;
      }
      // A hand-edited or stale settings file must never reach the WSL command layer.
      this.recovered = true;
      this.settings = defaults();
      await this.persist();
    }
  }

  get(): DesktopSettings {
    return { ...this.settings };
  }

  isFirstRun(): boolean {
    return !this.settings.setupComplete;
  }

  wasRecovered(): boolean {
    return this.recovered;
  }

  async save(input: DesktopSettings): Promise<DesktopSettings> {
    this.settings = this.normalize({ ...input, setupComplete: true });
    await this.persist();
    return this.get();
  }

  async saveDraft(input: DesktopSettings): Promise<DesktopSettings> {
    this.settings = this.normalize({ ...input, setupComplete: false });
    await this.persist();
    return this.get();
  }

  async completeSetup(): Promise<DesktopSettings> {
    if (this.settings.setupComplete) return this.get();
    this.settings = this.normalize({ ...this.settings, setupComplete: true });
    await this.persist();
    return this.get();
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
    return {
      schemaVersion: 5,
      setupComplete: merged.setupComplete === true,
      distro,
      projectDir,
      serviceUrl: validateServiceUrl(String(merged.serviceUrl)),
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

  private async persist(): Promise<void> {
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, JSON.stringify(this.settings, null, 2), "utf8");
    await fs.rm(this.file, { force: true });
    await fs.rename(temp, this.file);
  }
}
