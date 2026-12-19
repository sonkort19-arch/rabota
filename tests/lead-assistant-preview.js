/* The stage-07 workflow keeps this entry point for the archived leads regression. */
"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const fs=require("node:fs");
const path=require("node:path");
const {createOrdersModel}=require("../order-model.js");
const {buildClientIndex}=require("../modules/clients.js");
const {normalizePhone}=require("../app-services.js");
const root=path.resolve(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");

test("the shell cannot load old lead handlers, data, reminders or controls",()=>{
  const html=read("index.html");
  assert.doesNotMatch(html,/lead-assistant|lead-ai-bridge/);
  for(const file of ["index.html","sw.js",...[...html.matchAll(/<script src="\/([^"?]+\.js)/g)].map(match=>match[1])]){
    assert.doesNotMatch(read(file),/rabota_leads\b|__rd(?:Leads|ResetLeads|GoToLead|OpenLinkedLead|OpenNewLead|OpenConsultation)|rdLead(?:Search|sMount)|data-client-tab/,file);
  }
});

test("paid orders retain historical links while the directory has no live lead index",()=>{
  const model=createOrdersModel({
    statuses:["Записан","Выполнен"], getCurrentUserId:()=>"actor",getOrders:()=>[],getFinanceOperations:()=>[],
    dbRequest:()=>assert.fail("Reading a historical link must not request the archived row"),
    reloadOrders:()=>assert.fail("Unexpected reload")
  });
  const archivedId="11111111-2222-4333-8444-555555555555";
  const item=model.readOrder({id:"order",name:"Тест",phone:"89000000000",lead_id:archivedId,
    price:12000,status:"Выполнен",paid:true,payment_amount:12000,paid_at:"2026-02-01T00:00:00Z"});
  const [group]=buildClientIndex([item],normalizePhone).suggested;
  assert.equal(group.leads,undefined);
  assert.equal(group.items[0].leadId,archivedId);
  assert.equal(group.items[0].paid,true);
  assert.equal(group.items[0].paymentAmount,12000);
  assert.equal(model.serializeOrder(item).lead_id,archivedId);
});
