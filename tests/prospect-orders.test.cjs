"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {webcrypto}=require("node:crypto");
const {createOrdersModel}=require("../order-model.js");
const {createWriteIntents,normalizePhone}=require("../app-services.js");
const {createProspectOrders}=require("../modules/prospect-orders.js");

const client={id:"prospect",inquiry_id:"inquiry-1",version:2,name:"Тест",source:"avito",
  phone:"79000000011",status:"active"};
const order={name:"Тест",phone:"8 900 000-00-11",clientSource:"avito",
  date:"2026-10-12",time:"11:00",price:10000,travelAmount:500,status:"Записан"};
function fixture(){
  const s={access:true,create:true,read:true,scope:1,draft:{},match:client,
    confirm:true,prompts:[],lookups:[],writes:[],cancelled:[],refreshed:0};
  const controls={name:{},phone:{},source:{}};
  const storage=new Map();
  const writeIntents=createWriteIntents("test",{crypto:webcrypto,getStorage:()=>({
    getItem:key=>storage.get(key),setItem:(k,v)=>storage.set(k,v),removeItem:key=>storage.delete(key)
  })});
  const request=async(path,method,payload)=>{
    if(path==="rpc/rabota_prospect_read"){
      assert.equal(method,"POST");
      s.lookups.push(payload.p_query);
      if(s.lookupFailure)throw new Error("offline");
      if(s.onLookup)s.onLookup();
      return {item:s.match};
    }
    if(method==="GET"){
      if(s.offline)throw new Error("offline");
      return s.saved?[s.saved]:[];
    }
    s.writes.push({path,payload});
    if(s.reject)throw Object.assign(new Error("Конфликт"),{status:409,code:"40001"});
    if(s.beforeLoss)throw new Error("offline");
    const row={...(payload.p_order||payload),created_by:"actor"};
    s.saved=row;
    if(s.afterLoss)throw new Error("offline");
    return [row];
  };
  const bridge=createProspectOrders({
    request,normalizePhone,controls,canAccess:()=>s.access,canCreateOrder:()=>s.create,
    canOpenOrder:id=>s.read&&id==="allowed",openOrder:id=>id,
    startDraft:()=>s.draft={},currentDraft:()=>s.draft,scope:()=>s.scope,
    confirm:message=>{s.prompts.push(message);return s.confirm;},
    onCancellation:item=>s.cancelled.push(item),refresh:()=>s.refreshed++
  });
  const model=createOrdersModel({
    statuses:["Записан","Выполнен","Отменён"],prospectOrders:bridge,writeIntents,
    dbRequest:request,reloadOrders:async()=>{},getOrders:()=>[],getCurrentUserId:()=>"actor",
    getScope:()=>s.scope,getFinanceOperations:()=>[]
  });
  const save=async(fields={},options={})=>{
    const result=await model.persistOrder({...order,...fields},{attempt:s.draft,...options});
    if(result)bridge.booked(s.draft);
    return result;
  };
  return {s,controls,storage,bridge,save};
}

test("prospect opens only an unsaved standard draft, with or without a name",()=>{
  const {s,bridge,controls}=fixture();
  for(const name of ["","Тест"]){
    assert.ok(bridge.open({...client,name}));
    assert.deepEqual(controls,{name:{value:name},phone:{value:client.phone},source:{value:client.source}});
    s.draft=null;
  }
  assert.equal(s.lookups.length+s.writes.length+s.refreshed,0);
  assert.equal(bridge.open({...client,status:"booked"}),false);
  s.create=false;
  assert.equal(bridge.open(client),false);
  assert.equal(bridge.openOrder("forbidden"),false);
  assert.equal(bridge.openOrder("allowed"),"allowed");
  s.access=false;
  assert.equal(bridge.openOrder("allowed"),false);
});

test("prospect uses one atomic insert with order UUID, version, diagnostic revision, original price and travel",async()=>{
  const {s,bridge,save}=fixture();
  const release=()=>assert.fail("the server releases the lock on booking");
  bridge.open(client,release);
  assert.equal(s.draft.releaseContact,release);
  const result=await save({serviceType:"diagnostic",serviceRevision:4,price:3000});
  assert.equal(s.draft.releaseContact,undefined);
  assert.equal(s.lookups.length+s.prompts.length,0);
  assert.equal(s.writes.length,1);
  const {path,payload}=s.writes[0];
  assert.equal(path,"rpc/rabota_prospect_order");
  assert.equal(payload.p_inquiry_id,client.inquiry_id);
  assert.equal(payload.p_version,2);
  assert.equal(payload.p_order.id,result.orderId);
  assert.equal(payload.p_order.service_revision,4);
  assert.equal(payload.p_order.service_type,"diagnostic");
  assert.equal(payload.p_order.price,3000);
  assert.equal(payload.p_order.travel_amount,500);
  assert.equal(payload.p_order.paid,false);
  assert.ok(!Object.hasOwn(payload.p_order,"lead_id"));
  assert.equal(s.refreshed,1);
});

test("a rejected, cancelled, mismatched or unauthorized booking never marks an inquiry as booked",async()=>{
  const {s,bridge,save,storage}=fixture();
  bridge.open(client);
  await assert.rejects(save({phone:"79000000012"}),/Номер изменился/);
  await assert.rejects(save({status:"Отменён"}),/состоялась ли поездка/);
  await assert.rejects(save({status:"Отменён",travelTaken:false}),/статус/);
  assert.equal(await save({},{beforeWrite:()=>false}),null);
  s.access=false;
  await assert.rejects(save(),/отключён/);
  assert.equal(s.writes.length,0);
  s.access=true;
  s.reject=true;
  await assert.rejects(save(),{code:"40001"});
  assert.equal(s.saved,undefined);
  assert.equal(storage.size+s.refreshed,0);
});

test("ordinary creation asks for an active normalized match and never links by phone alone",async()=>{
  for(const status of ["active","booked","cancelled","declined","unreachable"]){
    for(const answer of [true,false]){
      const {s,save}=fixture();
      s.match={...client,status};
      s.confirm=answer;
      await save();
      assert.deepEqual(s.lookups,[{action:"lookup",phone:client.phone}]);
      assert.deepEqual(s.prompts,status==="active"?["Этот клиент есть в потенциальных. Связать с обращением?"]:[]);
      const link=status==="active"&&answer;
      assert.equal(s.writes[0].path,link?"rpc/rabota_prospect_order":"rabota_orders");
      assert.equal(s.refreshed,Number(link));
    }
  }
  const {s,save}=fixture();
  s.access=false;
  await save();
  assert.equal(s.lookups.length+s.prompts.length,0);
  assert.equal(s.writes[0].path,"rabota_orders");
});

test("lost linked response is reconciled by the same UUID even after a network outage",async()=>{
  for(const loss of ["afterLoss","beforeLoss"]){
    const {s,save,storage}=fixture();
    s[loss]=s.offline=true;
    await assert.rejects(save(),/не подтверждено/);
    assert.equal(s.refreshed,0);
    const id=s.writes[0].payload.p_order.id;
    assert.equal(storage.size,1);
    s[loss]=s.offline=false;
    s.match={...client,inquiry_id:"another"};
    assert.equal((await save()).orderId,id);
    assert.equal(s.writes.length,loss==="afterLoss"?1:2);
    assert.equal(s.writes.at(-1).payload.p_inquiry_id,client.inquiry_id);
    assert.equal(storage.size,0);
    assert.equal(s.prompts.length,1);
    assert.equal(s.refreshed,1);
  }
});

test("failed reverse lookup requires explicit approval to save without a link",async()=>{
  const {s,save,storage}=fixture();
  s.lookupFailure=true;
  s.confirm=false;
  await assert.rejects(save(),/не отправлен/);
  assert.equal(s.writes.length+storage.size,0);
  s.confirm=true;
  await save();
  assert.equal(s.writes[0].path,"rabota_orders");
});

test("a session or draft change during lookup cancels creation without leaking another account's data",async()=>{
  for(const change of [s=>s.scope++,s=>s.draft=null,s=>s.create=false]){
    const {s,save,storage}=fixture();
    s.onLookup=()=>change(s);
    await assert.rejects(save(),/права изменились/);
    assert.equal(s.writes.length+s.prompts.length+storage.size,0);
  }
});

test("cancellation follows the order ID and pending inquiry, with no second financial write",async()=>{
  const {s,bridge}=fixture();
  s.draft=null;
  s.match={...client,status:"cancelled"};
  await bridge.cancelled("order");
  assert.deepEqual(s.lookups,[{action:"lookup",order_id:"order"}]);
  assert.deepEqual(s.cancelled,[s.match]);
  s.lookupFailure=true;
  await bridge.cancelled("offline");
  s.lookupFailure=false;
  s.match=client;
  await bridge.cancelled("old-order");
  s.onLookup=()=>s.scope++;
  s.match={...client,status:"cancelled"};
  await bridge.cancelled("stale");
  assert.equal(s.cancelled.length,1);
  assert.equal(s.writes.length,0);
});
