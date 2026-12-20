"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {balance,dates,day,verify,cents}=require("../modules/payment-history.js");

const since="2026-12-20T00:00:00+03:00";
function snapshot(){
  const rows=[];
  const entry=(kind,cash,card,at_time,data={},status="active")=>
    rows.push({id:String(rows.length+1),kind,cash,card,at_time,data,status});
  entry("receipt",1000000,0,"2026-12-19T20:59:59Z",{before_start:true});
  entry("receipt",0,0,since,{receiver:"master",customer_amount:1100000,cash_effect:false});
  entry("wallet_in",150000,200000,"2026-12-31T20:59:59Z");
  entry("expense",-1,-2,"2026-12-31T21:00:00Z");
  entry("withdraw",0,-88000,"2026-12-31T21:00:01Z",{},"void");
  entry("transfer",-50000,50000,"2027-01-01T10:00:00Z");
  entry("payout",-30000,-2000,"2027-01-01T11:00:00Z");
  entry("refund",0,-1500,"2027-01-02T03:00:00Z");
  entry("adjust",3,0,"2027-01-03T03:00:00Z");
  return {verified:true,initial_cash:100,initial_card:500,started_at:since,
    cash:70102,card:246998,salary_due:500000,staff:[],categories:[],rows};
}
test("Moscow dates across year boundary and Monday period",()=>{
  assert.equal(day("2026-12-19T20:59:59Z"),"2026-12-19");
  assert.equal(day(since),"2026-12-20");
  assert.deepEqual(dates({kind:"week"},"2026-12-31T21:00:00Z"),["2026-12-28","2027-01-01"]);
  assert.deepEqual(dates({kind:"month"},"2026-12-31T21:00:00Z"),["2027-01-01","2027-01-01"]);
});
test("manual start ignores archive, pending money, cancellations and internal transfers",()=>{
  const snap=verify(snapshot());
  assert.equal(snap.free,-182900);
  const dec=balance(snap,"all",{kind:"month"},"2026-12-31T20:59:59Z");
  assert.equal(dec.stats.opening,600);
  assert.equal(dec.stats.incoming,350000);
  assert.equal(dec.closing,350600);
  assert.ok(dec.partial);
  const jan=balance(snap,"all",{kind:"month"},"2027-01-03T12:00:00Z");
  assert.equal(jan.stats.opening,dec.closing);
  assert.equal(jan.stats.expenses,-3);
  assert.equal(jan.stats.transfer,0);
  assert.equal(jan.stats.payout,-32000);
  assert.equal(jan.stats.withdraw,0);
  assert.equal(jan.stats.refund,-1500);
  assert.equal(jan.stats.correction,3);
  assert.equal(jan.closing,317100);
  assert.equal(balance(snap,"cash",{kind:"month"},"2027-01-03T12:00:00Z").closing,snap.cash);
  assert.equal(balance(snap,"card",{kind:"month"},"2027-01-03T12:00:00Z").closing,snap.card);
  assert.equal(balance(snap,"all",{kind:"today"},"2026-12-18T12:00:00Z").valid,false);
});
test("one kopeck mismatch, invalid dates and missing verification block a snapshot",()=>{
  const snap=snapshot();
  for(const field of ["cash","card","initial_cash","initial_card"])assert.throws(()=>verify({...snap,[field]:snap[field]+1}));
  assert.throws(()=>verify({...snap,verified:false}));
  snap.rows[0].at_time=null;
  assert.throws(()=>verify(snap));
});
test("opening amounts accept explicit zero and decimal comma only up to kopecks",()=>{
  for(const value of ["","-5","1e5","1.999","not money"])assert.equal(cents(value),null);
  assert.equal(cents("0"),0);
  assert.equal(cents(" 14230,05 "),1423005);
});
test("an archive placeholder is never presented as a real payment date",()=>{
  const snap=snapshot();
  snap.rows[0].data.undated=true;
  const data=verify(snap);
  assert.equal(balance(data,"all",{kind:"month"},"2026-12-19T13:00:00Z").rows.length,0);
  assert.equal(data.rows.filter(r=>r.data.undated).length,1);
  snap.rows[0].data.before_start=false;
  assert.throws(()=>verify(snap),/дата/);
});
