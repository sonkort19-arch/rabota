const APP_ORIGIN = "https://rabota-rust.vercel.app";
const EXISTING_PREVIEW_ORIGIN =
  "https://rabota-sonkort19-6069s-projects.vercel.app";
const PUSH_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
]);
const CANCELED_STATUSES = new Set(["Отменён", "Отменен", "Отмена"]);
const TEST_NOTICE = {
  title: "Работа · проверка",
  body: "Уведомления работают. Новая заявка появится здесь.",
  tag: "rabota-test",
  url: "/",
};
const encoder = new TextEncoder();
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function subscriptionAllowed(row) {
  if (
    typeof row?.endpoint !== "string" ||
    row.endpoint !== row.subscription?.endpoint
  ) return false;
  try {
    const url = new URL(row.endpoint);
    return url.protocol === "https:" && !url.username && !url.password &&
      !url.port && !url.hash &&
      (PUSH_HOSTS.has(url.hostname) ||
        url.hostname.endsWith(".push.apple.com"));
  } catch {
    return false;
  }
}

function sameSecret(header, secret) {
  if (!header || header.length > 512 || typeof secret !== "string") {
    return false;
  }
  const supplied = encoder.encode(header);
  const expected = encoder.encode(secret);
  let difference = supplied.length ^ expected.length;
  for (let index = 0; index < expected.length; index++) {
    difference |= (supplied[index] || 0) ^ expected[index];
  }
  return difference === 0;
}

function deadline(parent, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

async function readPayload(request, signal) {
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError("invalid_json");
  const buffer = new Uint8Array(1024);
  let size = 0;
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > buffer.length) {
        cancel();
        throw new RangeError("body_limit");
      }
      buffer.set(value, size);
      size += value.length;
    }
    signal.throwIfAborted();
    return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)));
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

/**
 * @param {{
 *   databaseUrl?: string,
 *   serviceRoleKey?: string,
 *   previewOrigin?: string,
 *   send: (subscription: {endpoint: string, keys?: {auth: string, p256dh: string}},
 *     notice: {title: string, body: string, tag: string, url: string},
 *     privateKey: string, signal: AbortSignal) => Promise<number>,
 *   requestFetch?: typeof fetch,
 *   now?: () => string,
 *   reportFailure?: (code: string) => void
 * }} options
 */
export function createPushHandler({
  databaseUrl,
  serviceRoleKey,
  previewOrigin,
  send,
  requestFetch = fetch,
  now = () => new Date().toISOString(),
  reportFailure = () => {},
}) {
  const origins = new Set([
    APP_ORIGIN,
    previewOrigin || EXISTING_PREVIEW_ORIGIN,
  ]);

  async function database(table, query, signal, patch, authorization = "Bearer " + serviceRoleKey) {
    const search = query ? "?" + new URLSearchParams(query) : "";
    const response = await requestFetch(
      databaseUrl + "/rest/v1/" + table + search,
      {
        method: patch ? (table.startsWith("rpc/") ? "POST" : "PATCH") : "GET",
        headers: {
          apikey: serviceRoleKey,
          Authorization: authorization,
          "Content-Type": "application/json",
          Prefer: "return=representation",
        },
        body: patch ? JSON.stringify(patch) : undefined,
        redirect: "error",
        signal: deadline(signal, 4000),
      },
    );
    if (!response.ok) throw new Error("database_request");
    if (response.status === 204) return null;
    return response.json();
  }

  async function member(userId, signal, authorization) {
    const rows = await database("rabota_members", {
      select: "role,active",
      user_id: "eq." + userId,
      limit: "1",
    }, signal, undefined, authorization);
    const result = rows?.[0];
    return result?.active === true ? result.role : null;
  }

  async function testUser(request, signal) {
    const authorization = request.headers.get("authorization");
    if (!/^Bearer [^\s]+$/i.test(authorization ?? "")) return null;
    const response = await requestFetch(databaseUrl + "/auth/v1/user", {
      headers: { apikey: serviceRoleKey, Authorization: authorization },
      redirect: "error",
      signal: deadline(signal, 4000),
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error("auth_request");
    const user = await response.json();
    if (typeof user?.id !== "string" || !user.id) {
      throw new Error("auth_response");
    }
    const role = await member(user.id, signal, authorization);
    return role === "master" || role === "owner" ? { id: user.id, role, authorization } : null;
  }

  async function secrets(signal) {
    const rows = await database(
      "rpc/rabota_internal_push_secrets",
      null,
      signal,
      {},
    );
    const result = Array.isArray(rows) ? rows[0] : rows;
    if (
      typeof result?.private_key !== "string" || !result.private_key ||
      typeof result.webhook_secret !== "string" || !result.webhook_secret
    ) throw new Error("configuration");
    return result;
  }

  async function assignmentProblem(event, signal) {
    const orders = await database("rabota_orders", {
      select: "assigned_user_id,status",
      id: "eq." + event.order_id,
      limit: "1",
    }, signal);
    const order = orders?.[0];
    if (
      !order || order.assigned_user_id !== event.recipient_id ||
      CANCELED_STATUSES.has(order.status)
    ) {
      return "assignment_changed";
    }
    return (await member(event.recipient_id, signal)) === "master"
      ? null
      : "inactive_recipient";
  }

  async function deliverOne(row, userId, notice, privateKey, signal, expire) {
    if (!subscriptionAllowed(row)) return "unsupported_endpoint";
    if (signal.aborted) return "delivery_budget";
    try {
      const status = await send(
        row.subscription,
        notice,
        privateKey,
        deadline(signal, 4000),
      );
      if (status >= 200 && status < 300) return "sent";
      if (status === 404 || status === 410) {
        // Compare the subscription revision before disabling an endpoint that may have been registered again.
        if (expire) {
          await expire().catch(() => reportFailure("subscription_cleanup"));
        } else if (row.updated_at) {
          await database(
            "rabota_push_subscriptions",
            {
              endpoint: "eq." + row.endpoint,
              user_id: "eq." + userId,
              updated_at: "eq." + row.updated_at,
              active: "eq.true",
            },
            signal,
            { active: false, updated_at: now() },
          ).catch(() => reportFailure("subscription_cleanup"));
        }
        return "expired_subscription";
      }
      return "push_rejected";
    } catch {
      return "delivery_uncertain";
    }
  }

  async function deliver(userId, notice, privateKey, signal, checkAccess) {
    const rows = await database("rabota_push_subscriptions", {
      select: "endpoint,subscription,updated_at",
      user_id: "eq." + userId,
      active: "eq.true",
      limit: "100",
    }, signal);
    if (!Array.isArray(rows)) throw new Error("subscription_response");
    const results = [];
    let problem = null;
    for (let offset = 0; offset < rows.length; offset += 4) {
      if (signal.aborted) {
        problem = "delivery_budget";
        break;
      }
      try {
        problem = await checkAccess();
      } catch {
        problem = "access_check_failed";
      }
      if (problem) break;
      const batch = rows.slice(offset, offset + 4);
      results.push(
        ...await Promise.all(
          batch.map((row) =>
            deliverOne(row, userId, notice, privateKey, signal)
          ),
        ),
      );
    }
    const sent = results.filter((result) => result === "sent").length;
    const failure = rows.length === 0 ? "no_subscription" : (
      results.includes("delivery_uncertain")
        ? "delivery_uncertain"
        : problem || (results.every((result) => result === results[0])
          ? results[0]
          : "push_rejected")
    );
    return { sent, subscriptions: rows.length, failure };
  }

  async function finishEvent(eventId, patch) {
    const rows = await database(
      "rabota_order_notifications",
      {
        select: "id",
        id: "eq." + eventId,
        sent_at: "is.null",
        delivery_error: "eq.processing",
      },
      null,
      patch,
    );
    if (!Array.isArray(rows) || rows.length !== 1) {
      throw new Error("event_finalize");
    }
  }

  async function prospectDelivery(id, key, signal) {
    const invoke = (p_action, params = {}) =>
      database("rpc/rabota_prospect_delivery", null, signal, {
        p_job: id, p_action, ...params,
      });
    const job = await invoke("claim");
    if (!job) return { ok: true, skipped: "not_pending" };
    if (!UUID.test(job.prospect_id) || !Array.isArray(job.devices)) {
      throw new Error("claim_response");
    }
    const notice = {
      title: "Работа",
      body: "Пора связаться с клиентом. Откройте карточку в CRM.",
      tag: "rabota-prospect-" + job.prospect_id,
      url: "/#prospect=" + job.prospect_id,
    };
    const results = [];
    for (let offset = 0; offset < job.devices.length; offset += 4) {
      const batch = job.devices.slice(offset, offset + 4);
      results.push(...await Promise.all(batch.map(async row => {
        const device = { p_device: row.revision };
        // A reschedule, revocation, sign-out or new device registration
        // invalidates the previously claimed address.
        if (await invoke("verify", device) !== true) return "inactive";
        return deliverOne(row, null, notice, key, signal, () => invoke("expire", device));
      })));
    }
    const sent = results.filter(result => result === "sent").length;
    const outcome = sent ? "sent"
      : results.includes("delivery_uncertain") ? "delivery_uncertain"
      : results.every(result => result === "expired_subscription" || result === "inactive")
      ? "expired_subscription" : "push_rejected";
    await invoke("finish", { p_result: outcome, p_sent: sent });
    return { ok: sent > 0, delivered: sent > 0, sent };
  }

  async function walletDelivery(id, key, signal) {
    // The RPC claims one notice and checks current membership, permissions,
    // pending decisions and device ownership before returning subscriptions.
    const jobs = await database("rpc/rabota_wallet_push_jobs_v1", null, signal, {
      p_id: id, p_limit: 1,
    });
    if (!Array.isArray(jobs)) throw new Error("claim_response");
    if (jobs.length === 0) return { ok: true, skipped: "not_pending" };
    const [job] = jobs;
    if (job.id !== id || !Array.isArray(job.subscriptions)) throw new Error("claim_response");
    // A work event never carries an order number, amount, client name,
    // free-form text or address on a locked device.
    const notice = job.work ? {
      title: "Работа",
      body: job.work === "departure" ? "Скоро выезд. Проверьте расписание." : "Есть изменения по заказу. Откройте приложение.",
      tag: "rabota-work-" + id,
      url: "/?work_event=" + id,
    } : {
      title: "Работа",
      body: "Есть обновление. Откройте приложение.",
      tag: "rabota-wallet-" + id,
      url: "/?view=wallet&wallet_event=" + id,
    };
    let sent = 0;
    for (let offset = 0; offset < job.subscriptions.length && !signal.aborted; offset += 4) {
      const results = await Promise.all(job.subscriptions.slice(offset, offset + 4)
        .map(subscription => deliverOne({ endpoint: subscription?.endpoint, subscription },
          job.recipient, notice, key, signal)));
      sent += results.filter(result => result === "sent").length;
    }
    await database("rpc/rabota_wallet_push_done_v1", null, signal, {
      p_id: id, p_ok: sent > 0,
    });
    return { ok: sent > 0, delivered: sent > 0, sent };
  }

  return async function handler(request) {
    const origin = request.headers.get("origin");
    const headers = {
      "Access-Control-Allow-Origin": origins.has(origin) ? origin : APP_ORIGIN,
      "Access-Control-Allow-Headers": "content-type,apikey,authorization",
      "Access-Control-Allow-Methods": "OPTIONS,POST",
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      Vary: "Origin",
    };
    const reply = (body, status = 200) =>
      new Response(JSON.stringify(body), { status, headers });
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== "POST") {
      headers.Allow = "POST, OPTIONS";
      return reply({ ok: false, error: "method_not_allowed" }, 405);
    }
    if (!databaseUrl || !serviceRoleKey) {
      return reply({ ok: false, error: "configuration" }, 503);
    }
    const signal = deadline(null, 16000);
    let body;
    try {
      body = await readPayload(request, deadline(signal, 2000));
    } catch (error) {
      if (error instanceof RangeError) {
        return reply({ ok: false, error: "body_limit" }, 413);
      }
      if (error?.name === "TimeoutError") {
        return reply({ ok: false, error: "body_timeout" }, 408);
      }
      return reply({ ok: false, error: "invalid_json" }, 400);
    }
    let claimedId = null;
    // The event may have been accepted by a provider before a database response is lost.
    let finalizationStarted = false;
    try {
      if (body?.action === "test") {
        const actor = await testUser(request, signal);
        if (!actor) return reply({ ok: false, error: "unauthorized" }, 401);
        const { private_key } = await secrets(signal);
        const result = await deliver(
          actor.id,
          TEST_NOTICE,
          private_key,
          signal,
          async () => (
            (await member(actor.id, signal, actor.authorization)) === actor.role
              ? null
              : "inactive_recipient"
          ),
        );
        return reply({
          ok: result.sent > 0,
          delivered: result.sent > 0,
          sent: result.sent,
          subscriptions: result.subscriptions,
        });
      }

      const wallet = body?.action === "wallet";
      const prospect = body?.action === "prospect";
      const eventId = body?.event_id;
      if (prospect || wallet ? (typeof body.job_id !== "string" || !UUID.test(body.job_id)) : (
        (typeof eventId !== "number" && typeof eventId !== "string") ||
        !/^\d+$/.test(String(eventId)) ||
        !Number.isSafeInteger(Number(eventId)) || Number(eventId) < 1
      )) {
        return reply({ ok: false, error: "invalid_event" }, 400);
      }
      const hook = request.headers.get("x-rabota-hook");
      if (!hook || hook.length > 512) {
        return reply({ ok: false, error: "unauthorized" }, 401);
      }
      const { private_key, webhook_secret } = await secrets(signal);
      if (!sameSecret(hook, webhook_secret)) {
        return reply({ ok: false, error: "unauthorized" }, 401);
      }
      if (wallet) return reply(await walletDelivery(body.job_id, private_key, signal));
      if (prospect) return reply(await prospectDelivery(body.job_id, private_key, signal));
      const rows = await database(
        "rabota_order_notifications",
        {
          select: "order_id,recipient_id",
          id: "eq." + Number(eventId),
          sent_at: "is.null",
          delivery_error: "is.null",
        },
        signal,
        { delivery_error: "processing" },
      );
      if (!Array.isArray(rows)) throw new Error("claim_response");
      const event = rows[0];
      if (!event) return reply({ ok: true, skipped: "already_processed" });
      claimedId = Number(eventId);
      const checkAccess = () => assignmentProblem(event, signal);
      const problem = await checkAccess();
      if (problem) {
        finalizationStarted = true;
        await finishEvent(claimedId, { delivery_error: problem });
        return reply({ ok: true, skipped: problem });
      }
      const result = await deliver(
        event.recipient_id,
        {
          title: "Работа",
          body: "Вам назначена новая заявка. Откройте приложение.",
          tag: "rabota-order-" + event.order_id,
          url: "/?assignment=" + claimedId,
        },
        private_key,
        signal,
        checkAccess,
      );
      finalizationStarted = true;
      await finishEvent(
        claimedId,
        result.sent > 0
          ? { sent_at: now(), delivery_error: null }
          : { delivery_error: result.failure },
      );
      return reply({
        ok: result.sent > 0,
        delivered: result.sent > 0,
        sent: result.sent,
        subscriptions: result.subscriptions,
      });
    } catch {
      if (claimedId !== null && !finalizationStarted) {
        await finishEvent(claimedId, { delivery_error: "dispatch_error" })
          .catch(() => reportFailure("event_finalize"));
      }
      reportFailure(finalizationStarted ? "event_finalize" : "dispatch_error");
      return reply({ ok: false, error: "push_delivery_error" }, 502);
    }
  };
}
