"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createOrderSync,snapshotVersion}=require("../order-sync.js");
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const actor=id(91);
const initial="2026-12-27T11:15:16.123456+03:00",later="2026-12-28T09:02:03.001002Z";
const rows=Array.from({length:100},(_,i)=>({id:id(i),created_at:initial,updated_at:initial}));
const version=all=>snapshotVersion(new Map(all.map(r=>[r.id,r.updated_at])),()=>true);
const changed={...rows[2],updated_at:later};
const info=async edited=>({actor,as_of:later,total:rows.length,
  version:await version(rows.map((r,i)=>i===2&&edited?changed:r)),recent:edited?[changed]:[]});
const never=()=>assert.fail("unnecessary read");

test("visible revisions agree with PostgreSQL UTC, microseconds and UUID ordering",async()=>{
  assert.equal(await version([changed,rows[1]]),"7dd8f57472c51dac23b2200f1e4e1da33e7c61cc6c7087621fec103e3dc41540");
  assert.equal(await version([rows[1]]),"4c714266e2f276876084a80472b64efc2139b0c58001e8e7704b1071dab5a29d");
  assert.equal(await version([{id:id(1),updated_at:""}]),"6a6f5871a22574042e56fb14da66f5ccb0ed5b543ac681a114c884372829b6da");
  assert.notEqual(await version([rows[1]]),await version([{id:id(1),updated_at:"2026-12-27T08:15:16.123457Z"}]));
  assert.equal(await version([{id:id(1),updated_at:"legacy"}]),null);
});
test("a recent change is only accepted after the entire visible set matches and GET confirms it",async()=>{
  let t=0;
  const sync=createOrderSync({now:()=>t});
  sync.rememberFull(rows);
  assert.equal(await sync.probe(actor,()=>info(false),never),true);
  t=299999;
  const result=await sync.probe(actor,()=>info(true),ids=>{assert.deepEqual(ids,[changed.id]);return [changed];});
  assert.deepEqual(result,[changed]);
  sync.acceptDelta(result);
  assert.equal(await sync.probe(actor,()=>info(true),never),true);
  t++;
  assert.equal(await sync.probe(actor,never,never),false);
});
test("deleted or inaccessible rows, changing scope, malformed summaries and unaccounted revisions force reconciliation",async()=>{
  const sync=createOrderSync();
  sync.rememberFull(rows);
  const updated=await info(true);
  for(const patch of [{actor:id(5)},{total:99},{as_of:null},{recent:[]},{recent:[{id:id(1000),updated_at:later}]},
    {version:"0".repeat(64)},{recent:[changed,changed]}]){
    assert.equal(await sync.probe(actor,()=>({...updated,...patch}),never),false);
  }
  for(const result of [[],[rows[2]],[changed,changed],[{...changed,id:id(12)}]]){
    assert.equal(await sync.probe(actor,()=>updated,()=>result),false);
  }
  assert.equal(await sync.probe(actor,()=>updated,()=>{sync.reset();return [changed];}),false);
  assert.equal(await sync.probe(actor,never,never),false);
});
test("a missing optional function falls back only in this scope and never masks an access error",async()=>{
  const sync=createOrderSync();
  sync.rememberFull(rows);
  const fail=code=>()=>{throw Object.assign(Error(code),{code});};
  await assert.rejects(sync.probe(actor,fail("42501"),never),/42501/);
  assert.equal(await sync.probe(actor,fail("PGRST202"),never),null);
  assert.equal(await sync.probe(actor,never,never),null);
  sync.reset();
  sync.rememberFull(rows);
  assert.equal(await sync.probe(actor,()=>info(false),never),true);
});
test("a pending read cannot overwrite a confirmed edit, newer reads abort stale transports",async()=>{
  const sync=createOrderSync(),base={id:id(2),updatedAt:initial};
  sync.rememberFull(rows);
  let aborted=false;
  const older=sync.runRead(true,(_,signal)=>new Promise((resolve,reject)=>{
    signal.addEventListener("abort",()=>{aborted=true;reject(signal.reason);});
  }));
  await Promise.resolve();
  assert.equal(sync.acceptEdit(changed,base),false);
  assert.equal(await sync.runRead(false,()=>"fresh"),"fresh");
  assert.equal(await older,"fresh");
  assert.ok(aborted);
  assert.equal(sync.acceptEdit(rows[2],base),false);
  assert.equal(sync.acceptEdit(changed,base),true);
  assert.equal(sync.acceptEdit(changed,base),false);
  assert.equal(await sync.probe(actor,()=>info(true),never),true);
});
test("a partial projection cannot replace a known payment or customer detail",async()=>{
  const sync=createOrderSync();
  sync.rememberFull(rows.map(row=>({...row,paid:true,details:"note"})));
  assert.equal(await sync.probe(actor,()=>info(true),()=>[changed]),false);
  assert.equal(sync.acceptEdit(changed,{id:changed.id,updatedAt:initial}),false);
});
test("an unexpectedly low PostgREST cap never publishes a partial order list",async()=>{
  const sync=createOrderSync();
  const read=(all,cap)=>sync.readFull((offset,limit,count)=>{
    count?.(all.length);
    return all.slice(offset,offset+Math.min(limit,cap));
  },()=>true,{countFirst:true});
  for(const n of [0,1,999,1000,1001,10000,10001]){
    const all=Array.from({length:n},(_,i)=>({id:id(i),updated_at:initial}));
    for(const cap of [1000,256])assert.deepEqual(await read(all,cap),all);
  }
  await assert.rejects(read(rows,1));
});
