"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const companies = require("../api/companies.js");
const {PRIMARY_ORIGIN, PRIMARY_REF, PRIMARY_PUBLISHABLE_KEY} = require("../scripts/company-config.cjs");

const admin = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const operation = "33333333-3333-4333-8333-333333333333";
const bearer = "Bearer synthetic.test.signature";
const primary = "https://" + PRIMARY_REF + ".supabase.co";
const owner = {user_id: admin, active: true, role: "owner", blocked_at: null, archived_at: null};
const [a, b] = ["a", "b"].map(key => ({
  origin: "https://team-" + key + ".example.org", url: "https://" + key.repeat(20) + ".supabase.co",
  publishableKey: "sb_publishable_" + key.repeat(30), controlKey: key.repeat(64)
}));
const invite = {origin: a.origin, action: "invite", operation, revision: 3, name: "Север", email: "lead@example.org"};
const free = {origin: a.origin, name: null, email: null, status: "free", revision: 3, expires_at: null};
const pending = {...free, name: invite.name, email: invite.email, status: "pending", revision: 4, expires_at: "2099-01-01T00:00:00Z"};
const unavailable = {...free, status: "unavailable", revision: 0};
const json = (body, status = 200) => Response.json(body, {status});

function fixture(t) {
  const vars = {VERCEL_ENV: "production", RABOTA_PLATFORM_ADMIN_ID: admin, RABOTA_COMPANY_POOL: JSON.stringify([a])};
  for (const [key, value] of Object.entries(vars)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  const calls = [];
  const server = {
    auth: () => json({id: admin}),
    members: () => json([owner]),
    rpc: () => json(free)
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({url, ...options});
    if (url === primary + "/auth/v1/user") return server.auth();
    if (url.startsWith(primary + "/rest/v1/rabota_members?")) return server.members();
    return server.rpc(JSON.parse(options.body), url);
  });
  async function send(body, headers = {}, method = body === undefined ? "GET" : "POST") {
    const req = {method, body, headers: {
      host: new URL(PRIMARY_ORIGIN).host, authorization: bearer,
      ...(method === "POST" && {origin: PRIMARY_ORIGIN, "content-type": "application/json"}),
      ...headers
    }};
    const res = {
      headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.code = code; return this; },
      json(value) { this.payload = value; }
    };
    await companies(req, res);
    assert.equal(res.headers["Cache-Control"], "no-store");
    const output = JSON.stringify(res.payload);
    for (const secret of [a.controlKey, b.controlKey, a.publishableKey, b.publishableKey,
      PRIMARY_PUBLISHABLE_KEY, admin, bearer, "internal detail"]) assert.ok(!output.includes(secret));
    return res;
  }
  return {calls, server, send};
}

test("only the production operator host is accepted, with same-origin JSON writes", async t => {
  const {send, calls} = fixture(t);
  for (const headers of [{host: "preview.example.org"}, {host: a.origin.slice(8)}, {origin: b.origin},
    {"sec-fetch-site": "cross-site"}, {"x-forwarded-host": a.origin.slice(8)}, {"x-forwarded-proto": "http"}]) {
    assert.equal((await send(undefined, headers)).code, 403);
  }
  for (const origin of [undefined, "null", a.origin, PRIMARY_ORIGIN + ".example.org"]) {
    assert.equal((await send(invite, {origin})).code, 403);
  }
  assert.equal((await send(undefined, {}, "OPTIONS")).code, 405);
  process.env.VERCEL_ENV = "preview";
  assert.equal((await send()).code, 403);
  assert.equal(calls.length, 0);
});

test("missing, shared, primary and ambiguous project credentials disable all slots", async t => {
  const {send, calls} = fixture(t);
  for (const pool of [null, [], [null], {}, [a, b, a],
    ...Object.keys(a).map(key => [a, {...b, [key]: a[key]}]),
    ...[{url: primary}, {publishableKey: PRIMARY_PUBLISHABLE_KEY}, {origin: PRIMARY_ORIGIN},
      {origin: "http://team.example.org"}, {origin: a.origin + "/"}, {url: a.url + "@example.org"},
      {url: a.url + "/other"}, {publishableKey: "invalid"}, {controlKey: "a".repeat(63)},
      {controlKey: "G".repeat(64)}, {extra: "unknown"}].map(value => [{...a, ...value}])]) {
    process.env.RABOTA_COMPANY_POOL = JSON.stringify(pool);
    assert.equal((await send()).code, 503);
  }
  delete process.env.RABOTA_COMPANY_POOL;
  assert.equal((await send()).code, 503);
  process.env.RABOTA_COMPANY_POOL = JSON.stringify([a]);
  process.env.RABOTA_PLATFORM_ADMIN_ID = "invalid";
  assert.equal((await send()).code, 503);
  assert.equal(calls.length, 0);
});

test("Auth and active owner access via current JWT are mandatory on each read and write", async t => {
  const {server, send, calls} = fixture(t);
  for (const authorization of [undefined, "Bearer", "Basic a.b.c", "Bearer a.b.c,other"]) {
    assert.equal((await send(invite, {authorization})).code, 401);
  }
  assert.equal(calls.length, 0);
  server.auth = () => json({message: "internal detail"}, 401);
  assert.equal((await send()).code, 401);
  server.auth = () => json({id: other, role: "owner"});
  assert.equal((await send(invite)).code, 403);
  server.auth = () => json({id: admin, is_anonymous: true});
  assert.equal((await send()).code, 403);
  assert.equal(calls.length, 3);
  server.auth = () => json({id: admin});
  for (const rows of [[], [owner, owner], ...[{user_id: other}, {active: false}, {role: "manager"},
    {role: "master"}, {role: "helper"}, {blocked_at: "2026-01-01"}, {archived_at: "2026-01-01"}]
    .map(change => [{...owner, ...change}])]) {
    server.members = () => json(rows);
    assert.equal((await send()).code, 403);
    assert.equal((await send(invite)).code, 403);
  }
  server.members = () => json({}, 401);
  assert.equal((await send()).code, 401);
  server.members = () => { throw Error("internal detail"); };
  assert.equal((await send(invite)).code, 502);
  assert.ok(calls.every(call => call.url.startsWith(primary + "/")));
});

test("read isolates keys and failures, filters RPC fields, and never forwards redirects", async t => {
  const {server, send, calls} = fixture(t);
  process.env.RABOTA_COMPANY_POOL = JSON.stringify([a, b]);
  server.rpc = data => data.p_origin === a.origin
    ? json({...pending, control: a.controlKey, proof: "internal detail"})
    : json({message: "internal detail"}, 503);
  const response = await send();
  assert.equal(response.code, 200);
  assert.deepEqual(response.payload, {companies: [pending, {...unavailable, origin: b.origin}]});
  assert.equal(calls.length, 4);
  assert.equal(calls[0].url, primary + "/auth/v1/user");
  assert.equal(new URL(calls[1].url).searchParams.get("user_id"), "eq." + admin);
  for (const call of calls) {
    assert.equal(call.redirect, "error");
    assert.equal(call.cache, "no-store");
    assert.ok(call.signal instanceof AbortSignal);
  }
  for (const call of calls.slice(0, 2)) {
    assert.equal(call.method, "GET");
    assert.deepEqual(call.headers, {authorization: bearer, apikey: PRIMARY_PUBLISHABLE_KEY});
  }
  for (const [index, slot] of [a, b].entries()) {
    const call = calls[index + 2];
    assert.equal(call.url, slot.url + "/rest/v1/rpc/rabota_company_admin_v1");
    assert.equal(call.method, "POST");
    assert.deepEqual(call.headers, {"content-type": "application/json", apikey: slot.publishableKey, "x-rabota-control": slot.controlKey});
    assert.deepEqual(JSON.parse(call.body), {p_origin: slot.origin, p_action: "read", p_revision: null,
      p_operation: null, p_name: null, p_email: null, p_proof: null});
  }
});

test("unexpected request fields, revision, target or identity never reach the company RPC", async t => {
  const {send, calls} = fixture(t);
  for (const change of [{origin: b.origin}, {url: b.url}, {controlKey: b.controlKey}, {proof: "forged"},
    {operation: "bad"}, {action: "read"}, {action: "revoke"}, {action: "rename"}, {revision: -1},
    {revision: "3"}, {revision: 0.1}, {revision: 2147483647}, {name: " "}, {name: "a\nb"},
    {name: "а".repeat(81)}, {email: "a@b"}, {email: "a @b.org"}, {email: "LOGIN@staff.rabota.invalid"}]) {
    assert.equal((await send({...invite, ...change})).code, 400);
  }
  assert.equal((await send(invite, {"content-type": "text/plain"})).code, 400);
  assert.ok(calls.every(call => call.method === "GET"));
});

test("lost response and simultaneous repeats recover one link, and only its digest reaches SQL", async t => {
  const {server, send, calls} = fixture(t);
  server.rpc = () => { throw Error("internal detail"); };
  assert.deepEqual((await send(invite)).payload, {error: "unavailable"});
  server.rpc = () => json(pending);
  const [first, retry] = await Promise.all([send(invite), send({...invite, name: " Север ", email: " LEAD@EXAMPLE.ORG "})]);
  assert.equal(first.code, 200);
  assert.deepEqual(first.payload, retry.payload);
  const token = first.payload.inviteUrl.split("=")[1];
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.deepEqual(first.payload, {company: pending, inviteUrl: a.origin + "/#company-invite=" + token});
  const proof = createHash("sha256").update(token, "ascii").digest("hex");
  const writes = calls.filter(call => call.method === "POST");
  assert.equal(writes.length, 3);
  for (const call of writes) {
    assert.deepEqual(JSON.parse(call.body), {p_origin: a.origin, p_action: "invite", p_revision: 3,
      p_operation: operation, p_name: invite.name, p_email: invite.email, p_proof: proof});
    assert.ok(!JSON.stringify(call).includes(token));
  }
  const changed = await send({...invite, operation: other});
  assert.equal(changed.code, 200);
  assert.notEqual(changed.payload.inviteUrl, first.payload.inviteUrl);
  server.rpc = () => json({...pending, revision: 5});
  const next = await send({...invite, revision: 4});
  assert.equal(next.code, 200);
  assert.notEqual(next.payload.inviteUrl, first.payload.inviteUrl);
  process.env.RABOTA_COMPANY_POOL = JSON.stringify([{...a, origin: b.origin}]);
  server.rpc = () => json({...pending, origin: b.origin});
  const moved = await send({...invite, origin: b.origin});
  assert.equal(moved.code, 200);
  assert.ok(!moved.payload.inviteUrl.includes(token));
});

test("conflicts, stale replies and failed writes return no invitation or upstream details", async t => {
  const {server, send} = fixture(t);
  for (const [code, status] of [["PT409", 409], ["40001", 500]]) {
    server.rpc = () => json({code, message: "internal detail"}, status);
    const conflict = await send(invite);
    assert.equal(conflict.code, 409);
    assert.deepEqual(conflict.payload, {error: "conflict"});
  }
  for (const result of [{status: "active"}, {email: "other@example.org"}, {origin: b.origin},
    {revision: 3}, {expires_at: "2001-01-01"}, {expires_at: null}]) {
    server.rpc = () => json({...pending, ...result});
    assert.deepEqual((await send(invite)).payload, {error: "unavailable"});
  }
  server.rpc = () => new Response("internal detail", {status: 502});
  assert.equal((await send(invite)).code, 502);
  assert.deepEqual((await send()).payload, {companies: [unavailable]});
});

test("revoke and rename use the requested revision and never issue a link", async t => {
  const {server, send, calls} = fixture(t);
  for (const action of ["revoke", "rename"]) {
    const name = action === "rename" ? "Восток" : null;
    const company = name ? {...pending, name, status: "active", expires_at: null} : {...free, revision: 4};
    server.rpc = () => json(company);
    const result = await send({origin: a.origin, action, revision: 3, operation, name});
    assert.deepEqual(result.payload, {company});
    assert.deepEqual(JSON.parse(calls.at(-1).body), {p_origin: a.origin, p_action: action,
      p_revision: 3, p_operation: operation, p_name: name, p_email: null, p_proof: null});
  }
});
