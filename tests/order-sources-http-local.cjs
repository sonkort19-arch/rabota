"use strict";
// Real PostgREST requests against the disposable payroll fixture with synthetic signed JWTs.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { createHmac, randomBytes } = require("node:crypto");
const { once } = require("node:events");
const net = require("node:net");
const { setTimeout: delay } = require("node:timers/promises");

const { PGHOST, PATH, RABOTA_POSTGREST_BIN } = process.env;
assert.match(PGHOST || "", /^\/tmp\/rabota-payroll-v3-pg\.[a-zA-Z0-9]{8}$/);
const db = sql => execFileSync("psql", ["-XqAt", "-h", PGHOST, "-p", "5432", "-U", "postgres",
  "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8", env: { PATH,
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } }).trim();
assert.equal(db("SHOW data_directory"), PGHOST + "/data");
const secret = randomBytes(32).toString("hex");
const uid = n => "00000000-0000-4000-8000-00000000000" + n;
function jwt(n) {
  const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  // Role comes from the membership, regardless of the user-editable metadata.
  const claims = { sub: uid(n), role: "authenticated", user_metadata: { role: "owner" },
    exp: Math.floor(Date.now() / 1000) + 300 };
  const payload = part({ alg: "HS256", typ: "JWT" }) + "." + part(claims);
  return payload + "." + createHmac("sha256", secret).update(payload).digest("base64url");
}

async function check(url) {
  const rpc = "/rpc/rabota_order_sources_v1";
  const tokens = [null, jwt(1), jwt(2), jwt(3), jwt(4), jwt(9)];
  async function request(actor, path = rpc, status = 200, body) {
    const headers = actor ? { Authorization: "Bearer " + tokens[actor] } : {};
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(url + path, { headers, method: body ? "POST" : "GET",
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, status, "unexpected HTTP status for " + path + " actor " + actor);
    return response.json();
  }
  await request(0, rpc, 401);
  await request(5, rpc, 403);
  await request(2, rpc, 403); // Reports disabled for this manager.
  db(`INSERT INTO public.rabota_module_visibility(user_id,shown_modules) VALUES ('${uid(2)}','{reports}')`);
  const baseline = JSON.parse(db("SELECT json_agg(o ORDER BY id) FROM " +
    "(SELECT id,created_by,assigned_user_id FROM public.rabota_orders) o"));
  const roles = [null, "owner", "manager", "master", "master"];
  const results = await Promise.all([1, 2, 3, 4].map(async actor => {
    const [report, repeat, posted] = await Promise.all([request(actor), request(actor), request(actor, rpc, 200, {})]);
    assert.deepEqual(report, repeat);
    assert.deepEqual(report, posted);
    assert.deepEqual(Object.keys(report).sort(), ["orders", "role", "user_id"]);
    assert.equal(report.role, roles[actor]);
    assert.equal(report.user_id, uid(actor));
    const expected = baseline.filter(row => actor === 1 ||
      (actor === 2 ? row.created_by : row.assigned_user_id) === uid(actor));
    assert.ok(expected.length && (actor === 1 || expected.length < baseline.length));
    assert.deepEqual(report.orders.map(row => row.id), expected.map(row => row.id));
    for (const row of report.orders) {
      // No costs, payroll, profit, customer details or extra metadata can escape via the report.
      assert.deepEqual(Object.keys(row).sort(),
        ["amount", "cancelled_at", "client_source", "created_at", "id", "paid_at", "status"]);
      if (row.status !== "Выполнен") assert.equal(row.amount, null);
    }
    return report;
  }));
  const [owner, manager, master, other] = results;
  const interrupted = await fetch(url + rpc, {
    headers: { Authorization: "Bearer " + tokens[2] }, signal: AbortSignal.timeout(5000)
  });
  assert.equal(interrupted.status, 200);
  await interrupted.body.cancel();
  assert.deepEqual(await request(2), manager);
  const paid = "e5000000-0000-4000-8000-000000000001";
  for (const report of [owner, manager, master]) {
    const receipt = report.orders.find(row => row.id === paid);
    assert.equal(receipt.amount, 4000);
    assert.ok(receipt.paid_at);
  }
  assert.ok(!other.orders.some(row => row.id === paid));
  for (const actor of [2, 3]) {
    await request(actor, rpc, 404, { user_id: uid(1), role: "owner" });
    await request(actor, "/rabota_order_cancellations", 404);
    await request(actor, "/rpc/rabota_accounting_receipts_v1", 404, { p_master_user_id: null });
  }
  // Existing shared CRM table access remains wider for managers than this RPC.
  const foreign = baseline.find(row => row.created_by !== uid(2) && row.assigned_user_id !== uid(3));
  const shared = "/rabota_orders?select=id&id=eq." + foreign.id;
  assert.deepEqual(await request(2, shared), [{ id: foreign.id }]);
  assert.deepEqual(await request(3, shared), []);
  db(`UPDATE public.rabota_module_visibility SET shown_modules='{}' WHERE user_id='${uid(2)}';
      INSERT INTO public.rabota_module_visibility(user_id,hidden_modules) VALUES ('${uid(3)}','{reports}');
      UPDATE public.rabota_members SET active=false WHERE user_id='${uid(4)}'`);
  for (const actor of [2, 3, 4]) await request(actor, rpc, 403); // Same JWT after access revocation.
  assert.deepEqual(await request(1), owner);
  console.log("PASS: PostgREST source report scopes, restricted fields, parallel reads, replay and revocation");
}

async function main() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  await once(probe, "close");
  const url = "http://127.0.0.1:" + port;
  const server = spawn(RABOTA_POSTGREST_BIN || "postgrest", [], { stdio: "ignore", env: {
    PATH, PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: port, PGRST_DB_SCHEMAS: "public",
    PGRST_DB_ANON_ROLE: "anon", PGRST_JWT_SECRET: secret,
    PGRST_DB_URI: "postgres://authenticator@/postgres?host=" + encodeURIComponent(PGHOST) + "&port=5432"
  } });
  try {
    await once(server, "spawn");
    for (let n = 0; n < 100 && server.exitCode === null; n++) {
      const ready = await fetch(url + "/", { method: "HEAD" }).catch(() => null);
      if (ready?.ok) return await check(url);
      await delay(100);
    }
    throw Error("PostgREST did not become ready");
  } finally {
    if (server.kill()) await once(server, "exit");
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
