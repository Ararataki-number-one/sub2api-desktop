import assert from "node:assert/strict";
import test from "node:test";

const { LatestFailureCoordinator } = await import("../dist-electron/latest-failure-coordinator.js");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("only the newest failure may commit when diagnoses finish out of date", async () => {
  const first = deferred();
  const commits = [];
  const started = [];
  const coordinator = new LatestFailureCoordinator({
    diagnose: async (ticket) => {
      started.push(ticket.value.code);
      if (ticket.value.code === "first") await first.promise;
      return `diagnosed-${ticket.value.code}`;
    },
    commit: (ticket, result) => commits.push([ticket.sequence, result]),
  });

  const oldTicket = coordinator.observeFailure({ code: "first" }, 1_000);
  const newTicket = coordinator.observeFailure({ code: "second" }, 1_001);
  first.resolve();
  await coordinator.waitForIdle();

  assert.deepEqual(started, ["first", "second"]);
  assert.deepEqual(commits, [[newTicket.sequence, "diagnosed-second"]]);
  assert.equal(coordinator.isCurrent(oldTicket), false);
});

test("a later success invalidates pending and in-flight failures", async () => {
  const gate = deferred();
  const commits = [];
  const coordinator = new LatestFailureCoordinator({
    diagnose: async () => gate.promise,
    commit: (_ticket, result) => commits.push(result),
  });

  const ticket = coordinator.observeFailure({ code: "http.503" }, 2_000);
  assert.equal(coordinator.generation(), ticket.sequence);
  coordinator.observeSuccess();
  assert.equal(coordinator.generation(), ticket.sequence + 1);
  gate.resolve("stale");
  await coordinator.waitForIdle();

  assert.deepEqual(commits, []);
  assert.equal(coordinator.current(2_001, 60_000), null);
});

test("freshness lookup never revives an expired or future observation", async () => {
  const coordinator = new LatestFailureCoordinator({ diagnose: async () => null, commit: () => undefined });
  coordinator.observeFailure({ code: "http.429" }, 10_000);
  assert.equal(coordinator.current(9_999, 1_000), null);
  assert.equal(coordinator.current(11_001, 1_000), null);
  await coordinator.waitForIdle();
});
