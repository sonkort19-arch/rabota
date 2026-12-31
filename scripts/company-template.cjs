"use strict";
// PostgreSQL 17. Export a reviewed CRM schema, never an application's data.
// Input is a trusted schema replica on a local socket. The archive of the
// shared schemas stays in memory. Only the filtered DDL reaches the output.
const {spawnSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

function pg(binary, args, input) {
  const result = spawnSync(binary, args, {input, maxBuffer:128*1024*1024, env:{...process.env, LC_ALL:"C"}});
  if (result.status !== 0) throw Error(binary+" failed. Check the PostgreSQL 17 client and the local schema replica.");
  return result.stdout;
}

// Use the archive's object IDs and dependency edges. Index names need not
// have the table's prefix. Never grep lines of SQL out of function bodies.
function selection(list) {
  const entries = [];
  for (const line of list.split("\n")) {
    const row = /^(\d+); \d+ \d+ ([A-Z ]+) (public|private) (.+)$/.exec(line);
    if (row) entries.push({id:row[1], kind:row[2], schema:row[3], name:row[4], deps:[]});
    const edge = /^;\s+depends on: (.+)/.exec(line);
    if (edge && entries.length) entries.at(-1).deps = edge[1].split(/\s+/);
  }
  const ddl = new Set(), acl = new Set();
  const omitted = new Set(["rabota_internal_push_secrets","rabota_push_new_assignment",
    "rabota_wallet_push_tick","rabota_prospect_push_tick","rabota_enable_prospect_push"]);
  const kinds = new Set(["TABLE","VIEW","FUNCTION","TYPE","DOMAIN","SEQUENCE","SEQUENCE OWNED BY",
    "CONSTRAINT","FK CONSTRAINT","DEFAULT","TRIGGER","POLICY","ROW SECURITY","RULE"]);
  for (const e of entries) {
    if (e.kind === "ACL" || e.kind === "INDEX") continue;
    const name = /^(rabota_[a-z0-9_]+)(?=[ (]|$)/.exec(e.name)?.[1];
    if (!name || omitted.has(name)) continue;
    if (name.startsWith("rabota_company")) throw Error("Use a baseline without company onboarding installed.");
    if (e.kind === "TRIGGER" && e.name.split(" ")[1] === "rabota_push_event_webhook") continue;
    if (!kinds.has(e.kind)) throw Error("Unsupported CRM object type: "+e.kind);
    ddl.add(e.id);
  }
  for (const e of entries) {
    if (!e.deps.some(id=>ddl.has(id))) continue;
    if (e.kind === "INDEX") ddl.add(e.id);
    if (e.kind === "ACL") acl.add(e.id);
  }
  for (const name of ["rabota_members","rabota_orders","rabota_staff_invite","rabota_access_v1",
    "rabota_access_catalog","rabota_payment_gate","rabota_payroll_policy_v3","rabota_wallet_config"]) {
    if (!entries.some(e=>ddl.has(e.id) && ["TABLE","FUNCTION"].includes(e.kind)
      && e.name.split(/[ (]/)[0]===name)) throw Error("Missing required CRM object: "+name);
  }
  if (!acl.size) throw Error("No CRM grants found.");
  return {ddl:entries.filter(e=>ddl.has(e.id)).map(e=>e.id),acl};
}

function exportSchema(output) {
  if (!output || !/^\/[\w./-]+$/.test(process.env.PGHOST||"") || process.env.PGHOSTADDR ||
      process.env.PGSERVICE || !/^\w+$/.test(process.env.PGDATABASE||""))
    throw Error("Set PGHOST to a local socket and PGDATABASE to a trusted replica. Pass the output file path.");
  const destination = path.join(fs.realpathSync(path.dirname(output)),path.basename(output));
  if (destination.startsWith(path.resolve(__dirname,"..")+path.sep)) throw Error("Keep the template outside the repository.");
  for (const tool of ["pg_dump","pg_restore"]) {
    if (!/\(PostgreSQL\) 17\./.test(pg(tool,["--version"]))) throw Error("PostgreSQL 17 tools required.");
  }
  const archive = pg("pg_dump",["--no-password","--schema-only","--format=custom","--schema=public","--schema=private",
    "--no-comments","--no-publications","--no-subscriptions","--no-security-labels","--no-tablespaces","--lock-wait-timeout=5s"]);
  const {ddl,acl} = selection(pg("pg_restore",["--list","--verbose"],archive).toString());
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"rabota-toc-"));
  function restore(ids) {
    const file = path.join(tmp,"ids");
    fs.writeFileSync(file,Array.from(ids, id=>id+";").join("\n")+"\n",{mode:0o600});
    return pg("pg_restore",["--no-owner","--exit-on-error","--use-list",file,"--file=-"],archive).toString();
  }
  function sql(name) {
    return fs.readFileSync(path.join(__dirname,"../sql/company-template",name+".sql"),"utf8");
  }
  try {
    const schema = restore(ddl), grants = restore(acl);
    // Reject unexpected credentials, destinations or hard-coded accounts.
    // Review the generated DDL offline before using it as a release artifact.
    const unsafe = /\b(?:sb_(?:publishable|secret)_|eyJ[a-zA-Z0-9_-]+\.eyJ|net\.http_|vault\.|supabase\.co|rabota_internal_push_secrets|https?:\/\/(?!\())|\b(?!00000000-0000-0000-0000-000000000000)[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
    if (unsafe.test(schema+grants)) throw Error("Review schema for embedded credentials, accounts or integrations.");
    fs.writeFileSync(destination,[sql("prepare"),schema,sql("privileges"),grants,sql("seed")].join("\n"),
      {flag:"wx",mode:0o600});
  } finally {
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}

if (require.main===module) exportSchema(process.argv[2]);
