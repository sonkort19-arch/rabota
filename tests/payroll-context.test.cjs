"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");

test("Money navigation skips ledger rows and rechecks the active actor and payroll",()=>{
  const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
  const start=html.indexOf("    function payrollView(");
  const end=html.indexOf("      masterReportOrders(){",start);
  assert.ok(start>=0&&end>start);
  let ledgerReads=0,revision=1;
  const payroll={state:"active",masterId:"m1",orders:[{orderId:1}],holds:[{orderId:1}],earned:120,paid:50,due:70};
  const context={
    window:{},currentRole:"owner",currentUser:{id:"own"},currentMasterName:"",
    financeModel:require("../finance-model.js"),
    financeStatus:()=>({ready:true,revision}),acceptedPayroll:()=>payroll,financePreview:false,
    financeOrders:[{get id(){ledgerReads++;return 1},name:"Тест",referenceCode:"R1"}]
  };
  vm.runInNewContext(html.slice(start,end)+"};",context);
  const ui=context.window.__rdMoneyUi,summary=()=>ui.snapshot({summaryOnly:true});
  const owner=summary();
  assert.equal(ledgerReads,0);
  assert.equal(owner.canPay,true);
  assert.equal(owner.actorId,"own");
  assert.equal(owner.masterId,"m1");
  assert.equal("accruals" in owner,false);
  payroll.additionalMasters=[{state:"active",masterId:"m3",masterName:"Другой мастер",
    orders:[{orderId:2,serviceType:"diagnostic"}],earned:2500,paid:500,due:2000}];
  assert.equal(ui.snapshot({summaryOnly:true,employeeId:"m3"}).masterId,"m3");
  assert.equal(ui.snapshot({summaryOnly:true,employeeId:"unknown"}).active,false);
  assert.equal(ledgerReads,0);
  const full=ui.snapshot();
  assert.equal(full.accruals[0].reference,"R1");
  assert.equal(full.holds[0].title,"Тест");
  assert.equal(full.due,70);
  assert.equal(ledgerReads,1);
  for(const key of Object.keys(owner))assert.equal(owner[key],full[key]);
  context.financePreview=true;
  assert.equal(summary().canPay,false);
  context.financePreview=false;
  context.currentUser=null;
  context.currentRole=null;
  assert.equal(summary().actorId,undefined);
  context.currentRole="manager";
  assert.equal(summary().masterId,null);
  context.currentRole="master";
  context.currentUser={id:"m2"};
  payroll.masterId="m2";
  revision++;
  const master=summary();
  assert.equal(master.actorId,"m2");
  assert.equal(master.masterId,"m2");
  assert.equal(master.revision,2);
  assert.equal(master.canPay,false);
  assert.equal(ledgerReads,1);
  assert.equal(ui.payroll().holds.length,0);
  assert.equal(ui.payroll({employeeId:"m3"}),null);
  payroll.state="inactive";
  assert.equal(summary().active,false);
  assert.equal(summary().masterId,null);
});
