import webpush from "npm:web-push@3.6.7";
import { createPushHandler } from "./handler.mjs";

const publicKey = Deno.env.get("RABOTA_PUSH_VAPID_PUBLIC_KEY") ??
  "BH-gBzO9XGdqdohLPkgetTaPYfxctPqp8A2ba2_TCxNqHbWi11FlxRt_N3xWzbRSRFW_RpBTJ8a2TRFvr29LihI";
const subject = Deno.env.get("RABOTA_PUSH_VAPID_SUBJECT") ??
  "https://rabota-rust.vercel.app";

Deno.serve(createPushHandler({
  databaseUrl: Deno.env.get("SUPABASE_URL"),
  serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  previewOrigin: Deno.env.get("RABOTA_PUSH_PREVIEW_ORIGIN"),
  reportFailure: (code: string) => console.warn("rabota-push", code),
  send: async (subscription, payload, privateKey, signal) => {
    const request = webpush.generateRequestDetails(
      subscription,
      JSON.stringify(payload),
      {
        TTL: payload.tag.startsWith("rabota-prospect-") ? 300 : 86400,
        urgency: "high",
        vapidDetails: { subject, publicKey, privateKey },
      },
    );
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    const response = await fetch(request.endpoint, {
      method: request.method,
      headers,
      body: request.body ? new Uint8Array(request.body) : undefined,
      redirect: "error",
      signal,
    });
    await response.body?.cancel().catch(() => {});
    return response.status;
  },
}));
