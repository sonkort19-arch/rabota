import { createECDH, randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";
import webpush from "npm:web-push@3.6.7";
import assert from "node:assert/strict";

const vapid = webpush.generateVAPIDKeys();
Deno.env.set("SUPABASE_URL", "https://database.invalid");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "synthetic-only");
Deno.env.set("RABOTA_PUSH_VAPID_PUBLIC_KEY", vapid.publicKey);

const client = createECDH("prime256v1");
client.generateKeys();
const endpoint = "https://fcm.googleapis.com/fcm/send/synthetic-token";
const row = {
  endpoint,
  subscription: {
    endpoint,
    keys: {
      auth: randomBytes(16).toString("base64url"),
      p256dh: client.getPublicKey().toString("base64url"),
    },
  },
};
let handler: ((req: Request) => Promise<Response>) | undefined;
Object.defineProperty(Deno, "serve", {
  value: (fn: (req: Request) => Promise<Response>) => {
    handler = fn;
  },
});
let deliveries = 0;
const prospectId = "00000000-0000-0000-0000-000000000022";
const json = (body: unknown) => Promise.resolve(Response.json(body));
globalThis.fetch = (input, options) => {
  const url = new URL(String(input));
  if (url.origin === "https://database.invalid") {
    const path = url.pathname.split("/").at(-1);
    if (path === "user") return json({ id: "synthetic-user" });
    if (path === "rabota_members") {
      return json([{ role: "master", active: true }]);
    }
    if (path === "rabota_internal_push_secrets") {
      return json({
        private_key: vapid.privateKey,
        webhook_secret: "synthetic-only",
      });
    }
    if (path === "rabota_push_subscriptions") return json([row]);
    if (path === "rabota_prospect_delivery") {
      const { p_action } = JSON.parse(String(options?.body));
      if (p_action === "claim") return json({ prospect_id: prospectId, devices: [{ ...row, revision: prospectId }] });
      assert.ok(["verify", "finish"].includes(p_action));
      return json(true);
    }
  }
  assert.equal(url.href, endpoint);
  assert.ok(options);
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "error");
  assert.ok(options.signal instanceof AbortSignal);
  const headers = new Headers(options.headers);
  assert.equal(headers.get("content-encoding"), "aes128gcm");
  assert.match(headers.get("authorization") ?? "", /^vapid t=/);
  assert.equal(headers.get("ttl"), deliveries === 0 ? "86400" : "300");
  assert.ok(options.body instanceof Uint8Array);
  const encrypted = Buffer.from(options.body);
  assert.ok(encrypted.byteLength > 80);
  assert.doesNotMatch(
    encrypted.toString(),
    /Уведомления работают|synthetic-only|Пора связаться|#prospect=/,
  );
  deliveries++;
  return Promise.resolve(new Response(null, { status: 201 }));
};
await import("../supabase/functions/rabota-push/index.ts");
assert.ok(handler);
const result = await handler(
  new Request("https://edge.invalid/rabota-push", {
    method: "POST",
    headers: { authorization: "Bearer synthetic-user-jwt" },
    body: JSON.stringify({ action: "test" }),
  }),
);
assert.equal(result.status, 200);
assert.deepEqual(await result.json(), {
  ok: true,
  delivered: true,
  sent: 1,
  subscriptions: 1,
});
assert.equal(deliveries, 1);
const reminder = await handler(
  new Request("https://edge.invalid/rabota-push", {
    method: "POST",
    headers: { "x-rabota-hook": "synthetic-only" },
    body: JSON.stringify({ action: "prospect", job_id: prospectId }),
  }),
);
assert.equal(reminder.status, 200);
assert.deepEqual(await reminder.json(), { ok: true, delivered: true, sent: 1 });
assert.equal(deliveries, 2);
console.log(
  "PASS Deno worker VAPID and encrypted Web Push request with simulated provider",
);
