"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {webcrypto}=require("node:crypto");
const {createOrdersModel,orderReference,travelAmount,orderCustomerTotal,payableOrderTotal}=require("../order-model.js");
const {createWriteIntents}=require("../app-services.js");
const {defaults:businessDefaults,estimateTravel,validate}=require("../modules/business-settings.js");
const {analyzeDay,isOutOfTown,tripMinutes}=require("../booking-timeline.js");

const STATUSES=["Записан","В работе","Выполнен","Отменён"];
const base={
 id:"111",name:"Иван",phone:"+7 900 000 00 00",address:"Владикавказ",
 radiator_type:"Биметаллические",radiators:5,floor_loops:2,
 master:"Рауль",appointment_date:"2026-11-15",appointment_time:"12:00:00",
 price:"12000",status:"Записан",paid:false,details:"Условие",
 created_at:"2026-11-13T09:00:00Z",assigned_user_id:"master1",
 updated_at:"2026-11-13T09:00:00.123456+00:00"
};
function setup({orders=[],operations=[],onRequest=async(path,method,data)=>
  [{id:method==="PATCH"?"111":data.id,created_by:"owner1"}]}={}){
 const calls=[];let reloads=0;
 const keys=new Map();
 const model=createOrdersModel({
   statuses:STATUSES,
   getCurrentUserId:()=>"owner1",
   getOrders:()=>orders,
   getFinanceOperations:()=>operations,
   writeIntents:createWriteIntents("test-order",{crypto:webcrypto,getStorage:()=>({
     getItem:key=>keys.get(key),setItem:(key,value)=>keys.set(key,value),removeItem:key=>keys.delete(key)
   })}),
   dbRequest:async(...args)=>{calls.push(args);return onRequest(...args);},
   reloadOrders:async()=>{reloads++;}
 });
 return {model,calls,reloads:()=>reloads};
}


test("order reference uses assigned five-digit database number, never UUID",()=>{
  assert.equal(orderReference.code(1),"№00001");
  assert.equal(orderReference.code(46),"№00046");
  assert.equal(orderReference.code(1047),"№01047");
  assert.equal(orderReference.code(99999),"№99999");
  assert.equal(orderReference.code(100000),"№100000");
  assert.equal(orderReference.code(1000000),"№1000000");
  assert.equal(orderReference.code(99999999),"№99999999");
  for(const bad of [null,undefined,"",0,-1,100000000,"bad","9d202814-33aa-4fb6-8aa3-003284bcf2d1"])
    assert.equal(orderReference.code(bad),"",String(bad));
  assert.equal(orderReference.normalize("  № 01047 "),"01047");
  assert.equal(orderReference.normalize("  #1047 "),"1047");
  assert.equal(orderReference.normalize("  Иван "),"иван");
  const model=setup().model;
  const order=model.readOrder({...base,id:"9d202814-33aa-4fb6-8aa3-003284bcf2d1",order_number:1047});
  assert.equal(order.orderNumber,1047);
  assert.equal(order.referenceCode,"№01047");
  assert.equal(model.readOrder({...base,order_number:null}).referenceCode,"");
  const serialized=model.serializeOrder(order);
  assert.equal(Object.hasOwn(serialized,"order_number"),false);
  assert.equal(Object.hasOwn(serialized,"orderNumber"),false);
  assert.equal(Object.hasOwn(serialized,"referenceCode"),false);
});
test("copyable reference is searchable with or without leading zeroes",()=>{
  const code=orderReference.code(1047);
  const indexed=("Клиент Москва "+code+" 9d202814-33aa-4fb6-8aa3-003284bcf2d1").toLocaleLowerCase("ru");
  for(const query of ["01047","№01047","1047","#1047"])
    assert.equal(indexed.includes(orderReference.normalize(query)),true,query);
});
test("database row maps to UI model with numeric price and HH:MM time",()=>{
 const {model}=setup();
 const value=model.readOrder(base);
 assert.equal(value.id,"111");
 assert.equal(value.time,"12:00");
 assert.equal(value.price,12000);
 assert.equal(value.radiators,5);
 assert.equal(value.floorLoops,2);
 assert.equal(value.paid,false);
 assert.equal(value.master,"Рауль");
});
test("creator is read from the database, never written back by the client",()=>{
 const {model}=setup();
 const order=model.readOrder({...base,created_by:"manager1"});
 assert.equal(order.createdBy,"manager1");
 assert.equal(model.readOrder(base).createdBy,null);
 assert.equal(model.readOrder({...base,created_by:null}).createdBy,null);
 const record=model.serializeOrder({...order,createdBy:"owner1"});
 assert.equal(Object.hasOwn(record,"created_by"),false);
 assert.equal(Object.hasOwn(record,"createdBy"),false);
});
test("paid order serializes payment fields without dropping client data",()=>{
 const {model}=setup();
 const record=model.serializeOrder({
   ...model.readOrder(base),paid:true,price:13000,status:"Выполнен",
   paymentMethod:"cash",paymentAmount:13000,paymentReceivedBy:"company",
   paidAt:"2026-11-13T09:10:00Z",paidBy:"owner1"
 });
 assert.equal(record.price,13000);
 assert.equal(record.paid,true);
 assert.equal(record.status,"Выполнен");
 assert.equal(record.payment_method,"cash");
 assert.equal(record.payment_amount,13000);
 assert.equal(record.payment_received_by,"company");
 assert.equal(record.phone,base.phone);
 assert.equal(Object.hasOwn(record,"updated_at"),false,"database assigns the version");
});
test("unpaid order does not manufacture payment metadata",()=>{
 const {model}=setup();
 const record=model.serializeOrder({...model.readOrder(base),paid:false});
 assert.equal(record.paid,false);
 assert.ok(!Object.hasOwn(record,"payment_method"));
 assert.ok(!Object.hasOwn(record,"paid_at"));
});
test("road is optional for legacy and new orders and totals use exact kopecks",()=>{
 const {model}=setup();
 const legacy=model.readOrder(base);
 assert.equal(legacy.travelAmount,0);
 assert.equal(legacy.travelAmountKnown,false);
 assert.equal(tripMinutes({...legacy,address:"село Гизель"}),60);
 assert.equal(legacy.travelTaken,null);
 assert.equal(orderCustomerTotal(legacy),12000);
 for(const empty of [null,undefined,""])assert.equal(travelAmount(empty),0);
 for(const invalid of [-1,1.001,Infinity,"abc",true,10000001])assert.equal(travelAmount(invalid),null);
 assert.equal(orderCustomerTotal({price:"10000.10",travelAmount:"1000.20"}),11000.3);
 assert.equal(payableOrderTotal({price:10000,travelAmount:1000}),11000);
 assert.equal(payableOrderTotal({price:0,travelAmount:1000}),null);
 assert.equal(payableOrderTotal({price:1,travelAmount:10000000}),null);
 const draft=model.serializeOrder({...legacy,price:null,travelAmount:500});
 assert.equal(draft.price,null);
 assert.equal(draft.travel_amount,500);
 assert.equal(draft.paid,false);
 assert.equal(Object.hasOwn(draft,"payment_amount"),false);
 assert.throws(()=>model.serializeOrder({...legacy,travelAmount:10000000}),/вместе с дорогой/);
});
for(const [fare,minutes,earliest] of [
 [0,40,"14:40"],[500,60,"15:00"],[1000,120,"16:00"],[2000,180,"17:00"],[5000,240,"18:00"]
]){
 test(`road tariff ${fare} ₽ survives order round-trip and allows arrival at ${earliest}`,()=>{
  const {model}=setup();
  const date="2027-01-10";
  const previous=model.readOrder({...base,appointment_date:date,appointment_time:"11:00:00",
    floor_loops:0,travel_amount:fare});
  const pricing={...businessDefaults.pricing,cityFare:fare,outsideFare:fare};
  assert.equal(validate("pricing",pricing),true);
  assert.equal(previous.travelAmount,fare);
  for(const address of ["Владикавказ, ул. Ардонская","село Гизель"]){
    const quoted=estimateTravel(12000,isOutOfTown(address),pricing);
    assert.equal(quoted,fare);
    assert.equal(estimateTravel(20000,isOutOfTown(address),pricing),0);
    const draft={...previous,id:"112",address,radiators:2,floorLoops:0,time:earliest,travelAmount:quoted};
    const stored=model.serializeOrder(draft);
    assert.equal(stored.travel_amount,fare);
    const restored=model.readOrder({...stored,id:draft.id});
    assert.equal(restored.travelAmount,fare);
    assert.equal(restored.travelAmountKnown,true);
    assert.equal(orderCustomerTotal(restored),12000+fare);
    assert.equal(payableOrderTotal(restored),12000+fare);
    assert.equal(tripMinutes(restored),minutes);
    const schedule=analyzeDay([previous],date,restored);
    assert.equal(schedule.earliest,earliest);
    assert.equal(schedule.check(earliest).available,true);
  }
 });
}
test("cancellation with a positive road amount requires an explicit outcome",()=>{
 const {model}=setup();
 const order={...model.readOrder(base),travelAmount:900,status:"Отменён"};
 assert.throws(()=>model.serializeOrder(order),/состоялась ли поездка/);
 for(const travelTaken of [false,true]){
   const row=model.serializeOrder({...order,travelTaken});
   assert.equal(row.travel_amount,900);
   assert.equal(row.travel_taken,travelTaken);
   assert.equal(model.readOrder(row).travelTaken,travelTaken);
 }
 assert.equal(model.serializeOrder({...order,status:"В работе",travelTaken:true}).travel_taken,null);
 assert.equal(model.serializeOrder({...order,travelAmount:0,travelTaken:true}).travel_taken,null);
});
test("unsupported status falls back to confirmed booking",()=>{
 const {model}=setup();
 const record=model.serializeOrder({...model.readOrder(base),status:"неизвестный"});
 assert.equal(record.status,"Записан");
});
test("only confirmed order statuses are exposed; lead statuses stay separate",()=>{
 const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
 const master=fs.readFileSync(path.join(__dirname,"..","master-ui.js"),"utf8");
 const filters=fs.readFileSync(path.join(__dirname,"..","money-workspace.js"),"utf8");
 const desktop=fs.readFileSync(path.join(__dirname,"..","redesign.js"),"utf8");
 const migration=fs.readFileSync(path.join(__dirname,"..","sql/011-retire-unused-new-order-status.sql"),"utf8");
 assert.deepEqual(STATUSES,["Записан","В работе","Выполнен","Отменён"]);
 assert.doesNotMatch(html,/<option>Новый<\/option>/);
 assert.doesNotMatch(html,/const STATUSES\s*=\s*\["Новый"/);
 assert.doesNotMatch(filters,/\["Новый","Новые"\]/);
 assert.match(filters,/\["all","Все"\],\["Записан","Записаны"\]/);
 assert.doesNotMatch(desktop,/\["Новый","Новый"\]/);
 assert.doesNotMatch(master,/status==="Новый"/);
 assert.match(migration,/ALTER COLUMN status SET DEFAULT 'Записан'/);
 assert.match(migration,/CHECK \(status IN \('Записан', 'В работе', 'Выполнен', 'Отменён'\)\)/);
 assert.match(migration,/current_status = 'Записан'/);
});
test("active slot conflict is found only for same master and time",()=>{
 const orders=[
  {id:"1",date:"2026-11-15",time:"12:00",master:"Рауль",status:"Записан"},
  {id:"2",date:"2026-11-15",time:"13:00",master:"Рауль",status:"Отменён"},
  {id:"3",date:"2026-11-15",time:"12:00",master:"Олег",status:"Записан"}
 ];
 const {model}=setup({orders});
 assert.equal(model.hasConflict("2026-11-15","12:00","рауль",null),true);
 assert.equal(model.hasConflict("2026-11-15","12:00","рауль","1"),false);
 assert.equal(model.hasConflict("2026-11-15","13:00","Рауль",null),false);
});
test("finance history survives a missing paid flag and a voided ledger entry",()=>{
 const order={id:"1",paid:false,price:10000};
 const {model}=setup({operations:[{order_id:"1",voided_at:"2026-11-16T12:00:00Z"}]});
 assert.equal(model.orderHasFinancialHistory(order),true);
 assert.equal(model.orderHasFinancialHistory({id:"3",paid:false}),false);
 for(const record of [{paid:true},{paymentMethod:"cash"},{paymentAmount:12000},
  {paymentReceivedBy:"master"},{paidAt:"2026-11-16T12:00:00Z"},{paidBy:"owner1"}])
  assert.equal(model.orderHasFinancialHistory({id:"3",paid:false,...record}),true,Object.keys(record)[0]);
});
test("editing an existing order sends PATCH then refreshes",async()=>{
 const original={...base,createdAt:base.created_at,date:"2026-11-15",time:"12:00"};
 const {model,calls,reloads}=setup({orders:[original]});
 await model.persistOrder({...model.readOrder(base),id:"111"});
 assert.equal(calls.length,1);
 assert.equal(calls[0][1],"PATCH");
 assert.equal(calls[0][0],"rabota_orders?id=eq.111&updated_at=eq."+encodeURIComponent(base.updated_at));
 assert.equal(reloads(),1);
});
test("creating a new order sends POST then refreshes",async()=>{
 const {model,calls,reloads}=setup();
 await model.persistOrder({...model.readOrder(base),id:null});
 assert.equal(calls[0][0],"rabota_orders");
 assert.equal(calls[0][1],"POST");
 assert.equal(reloads(),1);
});
test("database failure preserves old behavior: no success refresh",async()=>{
 const {model,reloads}=setup({onRequest:async()=>{throw Error("DB unavailable");}});
 await assert.rejects(model.persistOrder({...model.readOrder(base),id:null}),/Сохранение заказа не подтверждено/);
 assert.equal(reloads(),0);
});
test("index references module before inline application and keeps adapters",()=>{
 const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
 const script=html.match(/src="\/order-model\.js\?v=[^"]+"/);
 assert.ok(script);
 assert.ok(script.index<
   html.indexOf("const orderModel=window.__rdCreateOrdersModel"));
 for (const method of ["readOrder","persistOrder","hasConflict","orderHasFinancialHistory"])
   assert.ok(html.includes("orderModel."+method+"("),method);
 const inline=html.split("<script>\n").at(-1).split("</script>")[0];
 assert.doesNotThrow(()=>new Function(inline));
});
