import { contextBridge, ipcRenderer } from "electron";
import type {
  ActionResult,
  BootstrapData,
  DesktopSettings,
  ManagerEvent,
  VerifiedUpstreamRelease,
  BackupInfo,
  BackupCleanupPreview,
  DiagnosticReportResult,
  EnvironmentActionResult,
  EnvironmentInstallActionId,
  PreflightResult,
  RuntimeStatus,
  RequestQualityState,
  SaveSettingsResult,
  SelfCheckDepth,
  SelfCheckProgress,
  SelfCheckRun,
} from "./types.js";

const api = {
  bootstrap: (): Promise<BootstrapData> => ipcRenderer.invoke("desktop:bootstrap"),
  listDistros: (): Promise<string[]> => ipcRenderer.invoke("desktop:listDistros"),
  saveSettings: (settings: DesktopSettings): Promise<SaveSettingsResult> =>
    ipcRenderer.invoke("desktop:saveSettings", settings),
  run: (action: "status" | "ensure" | "provision" | "repair" | "restart" | "stop" | "update" | "logs"): Promise<ActionResult> =>
    ipcRenderer.invoke("desktop:run", action),
  setOverlay: (visible: boolean): Promise<void> => ipcRenderer.invoke("desktop:setOverlay", visible),
  reloadService: (): Promise<void> => ipcRenderer.invoke("desktop:reloadService"),
  checkOfficialRelease: (force = false): Promise<VerifiedUpstreamRelease> =>
    ipcRenderer.invoke("desktop:officialRelease", force),
  preflight: (settings?: DesktopSettings): Promise<PreflightResult> => ipcRenderer.invoke("desktop:preflight", settings),
  runSelfCheck: (depth: SelfCheckDepth): Promise<SelfCheckRun> => ipcRenderer.invoke("desktop:selfCheck", depth),
  runEnvironmentAction: (actionId: EnvironmentInstallActionId): Promise<EnvironmentActionResult> =>
    ipcRenderer.invoke("desktop:environmentAction", actionId),
  exportDiagnosticReport: (): Promise<DiagnosticReportResult> =>
    ipcRenderer.invoke("desktop:exportDiagnosticReport"),
  listBackups: (): Promise<BackupInfo[]> => ipcRenderer.invoke("desktop:listBackups"),
  previewBackupCleanup: (): Promise<BackupCleanupPreview> => ipcRenderer.invoke("desktop:previewBackupCleanup"),
  cleanupBackups: (): Promise<ActionResult> => ipcRenderer.invoke("desktop:cleanupBackups"),
  restoreBackup: (id: string): Promise<ActionResult> =>
    ipcRenderer.invoke("desktop:restoreBackup", id),
  openWslHelp: (): Promise<void> => ipcRenderer.invoke("desktop:openWslHelp"),
  recheckRequestQuality: (): Promise<RequestQualityState> => ipcRenderer.invoke("desktop:requestQuality"),
  openDiagnosticDirectory: (): Promise<void> => ipcRenderer.invoke("desktop:openDiagnosticDirectory"),
  onStatus: (callback: (status: RuntimeStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: RuntimeStatus) => callback(status);
    ipcRenderer.on("desktop:status", listener);
    return () => ipcRenderer.removeListener("desktop:status", listener);
  },
  onManagerEvent: (callback: (event: ManagerEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, managerEvent: ManagerEvent) => callback(managerEvent);
    ipcRenderer.on("desktop:event", listener);
    return () => ipcRenderer.removeListener("desktop:event", listener);
  },
  onViewState: (callback: (visible: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, visible: boolean) => callback(visible);
    ipcRenderer.on("desktop:viewState", listener);
    return () => ipcRenderer.removeListener("desktop:viewState", listener);
  },
  onRequestQuality: (callback: (state: RequestQualityState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: RequestQualityState) => callback(state);
    ipcRenderer.on("desktop:requestQuality", listener);
    return () => ipcRenderer.removeListener("desktop:requestQuality", listener);
  },
  onSelfCheckProgress: (callback: (progress: SelfCheckProgress) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: SelfCheckProgress) => callback(progress);
    ipcRenderer.on("desktop:selfCheckProgress", listener);
    return () => ipcRenderer.removeListener("desktop:selfCheckProgress", listener);
  },
  onSelfCheckResult: (callback: (result: SelfCheckRun) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: SelfCheckRun) => callback(result);
    ipcRenderer.on("desktop:selfCheckResult", listener);
    return () => ipcRenderer.removeListener("desktop:selfCheckResult", listener);
  },
};

contextBridge.exposeInMainWorld("sub2apiDesktop", api);

export type Sub2ApiDesktopBridge = typeof api;
