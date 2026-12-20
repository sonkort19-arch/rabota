"use strict";

const PAGE_SIZE = 500;
const MAX_ROWS = 10000;

function createAiReadClient(authorization, signal) {
  const url = process.env.SUPABASE_URL || "https://yedzfmibceboncrytbqz.supabase.co";
  const apikey = process.env.SUPABASE_PUBLISHABLE_KEY || "sb_publishable_tSqbw3aeAgxYuzHhQurCuw_yDze4ZNn";
  const headers = { apikey, Authorization: authorization };

  function read(path, timeout) {
    signal.throwIfAborted();
    return fetch(url + path, { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) });
  }

  async function verifyOwner() {
    const auth = await read("/auth/v1/user", 8000);
    if (auth.status === 401 || auth.status === 403) return "expired";
    if (!auth.ok) throw new Error("Auth request failed");

    const user = await auth.json();
    if (typeof user?.id !== "string" || !user.id) throw new Error("Auth response has no user ID");

    const path = "rabota_members?select=user_id&user_id=eq." + encodeURIComponent(user.id) +
      "&role=eq.owner&active=is.true&limit=1";
    const membership = await read("/rest/v1/" + path, 8000);
    if (membership.status === 401) return "expired";
    if (!membership.ok) throw new Error("Membership request failed");

    const members = await membership.json();
    if (!Array.isArray(members)) throw new Error("Membership response is not an array");
    return members.some(member => member?.user_id === user.id) ? "owner" : "forbidden";
  }

  async function verifyEmployee() {
    // The access RPC checks the actual auth session and profile. Ignore all
    // role and permission values in the request from the browser.
    const response = await readRest("rpc/rabota_access_v1");
    if (response.status === 401) return "expired";
    if (response.status === 403 || response.status === 404) return "forbidden";
    if (!response.ok) throw new Error("Employee access unavailable");
    const result = await response.json();
    if (!result?.user_id || !Number.isInteger(result.revision) ||
        !["manager","master","helper"].includes(result.role) ||
        result.rights?.["ai.enabled"] !== true || result.rights["ai.chat"] !== true) return "forbidden";
    return {userId:result.user_id, revision:result.revision, rights:result.rights};
  }

  function readRest(path) {
    return read("/rest/v1/" + path, 12000);
  }

  async function readSettings() {
    const response = await readRest("rpc/rabota_ai_settings_snapshot");
    if (!response.ok) throw new Error("AI settings read failed");
    const settings = await response.json();
    if (!Number.isInteger(settings?.revision) || settings.revision < 0 ||
        typeof settings?.instructions !== "string" || settings.instructions.length > 4000 ||
        typeof settings?.allow_create !== "boolean" || typeof settings?.allow_move !== "boolean") {
      throw new Error("Invalid AI settings response");
    }
    return settings;
  }

  async function readRows(table, columns, sort) {
    // PostgREST limits a response to 1000 rows by default. Use a stable order across pages.
    const all = [];
    for (let offset = 0; offset <= MAX_ROWS; offset += PAGE_SIZE) {
      const path = table + "?select=" + encodeURIComponent(columns) +
        "&order=" + encodeURIComponent(sort) + "&limit=" + PAGE_SIZE + "&offset=" + offset;
      const response = await readRest(path);
      if (!response.ok) throw new Error("Snapshot read failed");

      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error("Snapshot response is not an array");
      if (all.length + rows.length > MAX_ROWS) break;
      all.push(...rows);
      if (rows.length < PAGE_SIZE) return all;
    }
    throw new AiSnapshotLimitError();
  }

  return { verifyOwner, verifyEmployee, readRest, readRows, readSettings };
}

class AiSnapshotLimitError extends Error {}

module.exports = { AiSnapshotLimitError, createAiReadClient };
