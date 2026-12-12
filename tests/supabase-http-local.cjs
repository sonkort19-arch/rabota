"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHmac, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");

function localOrigin(value) {
  const url = new URL(value);
  assert.equal(url.protocol, "http:");
  assert.equal(url.hostname, "127.0.0.1");
  assert(url.port);
  return url.origin;
}

const auth = localOrigin(process.env.RABOTA_HTTP_AUTH_URL);
const rest = localOrigin(process.env.RABOTA_HTTP_REST_URL);
const socket = process.env.RABOTA_HTTP_SOCKET;
assert.match(socket, /^\/tmp\/rabota-supabase-http\.[A-Za-z0-9]+$/);

function db(sql) {
  return execFileSync("psql", [
    "-XqAt", "-h", socket, "-p", process.env.RABOTA_HTTP_DB_PORT, "-U", "postgres",
    "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql
  ], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PGPASSWORD: process.env.RABOTA_HTTP_DB_PASSWORD }
  }).trim();
}

function adminToken() {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = encode({ role: "service_role", exp: Math.floor(Date.now() / 1000) + 120 });
  const token = encode({ alg: "HS256", typ: "JWT" }) + "." + claims;
  return token + "." + createHmac("sha256", process.env.RABOTA_HTTP_JWT_SECRET)
    .update(token).digest("base64url");
}

async function request(origin, path, { token, method = "GET", data } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(data ? { "Content-Type": "application/json", Prefer: "return=representation" } : {})
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(5000)
  });
  const body = await response.json();
  return { status: response.status, body };
}

async function ready(origin, path) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(origin + path, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await delay(100);
  }
  throw new Error("Local service did not start on " + origin + path);
}

async function account(label, role) {
  const email = label + "@example.test";
  const password = randomUUID();
  const admin = await request(auth, "/admin/users", {
    token: adminToken(), method: "POST", data: { email, password, email_confirm: true, role: "authenticated" }
  });
  assert.equal(admin.status, 200, JSON.stringify(admin.body));
  const login = await request(auth, "/token?grant_type=password", {
    method: "POST", data: { email, password }
  });
  assert.equal(login.status, 200, label + " cannot sign in through Supabase Auth");
  const { user, access_token: token, refresh_token: refreshToken } = login.body;
  assert.equal(user.id, admin.body.id);
  assert.match(user.id, /^[0-9a-f-]{36}$/i);
  assert.equal(typeof token, "string");
  db(`INSERT INTO public.rabota_members(user_id,role,active,master_name)
      VALUES('${user.id}','${role}',true,'${label}')`);
  return { id: user.id, token, refreshToken };
}

async function run() {
  await Promise.all([ready(auth, "/health"), ready(rest, "/")]);
  const owner = await account("synthetic-owner", "owner");
  const manager = await account("synthetic-manager", "manager");
  const master = await account("synthetic-master", "master");
  const other = await account("synthetic-other-master", "master");

  const orders = [randomUUID(), randomUUID()];
  db(`INSERT INTO public.rabota_orders(id,name,assigned_user_id,status,price)
      VALUES ('${orders[0]}','Synthetic first order','${master.id}','В работе',6000),
             ('${orders[1]}','Synthetic second order','${other.id}','В работе',9000);
      INSERT INTO public.rabota_order_notifications(recipient_id,order_id,client_name)
      VALUES ('${master.id}','${orders[0]}','Synthetic first client'),
             ('${other.id}','${orders[1]}','Synthetic second client'),
             ('${owner.id}','${orders[0]}','Synthetic owner history'),
             ('${manager.id}','${orders[0]}','Synthetic manager history');`);

  const orderQuery = "/rabota_orders?select=id&id=in.(" + orders.join(",") + ")";
  for (const user of [owner, manager, master, other]) {
    const response = await request(rest, orderQuery, user);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const expected = user === master ? orders.slice(0, 1) : user === other ? orders.slice(1) : orders;
    assert.deepEqual(response.body.map(row => row.id).sort(), [...expected].sort());
  }

  const notificationQuery = "/rabota_order_notifications?select=id,client_name,read_at";
  for (const user of [owner, manager]) {
    assert.deepEqual(await request(rest, notificationQuery, user), { status: 200, body: [] });
  }
  const mine = (await request(rest, notificationQuery, master)).body;
  const theirs = (await request(rest, notificationQuery, other)).body;
  assert.deepEqual(mine.map(row => row.client_name), ["Synthetic first client"]);
  assert.deepEqual(theirs.map(row => row.client_name), ["Synthetic second client"]);
  const anonymous = await request(rest, notificationQuery);
  assert([401, 403].includes(anonymous.status));

  const markRead = async (user, id) => request(rest, notificationQuery + "&id=eq." + id, {
    token: user.token, method: "PATCH", data: { read_at: new Date().toISOString() }
  });
  assert.deepEqual(await markRead(master, theirs[0].id), { status: 200, body: [] });
  const changed = await markRead(master, mine[0].id);
  assert.equal(changed.status, 200);
  assert.equal(changed.body.length, 1);
  assert(changed.body[0].read_at);

  const refreshed = await request(auth, "/token?grant_type=refresh_token", {
    method: "POST", data: { refresh_token: master.refreshToken }
  });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.user.id, master.id);
  const restored = { token: refreshed.body.access_token };
  assert.equal((await request(rest, notificationQuery, restored)).body.length, 1);
  db(`UPDATE public.rabota_members SET active=false WHERE user_id='${master.id}'`);
  assert.deepEqual(await request(rest, notificationQuery, restored), { status: 200, body: [] });
  assert.deepEqual(await markRead(restored, mine[0].id), { status: 200, body: [] });
  assert.equal(db("SELECT count(*) FROM public.rabota_order_notifications"), "4");

  const { createPushHandler } = await import("../supabase/functions/rabota-push/handler.mjs");
  const endpoint = "https://fcm.googleapis.com/fcm/send/synthetic-test";
  db(`INSERT INTO public.rabota_push_subscriptions(endpoint,subscription,user_id)
      VALUES ('${endpoint}',jsonb_build_object('endpoint','${endpoint}'),'${other.id}')`);
  const notices = [];
  const pushWorker = createPushHandler({
    databaseUrl: "https://synthetic-gateway.invalid",
    serviceRoleKey: adminToken(),
    requestFetch(input, options) {
      const url = new URL(input);
      assert.equal(url.origin, "https://synthetic-gateway.invalid");
      const authPath = url.pathname.startsWith("/auth/v1/");
      return fetch((authPath ? auth : rest) + url.pathname.slice(8) + url.search, options);
    },
    async send(subscription, notice, key) {
      assert.equal(subscription.endpoint, endpoint);
      assert.equal(key, "synthetic-vapid");
      notices.push(notice);
      return 201;
    },
  });
  const push = (body, headers) => pushWorker(new Request("https://synthetic-edge.invalid/rabota-push", {
    method: "POST", headers, body: JSON.stringify(body),
  }));
  const memberQuery = "/rabota_members?select=user_id&user_id=in.(" + [master.id, other.id].join(",") + ")";
  assert.deepEqual(await request(rest, memberQuery, other), { status: 200, body: [{ user_id: other.id }] });
  const revokedPush = await push({ action: "test" }, { authorization: "Bearer " + restored.token });
  assert.equal(revokedPush.status, 401);
  assert.equal(notices.length, 0);
  const testPush = await push({ action: "test" }, { authorization: "Bearer " + other.token });
  assert.equal(testPush.status, 200);
  assert.equal((await testPush.json()).sent, 1);
  const hook = { "x-rabota-hook": "synthetic-hook" };
  const outcomes = await Promise.all([push({ event_id: theirs[0].id }, hook), push({ event_id: theirs[0].id }, hook)]);
  const deliveries = await Promise.all(outcomes.map(response => response.json()));
  assert.ok(deliveries.some(result => result.delivered === true));
  assert.ok(deliveries.some(result => result.skipped === "already_processed"));
  assert.deepEqual(await (await push({ event_id: mine[0].id }, hook)).json(),
    { ok: true, skipped: "inactive_recipient" });
  assert.equal(db(`SELECT count(*) FROM public.rabota_order_notifications WHERE id=${theirs[0].id}
      AND sent_at IS NOT NULL AND delivery_error IS NULL`), "1");
  assert.equal(db(`SELECT delivery_error FROM public.rabota_order_notifications WHERE id=${mine[0].id}`), "inactive_recipient");
  assert.deepEqual(notices.map(row => row.tag), ["rabota-test", "rabota-order-" + orders[1]]);
  assert.doesNotMatch(JSON.stringify(notices), /Synthetic second client/);

  const pay = () => request(rest, "/rpc/rabota_record_order_payment", {
    token: owner.token, method: "POST",
    data: { p_order_id: orders[0], p_amount: 6000, p_method: "card" }
  });
  const payments = await Promise.all([pay(), pay()]);
  assert.deepEqual(payments.map(response => response.status).sort(), [200, 400]);
  assert.equal(db(`SELECT payment_amount FROM public.rabota_orders WHERE id='${orders[0]}' AND paid`), "6000");

  console.log("PASS: Supabase Auth sign-in/refresh, PostgREST scopes, Push claim/replay/revocation, duplicate payment (synthetic)");
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
