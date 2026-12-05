"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {readStaffPayroll,formatStaffPayrollTerms}=require("../finance-model.js");

const employee="10000000-0000-4000-8000-000000000001";
const payout="10000000-0000-4000-8000-000000000002";
const now="2026-12-04T08:00:00+00:00";
const base={employee_id:employee,employee_name:"Тестовый мастер",active_master:true,terms:null};

test("staff card reads current terms for the selected member without fetching the payout history",async()=>{
  const signal=new AbortController().signal;
  const result=await readStaffPayroll(async(path,method,payload,options)=>{
    assert.equal(path,"rpc/rabota_staff_payroll_v1");
    assert.equal(method,"POST");
    assert.deepEqual(payload,{p_member_id:employee,p_history:false});
    assert.equal(options.signal,signal);
    return {...base,terms:{rate_percent:32.25,bonus:170,activated_at:now}};
  },employee,{signal});
  assert.deepEqual(result.terms,{ratePercent:32.25,bonus:170,activatedAt:now});
  assert.match(formatStaffPayrollTerms(result.terms),/32,25%.*170 ₽/);
});

test("finance shows a selected inactive member's recorded payout history without inventing accruals",async()=>{
  const row={id:payout,amount:400,payment_method:"card",created_at:now,note:"Архив",voided_at:now};
  const load=rows=>readStaffPayroll(async(path,method,payload)=>{
    assert.equal(payload.p_member_id,employee);
    assert.equal(payload.p_history,true);
    return {...base,active_master:false,payouts:rows};
  },employee,{history:true});
  const result=await load([row]);
  assert.equal(result.terms,null);
  assert.equal(result.activeMaster,false);
  assert.deepEqual(result.payouts,[{id:payout,amount:400,method:"card",occurredAt:now,note:"Архив",voidedAt:now}]);
  assert.match(formatStaffPayrollTerms(result.terms),/не настроены/);
  await assert.rejects(load(null),/неполную историю/);
  await assert.rejects(load([row,row]),/неверную запись/);
});

test("employee payroll rejects wrong recipient and malformed financial data",async()=>{
  await assert.rejects(readStaffPayroll(()=>assert.fail("invalid ID must not leave the browser"),"unexpected"),
    /Некорректный сотрудник/);
  await assert.rejects(readStaffPayroll(async()=>({...base,employee_id:payout}),employee),/Не удалось проверить/);
  await assert.rejects(readStaffPayroll(async()=>({...base,terms:{rate_percent:101,bonus:0,activated_at:now}}),employee),
    /неверные условия/);
});
