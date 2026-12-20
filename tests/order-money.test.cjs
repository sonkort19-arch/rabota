"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createOrdersModel}=require("../order-model.js");
const {cents,split,quote}=require("../order-payment.js");
const {estimatePrice}=require("../modules/business-settings.js");
const base={list:1000000,travel:100000,radiators:5,loops:0};
const draft={radiators:8,loops:0,discount:"2000"};
const order={id:"one",updatedAt:"2026-12-20T01:00:00+00:00",status:"В работе",price:10000};
const data={radiators:5,loops:0,service:1000000,travel:0,total:1000000,cash:100000,card:900000,receiver:"master"};
const success={ok:true,order_id:"one",amount:10000,method:"mixed",receiver:"master",replayed:true};
function fixture(request){
  const intents={get:async()=>({requestId:"req"}),finish:async()=>{}};
  return createOrdersModel({dbRequest:request,getOrders:()=>[],getCurrentUserId:()=>"employee",statuses:["В работе"],
    reloadOrders:async()=>{},getFinanceOperations:()=>[],moneyIntents:intents});
}
test("Order quote preserves manual agreement and reprices changed counts only",()=>{
  assert.deepEqual(quote(base,draft,estimatePrice),{list:1600000,discount:200000,changed:true,
    service:1400000,travel:100000,total:1500000,radiators:8,loops:0});
  assert.equal(quote({...base,list:850000},{...draft,radiators:5},estimatePrice).total,750000);
  assert.equal(quote(base,{...draft,loops:2},estimatePrice).total,1700000);
  assert.equal(quote({...base,list:0,diagnostic:true},{discount:0},estimatePrice).total,100000);
  assert.equal(quote({...base,list:0,travel:0,diagnostic:true},{discount:0},estimatePrice).total,undefined);
  assert.equal(quote(base,{...draft,radiators:5,list:"10101,01",travel:"50,55"},estimatePrice).total,815156);
  for(const sample of [{discount:"16000"},{radiators:"-5"},{loops:"1.3"},{discount:"1.001"}])
    assert.ok(quote(base,{...draft,...sample},estimatePrice).error);
});
test("Payment splits one receipt down to one kopek without floats",()=>{
  assert.deepEqual(split(1300000,"mixed","5000"),{cash:500000,card:800000});
  assert.deepEqual(split(1300000,"mixed","5000,01"),{cash:500001,card:799999});
  assert.deepEqual(split(1300000,"mixed","0"),{cash:0,card:1300000});
  assert.deepEqual(split(1300000,"mixed","13000"),{cash:1300000,card:0});
  for(const invalid of ["","13000.01","-1","1.0001","1e4","3 0"])
    assert.equal(split(1300000,"mixed",invalid),null);
  assert.equal(cents("9999999,99"),999999999);
  assert.equal(cents("10000000,01"),null);
});
test("Lost HTTP response only checks original request id, concurrent clicks share a single write",async()=>{
  const seen=[];
  const model=fixture(async(path,method,payload)=>{
    assert.equal(path,"rpc/rabota_order_money_v1");
    assert.equal(payload.p_version,order.updatedAt);
    seen.push([payload.p_action,payload.p_request_id]);
    if(payload.p_action==="pay")throw Error("Lost response");
    assert.deepEqual(payload.p_data,{action:"pay"});
    return success;
  });
  const a=model.recordOrderMoney(order,"pay",data);
  const b=model.recordFullPayment(order,{moneyData:data},"company");
  assert.equal(a,b);
  assert.throws(()=>model.recordOrderMoney(order,"pay",{...data,receiver:"company"}),/Дождитесь/);
  assert.deepEqual(await a,success);
  assert.deepEqual(seen,[["pay","req"],["check","req"]]);
});
test("Revoked access, stale revisions and unverified receipts cannot succeed",async()=>{
  const denied=fixture(async()=>{throw Object.assign(Error("Доступ отозван"),{status:403});});
  await assert.rejects(denied.recordOrderMoney(order,"pay",data),/Доступ отозван/);
  const stale=fixture(async()=>({wallet:true,version:"newer"}));
  await assert.rejects(stale.paymentInfo(order),/изменился/);
  const mismatch=fixture(async()=>({...success,amount:11000}));
  await assert.rejects(mismatch.recordOrderMoney(order,"pay",data),/не подтверждена/);
  const missing=fixture(async()=>null);
  await assert.rejects(missing.recordOrderMoney(order,"pay",data),/не подтверждена/);
  const switched=fixture(async()=>{switched.resetPaymentAttempts();return success;});
  await assert.rejects(switched.recordOrderMoney(order,"pay",data),/Сеанс изменился/);
});
test("No partial refund or unbalanced split can be submitted",()=>{
  const model=fixture(async()=>assert.fail("Unexpected write"));
  assert.throws(()=>model.recordOrderMoney(order,"pay",{...data,cash:90000}),/разбивку/);
  const paid={...order,paid:true,status:"Выполнен",paymentAmount:10000};
  assert.throws(()=>model.recordOrderMoney(paid,"refund",{total:999999}),/полный возврат/);
  for(const [refund_cash,refund_card] of [[1000000,1],[1,999998],[1000000,undefined],[0.5,999999.5],[-1,1000001]])
    assert.throws(()=>model.recordOrderMoney(paid,"refund",{total:1000000,refund_cash,refund_card}),/полный возврат/);
  assert.throws(()=>model.recordOrderMoney(paid,"refund",{total:1000000,allocation:"custom",company:1000000,master:1}),/полный возврат/);
});
