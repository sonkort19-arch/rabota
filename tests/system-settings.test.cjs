"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const getAppVersion = require("../api/app-version");
const { createSystemSettings } = require("../modules/system-settings");

test("the public version endpoint returns only the valid Vercel SHA and rejects writes", () => {
  const previous = process.env.VERCEL_GIT_COMMIT_SHA;
  const sha = "a".repeat(40);
  const res = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; },
    end() {}
  };
  try {
    process.env.VERCEL_GIT_COMMIT_SHA = sha;
    getAppVersion({ method: "GET" }, res);
    assert.equal(res.code, 200);
    assert.deepEqual(res.payload, { commit: sha });
    assert.equal(res.headers["Cache-Control"], "no-store");
    process.env.VERCEL_GIT_COMMIT_SHA = "not-a-commit";
    getAppVersion({ method: "GET" }, res);
    assert.deepEqual(res.payload, { commit: null });
    getAppVersion({ method: "POST" }, res);
    assert.equal(res.code, 405);
    assert.equal(res.headers.Allow, "GET");
  } finally {
    if (previous === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = previous;
  }
});

test("diagnostics perform no reads until requested and discard results after a session reset", async () => {
  const calls = [];
  const roles = [];
  const makeNode = tag => ({
    tag, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {},
    addEventListener(_event, listener) { this.click = listener; }
  });
  const root = makeNode("section");
  root.ownerDocument = {
    createElement: makeNode,
    documentElement: { dataset: { crmRelease: "test-release" } },
    defaultView: {
      navigator: { onLine: true, serviceWorker: { controller: {} } },
      setTimeout, clearTimeout,
      async fetch(url) {
        calls.push(url);
        return { ok: true, json: async () => ({ commit: "b".repeat(40) }) };
      }
    }
  };
  let resolveMembership;
  const view = createSystemSettings({
    root, checkConnection: () => new Promise(resolve => { resolveMembership = resolve; }),
    navigate: view => roles.push(view)
  });
  const [, summary, check, status, , operations] = root.children;
  const readValues = () => summary.children.map(row => row.children[1].textContent);
  assert.deepEqual(calls, []);
  assert.equal(readValues()[0], "test-release");
  const first = check.click();
  await Promise.resolve();
  resolveMembership(true);
  await first;
  assert.deepEqual(calls, ["/api/app-version"]);
  assert.equal(readValues()[1], "b".repeat(40));
  assert.equal(readValues().at(-1), "Доступ активен");
  assert.equal(status.textContent, "Проверка завершена.");
  for (const action of operations.children) action.click();
  assert.deepEqual(roles, ["finance", "orders"]);

  const pending = check.click();
  await Promise.resolve();
  view.reset();
  resolveMembership(true);
  await pending;
  assert.equal(readValues().at(-1), "Проверка не запускалась");
  assert.equal(status.textContent, "");
  assert.equal(check.disabled, false);
});
