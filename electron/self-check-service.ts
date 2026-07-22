import { randomUUID } from "node:crypto";
import type {
  Capability,
  FaultLayer,
  RecoveryPolicy,
  SelfCheckCheck,
  SelfCheckDepth,
  SelfCheckPrimaryFault,
  SelfCheckRun,
} from "./types.js";

const CHECK_ID = /^[a-z][a-z0-9-]{0,63}$/;
const RESULT_CODE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const MAX_SUMMARY_LENGTH = 400;

export const SELF_CHECK_FAULT_ORDER: readonly FaultLayer[] = Object.freeze([
  "desktop",
  "wsl",
  "docker",
  "compose",
  "containers",
  "service-http",
  "windows-network",
  "proxy-local",
  "proxy-egress",
  "auth-ops",
  "account-pool",
  "upstream",
  "update-integrity",
]);

const REPORT_ONLY_LAYERS = new Set<FaultLayer>([
  "auth-ops",
  "account-pool",
  "proxy-egress",
  "upstream",
  "update-integrity",
]);

type CompletedProbeStatus = "pass" | "warning" | "fail" | "unavailable" | "skipped";

export interface SelfCheckProbeResult {
  status: CompletedProbeStatus;
  code?: string;
  summary: string;
  blocksDependents?: boolean;
}

export interface SelfCheckProbeContext {
  depth: SelfCheckDepth;
  signal?: AbortSignal;
  completed: ReadonlyMap<string, SelfCheckCheck>;
}

export interface SelfCheckProbeDefinition {
  id: string;
  capability: Capability;
  faultLayer: FaultLayer;
  source: string;
  depth?: SelfCheckDepth;
  dependsOn?: readonly string[];
  recoveryPolicy: Exclude<RecoveryPolicy, "none">;
  probe(context: SelfCheckProbeContext): Promise<SelfCheckProbeResult> | SelfCheckProbeResult;
}

export interface SelfCheckRunOptions {
  depth?: SelfCheckDepth;
  signal?: AbortSignal;
  onProgress?: (check: Readonly<SelfCheckCheck>) => void;
}

export interface SelfCheckServiceOptions {
  now?: () => number;
  createId?: () => string;
}

function boundedText(value: string, label: string, maximum: number): string {
  const normalized = value.replace(/[\0\r\n\t]/g, " ").trim();
  if (!normalized || normalized.length > maximum) throw new Error(`${label} is invalid`);
  return normalized;
}

function validateCode(value: string, label: string): string {
  if (!RESULT_CODE.test(value) || value.length > 96) throw new Error(`${label} is not a stable code`);
  return value;
}

function isoTime(value: number): string {
  if (!Number.isFinite(value)) throw new Error("Self-check clock returned an invalid timestamp");
  return new Date(value).toISOString();
}

function freezeCheck(check: SelfCheckCheck): SelfCheckCheck {
  Object.freeze(check.dependsOn);
  return Object.freeze(check);
}

function confidenceFor(status: SelfCheckPrimaryFault["status"]): SelfCheckPrimaryFault["confidence"] {
  if (status === "fail") return "high";
  if (status === "unavailable") return "medium";
  return "low";
}

function faultStatusRank(status: SelfCheckPrimaryFault["status"]): number {
  if (status === "fail") return 0;
  if (status === "unavailable") return 1;
  return 2;
}

export class SelfCheckService {
  private readonly definitions: readonly SelfCheckProbeDefinition[];
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly definitionOrder = new Map<string, number>();

  constructor(definitions: readonly SelfCheckProbeDefinition[], options: SelfCheckServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? randomUUID;
    this.definitions = Object.freeze(this.validateAndSort(definitions));
  }

  async run(options: SelfCheckRunOptions = {}): Promise<SelfCheckRun> {
    const depth = options.depth ?? "quick";
    const startedMs = this.now();
    const completed = new Map<string, SelfCheckCheck>();
    const selected = this.definitions.filter((definition) => depth === "full" || (definition.depth ?? "quick") === "quick");
    let cancelled = options.signal?.aborted === true;

    for (const definition of selected) {
      if (cancelled || options.signal?.aborted) {
        cancelled = true;
        const skipped = this.makeUnstartedCheck(definition, "skipped", "run-cancelled", "Self-check run was cancelled", true);
        completed.set(definition.id, skipped);
        options.onProgress?.(skipped);
        continue;
      }

      const blockedBy = (definition.dependsOn ?? [])
        .map((id) => completed.get(id))
        .find((check) => check?.blocksDependents);
      if (blockedBy) {
        const skipped = this.makeUnstartedCheck(
          definition,
          "skipped",
          "dependency-blocked",
          `Dependency ${blockedBy.id} did not provide usable evidence`,
          true,
        );
        completed.set(definition.id, skipped);
        options.onProgress?.(skipped);
        continue;
      }

      const checkStartedMs = this.now();
      options.onProgress?.(freezeCheck({
        ...this.checkBase(definition),
        status: "running",
        code: "probe-running",
        summary: "Probe is running",
        blocksDependents: false,
        startedAt: isoTime(checkStartedMs),
        finishedAt: null,
        durationMs: null,
      }));

      let result: SelfCheckProbeResult;
      try {
        result = await definition.probe({ depth, signal: options.signal, completed: new Map(completed) });
      } catch {
        if (options.signal?.aborted) {
          cancelled = true;
          result = {
            status: "skipped",
            code: "run-cancelled",
            summary: "Self-check run was cancelled",
            blocksDependents: true,
          };
        } else {
          result = {
            status: "unavailable",
            code: `${definition.id}.probe-error`,
            summary: "Probe did not return structured evidence",
            blocksDependents: true,
          };
        }
      }

      const finishedMs = Math.max(this.now(), checkStartedMs);
      let checked: SelfCheckCheck;
      try {
        checked = this.completeCheck(definition, result, checkStartedMs, finishedMs);
      } catch {
        checked = this.completeCheck(definition, {
          status: "unavailable",
          code: `${definition.id}.invalid-result`,
          summary: "Probe returned invalid structured evidence",
          blocksDependents: true,
        }, checkStartedMs, finishedMs);
      }
      completed.set(definition.id, checked);
      options.onProgress?.(checked);
    }

    cancelled ||= options.signal?.aborted === true;
    const finishedMs = Math.max(this.now(), startedMs);
    const checks = selected.map((definition) => completed.get(definition.id)).filter((check): check is SelfCheckCheck => Boolean(check));
    const primaryFault = this.selectPrimaryFault(checks);
    const recoveryPolicy = primaryFault
      ? checks.find((check) => check.id === primaryFault.checkId)?.recoveryPolicy ?? "manual-recovery"
      : "none";
    const automaticRecoveryAllowed = Boolean(
      primaryFault?.status === "fail" && recoveryPolicy === "safe-local-recovery",
    );

    const run: SelfCheckRun = {
      schemaVersion: 1,
      id: boundedText(this.createId(), "Self-check run ID", 128),
      depth,
      status: cancelled
        ? "cancelled"
        : checks.some((check) => check.status === "fail")
          ? "failed"
          : checks.some((check) => check.status === "unavailable")
            ? "unavailable"
            : checks.some((check) => check.status === "warning")
              ? "degraded"
              : "healthy",
      startedAt: isoTime(startedMs),
      finishedAt: isoTime(finishedMs),
      durationMs: Math.max(0, finishedMs - startedMs),
      checks: Object.freeze(checks) as unknown as SelfCheckCheck[],
      primaryFault,
      primaryFaultLayer: primaryFault?.faultLayer ?? null,
      confidence: primaryFault?.confidence ?? "none",
      recoveryPolicy,
      automaticRecoveryAllowed,
    };
    return Object.freeze(run);
  }

  private validateAndSort(input: readonly SelfCheckProbeDefinition[]): SelfCheckProbeDefinition[] {
    if (!input.length) throw new Error("Self-check plan must contain at least one probe");
    const byId = new Map<string, SelfCheckProbeDefinition>();
    input.forEach((definition, index) => {
      if (!CHECK_ID.test(definition.id)) throw new Error(`Self-check ID ${definition.id} is invalid`);
      if (byId.has(definition.id)) throw new Error(`Duplicate self-check ID ${definition.id}`);
      boundedText(definition.source, `Self-check source ${definition.id}`, 80);
      if (REPORT_ONLY_LAYERS.has(definition.faultLayer) && definition.recoveryPolicy !== "report-only") {
        throw new Error(`Fault layer ${definition.faultLayer} must use report-only recovery`);
      }
      byId.set(definition.id, definition);
      this.definitionOrder.set(definition.id, index);
    });

    for (const definition of input) {
      const dependencies = definition.dependsOn ?? [];
      if (new Set(dependencies).size !== dependencies.length) throw new Error(`Self-check ${definition.id} repeats a dependency`);
      for (const dependency of dependencies) {
        const target = byId.get(dependency);
        if (!target) throw new Error(`Self-check ${definition.id} depends on unknown check ${dependency}`);
        if ((definition.depth ?? "quick") === "quick" && (target.depth ?? "quick") === "full") {
          throw new Error(`Quick self-check ${definition.id} cannot depend on full check ${dependency}`);
        }
      }
    }

    const sorted: SelfCheckProbeDefinition[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (definition: SelfCheckProbeDefinition) => {
      if (visited.has(definition.id)) return;
      if (visiting.has(definition.id)) throw new Error(`Self-check dependency cycle includes ${definition.id}`);
      visiting.add(definition.id);
      for (const dependency of definition.dependsOn ?? []) visit(byId.get(dependency)!);
      visiting.delete(definition.id);
      visited.add(definition.id);
      sorted.push(definition);
    };
    input.forEach(visit);
    return sorted.map((definition) => Object.freeze({
      ...definition,
      dependsOn: Object.freeze([...(definition.dependsOn ?? [])]),
    }));
  }

  private checkBase(definition: SelfCheckProbeDefinition) {
    return {
      id: definition.id,
      capability: definition.capability,
      faultLayer: definition.faultLayer,
      source: boundedText(definition.source, `Self-check source ${definition.id}`, 80),
      depth: definition.depth ?? "quick",
      dependsOn: [...(definition.dependsOn ?? [])],
      recoveryPolicy: definition.recoveryPolicy,
    };
  }

  private makeUnstartedCheck(
    definition: SelfCheckProbeDefinition,
    status: "skipped",
    code: string,
    summary: string,
    blocksDependents: boolean,
  ): SelfCheckCheck {
    return freezeCheck({
      ...this.checkBase(definition),
      recoveryPolicy: "none",
      status,
      code: validateCode(code, `Self-check result code ${definition.id}`),
      summary: boundedText(summary, `Self-check summary ${definition.id}`, MAX_SUMMARY_LENGTH),
      blocksDependents,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
    });
  }

  private completeCheck(
    definition: SelfCheckProbeDefinition,
    result: SelfCheckProbeResult,
    startedMs: number,
    finishedMs: number,
  ): SelfCheckCheck {
    if (!["pass", "warning", "fail", "unavailable", "skipped"].includes(result.status)) {
      throw new Error(`Self-check ${definition.id} returned an invalid status`);
    }
    const defaultCode = result.status === "pass" ? "ok" : `${definition.id}.${result.status}`;
    const blocksDependents = result.blocksDependents ?? ["fail", "unavailable"].includes(result.status);
    const recoveryPolicy = result.status === "skipped" ? "none" : definition.recoveryPolicy;
    return freezeCheck({
      ...this.checkBase(definition),
      recoveryPolicy,
      status: result.status,
      code: validateCode(result.code ?? defaultCode, `Self-check result code ${definition.id}`),
      summary: boundedText(result.summary, `Self-check summary ${definition.id}`, MAX_SUMMARY_LENGTH),
      blocksDependents,
      startedAt: isoTime(startedMs),
      finishedAt: isoTime(finishedMs),
      durationMs: Math.max(0, finishedMs - startedMs),
    });
  }

  private selectPrimaryFault(checks: readonly SelfCheckCheck[]): SelfCheckPrimaryFault | null {
    const candidates = checks
      .filter((check): check is SelfCheckCheck & { status: SelfCheckPrimaryFault["status"] } =>
        ["warning", "fail", "unavailable"].includes(check.status))
      .sort((left, right) =>
        faultStatusRank(left.status) - faultStatusRank(right.status)
        || SELF_CHECK_FAULT_ORDER.indexOf(left.faultLayer) - SELF_CHECK_FAULT_ORDER.indexOf(right.faultLayer)
        || (this.definitionOrder.get(left.id) ?? 0) - (this.definitionOrder.get(right.id) ?? 0));
    const primary = candidates[0];
    if (!primary) return null;
    return Object.freeze({
      checkId: primary.id,
      capability: primary.capability,
      faultLayer: primary.faultLayer,
      status: primary.status,
      code: primary.code,
      confidence: confidenceFor(primary.status),
    });
  }
}
