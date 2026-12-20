"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {normalizePayrollSnapshot}=require("../finance-model.js");

function snapshot(){
  const first="2026-12-31T23:59:00+03:00",second="2027-01-01T10:00:00+03:00";
  return {
    version:3,state:"active",master_id:"qa-master",activated_at:first,
    earned:6000,paid:6000,due:0,held:6000,payroll_reallocated:1000,
    orders:[{order_id:"qa-order",earned_amount:6000,paid_amount:9000,company_share:3000}],
    refunds:[{order_id:"qa-refund",amount:2000,earned_reversed:1000,refunded_at:second}],
    payouts:[{id:"qa-paid",amount:1000,created_at:first}],
    held_events:[
      {id:"one",order_id:"qa-order",master_id:"qa-master",occurred_at:first,amount:6500.01},
      {id:"two",order_id:"qa-order",master_id:"qa-master",occurred_at:second,amount:-500.01}
    ],
    payroll_reallocations:[
      {id:"three",order_id:"qa-refund",master_id:"qa-master",occurred_at:second,amount:1000}
    ]
  };
}

test("Удержание и последующая правка сохраняют даты и сходятся с выплатой до копейки",()=>{
  const ledger=normalizePayrollSnapshot(snapshot());
  assert.equal(ledger.held,6000);
  assert.equal(ledger.reallocated,1000);
  assert.equal(ledger.paid,ledger.payouts[0].amount+ledger.held-ledger.reallocated);
  assert.deepEqual(ledger.heldEvents.map(e=>[e.amount,e.occurredAt.slice(0,7)]),
    [[6500.01,"2026-12"],[-500.01,"2027-01"]]);
  assert.deepEqual(ledger.payrollReallocations[0],{id:"three",orderId:"qa-refund",amount:1000,occurredAt:"2027-01-01T10:00:00+03:00"});
});

test("Сверка отклоняет несовпадающие суммы, подмену сотрудника или заказа и повторы",()=>{
  for(const change of [
    x=>x.payouts[0].amount+=0.01,
    x=>x.held_events[0].amount-=0.01,
    x=>x.held_events[0].amount+=0.001,
    x=>x.held_events[1].id=x.held_events[0].id,
    x=>x.payroll_reallocations[0].amount=999.99,
    x=>x.payroll_reallocations[0].master_id="qa-other",
    x=>delete x.held_events[0].master_id,
    x=>x.held_events[0].order_id="hidden",
    x=>x.held_events[0].occurred_at="",
    x=>delete x.payroll_reallocations
  ]){
    const data=snapshot();
    change(data);
    assert.throws(()=>normalizePayrollSnapshot(data),/удержания и выплаты сотрудника/);
  }
});
