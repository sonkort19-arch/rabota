"use strict";

const {createHash, createHmac} = require("node:crypto");
const {validateCompany, PRIMARY_ORIGIN, PRIMARY_REF, PRIMARY_PUBLISHABLE_KEY} = require("../scripts/company-config.cjs");

const primaryUrl = "https://" + PRIMARY_REF + ".supabase.co";
const primaryHost = new URL(PRIMARY_ORIGIN).host;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const maxRevision = 2147483647; // PostgreSQL integer
const errors = {
  400: "invalid_request", 401: "unauthorized", 403: "forbidden", 405: "method_not_allowed",
  409: "conflict", 502: "unavailable", 503: "unconfigured"
};
class RequestError extends Error {
  constructor(status) {
    super(errors[status]);
    this.status = status;
  }
}

function isUuid(value) {
  return typeof value === "string" && uuid.test(value) && value !== "00000000-0000-0000-0000-000000000000";
}

function configuration() {
  try {
    const admin = process.env.RABOTA_PLATFORM_ADMIN_ID;
    const pool = JSON.parse(process.env.RABOTA_COMPANY_POOL);
    if (!isUuid(admin) || !Array.isArray(pool) || !pool.length) throw Error();
    const seen = new Set();
    for (const slot of pool) {
      validateCompany(slot);
      if (Object.keys(slot).length !== 4 || typeof slot.controlKey !== "string" ||
          !/^[a-f0-9]{64}$/.test(slot.controlKey)) throw Error();
      for (const value of Object.values(slot)) {
        if (seen.has(value)) throw Error();
        seen.add(value);
      }
    }
    return {admin: admin.toLowerCase(), pool};
  } catch {
    throw new RequestError(503);
  }
}

function checkOrigin({method, headers}) {
  // Browsers can omit Origin on same-origin GET requests.
  if (process.env.VERCEL_ENV !== "production" || headers.host !== primaryHost ||
      (headers["x-forwarded-host"] !== undefined && headers["x-forwarded-host"] !== primaryHost) ||
      (headers["x-forwarded-proto"] !== undefined && headers["x-forwarded-proto"] !== "https") ||
      (headers["sec-fetch-site"] !== undefined && headers["sec-fetch-site"] !== "same-origin") ||
      ((method === "POST" || headers.origin !== undefined) && headers.origin !== PRIMARY_ORIGIN)) {
    throw new RequestError(403);
  }
}

function request(url, options) {
  return fetch(url, {...options, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000)});
}

async function authorize(admin, authorization) {
  if (typeof authorization !== "string" || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/i.test(authorization)) {
    throw new RequestError(401);
  }
  const headers = {apikey: PRIMARY_PUBLISHABLE_KEY, authorization};
  const auth = await request(primaryUrl + "/auth/v1/user", {method: "GET", headers});
  if (!auth.ok) throw new RequestError([400, 401, 403].includes(auth.status) ? 401 : 502);
  const user = await auth.json();
  if (!isUuid(user?.id)) throw new RequestError(401);
  if (user.id !== admin || user.is_anonymous) throw new RequestError(403);

  // RLS checks the live auth.sessions row and the CRM revocation timestamp
  // through rabota_staff_session_valid. Never authorize from cached JWT claims.
  const path = "/rest/v1/rabota_members?select=user_id,role,active,blocked_at,archived_at&user_id=eq." + admin;
  const members = await request(primaryUrl + path, {method: "GET", headers});
  if (!members.ok) throw new RequestError([401, 403].includes(members.status) ? members.status : 502);
  const rows = await members.json();
  const member = Array.isArray(rows) && rows.length === 1 && rows[0];
  if (member?.user_id !== admin || member.role !== "owner" || member.active !== true ||
      member.blocked_at !== null || member.archived_at !== null) throw new RequestError(403);
}

function validName(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 160 && value.trim() === value &&
    [...value].length <= 80 && !/[\p{Cc}\p{Cs}]/u.test(value);
}

function validEmail(value) {
  return typeof value === "string" && value.length <= 254 && value === value.toLowerCase() &&
    !/[\p{Cc}\p{Cs}]/u.test(value) && /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/.test(value) &&
    !value.endsWith("@staff.rabota.invalid");
}

function validRevision(value) {
  return Number.isInteger(value) && value >= 0 && value <= maxRevision;
}

function parseChange(req, pool) {
  const invalid = new RequestError(400);
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"])) throw invalid;
  let body;
  try { body = req.body; } catch { throw invalid; }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(key => !["origin", "action", "revision", "operation", "name", "email"].includes(key))) throw invalid;
  const {origin, action, revision, operation} = body;
  const slot = pool.find(item => item.origin === origin);
  if (!slot || !["invite", "rename", "revoke"].includes(action) || !validRevision(revision) ||
      revision === maxRevision || !isUuid(operation)) throw invalid;
  const name = typeof body.name === "string" ? body.name.trim() : body.name;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : body.email;
  if (action === "revoke" ? name != null : !validName(name)) throw invalid;
  if (action === "invite" ? !validEmail(email) : email != null) throw invalid;
  return {slot, action, revision, operation: operation.toLowerCase(), name, email};
}

async function rpc({slot, action, revision = null, operation = null, name = null, email = null}, proof = null) {
  const response = await request(slot.url + "/rest/v1/rpc/rabota_company_admin_v1", {
    method: "POST",
    headers: {"content-type": "application/json", apikey: slot.publishableKey, "x-rabota-control": slot.controlKey},
    body: JSON.stringify({
      p_origin: slot.origin, p_action: action, p_revision: revision, p_operation: operation,
      p_name: name, p_email: email, p_proof: proof
    })
  });
  const result = await response.json();
  if (!response.ok) throw new RequestError(["PT409", "40001"].includes(result?.code) ? 409 : 502);
  const {origin, status, expires_at} = result;
  const expiring = status === "pending" || status === "expired";
  if (origin !== slot.origin || !validRevision(result.revision) ||
      !["free", "pending", "active", "expired"].includes(status) ||
      (status === "free" ? result.name !== null || result.email !== null : !validName(result.name) || !validEmail(result.email)) ||
      (expiring ? typeof expires_at !== "string" || !Number.isFinite(Date.parse(expires_at)) : expires_at !== null)) {
    throw new RequestError(502);
  }
  // Whitelist the public summary. Database results can contain private fields.
  return {origin, name: result.name, email: result.email, status, revision: result.revision, expires_at};
}

async function readCompany(slot) {
  try {
    return await rpc({slot, action: "read"});
  } catch {
    return {origin: slot.origin, name: null, email: null, status: "unavailable", revision: 0, expires_at: null};
  }
}

async function changeCompany(change) {
  const {slot, action, operation, revision, name, email} = change;
  // Replaying the same operation after a lost response must recover the same
  // link. Only its digest crosses the boundary to the company's database.
  const token = action === "invite" && createHmac("sha256", Buffer.from(slot.controlKey, "hex"))
    .update(JSON.stringify(["rabota-company-invite-v1", slot.origin, revision, operation])).digest("hex");
  const proof = token ? createHash("sha256").update(token, "ascii").digest("hex") : null;
  const company = await rpc(change, proof);
  const expected = {invite: "pending", revoke: "free", rename: "active"};
  if (company.revision !== revision + 1 || company.status !== expected[action] ||
      (name && company.name !== name) ||
      (token && (company.email !== email || Date.parse(company.expires_at) <= Date.now()))) throw new RequestError(502);
  if (token) return {company, inviteUrl: slot.origin + "/#company-invite=" + token};
  return {company};
}

module.exports = async function companies(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!["GET", "POST"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST");
      throw new RequestError(405);
    }
    checkOrigin(req);
    const {admin, pool} = configuration();
    await authorize(admin, req.headers.authorization);
    const result = req.method === "GET"
      ? {companies: await Promise.all(pool.map(readCompany))}
      : await changeCompany(parseChange(req, pool));
    res.status(200).json(result);
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 502;
    res.status(status).json({error: errors[status]});
  }
};
