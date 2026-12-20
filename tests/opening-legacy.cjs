"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const {normalizePayrollSnapshot,normalizeManagerPayroll,calculateRecordedCashFlow}=require("../finance-model.js");

const day="2030-04-15",at=day+"T09:30:00Z";
function master(){
  const event={order_id:"fixture",master_id:"worker",occurred_at:at};
  const payout={id:"issue",created_at:at,amount:103.78,payment_method:"cash"};
  return {version:3,state:"active",master_id:"worker",activated_at:at,earned:456.35,paid:456.35,due:0,
    opening_paid:336.14,opening_day:day,payouts:[payout],held:21.29,payroll_reallocated:4.86,
    held_events:[{...event,id:"retained",amount:21.29}],payroll_reallocations:[{...event,id:"moved",amount:4.86}],
    orders:[{order_id:"fixture",earned_at:at,earned_amount:456.35,paid_amount:912.70,company_share:456.35}],
    accounting_version:1,accounting_receipts:[{...event,payment_method:"card",amount:912.70}],
    accounting_payouts:[payout]};
}
function manager(){
  return {employee_id:"planner",employee_name:"Тестовый сотрудник",configured:true,today:day,
    terms:{revision:1,threshold1:10001,threshold2:21002,fee1:170,fee2:380,fee3:630,minimum:18333,first_day:12},
    opening_paid:8001.59,opening_day:day,earned:13234.51,paid:8112.95,due:5121.56,overpaid:0,
    accruals:[{id:"flat",kind:"minimum",amount:13234.51,fixed:true,occurred_at:at}],
    payouts:[{id:"cash",occurred_at:at,amount:111.36,method:"cash",note:"Тест"}],
    months:[{month:"2030-04",fixed:13234.51,work_from:"2030-04-04",minimum:13234.51,earned:13234.51,
      topup:0,first_day:12,closed:false}]};
}
const normalizeManager=data=>normalizeManagerPayroll(data,"planner","planner");

test("master opening, customer retention and reallocation settle payroll without moving cash twice",()=>{
  const payroll=normalizePayrollSnapshot(master());
  assert.deepEqual(payroll.opening,{amount:336.14,occurredAt:day});
  assert.equal(payroll.due,0);
  assert.deepEqual(payroll.payouts.map(p=>p.amount),[103.78]);
  const flow=calculateRecordedCashFlow({payroll});
  assert.equal(flow.payoutTotal,103.78);
  assert.equal(flow.recordedNet,808.92);
  assert.equal(flow.companyProfit,456.35);
  assert.equal(flow.expenseTotal,0);
  const hidden=master();
  hidden.payroll_projection="salary_only";
  for(const key of ["held_events","payroll_reallocations","accounting_receipts","accounting_payouts"])delete hidden[key];
  hidden.orders=[{order_id:"fixture",earned_at:at,earned_amount:456.35}];
  hidden.payouts=[];
  assert.equal(normalizePayrollSnapshot(hidden).opening.amount,336.14);
  assert.throws(()=>normalizePayrollSnapshot({...hidden,opening_paid:456.35}),/удержания/);
});

test("manager with a restricted till sees totals but no hidden payment method",()=>{
  const data={...manager(),restricted:true,payouts:[]};
  const own=normalizeManager(data);
  assert.equal(own.paid,8112.95);
  assert.equal(own.due,5121.56);
  assert.deepEqual(own.payouts,[]);
  assert.throws(()=>normalizeManagerPayroll(data,"planner","owner",true),/не сходится/);
  assert.throws(()=>normalizeManager({...data,restricted:false}),/не сходится/);
  assert.throws(()=>normalizeManager({...data,opening_paid:data.paid+0.01}),/не сходится/);
  assert.throws(()=>normalizeManager({...data,due:data.due+0.01}),/не сходится/);
});

test("fixed first month and opening payment remain separate from manager payouts",()=>{
  const payroll=normalizeManager(manager());
  assert.equal(payroll.accruals.length,1);
  assert.equal(payroll.accruals[0].fixed,true);
  assert.equal(payroll.managerMonths[0].workFrom,"2030-04-04");
  assert.equal(payroll.managerMonths[0].fixed,13234.51);
  assert.equal(payroll.due,5121.56);
  assert.deepEqual(payroll.opening,{amount:8001.59,occurredAt:day});
  assert.deepEqual(payroll.payouts.map(p=>p.amount),[111.36]);
  for(const change of [{fixed:13234.50},{work_from:"2030-05-04"},{work_from:null}]){
    const data=manager();
    Object.assign(data.months[0],change);
    assert.throws(()=>normalizeManager(data),/фиксированную/);
  }
  const data=manager();
  delete data.accruals[0].fixed;
  assert.throws(()=>normalizeManager(data),/фиксированная/);
});

for(const [name,fixture,normalize] of [["master",master,normalizePayrollSnapshot],["manager",manager,normalizeManager]]){
  test(name+" rejects unverifiable cents, dates, and a duplicate credit",()=>{
    const data=fixture();
    for(const opening_paid of [null,-4,data.opening_paid+0.001,data.opening_paid+0.01])
      assert.throws(()=>normalize({...data,opening_paid}));
    for(const opening_day of [undefined,null,"2030-02-31",at])
      assert.throws(()=>normalize({...data,opening_day}));
    assert.throws(()=>normalize({...data,paid:data.paid+0.001}));
    assert.throws(()=>normalize({...data,payouts:[{...data.payouts[0],amount:data.payouts[0].amount+0.001}]}));
    assert.throws(()=>normalize({...data,payouts:[...data.payouts,{...data.payouts[0],id:"double",amount:data.opening_paid}]}));
    delete data.opening_day;
    delete data.opening_paid;
    assert.throws(()=>normalize(data));
    data.paid=name==="master"?120.21:111.36;
    data.due=name==="master"?336.14:13123.15;
    const legacy=normalize(data);
    assert.equal(legacy.opening,undefined);
    assert.deepEqual(normalize({...data,opening_day:null,opening_paid:0}),legacy);
  });
}

test("legacy month totals and history label fixed earnings and an opening credit only once",()=>{
  class Element {
    children=[];
    textContent="";
    append(...items){this.children.push(...items);}
    replaceChildren(...items){this.children=items;}
    setAttribute(){}
    querySelector(){return null;}
    addEventListener(name,fn){this[name]=fn;}
    nodes(){return [this,...this.children.flatMap(n=>n.nodes())];}
    text(){return this.nodes().map(n=>n.textContent).join(" ").replace(/\s+/g," ");}
  }
  const window={},root=new Element(),model=normalizeManager(manager());
  vm.runInNewContext(fs.readFileSync(require.resolve("../finance-payroll.js"),"utf8"),
    {window,document:{createElement:()=>new Element()}});
  window.__rdPayrollReport.mount(root,{master:true,embedded:true,getPayroll:()=>model});
  assert.match(root.text(),/Оплата с 04.04.2030/);
  assert.match(root.text(),/Оплата за первый месяц/);
  assert.doesNotMatch(root.text(),/Доплата до минимума/);
  assert.match(root.text(),/Выплачено 8 112,95 ₽/);
  root.nodes().find(n=>n.textContent==="Выплаты").click();
  assert.equal(root.nodes().filter(n=>n.textContent.includes("без списания из кассы")).length,1);
  assert.match(root.text(),/8 001,59 ₽/);
  assert.equal(model.payouts.length,1);
});
