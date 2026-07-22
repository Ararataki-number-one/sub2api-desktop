import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import path from "node:path";
import type { ManagedDistroId } from "./setup-journal.js";

export type WindowsPrerequisiteActionId = "enable-wsl" | "update-wsl" | "install-managed-distro";

export interface FixedWindowsProcessRequest {
  executable: "wsl.exe" | "dism.exe" | "reg.exe" | "powershell.exe";
  arguments: readonly string[];
  timeoutMs: number;
  windowsHide: boolean;
  elevated: boolean;
}

export interface FixedWindowsProcessResult {
  exitCode: number;
  stdout: string;
  timedOut: boolean;
}

export interface WindowsProcessRunner {
  run(request: FixedWindowsProcessRequest): Promise<FixedWindowsProcessResult>;
}

export interface WindowsHostFacts {
  platform: NodeJS.Platform;
  architecture: string;
  release: string;
}

export interface WindowsHardwareFacts {
  firmwareVirtualizationEnabled: boolean | null;
  slatSupported: boolean | null;
  hypervisorPresent: boolean | null;
}

export interface WindowsStoragePaths {
  systemPath: string;
  userDataPath: string;
}

export interface WindowsDiskSpaceProbe {
  freeBytes(storagePath: string): Promise<number | null>;
}

export type WindowsPrerequisiteBlockCode =
  | "unsupported-windows"
  | "unsupported-windows-architecture"
  | "firmware-virtualization-disabled"
  | "slat-not-supported"
  | "windows-virtualization-status-unavailable"
  | "windows-hypervisor-not-running"
  | "system-drive-space-unavailable"
  | "system-drive-space-insufficient"
  | "userdata-drive-space-unavailable"
  | "userdata-drive-space-insufficient";

export interface WindowsPrerequisiteInventory {
  windowsSupported: boolean;
  windowsBuild: number;
  architectureSupported: boolean;
  wslFeatureEnabled: boolean;
  virtualMachinePlatformEnabled: boolean;
  wslFeaturesReady: boolean;
  wslInstalled: boolean;
  wslRuntimeReady: boolean | null;
  wslVersionSupported: boolean | null;
  wslVersion: string | null;
  windowsRebootPending: boolean;
  firmwareVirtualizationEnabled: boolean | null;
  slatSupported: boolean | null;
  hypervisorPresent: boolean | null;
  systemDriveFreeBytes: number | null;
  userDataDriveFreeBytes: number | null;
  blockingCodes: WindowsPrerequisiteBlockCode[];
  distroListAvailable: boolean;
  managedDistroInstalled: boolean;
  managedDistroRegistrationStatus: "absent" | "unique" | "ambiguous" | "unavailable";
  managedDistroRegistrationId: string;
}

export interface WindowsPrerequisiteActionResult {
  actionId: WindowsPrerequisiteActionId;
  accepted: boolean;
  restartMayBeRequired: boolean;
  failureCode?:
    | "windows-action-failed"
    | "windows-action-timeout"
    | "windows-policy-blocked"
    | "wsl-update-failed"
    | "wsl-update-timeout"
    | "uac-cancelled";
}

interface ManagedDistroPolicy {
  wslName: string;
  distroId: "ubuntu" | "debian";
  versionIds: readonly string[];
}

export const MANAGED_DISTROS: Readonly<Record<ManagedDistroId, ManagedDistroPolicy>> = Object.freeze({
  "ubuntu-24.04": Object.freeze({ wslName: "Ubuntu-24.04", distroId: "ubuntu", versionIds: Object.freeze(["24.04"]) }),
  debian: Object.freeze({ wslName: "Debian", distroId: "debian", versionIds: Object.freeze(["12", "13"]) }),
});

const MAX_OUTPUT_BYTES = 256 * 1024;
const MINIMUM_WINDOWS_BUILD = 19041;
export const MINIMUM_SETUP_FREE_BYTES = 5 * 1024 ** 3;
const REGISTRATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LXSS_REGISTRATION_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$path='Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'",
  "try { if (Test-Path -LiteralPath $path) { Get-ChildItem -LiteralPath $path | ForEach-Object { $name=[string]$_.GetValue('DistributionName',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); if ($name) { [Console]::Out.WriteLine(('@@LXSS@@{0}`t{1}' -f $_.PSChildName,$name)) } } } } catch { exit 2 }",
].join("; ");
const HARDWARE_FACTS_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "try {",
  "$cpus=@(Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop)",
  "$computer=Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop",
  "$firmware=@($cpus | ForEach-Object { $_.VirtualizationFirmwareEnabled } | Where-Object { $_ -is [bool] })",
  "$slat=@($cpus | ForEach-Object { $_.SecondLevelAddressTranslationExtensions } | Where-Object { $_ -is [bool] })",
  "$firmwareValue=if($firmware.Count -eq 0){$null}else{-not ($firmware -contains $false)}",
  "$slatValue=if($slat.Count -eq 0){$null}else{-not ($slat -contains $false)}",
  "$hypervisorValue=if($computer.HypervisorPresent -is [bool]){[bool]$computer.HypervisorPresent}else{$null}",
  "[ordered]@{firmwareVirtualizationEnabled=$firmwareValue;slatSupported=$slatValue;hypervisorPresent=$hypervisorValue} | ConvertTo-Json -Compress",
  "} catch { [ordered]@{firmwareVirtualizationEnabled=$null;slatSupported=$null;hypervisorPresent=$null} | ConvertTo-Json -Compress; exit 2 }",
].join("; ");

function decodeWindowsOutput(buffer: Buffer): string {
  return buffer.includes(0) ? buffer.toString("utf16le").replace(/\0/g, "") : buffer.toString("utf8");
}

export class NodeWindowsProcessRunner implements WindowsProcessRunner {
  async run(request: FixedWindowsProcessRequest): Promise<FixedWindowsProcessResult> {
    return new Promise((resolve) => {
      const child = spawn(request.executable, [...request.arguments], {
        windowsHide: request.windowsHide,
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let timedOut = false;
      let settled = false;
      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode, stdout: decodeWindowsOutput(Buffer.concat(chunks)), timedOut });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
        finish(124);
      }, request.timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => {
        if (bytes >= MAX_OUTPUT_BYTES) return;
        const accepted = chunk.subarray(0, MAX_OUTPUT_BYTES - bytes);
        chunks.push(accepted);
        bytes += accepted.length;
      });
      child.once("error", () => finish(127));
      child.once("close", (code) => finish(code ?? 1));
    });
  }
}

function parseWindowsBuild(release: string): number {
  const match = /^\d+\.\d+\.(\d+)/.exec(release);
  return match ? Number(match[1]) : 0;
}

function featureEnabled(result: FixedWindowsProcessResult): boolean {
  return result.exitCode === 0 && /^State\s*:\s*Enabled\s*$/im.test(result.stdout);
}

function normalizeDistroNames(output: string): string[] {
  return output
    .replace(/\0/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\*\s*/, ""))
    .filter((line) => /^[A-Za-z0-9._-]{1,80}$/.test(line));
}

export interface LxssRegistration {
  registrationId: string;
  distroName: string;
}

export function parseLxssRegistrations(output: string): LxssRegistration[] {
  const registrations: LxssRegistration[] = [];
  for (const line of output.replace(/\0/g, "").split(/\r?\n/)) {
    if (!line.startsWith("@@LXSS@@")) continue;
    const parts = line.slice("@@LXSS@@".length).split("\t");
    if (parts.length !== 2) throw new Error("managed-distro-registration-protocol-invalid");
    const registrationId = parts[0].trim().replace(/^\{|\}$/g, "").toLowerCase();
    const distroName = parts[1].trim();
    if (!REGISTRATION_ID.test(registrationId) || !/^[A-Za-z0-9._-]{1,80}$/.test(distroName)) {
      throw new Error("managed-distro-registration-protocol-invalid");
    }
    registrations.push({ registrationId, distroName });
  }
  return registrations;
}

const EMPTY_HARDWARE_FACTS: Readonly<WindowsHardwareFacts> = Object.freeze({
  firmwareVirtualizationEnabled: null,
  slatSupported: null,
  hypervisorPresent: null,
});

export function parseWindowsHardwareFacts(output: string): WindowsHardwareFacts {
  try {
    const parsed = JSON.parse(output.replace(/\0/g, "").trim()) as Record<string, unknown>;
    const keys = ["firmwareVirtualizationEnabled", "slatSupported", "hypervisorPresent"] as const;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).some((key) => !keys.includes(key as typeof keys[number]))) {
      return { ...EMPTY_HARDWARE_FACTS };
    }
    const result = { ...EMPTY_HARDWARE_FACTS };
    for (const key of keys) {
      if (parsed[key] === true || parsed[key] === false || parsed[key] === null) result[key] = parsed[key] as boolean | null;
    }
    return result;
  } catch {
    return { ...EMPTY_HARDWARE_FACTS };
  }
}

export function parseWslVersion(output: string): string | null {
  const firstLine = output.replace(/\0/g, "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  if (!firstLine) return null;
  const match = /(?:^|[^0-9])(\d+\.\d+(?:\.\d+){1,2})(?:[^0-9]|$)/.exec(firstLine);
  if (!match) return null;
  const parts = match[1].split(".").map(Number);
  return parts.every((part) => Number.isSafeInteger(part) && part >= 0 && part <= 65535) ? match[1] : null;
}

function managedRegistration(
  result: FixedWindowsProcessResult,
  wslName: string,
): Pick<WindowsPrerequisiteInventory, "managedDistroRegistrationStatus" | "managedDistroRegistrationId"> {
  if (result.exitCode !== 0 || result.timedOut) {
    return { managedDistroRegistrationStatus: "unavailable", managedDistroRegistrationId: "" };
  }
  let matches: LxssRegistration[];
  try {
    matches = parseLxssRegistrations(result.stdout)
      .filter((entry) => entry.distroName.toLowerCase() === wslName.toLowerCase());
  } catch {
    return { managedDistroRegistrationStatus: "unavailable", managedDistroRegistrationId: "" };
  }
  if (matches.length === 0) return { managedDistroRegistrationStatus: "absent", managedDistroRegistrationId: "" };
  if (matches.length !== 1) return { managedDistroRegistrationStatus: "ambiguous", managedDistroRegistrationId: "" };
  return { managedDistroRegistrationStatus: "unique", managedDistroRegistrationId: matches[0].registrationId };
}

function plainRequest(
  executable: FixedWindowsProcessRequest["executable"],
  args: readonly string[],
  timeoutMs = 20_000,
): FixedWindowsProcessRequest {
  return { executable, arguments: args, timeoutMs, windowsHide: true, elevated: false };
}

const ELEVATED_WSL_SCRIPTS: Readonly<Record<Exclude<WindowsPrerequisiteActionId, "install-managed-distro" | "update-wsl">, string>> = Object.freeze({
  "enable-wsl": "try { $p=Start-Process -FilePath \"$env:SystemRoot\\System32\\wsl.exe\" -ArgumentList @('--install','--no-distribution') -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { if ($_.Exception.NativeErrorCode -eq 1223) { exit 1223 }; exit 1 }",
});

export type WslUpdateSource = "web-download" | "standard";

function updateWslScript(source: WslUpdateSource): string {
  const argumentsLiteral = source === "web-download" ? "@('--update','--web-download')" : "@('--update')";
  return `try { $p=Start-Process -FilePath \"$env:SystemRoot\\System32\\wsl.exe\" -ArgumentList ${argumentsLiteral} -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { if ($_.Exception.NativeErrorCode -eq 1223) { exit 1223 }; if ($_.Exception.NativeErrorCode -eq 1260) { exit 1260 }; exit 1 }`;
}

function distroInstallScript(distro: ManagedDistroId): string {
  const wslName = MANAGED_DISTROS[distro]?.wslName;
  if (!wslName) throw new Error("unsupported-managed-distro");
  // wslName is selected only from MANAGED_DISTROS; it never originates in the renderer.
  return `try { $p=Start-Process -FilePath \"$env:SystemRoot\\System32\\wsl.exe\" -ArgumentList @('--install','--distribution','${wslName}','--no-launch','--web-download') -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { if ($_.Exception.NativeErrorCode -eq 1223) { exit 1223 }; exit 1 }`;
}

export function createWindowsPrerequisitePlan(
  actionId: WindowsPrerequisiteActionId,
  distro: ManagedDistroId,
  updateSource: WslUpdateSource = "web-download",
): FixedWindowsProcessRequest {
  let script: string;
  if (actionId === "install-managed-distro") script = distroInstallScript(distro);
  else if (actionId === "update-wsl") {
    if (updateSource !== "web-download" && updateSource !== "standard") throw new Error("unsupported-wsl-update-source");
    script = updateWslScript(updateSource);
  } else if (actionId === "enable-wsl") script = ELEVATED_WSL_SCRIPTS[actionId];
  else throw new Error("unsupported-windows-setup-action");
  return {
    executable: "powershell.exe",
    arguments: ["-NoProfile", "-NonInteractive", "-Command", script],
    timeoutMs: actionId === "install-managed-distro" ? 30 * 60_000 : 10 * 60_000,
    windowsHide: true,
    elevated: true,
  };
}

function nullableCommandReady(results: readonly FixedWindowsProcessResult[]): boolean | null {
  if (results.some((result) => result.exitCode === 0 && !result.timedOut)) return true;
  if (results.some((result) => result.timedOut)) return null;
  return false;
}

function defaultStoragePaths(): WindowsStoragePaths {
  return {
    systemPath: process.env.SystemRoot || path.parse(os.homedir()).root || os.homedir(),
    userDataPath: process.env.APPDATA || os.homedir(),
  };
}

class NodeWindowsDiskSpaceProbe implements WindowsDiskSpaceProbe {
  async freeBytes(storagePath: string): Promise<number | null> {
    if (!storagePath) return null;
    try {
      const stat = await fs.statfs(storagePath);
      const bytes = stat.bavail * stat.bsize;
      return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
    } catch {
      return null;
    }
  }
}

interface BlockingCodeInput {
  windowsPlatformSupported: boolean;
  windowsBuildSupported: boolean;
  architectureSupported: boolean;
  wslFeaturesReady: boolean;
  wslRuntimeReady: boolean | null;
  windowsRebootPending: boolean;
  firmwareVirtualizationEnabled: boolean | null;
  slatSupported: boolean | null;
  hypervisorPresent: boolean | null;
  systemDriveFreeBytes: number | null;
  userDataDriveFreeBytes: number | null;
}

export function windowsPrerequisiteBlockingCodes(input: BlockingCodeInput): WindowsPrerequisiteBlockCode[] {
  const codes: WindowsPrerequisiteBlockCode[] = [];
  if (!input.windowsPlatformSupported || !input.windowsBuildSupported) codes.push("unsupported-windows");
  if (!input.architectureSupported) codes.push("unsupported-windows-architecture");
  if (input.wslRuntimeReady !== true) {
    if (input.firmwareVirtualizationEnabled === false) codes.push("firmware-virtualization-disabled");
    if (input.slatSupported === false) codes.push("slat-not-supported");
    if (
      input.firmwareVirtualizationEnabled === null
      && input.slatSupported === null
      && input.hypervisorPresent === null
    ) codes.push("windows-virtualization-status-unavailable");
    if (
      input.wslFeaturesReady
      && !input.windowsRebootPending
      && input.hypervisorPresent === false
    ) codes.push("windows-hypervisor-not-running");
  }
  if (input.systemDriveFreeBytes === null) codes.push("system-drive-space-unavailable");
  else if (input.systemDriveFreeBytes < MINIMUM_SETUP_FREE_BYTES) codes.push("system-drive-space-insufficient");
  if (input.userDataDriveFreeBytes === null) codes.push("userdata-drive-space-unavailable");
  else if (input.userDataDriveFreeBytes < MINIMUM_SETUP_FREE_BYTES) codes.push("userdata-drive-space-insufficient");
  return codes;
}

function actionResult(
  actionId: WindowsPrerequisiteActionId,
  result: FixedWindowsProcessResult,
): WindowsPrerequisiteActionResult {
  const accepted = result.exitCode === 0 || result.exitCode === 3010;
  const failureCode = accepted
    ? undefined
    : result.timedOut
      ? actionId === "update-wsl" ? "wsl-update-timeout" : "windows-action-timeout"
      : result.exitCode === 1223
        ? "uac-cancelled"
        : result.exitCode === 1260 || result.exitCode === 5
          ? "windows-policy-blocked"
          : actionId === "update-wsl" ? "wsl-update-failed" : "windows-action-failed";
  return {
    actionId,
    accepted,
    restartMayBeRequired: accepted && (result.exitCode === 3010 || actionId === "enable-wsl"),
    ...(failureCode ? { failureCode } : {}),
  };
}

export class WindowsPrerequisites {
  constructor(
    private readonly runner: WindowsProcessRunner = new NodeWindowsProcessRunner(),
    private readonly hostFacts: () => WindowsHostFacts = () => ({
      platform: process.platform,
      architecture: process.arch,
      release: os.release(),
    }),
    private readonly storagePaths: () => WindowsStoragePaths = defaultStoragePaths,
    private readonly diskSpace: WindowsDiskSpaceProbe = new NodeWindowsDiskSpaceProbe(),
  ) {}

  async inventory(distro: ManagedDistroId): Promise<WindowsPrerequisiteInventory> {
    const policy = MANAGED_DISTROS[distro];
    if (!policy) throw new Error("unsupported-managed-distro");
    const facts = this.hostFacts();
    const windowsBuild = parseWindowsBuild(facts.release);
    let storagePaths: WindowsStoragePaths;
    try {
      storagePaths = this.storagePaths();
    } catch {
      storagePaths = { systemPath: "", userDataPath: "" };
    }
    const [wslFeature, vmFeature, status, version, distros, componentReboot, updateReboot, registrations, hardware, systemDriveFreeBytes, userDataDriveFreeBytes] = await Promise.all([
      this.runner.run(plainRequest("dism.exe", ["/Online", "/English", "/Get-FeatureInfo", "/FeatureName:Microsoft-Windows-Subsystem-Linux"])),
      this.runner.run(plainRequest("dism.exe", ["/Online", "/English", "/Get-FeatureInfo", "/FeatureName:VirtualMachinePlatform"])),
      this.runner.run(plainRequest("wsl.exe", ["--status"])),
      this.runner.run(plainRequest("wsl.exe", ["--version"])),
      this.runner.run(plainRequest("wsl.exe", ["--list", "--quiet"])),
      this.runner.run(plainRequest("reg.exe", ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending"])),
      this.runner.run(plainRequest("reg.exe", ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired"])),
      this.runner.run(plainRequest("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", LXSS_REGISTRATION_SCRIPT])),
      this.runner.run(plainRequest("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", HARDWARE_FACTS_SCRIPT])).then((result) => parseWindowsHardwareFacts(result.stdout), () => ({ ...EMPTY_HARDWARE_FACTS })),
      this.diskSpace.freeBytes(storagePaths.systemPath).catch(() => null),
      this.diskSpace.freeBytes(storagePaths.userDataPath).catch(() => null),
    ]);
    const wslFeatureEnabled = featureEnabled(wslFeature);
    const virtualMachinePlatformEnabled = featureEnabled(vmFeature);
    const wslFeaturesReady = wslFeatureEnabled && virtualMachinePlatformEnabled;
    const distroListAvailable = distros.exitCode === 0 && !distros.timedOut;
    const distroNames = distroListAvailable ? normalizeDistroNames(distros.stdout) : [];
    const architectureSupported = facts.architecture === "x64";
    const windowsPlatformSupported = facts.platform === "win32";
    const windowsBuildSupported = windowsBuild >= MINIMUM_WINDOWS_BUILD;
    const windowsSupported = windowsPlatformSupported && architectureSupported && windowsBuildSupported;
    const wslVersion = version.exitCode === 0 && !version.timedOut ? parseWslVersion(version.stdout) : null;
    const wslVersionSupported = version.timedOut ? null : version.exitCode === 0 ? (wslVersion ? true : null) : false;
    const wslRuntimeReady = nullableCommandReady([status, version, distros]);
    const windowsRebootPending = componentReboot.exitCode === 0 || updateReboot.exitCode === 0;
    const blockingCodes = windowsPrerequisiteBlockingCodes({
      windowsPlatformSupported,
      windowsBuildSupported,
      architectureSupported,
      wslFeaturesReady,
      wslRuntimeReady,
      windowsRebootPending,
      ...hardware,
      systemDriveFreeBytes,
      userDataDriveFreeBytes,
    });
    return {
      windowsSupported,
      windowsBuild,
      architectureSupported,
      wslFeatureEnabled,
      virtualMachinePlatformEnabled,
      wslFeaturesReady,
      wslInstalled: wslFeaturesReady && wslRuntimeReady === true,
      wslRuntimeReady,
      wslVersionSupported,
      wslVersion,
      windowsRebootPending,
      ...hardware,
      systemDriveFreeBytes,
      userDataDriveFreeBytes,
      blockingCodes,
      distroListAvailable,
      managedDistroInstalled: distroNames.some((name) => name.toLowerCase() === policy.wslName.toLowerCase()),
      ...managedRegistration(registrations, policy.wslName),
    };
  }

  async execute(actionId: WindowsPrerequisiteActionId, distro: ManagedDistroId): Promise<WindowsPrerequisiteActionResult> {
    const primary = await this.runner.run(createWindowsPrerequisitePlan(actionId, distro, "web-download"));
    const primaryResult = actionResult(actionId, primary);
    if (actionId !== "update-wsl" || primaryResult.accepted || primary.timedOut || primary.exitCode === 1223) {
      return primaryResult;
    }
    const fallback = await this.runner.run(createWindowsPrerequisitePlan(actionId, distro, "standard"));
    return actionResult(actionId, fallback);
  }
}
