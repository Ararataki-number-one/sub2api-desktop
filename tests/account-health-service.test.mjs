import assert from "node:assert/strict";
import test from "node:test";
import {
  AccountHealthError,
  AccountHealthService,
  validateAccountHealthCounts,
} from "../dist-electron/account-health-service.js";

function counts(overrides = {}) {
  return {
    total: 20,
    active: 16,
    activeAndSchedulable: 12,
    error: 2,
    expired: 1,
    rateLimited: 3,
    overloaded: 1,
    tempUnschedulable: 4,
    quotaExhausted: 2,
    concurrencySaturated: 1,
    ...overrides,
  };
}

test("accepts only the fixed count aggregate and binds it to a SelfCheck", async () => {
  const service = new AccountHealthService({
    collector: async () => counts(),
    now: () => Date.parse("2026-07-22T01:02:03.000Z"),
  });

  assert.deepEqual(await service.collect("self-check:123"), {
    schemaVersion: 1,
    privacyLevel: "counts-only",
    observedAt: "2026-07-22T01:02:03.000Z",
    selfCheckId: "self-check:123",
    ...counts(),
  });
});

test("rejects raw account fields instead of silently retaining or dropping them", async () => {
  const secret = "account-secret-must-not-leak";
  const payload = {
    ...counts(),
    accounts: [{ id: secret, email: secret, api_key: secret }],
  };
  assert.throws(
    () => validateAccountHealthCounts(payload),
    (error) => error instanceof AccountHealthError
      && error.code === "invalid_shape"
      && !error.message.includes(secret),
  );

  const service = new AccountHealthService({ collector: async () => payload });
  await assert.rejects(
    service.collect("self-check-raw-rejected"),
    (error) => error instanceof AccountHealthError
      && error.code === "invalid_shape"
      && !JSON.stringify(error).includes(secret),
  );
});

test("rejects missing, negative, fractional, unsafe, and inconsistent counts", () => {
  const missing = counts();
  delete missing.error;
  for (const payload of [
    missing,
    counts({ active: -1 }),
    counts({ expired: 1.5 }),
    counts({ total: Number.MAX_SAFE_INTEGER + 1 }),
    counts({ active: 21 }),
    counts({ activeAndSchedulable: 17 }),
  ]) {
    assert.throws(
      () => validateAccountHealthCounts(payload),
      (error) => error instanceof AccountHealthError && error.code === "invalid_shape",
    );
  }
});

test("does not propagate collector errors or accept unsafe SelfCheck identifiers", async () => {
  const secret = "collector-secret-must-not-leak";
  const service = new AccountHealthService({
    collector: async () => { throw new Error(secret); },
  });
  await assert.rejects(
    service.collect("self-check-collector-error"),
    (error) => error instanceof AccountHealthError
      && error.code === "collector_failed"
      && !error.message.includes(secret),
  );
  await assert.rejects(
    service.collect("bad\nself-check"),
    (error) => error instanceof AccountHealthError && error.code === "invalid_self_check_id",
  );
});
