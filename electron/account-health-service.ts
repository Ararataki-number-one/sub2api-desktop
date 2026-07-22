const ACCOUNT_HEALTH_FIELDS = [
  "total",
  "active",
  "activeAndSchedulable",
  "error",
  "expired",
  "rateLimited",
  "overloaded",
  "tempUnschedulable",
  "quotaExhausted",
  "concurrencySaturated",
] as const;

export type AccountHealthCountField = (typeof ACCOUNT_HEALTH_FIELDS)[number];

export type AccountHealthCounts = Record<AccountHealthCountField, number>;

export interface AccountHealthSnapshotV1 extends AccountHealthCounts {
  schemaVersion: 1;
  privacyLevel: "counts-only";
  observedAt: string;
  selfCheckId: string;
}

export type AccountHealthCollector = () => Promise<unknown>;

export interface AccountHealthServiceOptions {
  collector: AccountHealthCollector;
  now?: () => number;
}

export type AccountHealthErrorCode = "collector_failed" | "invalid_shape" | "invalid_self_check_id";

export class AccountHealthError extends Error {
  constructor(readonly code: AccountHealthErrorCode) {
    super(`Account health collection failed (${code})`);
    this.name = "AccountHealthError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeCount(value: unknown): number | null {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value >= 0
    ? value
    : null;
}

function validSelfCheckId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

export function validateAccountHealthCounts(value: unknown): AccountHealthCounts {
  if (!isRecord(value)) throw new AccountHealthError("invalid_shape");
  const keys = Object.keys(value).sort();
  const expected = [...ACCOUNT_HEALTH_FIELDS].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new AccountHealthError("invalid_shape");
  }

  const parsed = Object.fromEntries(ACCOUNT_HEALTH_FIELDS.map((field) => {
    const count = safeCount(value[field]);
    if (count === null) throw new AccountHealthError("invalid_shape");
    return [field, count];
  })) as AccountHealthCounts;

  if (
    ACCOUNT_HEALTH_FIELDS.some((field) => field !== "total" && parsed[field] > parsed.total)
    || parsed.activeAndSchedulable > parsed.active
  ) {
    throw new AccountHealthError("invalid_shape");
  }
  return parsed;
}

export class AccountHealthService {
  private readonly collector: AccountHealthCollector;
  private readonly now: () => number;

  constructor(options: AccountHealthServiceOptions) {
    if (!options || typeof options.collector !== "function") {
      throw new TypeError("Account health collector is required");
    }
    this.collector = options.collector;
    this.now = options.now ?? Date.now;
  }

  async collect(selfCheckId: string): Promise<AccountHealthSnapshotV1> {
    if (!validSelfCheckId(selfCheckId)) throw new AccountHealthError("invalid_self_check_id");
    let payload: unknown;
    try {
      payload = await this.collector();
    } catch {
      throw new AccountHealthError("collector_failed");
    }
    const counts = validateAccountHealthCounts(payload);
    return {
      schemaVersion: 1,
      privacyLevel: "counts-only",
      observedAt: new Date(this.now()).toISOString(),
      selfCheckId,
      ...counts,
    };
  }
}
