"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sql = fs.readFileSync(path.join(__dirname, "../qa/RELEASE_CURRENT_DB_PREFLIGHT.sql"), "utf8");
const statements = sql.replace(/--[^\n]*/g, "").trim().split(/;\s*/u).filter(Boolean);

test("the current DB release report runs in a read-only transaction", () => {
  assert.equal(statements.length, 3);
  assert.equal(statements[0], "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.match(statements[1], /^WITH notification_table AS/u);
  assert.equal(statements[2], "ROLLBACK");
  assert.doesNotMatch(statements[1], /\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|COPY|CALL|GRANT|REVOKE)\b/iu);
});

test("the report only returns catalog metadata and integrity flags", () => {
  const projection = statements[1].slice(statements[1].lastIndexOf("\nSELECT jsonb_build_object("));
  assert.match(projection, /'notification_policy_state'/u);
  assert.match(projection, /'critical_order_triggers_enabled'/u);
  assert.match(projection, /'rpc_catalog'/u);
  assert.match(projection, /'financial_checks'/u);
  for (const flag of ["current_payment_history_exists", "current_master_payment_history_exists",
    "refund_history_exists", "archived_cash_history_exists"]) {
    assert.match(statements[1], new RegExp("\\b" + flag + "\\b", "u"));
  }
  assert.doesNotMatch(sql, /\b(?:phone|address|client_name|email|webhook_secret)\b/iu);
  assert.doesNotMatch(projection, /\b(?:amount|backup_reference|master_user_id|order_id)\b/iu);
});
