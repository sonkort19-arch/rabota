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

  function readRest(path) {
    return read("/rest/v1/" + path, 12000);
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

  return { verifyOwner, readRest, readRows };
}

class AiSnapshotLimitError extends Error {}

module.exports = { AiSnapshotLimitError, createAiReadClient };
