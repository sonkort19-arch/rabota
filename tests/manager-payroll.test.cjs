"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {normalizeManagerPayroll,readManagerPayroll,calculateRecordedCashFlow,normalizePayrollSnapshot}=require("../finance-model.js");
const id="00000000-0000-4000-8000-000000000002",owner="00000000-0000-4000-8000-000000000001";
const at="2026-12-05T12:00:00Z";
const terms={revision:1,threshold1:15000,threshold2:25000,fee1:250,fee2:500,fee3:700,minimum:15000,first_day:20};
function data(){return {employee_id:id,employee_name:"Тестовый менеджер",configured:true,today:"2026-12-05",terms,
  earned:1450,paid:500,due:950,overpaid:0,accruals:[
    {id:"a",order_id:"a",order_number:1,kind:"order",gross:14999.99,amount:250,occurred_at:at},
    {id:"b",order_id:"b",order_number:2,kind:"order",gross:15000,amount:500,occurred_at:at},
    {id:"c",order_id:"c",order_number:3,kind:"order",gross:25000,amount:700,occurred_at:at}],
  payouts:[{id:"p",amount:500,method:"card",note:"Тестовая выплата",occurred_at:at}],
  months:[{month:"2026-12",minimum:15000,earned:1450,topup:13550,closed:false,first_day:20}]};}
test("manager sees only confirmed ledger, forecast is not payable",async()=>{
  const report=await readManagerPayroll(async(path,method,payload)=>{
    assert.equal(path,"rpc/rabota_manager_payroll_v1");assert.equal(method,"POST");
    assert.deepEqual(payload,{p_member:null});return data();
  },id,id);
  assert.equal(report.due,950);assert.equal(report.managerMonths[0].topup,13550);
  assert.equal(report.canPay,false);assert.equal(report.accruals[0].reference,"№00001");
  assert.equal(normalizeManagerPayroll(data(),id,owner,true).canPay,true);
});
test("reject forged employee, duplicate entries and inconsistent balances",()=>{
  assert.throws(()=>normalizeManagerPayroll(data(),owner,owner),/сотрудника/);
  const a=data();a.accruals.push(a.accruals[0]);
  assert.throws(()=>normalizeManagerPayroll(a,id,id),/начисление/);
  const b=data();b.due=1450;
  assert.throws(()=>normalizeManagerPayroll(b,id,id),/Баланс/);
  const c=data();c.months[0].topup=0;
  assert.throws(()=>normalizeManagerPayroll(c,id,id),/месяца/);
});
test("unconfigured manager has no invented balance",()=>{
  const a=normalizeManagerPayroll({employee_id:id,employee_name:"Тест",configured:false},id,id);
  assert.equal(a.active,false);assert.equal(a.due,undefined);assert.equal(a.managerTerms.minimum,15000);
});
test("salary cost decreases profit once; salary payout decreases cash once",()=>{
  const payroll=normalizePayrollSnapshot({version:3,state:"active",master_id:"master",activated_at:at,
    earned:0,paid:0,due:0,orders:[],payouts:[],accounting_version:1,
    accounting_receipts:[{order_id:"o",master_id:"other",amount:10000,payment_method:"cash",occurred_at:at}],
    accounting_payouts:[{id:"p",amount:250,payment_method:"cash",created_at:at}],
    manager_payroll_costs:[{id:"e",amount:700,occurred_at:at}]});
  const result=calculateRecordedCashFlow({payroll,operations:[{id:"p",kind:"manager_payout",amount:250}]});
  assert.equal(result.managerPayrollCost,700);assert.equal(result.companyProfit,9300);
  assert.equal(result.recordedNet,9750);
});
