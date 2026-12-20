"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const edge = import("../supabase/functions/rabota-push/handler.mjs");
const timestamp = "2026-11-28T17:00:00.000Z";
const endpoint = "https://fcm.googleapis.com/fcm/send/test-device";

function subscription(url = endpoint, storedEndpoint = url) {
  return { endpoint: storedEndpoint, subscription: { endpoint: url }, updated_at: timestamp };
}

async function fixture({
  role = "master", active = true, subscriptions = [subscription()], orderStatus = "Записан",
  assigned = "test-user", providerStatus = 201, deactivateAfterSubscriptions = false, failFinalization = false,
  revokedSession = false,
} = {}) {
  const { createPushHandler } = await edge;
  const event = {
    id: 123, order_id: "test-order", recipient_id: "test-user", client_name: "Синтетический клиент",
    sent_at: null, delivery_error: null,
  };
  const reads = [], sends = [], changes = [], errors = [];
  let testRequest = false;
  const handler = createPushHandler({
    databaseUrl: "https://database.invalid",
    serviceRoleKey: "synthetic-service-role",
    now: () => timestamp,
    reportFailure: code => errors.push(code),
    requestFetch: async (input, options) => {
      const url = new URL(input);
      const table = url.pathname.split("/").at(-1);
      assert.equal(url.origin, "https://database.invalid");
      assert.equal(options.headers.apikey, "synthetic-service-role");
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      reads.push({ table, method: options.method, query: url.searchParams });
      if (table === "user") {
        assert.equal(options.headers.Authorization, "Bearer synthetic-user-jwt");
        testRequest = true;
        return Response.json({ id: "test-user" });
      }
      if (table === "rabota_members" && testRequest) {
        assert.equal(options.headers.Authorization, "Bearer synthetic-user-jwt");
        return Response.json(revokedSession ? [] : [{ role, active }]);
      }
      assert.equal(options.headers.Authorization, "Bearer synthetic-service-role");
      if (table === "rabota_members") return Response.json([{ role, active }]);
      if (table === "rabota_internal_push_secrets") {
        assert.equal(options.method, "POST");
        return Response.json({ private_key: "synthetic-vapid-key", webhook_secret: "synthetic-hook" });
      }
      if (table === "rabota_orders") {
        assert.equal(url.searchParams.get("select"), "assigned_user_id,status");
        return Response.json([{ assigned_user_id: assigned, status: orderStatus }]);
      }
      if (table === "rabota_push_subscriptions" && options.method === "GET") {
        assert.equal(url.searchParams.get("user_id"), "eq.test-user");
        assert.equal(url.searchParams.get("active"), "eq.true");
        if (deactivateAfterSubscriptions) active = false;
        return Response.json(subscriptions);
      }
      if (table === "rabota_push_subscriptions" && options.method === "PATCH") {
        changes.push({ table, patch: JSON.parse(options.body), query: url.searchParams });
        return Response.json([]);
      }
      if (table === "rabota_order_notifications" && options.method === "PATCH") {
        assert.equal(url.searchParams.get("id"), "eq.123");
        assert.equal(url.searchParams.get("sent_at"), "is.null");
        const filter = url.searchParams.get("delivery_error");
        if (filter === "is.null" && event.delivery_error === null && event.sent_at === null) {
          assert.equal(url.searchParams.get("select"), "order_id,recipient_id");
          Object.assign(event, JSON.parse(options.body));
          return Response.json([{ order_id: event.order_id, recipient_id: event.recipient_id }]);
        }
        if (filter === "eq.processing" && event.delivery_error === "processing") {
          if (failFinalization) return Response.json({ error: "private backend diagnostic" }, { status: 503 });
          return Response.json([Object.assign(event, JSON.parse(options.body))]);
        }
        return Response.json([]);
      }
      assert.fail("Unexpected worker fixture request");
    },
    send: async (subscription, notice, privateKey, signal) => {
      assert.equal(privateKey, "synthetic-vapid-key");
      assert.ok(signal instanceof AbortSignal);
      sends.push({ subscription, notice });
      if (providerStatus instanceof Error) throw providerStatus;
      return providerStatus;
    },
  });
  const run = (body = { event_id: 123 }, headers = { "x-rabota-hook": "synthetic-hook" }, method = "POST") =>
    handler(new Request("https://edge.invalid/rabota-push", {
      method, headers, body: method === "POST" ? JSON.stringify(body) : undefined,
    }));
  return { run, event, reads, sends, changes, errors };
}

test("only an authorized webhook can claim a notification", async () => {
  const f = await fixture();
  assert.equal((await f.run({ event_id: 123 }, {})).status, 401);
  assert.equal((await f.run({ event_id: 123, action: "test" }, {})).status, 401);
  assert.equal((await f.run({ event_id: true })).status, 400);
  assert.equal((await f.run({ data: "x".repeat(2048) })).status, 413);
  assert.deepEqual(f.reads, []);
  const response = await f.run({ event_id: 123 }, { "x-rabota-hook": "different-hook" });
  assert.equal(response.status, 401);
  assert.deepEqual(f.reads.map(request => request.table), ["rabota_internal_push_secrets"]);
  assert.equal(f.event.delivery_error, null);
  assert.equal(f.sends.length, 0);
});

test("concurrent webhook calls claim once and only send neutral lock-screen content", async () => {
  const f = await fixture();
  const responses = await Promise.all([f.run(), f.run()]);
  const payloads = await Promise.all(responses.map(response => response.json()));
  assert.ok(payloads.some(payload => payload.skipped === "already_processed"));
  assert.ok(payloads.some(payload => payload.delivered === true));
  assert.deepEqual(f.sends.map(call => call.notice), [{
    title: "Работа", body: "Вам назначена новая заявка. Откройте приложение.",
    tag: "rabota-order-test-order", url: "/?assignment=123",
  }]);
  assert.equal(f.event.sent_at, timestamp);
  assert.equal(f.event.delivery_error, null);
});

test("a reassigned or canceled order and a revoked master never reach the provider", async t => {
  for (const [options, reason] of [
    [{ assigned: "different-user" }, "assignment_changed"],
    [{ orderStatus: "Отменён" }, "assignment_changed"],
    [{ active: false }, "inactive_recipient"],
    [{ role: "manager" }, "inactive_recipient"],
    [{ deactivateAfterSubscriptions: true }, "inactive_recipient"],
  ]) {
    await t.test(JSON.stringify(options), async () => {
      const f = await fixture(options);
      await f.run();
      assert.equal(f.sends.length, 0);
      assert.equal(f.event.delivery_error, reason);
    });
  }
});

test("test notifications target only the active authenticated master or owner", async t => {
  const headers = { authorization: "Bearer synthetic-user-jwt", origin: "https://rabota-rust.vercel.app" };
  for (const options of [
    { role: "owner" }, { role: "master" }, { role: "manager" },
    { active: false }, { revokedSession: true },
  ]) {
    await t.test(JSON.stringify(options), async () => {
      const f = await fixture(options);
      const response = await f.run({ action: "test" }, headers);
      const allowed = options.active !== false && options.role !== "manager" && !options.revokedSession;
      assert.equal(response.status, allowed ? 200 : 401);
      assert.equal(f.sends.length, allowed ? 1 : 0);
      assert.equal(response.headers.get("access-control-allow-origin"), headers.origin);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(f.event.sent_at, null);
    });
  }
});

test("only recognized provider endpoints may be contacted", async () => {
  const f = await fixture({ subscriptions: [
    subscription("https://unrelated.invalid/fixture"),
    subscription(endpoint, "https://other.invalid/fixture"),
    subscription("http://fcm.googleapis.com/fixture"),
    subscription("https://updates.push.services.mozilla.com/wpush/v2/test-device"),
    subscription("https://web.push.apple.com/anonymous/test-device"),
  ] });
  const response = await f.run();
  assert.equal((await response.json()).sent, 2);
  assert.deepEqual(f.sends.map(({ subscription }) => new URL(subscription.endpoint).hostname),
    ["updates.push.services.mozilla.com", "web.push.apple.com"]);
});

test("expired subscriptions may be disabled only for the actor and revision selected", async () => {
  const f = await fixture({ providerStatus: 410 });
  await f.run();
  assert.equal(f.event.delivery_error, "expired_subscription");
  assert.equal(f.changes.length, 1);
  assert.equal(f.changes[0].query.get("endpoint"), "eq." + endpoint);
  assert.equal(f.changes[0].query.get("user_id"), "eq.test-user");
  assert.equal(f.changes[0].query.get("updated_at"), "eq." + timestamp);
  assert.deepEqual(f.changes[0].patch, { active: false, updated_at: timestamp });
});

test("provider uncertainty and uncertain event finalization never trigger automatic replay", async () => {
  const timeout = await fixture({ providerStatus: new Error("private provider diagnostics") });
  assert.equal((await (await timeout.run()).json()).delivered, false);
  assert.equal(timeout.event.delivery_error, "delivery_uncertain");
  assert.equal((await (await timeout.run()).json()).skipped, "already_processed");
  assert.equal(timeout.sends.length, 1);
  assert.deepEqual(timeout.errors, []);

  const unresolved = await fixture({ failFinalization: true });
  const failure = await unresolved.run();
  assert.equal(failure.status, 502);
  assert.deepEqual(await failure.json(), { ok: false, error: "push_delivery_error" });
  assert.equal(unresolved.event.delivery_error, "processing");
  assert.equal((await (await unresolved.run()).json()).skipped, "already_processed");
  assert.equal(unresolved.sends.length, 1);
  assert.deepEqual(unresolved.errors, ["event_finalize"]);
});
