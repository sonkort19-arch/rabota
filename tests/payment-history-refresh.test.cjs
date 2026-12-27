"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {verify,balance}=require("../modules/payment-history.js");
function snapshot(){
  return {
    verified:true,started_at:"2026-01-01T04:30:00Z",salary_due:12,cash:103,card:2,
    initial_cash:3,initial_card:2,version:3,staff:[{id:"fixture",due:12}],categories:[],
    rows:[
      {id:"a",cash:100,card:0,kind:"receipt",status:"active",at_time:"2026-12-01T22:30:00Z",
       data:{extra:[{anything:0},null]}},
      {id:"b",cash:90,card:0,kind:"receipt",status:"void",at_time:"2026-11-30T12:00:00Z",data:{}}
    ]
  };
}
test("even with the same version, previously accepted totals never override full validation",()=>{
  const prior=verify(snapshot());
  for(const mutate of [
    x=>x.cash++,x=>x.rows[0].cash--,x=>x.card++,x=>x.rows[0].data.undated=true,
    x=>x.verified=false,x=>x.rows[1].at_time="bad",x=>x.salary_due=-1
  ]){
    const changed=snapshot();mutate(changed);
    assert.throws(()=>verify(changed,prior));
  }
});
test("same rows can be reused after validation even if received in a different order",()=>{
  const prior=verify(snapshot());
  assert.equal(verify(snapshot(),prior),prior);
  const reordered=snapshot();
  reordered.rows.reverse();
  assert.equal(verify(reordered,prior),prior);
  assert.deepEqual(prior,verify(snapshot()));
});
test("all JSON fields, including new RPC columns and nested arrays, trigger a refresh",()=>{
  const prior=verify(snapshot());
  for(const mutate of [
    x=>x.version++,x=>x.staff[0].due++,x=>x.staff.push({id:"staff2"}),
    x=>x.rows[0].data.extra[0].anything=1,x=>x.rows[0].data.extra[1]=false,
    x=>x.rows[1].data={unknown:true},x=>x.extra={flag:[1,2]},
    x=>x.rows[0].data.extra[0]={another:0},x=>x.rows[0].data.extra={0:{anything:0},1:null}
  ]){
    const raw=snapshot();mutate(raw);
    const fresh=verify(raw,prior);
    assert.notEqual(fresh,prior);
    assert.deepEqual(fresh,verify(raw));
  }
});
test("a paid day overriding midnight and its later removal both update the Moscow day and period",()=>{
  const baseline=verify(snapshot());
  const raw=snapshot();
  raw.rows[0].data.paid_day="2026-12-01";
  const changed=verify(raw,baseline);
  const restored=verify(snapshot(),changed);
  assert.equal(changed.rows[0].day,"2026-12-01");
  assert.equal(restored.rows[0].day,"2026-12-02");
  assert.deepEqual(restored,baseline);
  assert.equal(balance(changed,"all",{kind:"today"},"2026-12-01T12:30:00Z").closing,105);
  assert.equal(balance(restored,"all",{kind:"today"},"2026-12-01T12:30:00Z").closing,5);
});
