import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

const { serviceSpaRouteNudgeScript } = await import("../dist-electron/service-spa-recovery.js");

function contextFor({ childElementCount = 0, fullPath = "/admin/ops", failAt = 0 } = {}) {
  const replacements = [];
  const router = {
    currentRoute: { value: { fullPath } },
    async isReady() {},
    async replace(value) {
      replacements.push(value);
      if (replacements.length === failAt) throw new Error("fixed test failure");
    },
  };
  const root = {
    childElementCount,
    __vue_app__: {
      config: {
        globalProperties: { $router: router },
      },
    },
  };
  return {
    replacements,
    sandbox: {
      document: { getElementById: (id) => id === "app" ? root : null },
      setTimeout,
    },
  };
}

test("SPA route nudge visits login in memory and restores the original route", async () => {
  const fixture = contextFor();
  const result = await vm.runInNewContext(serviceSpaRouteNudgeScript(), fixture.sandbox);
  assert.equal(result, true);
  assert.deepEqual(fixture.replacements, ["/login", "/admin/ops"]);
});

test("SPA route nudge is a no-op for populated pages and fails closed without router access", async () => {
  const populated = contextFor({ childElementCount: 1 });
  assert.equal(await vm.runInNewContext(serviceSpaRouteNudgeScript(), populated.sandbox), true);
  assert.deepEqual(populated.replacements, []);

  const noRouter = {
    document: { getElementById: () => ({ childElementCount: 0 }) },
    setTimeout,
  };
  assert.equal(await vm.runInNewContext(serviceSpaRouteNudgeScript(), noRouter), false);

  const failing = contextFor({ failAt: 1 });
  assert.equal(await vm.runInNewContext(serviceSpaRouteNudgeScript(), failing.sandbox), false);

  const restoreFailing = contextFor({ failAt: 2 });
  assert.equal(await vm.runInNewContext(serviceSpaRouteNudgeScript(), restoreFailing.sandbox), false);
  assert.deepEqual(restoreFailing.replacements, ["/login", "/admin/ops"]);
});

test("SPA route nudge returns only a boolean and contains no collection hooks", () => {
  const script = serviceSpaRouteNudgeScript();
  assert.doesNotMatch(script, /cookie|localStorage|sessionStorage|innerHTML|textContent|fetch\(|XMLHttpRequest/i);
  assert.doesNotMatch(script, /console\.|ipc|send\(/i);
});
