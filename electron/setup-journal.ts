import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import path from "node:path";

/** The only values that may be persisted by the setup assistant. */
export const SETUP_STEP_IDS = [
  "inventory",
  "check-windows",
  "enable-wsl",
  "waiting-reboot",
  "update-wsl",
  "install-managed-distro",
  "initialize-distro",
  "enable-systemd",
  "restart-distro",
  "install-base-tools",
  "install-docker-engine",
  "configure-docker-user",
  "start-and-verify-docker",
  "verify-network",
  "provision-sub2api",
  "verify-services",
  "waiting-account",
  "ready",
] as const;

export type SetupStepId = (typeof SETUP_STEP_IDS)[number];
export type ManagedDistroId = "ubuntu-24.04" | "debian";
export type SetupNetworkMode = "direct" | "clash";
export type SetupStepStatus = "pending" | "running" | "succeeded" | "waiting" | "skipped" | "failed";
export type SetupJournalState = "running" | "waiting-reboot" | "waiting-account" | "blocked" | "ready";

export interface SetupJournalTarget {
  distro: ManagedDistroId;
  networkMode: SetupNetworkMode;
}

export interface SetupStepRecord {
  id: SetupStepId;
  status: SetupStepStatus;
  attempt: number;
  startedAt?: string;
  completedAt?: string;
  failureCode?: string;
  waitReason?: "windows-restart" | "account-required" | "user-action";
}

/** A deliberately path-free observation used for resume and support reports. */
export interface SetupObservation {
  windowsSupported: boolean;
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
  distroInstalled: boolean;
  distroInitialized: boolean;
  systemdConfigured: boolean;
  systemdRunning: boolean;
  baseToolsReady: boolean;
  dockerEngineReady: boolean;
  dockerUserConfigured: boolean;
  dockerReady: boolean;
  networkReady: boolean;
  projectState: "missing" | "empty" | "managed" | "foreign-nonempty" | "unknown";
  servicesReady: boolean;
  accountReady: boolean;
}

export interface SetupFailure {
  step: SetupStepId;
  code: string;
  retryable: boolean;
  occurredAt: string;
}

export interface SetupJournal {
  schemaVersion: 1;
  setupId: string;
  revision: number;
  state: SetupJournalState;
  target: SetupJournalTarget;
  currentStep: SetupStepId;
  steps: SetupStepRecord[];
  observation?: SetupObservation;
  lastFailure?: SetupFailure;
  rebootRequired: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SetupJournalStoreOptions {
  now?: () => Date;
  idFactory?: () => string;
  lockStaleMs?: number;
}

export class SetupJournalBusyError extends Error {
  readonly code = "setup-journal-busy";

  constructor() {
    super("another setup operation is active");
    this.name = "SetupJournalBusyError";
  }
}

export class SetupJournalCorruptError extends Error {
  readonly code = "setup-journal-corrupt";

  constructor() {
    super("setup journal is invalid or was written by an incompatible client");
    this.name = "SetupJournalCorruptError";
  }
}

export interface SetupJournalSession {
  load(): Promise<SetupJournal | null>;
  create(target: SetupJournalTarget): Promise<SetupJournal>;
  save(journal: SetupJournal): Promise<SetupJournal>;
  remove(): Promise<void>;
}

const STEP_SET = new Set<string>(SETUP_STEP_IDS);
const DISTRO_SET = new Set<ManagedDistroId>(["ubuntu-24.04", "debian"]);
const FAILURE_CODE = /^[a-z][a-z0-9-]{1,63}$/;
const SETUP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function assertDate(value: unknown): asserts value is string {
  if (typeof value !== "string" || !ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new SetupJournalCorruptError();
  }
}

function assertBoolean(value: unknown): asserts value is boolean {
  if (typeof value !== "boolean") throw new SetupJournalCorruptError();
}

function assertNullableBoolean(value: unknown): asserts value is boolean | null {
  if (value !== null && typeof value !== "boolean") throw new SetupJournalCorruptError();
}

function assertNullableBytes(value: unknown): asserts value is number | null {
  if (value !== null && (!Number.isSafeInteger(value) || (value as number) < 0)) throw new SetupJournalCorruptError();
}

function validateObservation(value: unknown): asserts value is SetupObservation {
  if (!isRecord(value)) throw new SetupJournalCorruptError();
  const booleanKeys: (keyof SetupObservation)[] = [
    "windowsSupported", "wslInstalled", "windowsRebootPending", "distroInstalled", "distroInitialized",
    "systemdConfigured", "systemdRunning", "baseToolsReady", "dockerEngineReady", "dockerUserConfigured",
    "dockerReady", "networkReady", "servicesReady", "accountReady",
  ];
  for (const key of booleanKeys) assertBoolean(value[key]);
  for (const key of ["wslRuntimeReady", "wslVersionSupported", "firmwareVirtualizationEnabled", "slatSupported", "hypervisorPresent"] as const) {
    assertNullableBoolean(value[key]);
  }
  for (const key of ["systemDriveFreeBytes", "userDataDriveFreeBytes"] as const) assertNullableBytes(value[key]);
  if (value.wslVersion !== null && (typeof value.wslVersion !== "string" || !/^\d+\.\d+(?:\.\d+){1,2}$/.test(value.wslVersion))) {
    throw new SetupJournalCorruptError();
  }
  if (!["missing", "empty", "managed", "foreign-nonempty", "unknown"].includes(value.projectState as string)) {
    throw new SetupJournalCorruptError();
  }
  const nullableKeys: (keyof SetupObservation)[] = [
    "wslRuntimeReady", "wslVersionSupported", "wslVersion", "firmwareVirtualizationEnabled", "slatSupported",
    "hypervisorPresent", "systemDriveFreeBytes", "userDataDriveFreeBytes",
  ];
  if (Object.keys(value).some((key) => ![...booleanKeys, ...nullableKeys, "projectState"].includes(key as keyof SetupObservation))) {
    throw new SetupJournalCorruptError();
  }
}

function validateTarget(value: unknown): asserts value is SetupJournalTarget {
  if (!isRecord(value) || !DISTRO_SET.has(value.distro as ManagedDistroId) || !["direct", "clash"].includes(value.networkMode as string)) {
    throw new SetupJournalCorruptError();
  }
  if (Object.keys(value).some((key) => !["distro", "networkMode"].includes(key))) throw new SetupJournalCorruptError();
}

function validateStep(value: unknown): asserts value is SetupStepRecord {
  if (!isRecord(value) || typeof value.id !== "string" || !STEP_SET.has(value.id)) throw new SetupJournalCorruptError();
  if (!["pending", "running", "succeeded", "waiting", "skipped", "failed"].includes(value.status as string)) {
    throw new SetupJournalCorruptError();
  }
  if (!Number.isSafeInteger(value.attempt) || (value.attempt as number) < 0 || (value.attempt as number) > 1000) {
    throw new SetupJournalCorruptError();
  }
  for (const key of ["startedAt", "completedAt"] as const) {
    if (value[key] !== undefined) assertDate(value[key]);
  }
  for (const key of ["failureCode"] as const) {
    if (value[key] !== undefined && (typeof value[key] !== "string" || !FAILURE_CODE.test(value[key]))) {
      throw new SetupJournalCorruptError();
    }
  }
  if (value.waitReason !== undefined && !["windows-restart", "account-required", "user-action"].includes(value.waitReason as string)) {
    throw new SetupJournalCorruptError();
  }
  const allowed = new Set(["id", "status", "attempt", "startedAt", "completedAt", "failureCode", "waitReason"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new SetupJournalCorruptError();
}

export function validateSetupJournal(value: unknown): asserts value is SetupJournal {
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.setupId !== "string" || !SETUP_ID.test(value.setupId)) {
    throw new SetupJournalCorruptError();
  }
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 0) throw new SetupJournalCorruptError();
  if (!["running", "waiting-reboot", "waiting-account", "blocked", "ready"].includes(value.state as string)) {
    throw new SetupJournalCorruptError();
  }
  validateTarget(value.target);
  if (typeof value.currentStep !== "string" || !STEP_SET.has(value.currentStep)) throw new SetupJournalCorruptError();
  if (!Array.isArray(value.steps) || value.steps.length !== SETUP_STEP_IDS.length) throw new SetupJournalCorruptError();
  const ids = value.steps.map((step) => step && typeof step === "object" ? (step as { id?: unknown }).id : undefined);
  if (ids.some((id) => typeof id !== "string" || !STEP_SET.has(id)) || new Set(ids).size !== SETUP_STEP_IDS.length) {
    throw new SetupJournalCorruptError();
  }
  value.steps.forEach(validateStep);
  if (value.observation !== undefined) validateObservation(value.observation);
  if (value.lastFailure !== undefined) {
    if (!isRecord(value.lastFailure) || typeof value.lastFailure.step !== "string" || !STEP_SET.has(value.lastFailure.step)) {
      throw new SetupJournalCorruptError();
    }
    if (typeof value.lastFailure.code !== "string" || !FAILURE_CODE.test(value.lastFailure.code)) throw new SetupJournalCorruptError();
    assertBoolean(value.lastFailure.retryable);
    assertDate(value.lastFailure.occurredAt);
    const failureKeys = new Set(["step", "code", "retryable", "occurredAt"]);
    if (Object.keys(value.lastFailure).some((key) => !failureKeys.has(key))) throw new SetupJournalCorruptError();
  }
  assertBoolean(value.rebootRequired);
  assertDate(value.createdAt);
  assertDate(value.updatedAt);
  const allowed = new Set(["schemaVersion", "setupId", "revision", "state", "target", "currentStep", "steps", "observation", "lastFailure", "rebootRequired", "createdAt", "updatedAt"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new SetupJournalCorruptError();
}

function bootId(): number {
  return Math.floor((Date.now() - os.uptime() * 1_000) / 60_000);
}

function lockPayload(): string {
  return JSON.stringify({ pid: process.pid, boot: bootId(), acquiredAt: new Date().toISOString(), token: randomUUID() });
}

function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class SetupJournalStore {
  readonly journalPath: string;
  readonly lockPath: string;
  private readonly now: () => Date;
  private readonly idFactory: () => string;
  private readonly lockStaleMs: number;

  constructor(readonly directory: string, options: SetupJournalStoreOptions = {}) {
    this.journalPath = path.join(directory, "setup-v1.json");
    this.lockPath = path.join(directory, "setup-v1.lock");
    this.now = options.now ?? (() => new Date());
    this.idFactory = options.idFactory ?? randomUUID;
    this.lockStaleMs = options.lockStaleMs ?? 2 * 60 * 60 * 1_000;
  }

  async withLock<T>(callback: (session: SetupJournalSession) => Promise<T>): Promise<T> {
    await fs.mkdir(this.directory, { recursive: true });
    const release = await this.acquireLock();
    const session: SetupJournalSession = {
      load: () => this.loadUnlocked(),
      create: (target) => this.createUnlocked(target),
      save: (journal) => this.saveUnlocked(journal),
      remove: async () => {
        await fs.rm(this.journalPath, { force: true });
      },
    };
    try {
      return await callback(session);
    } finally {
      await release();
    }
  }

  async load(): Promise<SetupJournal | null> {
    return this.withLock((session) => session.load());
  }

  private async acquireLock(): Promise<() => Promise<void>> {
    const payload = lockPayload();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await fs.open(this.lockPath, "wx", 0o600);
        await handle.writeFile(payload, "utf8");
        await handle.sync();
        await handle.close();
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          const current = await fs.readFile(this.lockPath, "utf8").catch(() => "");
          if (current === payload) await fs.rm(this.lockPath, { force: true });
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0) throw new SetupJournalBusyError();
        if (!(await this.isStaleLock())) throw new SetupJournalBusyError();
        await fs.rm(this.lockPath, { force: true });
      }
    }
    throw new SetupJournalBusyError();
  }

  private async isStaleLock(): Promise<boolean> {
    try {
      const [stat, raw] = await Promise.all([fs.stat(this.lockPath), fs.readFile(this.lockPath, "utf8")]);
      try {
        const parsed = JSON.parse(raw) as { pid?: unknown; boot?: unknown };
        if (typeof parsed.pid === "number" && typeof parsed.boot === "number") {
          return parsed.boot !== bootId() || !processIsAlive(parsed.pid);
        }
      } catch {
        // A truncated lock can only be reclaimed after a conservative age check.
      }
      return Date.now() - stat.mtimeMs > this.lockStaleMs;
    } catch {
      return true;
    }
  }

  private async loadUnlocked(): Promise<SetupJournal | null> {
    try {
      const raw = await fs.readFile(this.journalPath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      validateSetupJournal(parsed);
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      if (error instanceof SetupJournalCorruptError) throw error;
      throw new SetupJournalCorruptError();
    }
  }

  private async createUnlocked(target: SetupJournalTarget): Promise<SetupJournal> {
    validateTarget(target);
    if (await fs.stat(this.journalPath).then(() => true, () => false)) {
      throw new Error("setup journal already exists");
    }
    const now = this.now().toISOString();
    const journal: SetupJournal = {
      schemaVersion: 1,
      setupId: this.idFactory(),
      revision: 0,
      state: "running",
      target: { ...target },
      currentStep: "inventory",
      steps: SETUP_STEP_IDS.map((id) => ({ id, status: "pending", attempt: 0 })),
      rebootRequired: false,
      createdAt: now,
      updatedAt: now,
    };
    validateSetupJournal(journal);
    await this.atomicWrite(journal);
    return journal;
  }

  private async saveUnlocked(journal: SetupJournal): Promise<SetupJournal> {
    validateSetupJournal(journal);
    const current = await this.loadUnlocked();
    if (current && (current.setupId !== journal.setupId || journal.revision !== current.revision)) {
      throw new Error("setup journal revision does not match the stored revision");
    }
    const next = { ...journal, revision: current ? current.revision + 1 : journal.revision, updatedAt: this.now().toISOString() };
    validateSetupJournal(next);
    await this.atomicWrite(next);
    return next;
  }

  private async atomicWrite(journal: SetupJournal): Promise<void> {
    const temporary = path.join(this.directory, `.setup-v1.${randomUUID()}.tmp`);
    const handle = await fs.open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(journal)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.rename(temporary, this.journalPath);
    } catch (error) {
      await fs.rm(temporary, { force: true });
      throw error;
    }
  }
}
