export const WEB_SURFACE_RECOVERY_WINDOW_MS = 5 * 60_000;
export const MAX_BLOCKED_RESOURCE_COUNT = 1_000;

export type WebSurface = "desktop-shell" | "service-view";

export type WebSurfaceState =
  | "unknown"
  | "pending"
  | "healthy"
  | "suspected-blank"
  | "load-failed"
  | "process-gone"
  | "unresponsive";

export type WebSurfaceOriginClass =
  | "unknown"
  | "desktop-file"
  | "local-service"
  | "dev-loopback"
  | "electron-internal";

export type WebSurfaceReadyState = "unknown" | "loading" | "interactive" | "complete";

export type WebSurfaceNetErrorClass =
  | "none"
  | "aborted"
  | "dns"
  | "connection"
  | "timeout"
  | "tls"
  | "blocked"
  | "http"
  | "unknown";

export type WebSurfaceProcessReason =
  | "none"
  | "clean-exit"
  | "abnormal-exit"
  | "killed"
  | "crashed"
  | "oom"
  | "launch-failed"
  | "integrity-failure"
  | "unresponsive"
  | "unknown";

export type WebSurfaceElementCountBucket = "unknown" | "0" | "1-4" | "5+";
export type WebSurfaceVisibilityState = "unknown" | "visible" | "hidden" | "prerender";

export interface WebSurfaceFrontendEvidenceV1 {
  readonly schemaVersion: 1;
  readonly visibilityState: WebSurfaceVisibilityState;
  readonly viewportUsable: boolean | null;
  readonly appRootPresent: boolean | null;
  readonly frameworkMountObserved: boolean | null;
  readonly appRootNodeCountBucket: WebSurfaceElementCountBucket;
  readonly appRootElementCountBucket: WebSurfaceElementCountBucket;
  readonly moduleScriptCountBucket: WebSurfaceElementCountBucket;
  readonly sameOriginModuleScriptCountBucket: WebSurfaceElementCountBucket;
}

export interface WebSurfaceBlockedResourceCounts {
  readonly script: number;
  readonly xhr: number;
  readonly websocket: number;
  readonly subframe: number;
  readonly other: number;
}

export type WebSurfaceRecoveryStage =
  | "none"
  | "spa-route-nudge"
  | "reload-ignoring-cache"
  | "recreate-service-view"
  | "reload-shell"
  | "recreate-shell"
  | "exhausted";

export type WebSurfaceRecoveryResult = "none" | "pending" | "succeeded" | "failed" | "exhausted";

/**
 * Strict metadata-only evidence for one Electron-owned web surface.
 *
 * Deliberately excluded: URLs, titles, DOM text/HTML, console output, request or
 * response bodies, cookies, storage values, tokens, filesystem paths, and
 * screenshots.
 */
export interface WebSurfaceEvidenceV1 {
  readonly schemaVersion: 1;
  readonly surface: WebSurface;
  readonly state: WebSurfaceState;
  readonly originClass: WebSurfaceOriginClass;
  readonly readyState: WebSurfaceReadyState;
  readonly netErrorClass: WebSurfaceNetErrorClass;
  readonly processReason: WebSurfaceProcessReason;
  readonly bodyPresent: boolean | null;
  readonly elementCountBucket: WebSurfaceElementCountBucket;
  readonly firstContentfulPaintObserved: boolean | null;
  readonly frontend?: WebSurfaceFrontendEvidenceV1;
  readonly blockedResourceCounts: WebSurfaceBlockedResourceCounts;
  readonly recoveryStage: WebSurfaceRecoveryStage;
  readonly recoveryResult: WebSurfaceRecoveryResult;
}

export interface RenderProbeClassification {
  readonly state: "pending" | "healthy" | "suspected-blank";
  readonly readyState: WebSurfaceReadyState;
  readonly bodyPresent: boolean | null;
  readonly elementCountBucket: WebSurfaceElementCountBucket;
  readonly firstContentfulPaintObserved: boolean | null;
  readonly frontend?: WebSurfaceFrontendEvidenceV1;
}

const SURFACES = new Set<WebSurface>(["desktop-shell", "service-view"]);
const STATES = new Set<WebSurfaceState>([
  "unknown",
  "pending",
  "healthy",
  "suspected-blank",
  "load-failed",
  "process-gone",
  "unresponsive",
]);
const ORIGIN_CLASSES = new Set<WebSurfaceOriginClass>([
  "unknown",
  "desktop-file",
  "local-service",
  "dev-loopback",
  "electron-internal",
]);
const READY_STATES = new Set<WebSurfaceReadyState>(["unknown", "loading", "interactive", "complete"]);
const NET_ERROR_CLASSES = new Set<WebSurfaceNetErrorClass>([
  "none",
  "aborted",
  "dns",
  "connection",
  "timeout",
  "tls",
  "blocked",
  "http",
  "unknown",
]);
const PROCESS_REASONS = new Set<WebSurfaceProcessReason>([
  "none",
  "clean-exit",
  "abnormal-exit",
  "killed",
  "crashed",
  "oom",
  "launch-failed",
  "integrity-failure",
  "unresponsive",
  "unknown",
]);
const ELEMENT_COUNT_BUCKETS = new Set<WebSurfaceElementCountBucket>(["unknown", "0", "1-4", "5+"]);
const VISIBILITY_STATES = new Set<WebSurfaceVisibilityState>(["unknown", "visible", "hidden", "prerender"]);
const RECOVERY_STAGES = new Set<WebSurfaceRecoveryStage>([
  "none",
  "spa-route-nudge",
  "reload-ignoring-cache",
  "recreate-service-view",
  "reload-shell",
  "recreate-shell",
  "exhausted",
]);
const RECOVERY_RESULTS = new Set<WebSurfaceRecoveryResult>([
  "none",
  "pending",
  "succeeded",
  "failed",
  "exhausted",
]);

function objectValue(value: unknown): object | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

/**
 * Reads only an own data property. Accessor properties are ignored so that
 * sanitizing an untrusted object cannot invoke a getter.
 */
function ownDataValue(source: object | null, key: string): unknown {
  if (!source) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function enumValue<T extends string>(value: unknown, allowed: ReadonlySet<T>, fallback: T): T {
  return typeof value === "string" && allowed.has(value as T) ? value as T : fallback;
}

function nullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function blockedCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return 0;
  return Math.min(value, MAX_BLOCKED_RESOURCE_COUNT);
}

function blockedResourceCounts(value: unknown): WebSurfaceBlockedResourceCounts {
  const source = objectValue(value);
  return Object.freeze({
    script: blockedCount(ownDataValue(source, "script")),
    xhr: blockedCount(ownDataValue(source, "xhr")),
    websocket: blockedCount(ownDataValue(source, "websocket")),
    subframe: blockedCount(ownDataValue(source, "subframe")),
    other: blockedCount(ownDataValue(source, "other")),
  });
}

function sanitizeFrontendEvidence(value: unknown): WebSurfaceFrontendEvidenceV1 | null {
  const source = objectValue(value);
  if (!source) return null;
  return Object.freeze({
    schemaVersion: 1,
    visibilityState: enumValue(
      ownDataValue(source, "visibilityState"),
      VISIBILITY_STATES,
      "unknown",
    ),
    viewportUsable: nullableBoolean(ownDataValue(source, "viewportUsable")),
    appRootPresent: nullableBoolean(ownDataValue(source, "appRootPresent")),
    frameworkMountObserved: nullableBoolean(ownDataValue(source, "frameworkMountObserved")),
    appRootNodeCountBucket: enumValue(
      ownDataValue(source, "appRootNodeCountBucket"),
      ELEMENT_COUNT_BUCKETS,
      "unknown",
    ),
    appRootElementCountBucket: enumValue(
      ownDataValue(source, "appRootElementCountBucket"),
      ELEMENT_COUNT_BUCKETS,
      "unknown",
    ),
    moduleScriptCountBucket: enumValue(
      ownDataValue(source, "moduleScriptCountBucket"),
      ELEMENT_COUNT_BUCKETS,
      "unknown",
    ),
    sameOriginModuleScriptCountBucket: enumValue(
      ownDataValue(source, "sameOriginModuleScriptCountBucket"),
      ELEMENT_COUNT_BUCKETS,
      "unknown",
    ),
  });
}

/**
 * Converts an untrusted object into the sole allowlisted web-surface evidence
 * shape. An invalid or missing surface is rejected instead of being guessed.
 */
export function sanitizeWebSurfaceEvidence(value: unknown): WebSurfaceEvidenceV1 | null {
  const source = objectValue(value);
  if (!source) return null;

  const surface = ownDataValue(source, "surface");
  if (typeof surface !== "string" || !SURFACES.has(surface as WebSurface)) return null;

  const frontend = sanitizeFrontendEvidence(ownDataValue(source, "frontend"));
  return Object.freeze({
    schemaVersion: 1,
    surface: surface as WebSurface,
    state: enumValue(ownDataValue(source, "state"), STATES, "unknown"),
    originClass: enumValue(ownDataValue(source, "originClass"), ORIGIN_CLASSES, "unknown"),
    readyState: enumValue(ownDataValue(source, "readyState"), READY_STATES, "unknown"),
    netErrorClass: enumValue(ownDataValue(source, "netErrorClass"), NET_ERROR_CLASSES, "unknown"),
    processReason: enumValue(ownDataValue(source, "processReason"), PROCESS_REASONS, "unknown"),
    bodyPresent: nullableBoolean(ownDataValue(source, "bodyPresent")),
    elementCountBucket: enumValue(
      ownDataValue(source, "elementCountBucket"),
      ELEMENT_COUNT_BUCKETS,
      "unknown",
    ),
    firstContentfulPaintObserved: nullableBoolean(ownDataValue(source, "firstContentfulPaintObserved")),
    ...(frontend ? { frontend } : {}),
    blockedResourceCounts: blockedResourceCounts(ownDataValue(source, "blockedResourceCounts")),
    recoveryStage: enumValue(ownDataValue(source, "recoveryStage"), RECOVERY_STAGES, "none"),
    recoveryResult: enumValue(ownDataValue(source, "recoveryResult"), RECOVERY_RESULTS, "none"),
  });
}

function elementCountBucket(value: unknown): WebSurfaceElementCountBucket {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return "unknown";
  if (value === 0) return "0";
  if (value < 5) return "1-4";
  return "5+";
}

function classifyFrontendProbe(value: unknown): WebSurfaceFrontendEvidenceV1 | null {
  const source = objectValue(value);
  if (!source) return null;
  return Object.freeze({
    schemaVersion: 1,
    visibilityState: enumValue(
      ownDataValue(source, "visibilityState"),
      VISIBILITY_STATES,
      "unknown",
    ),
    viewportUsable: nullableBoolean(ownDataValue(source, "viewportUsable")),
    appRootPresent: nullableBoolean(ownDataValue(source, "appRootPresent")),
    frameworkMountObserved: nullableBoolean(ownDataValue(source, "frameworkMountObserved")),
    appRootNodeCountBucket: elementCountBucket(ownDataValue(source, "appRootNodeCount")),
    appRootElementCountBucket: elementCountBucket(ownDataValue(source, "appRootElementCount")),
    moduleScriptCountBucket: elementCountBucket(ownDataValue(source, "moduleScriptCount")),
    sameOriginModuleScriptCountBucket: elementCountBucket(
      ownDataValue(source, "sameOriginModuleScriptCount"),
    ),
  });
}

/**
 * Classifies only paint/DOM metadata. A loading document remains pending.
 * Interactive or complete documents need a body and at least one visible
 * element to be considered healthy. The desktop display layer should show a
 * sparse official page, loading skeleton, or visible server error instead of
 * hiding it behind an endless recovery screen. Paint timing is retained only
 * as metadata because an earlier paint entry remains present even after an SPA
 * later clears its DOM.
 */
export function classifyRenderProbe(value: unknown): RenderProbeClassification {
  const source = objectValue(value);
  const readyState = enumValue(ownDataValue(source, "readyState"), READY_STATES, "unknown");
  const bodyPresent = nullableBoolean(ownDataValue(source, "bodyPresent"));
  const bucket = elementCountBucket(ownDataValue(source, "elementCount"));
  const firstContentfulPaintObserved = nullableBoolean(
    ownDataValue(source, "firstContentfulPaintObserved"),
  );
  const frontend = classifyFrontendProbe(ownDataValue(source, "frontend"));

  let state: RenderProbeClassification["state"] = "pending";
  // DOM readiness remains mandatory, but one genuinely visible rectangle is
  // enough to prove that the page is not blank. Content quality and runtime
  // health are diagnosed separately and must not be inferred from DOM density.
  const populatedAppRootInWarmViewport = frontend?.viewportUsable === false
    && frontend.appRootPresent === true
    && (
      frontend.appRootElementCountBucket === "1-4"
      || frontend.appRootElementCountBucket === "5+"
    );
  if (
    bodyPresent === true
    && ((bucket === "1-4" || bucket === "5+") || populatedAppRootInWarmViewport)
    && (readyState === "interactive" || readyState === "complete")
  ) state = "healthy";
  else if (readyState === "complete") state = "suspected-blank";

  return Object.freeze({
    state,
    readyState,
    bodyPresent,
    elementCountBucket: bucket,
    firstContentfulPaintObserved,
    ...(frontend ? { frontend } : {}),
  });
}

/**
 * The trusted desktop renderer may explicitly confirm that it rendered either
 * its normal UI or its visible fatal-error card. The fixed marker is never
 * accepted for the embedded Sub2API page and is not retained in diagnostics.
 */
export function classifyShellRenderProbe(value: unknown): RenderProbeClassification {
  const classification = classifyRenderProbe(value);
  const source = objectValue(value);
  const marker = ownDataValue(source, "desktopSurfaceState");
  if (
    classification.bodyPresent === true
    && classification.elementCountBucket !== "0"
    && classification.elementCountBucket !== "unknown"
    && marker === "ready"
  ) {
    return Object.freeze({ ...classification, state: "healthy" });
  }
  if (marker === "fatal") return Object.freeze({ ...classification, state: "suspected-blank" });
  return Object.freeze({
    ...classification,
    state: classification.readyState === "complete" ? "suspected-blank" : "pending",
  });
}

const SERVICE_RECOVERY_STAGES = Object.freeze([
  "spa-route-nudge",
  "reload-ignoring-cache",
  "recreate-service-view",
] as const);
const SHELL_RECOVERY_STAGES = Object.freeze([
  "reload-shell",
  "recreate-shell",
] as const);

type RunnableRecoveryStage =
  | typeof SERVICE_RECOVERY_STAGES[number]
  | typeof SHELL_RECOVERY_STAGES[number];

export type WebSurfaceRecoveryDecision =
  | {
      readonly kind: "run";
      readonly surface: WebSurface;
      readonly stage: RunnableRecoveryStage;
      readonly attempt: number;
      readonly leaseId: number;
      readonly windowStartedAt: number;
    }
  | {
      readonly kind: "deduplicated";
      readonly surface: WebSurface;
      readonly stage: RunnableRecoveryStage;
      readonly attempt: number;
      readonly windowStartedAt: number;
    }
  | {
      readonly kind: "exhausted";
      readonly surface: WebSurface;
      readonly stage: "exhausted";
      readonly attempt: number;
      readonly windowStartedAt: number;
    };

interface RecoveryState {
  readonly windowStartedAt: number;
  nextIndex: number;
  inFlight: {
    readonly leaseId: number;
    readonly stage: RunnableRecoveryStage;
  } | null;
}

function recoveryStages(surface: WebSurface): readonly RunnableRecoveryStage[] {
  return surface === "service-view" ? SERVICE_RECOVERY_STAGES : SHELL_RECOVERY_STAGES;
}

function assertSurface(surface: string): asserts surface is WebSurface {
  if (!SURFACES.has(surface as WebSurface)) throw new TypeError("web-surface-invalid");
}

function assertNow(now: number): void {
  if (!Number.isFinite(now) || now < 0) throw new RangeError("web-surface-recovery-time-invalid");
}

/**
 * Bounds automatic recovery to one ordered sequence per surface in a five
 * minute window. A second caller observing the same in-flight recovery is
 * deduplicated and cannot complete its lease.
 */
export class WebSurfaceRecoveryGate {
  private readonly states = new Map<WebSurface, RecoveryState>();
  private nextLeaseId = 0;

  acquire(surfaceValue: WebSurface, now = Date.now()): WebSurfaceRecoveryDecision {
    assertSurface(surfaceValue);
    assertNow(now);
    const surface = surfaceValue;
    let state = this.states.get(surface);
    if (
      state
      && (now < state.windowStartedAt || now - state.windowStartedAt >= WEB_SURFACE_RECOVERY_WINDOW_MS)
    ) {
      this.states.delete(surface);
      state = undefined;
    }
    if (!state) {
      state = { windowStartedAt: now, nextIndex: 0, inFlight: null };
      this.states.set(surface, state);
    }

    if (state.inFlight) {
      return Object.freeze({
        kind: "deduplicated",
        surface,
        stage: state.inFlight.stage,
        attempt: state.nextIndex + 1,
        windowStartedAt: state.windowStartedAt,
      });
    }

    const stages = recoveryStages(surface);
    const stage = stages[state.nextIndex];
    if (!stage) {
      return Object.freeze({
        kind: "exhausted",
        surface,
        stage: "exhausted",
        attempt: stages.length,
        windowStartedAt: state.windowStartedAt,
      });
    }

    const leaseId = ++this.nextLeaseId;
    state.inFlight = { leaseId, stage };
    return Object.freeze({
      kind: "run",
      surface,
      stage,
      attempt: state.nextIndex + 1,
      leaseId,
      windowStartedAt: state.windowStartedAt,
    });
  }

  complete(
    surfaceValue: WebSurface,
    leaseId: number,
    result: "succeeded" | "failed",
    now = Date.now(),
  ): boolean {
    assertSurface(surfaceValue);
    assertNow(now);
    if (!Number.isSafeInteger(leaseId) || leaseId <= 0) return false;
    if (result !== "succeeded" && result !== "failed") {
      throw new TypeError("web-surface-recovery-result-invalid");
    }

    const surface = surfaceValue;
    const state = this.states.get(surface);
    if (!state?.inFlight || state.inFlight.leaseId !== leaseId) return false;

    if (result === "succeeded") {
      this.states.delete(surface);
      return true;
    }

    if (now < state.windowStartedAt || now - state.windowStartedAt >= WEB_SURFACE_RECOVERY_WINDOW_MS) {
      this.states.delete(surface);
      return true;
    }

    state.inFlight = null;
    state.nextIndex += 1;
    return true;
  }

  reset(surfaceValue: WebSurface): void {
    assertSurface(surfaceValue);
    this.states.delete(surfaceValue);
  }
}
