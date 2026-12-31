"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {createHash}=require("node:crypto");
const prepare=require("../scripts/company-slot.cjs");
const env={RABOTA_COMPANY_ORIGIN:"https://qa.example.test",
  RABOTA_COMPANY_SUPABASE_URL:"https://aaaaaaaaaaaaaaaaaaaa.supabase.co",
  RABOTA_COMPANY_PUBLISHABLE_KEY:"sb_publishable_"+"b".repeat(32),
  RABOTA_COMPANY_BACKUP_REFERENCE:"synthetic-tested-backup"};
test("offline company setup segregates the operator key, rejects overwrites and installs atomically",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"company-slot-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const output=path.join(dir,"new");
  assert.throws(()=>prepare(path.join(__dirname,"secret"),env));
  assert.throws(()=>prepare(output,{...env,RABOTA_COMPANY_BACKUP_REFERENCE:"bad'\n"}));
  assert.throws(()=>prepare(output,{...env,RABOTA_COMPANY_ORIGIN:"https://rabota-rust.vercel.app"}));
  prepare(output,env);
  assert.throws(()=>prepare(output,env));
  const file=path.join(output,"pool.json");
  const [slot]=JSON.parse(fs.readFileSync(file,"utf8"));
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.equal(fs.statSync(output).mode&0o777,0o700);
  assert.match(slot.controlKey,/^[a-f0-9]{64}$/);
  const sql=fs.readFileSync(path.join(output,"install.sql"),"utf8");
  assert(!sql.includes(slot.controlKey));
  assert(sql.includes(createHash("sha256").update(slot.controlKey).digest("hex")));
  assert(sql.includes("rabota_company_wallet_v1")&&sql.includes("rabota_company_claim_v1"));
  assert.equal(sql.match(/^COMMIT;$/gm).length,1);
});
