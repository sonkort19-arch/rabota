"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {normalizeHelperPayroll,normalizeOrders,normalizeControls,readPayroll}=require("../modules/helper.js");
const helper="a5000000-0000-4000-8000-000000000001",other="a5000000-0000-4000-8000-000000000002",order="a5000000-0000-4000-8000-000000000003",payout="a5000000-0000-4000-8000-000000000004";
const stamp="2026-12-05T12:00:00Z";
const accrual={id:order+":order",order_id:order,order_number:123,kind:"order",amount:1500,occurred_at:stamp};
const base=()=>({employee_id:helper,employee_name:"Помощник QA",fee:1500,today:"2026-12-05",earned:1500,paid:500,due:1000,overpaid:0,accruals:[{...accrual}],payouts:[{id:payout,amount:500,method:"cash",note:"Тест",occurred_at:stamp}]});
test("helper payroll is fixed at 1500 and owner-only payout capability",()=>{
 const employee=normalizeHelperPayroll(base(),helper,helper);
 assert.equal(employee.due,1000);assert.equal(employee.canPay,false);assert.equal(employee.helperPayroll,true);
 assert.equal(normalizeHelperPayroll(base(),helper,other,true).canPay,true);
});
test("foreign employee, modified fee, wrong totals and duplicate entries fail closed",()=>{
 assert.throws(()=>normalizeHelperPayroll(base(),other,helper));
 for(const patch of [{fee:1600},{due:1200},{paid:700},{overpaid:2},{accruals:[accrual,accrual]},{accruals:[{...accrual,amount:2500}]}]){
   assert.throws(()=>normalizeHelperPayroll({...base(),...patch},helper,helper));
 }
});
test("refund preserves recorded payout and exposes overpayment, never new credit",()=>{
 const m=normalizeHelperPayroll({...base(),earned:0,due:0,overpaid:500,accruals:[accrual,{...accrual,id:order+":refund",kind:"refund",amount:-1500}]},helper,helper);
 assert.equal(m.overpaid,500);assert.equal(m.accruals[1].earned,-1500);
});
test("order projection does not pass through private fields",()=>{
 const row={id:order,number:123,date:"2026-12-05",time:"12:00:00",status:"В работе",confirmed:false,reported:true,paid:false,changed_at:stamp,price:20000,phone:"secret",client_name:"secret"};
 const [model]=normalizeOrders([row]);assert.equal(model.time,"12:00");assert.equal(model.reported,true);
 for(const key of ["price","phone","client_name"])assert.equal(Object.hasOwn(model,key),false);
 assert.throws(()=>normalizeOrders([row,row]));
});
test("assignment controls reject foreign order and duplicate roster",()=>{
 const payload={order_id:order,revision:0,helper_id:null,confirmed:false,reported:false,can_assign:true,helpers:[{id:helper,name:"Помощник QA"}]};
 assert.equal(normalizeControls(payload,order).canAssign,true);
 assert.throws(()=>normalizeControls(payload,other));
 assert.throws(()=>normalizeControls({...payload,helpers:[...payload.helpers,...payload.helpers]},order));
});
test("self and owner requests use the scoped API, no direct finance queries",async()=>{
 const calls=[];const request=async(...args)=>{calls.push(args);return base();};
 await readPayroll(request,helper,helper);
 await readPayroll(request,helper,other,{owner:true});
 assert.deepEqual(calls.map(c=>c.slice(0,3)),[["rpc/rabota_helper_payroll_v1","POST",{p_member:null}],["rpc/rabota_helper_payroll_v1","POST",{p_member:helper}]]);
});
