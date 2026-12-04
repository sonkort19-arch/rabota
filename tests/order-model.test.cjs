"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {webcrypto}=require("node:crypto");
const {createOrdersModel,orderReference,orderPolicy,travelAmount,orderCustomerTotal,payableOrderTotal}=require("../order-model.js");
const {createWriteIntents}=require("../app-services.js");

const STATUSES=["Записан","В работе","Выполнен","Отменён"];
const base={
 id:"111",name:"Иван",phone:"+7 900 000 00 00",address:"Владикавказ",
 radiator_type:"Биметаллические",radiators:5,floor_loops:2,
 master:"Рауль",appointment_date:"2026-11-15",appointment_time:"12:00:00",
 price:"12000",status:"Записан",paid:false,details:"Условие",
 created_at:"2026-11-13T09:00:00Z",assigned_user_id:"master1",
 updated_at:"2026-11-13T09:00:00.123456+00:00"
};
function setup({orders=[],operations=[],getBookingGapMinutes,role="owner",actor="owner1",onRequest=async(path,method,data)=>
  [{id:method==="PATCH"?"111":data.id,created_by:"owner1"}]}={}){
 const calls=[];let reloads=0;
 const keys=new Map();
 const model=createOrdersModel({
   statuses:STATUSES,
   getCurrentUserId:()=>actor,getCurrentRole:()=>role,
   getOrders:()=>orders,
   getFinanceOperations:()=>operations,
   getBookingGapMinutes,
   writeIntents:createWriteIntents("test-order",{crypto:webcrypto,getStorage:()=>({
     getItem:key=>keys.get(key),setItem:(key,value)=>keys.set(key,value),removeItem:key=>keys.delete(key)
   })}),
   dbRequest:async(...args)=>{calls.push(args);return onRequest(...args);},
   reloadOrders:async()=>{reloads++;}
 });
 return {model,calls,reloads:()=>reloads};
}

test("close-visit confirmation reads the current schedule estimate and its exact edge",()=>{
  let gap=61;
  const orders=[{id:"nearby",date:"2026-11-15",time:"12:00",master:"Рауль",status:"Записан"}];
  const {model}=setup({orders,getBookingGapMinutes:()=>gap});
  assert.deepEqual(model.findTightBookings("2026-11-15","13:00","РАУЛЬ"),orders);
  gap=60;
  assert.deepEqual(model.findTightBookings("2026-11-15","13:00","Рауль"),[]);
  assert.deepEqual(setup({orders}).model.findTightBookings("2026-11-15","15:00","Рауль"),orders);
});

test("order reference uses assigned five-digit database number, never UUID",()=>{
  assert.equal(orderReference.code(1),"№00001");
  assert.equal(orderReference.code(46),"№00046");
  assert.equal(orderReference.code(1047),"№01047");
  assert.equal(orderReference.code(99999),"№99999");
  for(const bad of [null,undefined,"",0,-1,100000,"bad","9d202814-33aa-4fb6-8aa3-003284bcf2d1"])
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
test("tight booking warning uses strict 200-minute window",()=>{
 const orders=[
  {id:"1",date:"2026-11-15",time:"12:00",master:"Рауль",status:"Записан"},
  {id:"2",date:"2026-11-15",time:"15:19",master:"Рауль",status:"Записан"},
  {id:"3",date:"2026-11-15",time:"15:20",master:"Рауль",status:"Записан"},
  {id:"4",date:"2026-11-15",time:"12:30",master:"Рауль",status:"Отменён"}
 ];
 const {model}=setup({orders});
 assert.deepEqual(model.findTightBookings("2026-11-15","12:00","Рауль",null).map(x=>x.id),["1","2"]);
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
 for (const method of ["readOrder","persistOrder","hasConflict","findTightBookings","orderHasFinancialHistory"])
   assert.ok(html.includes("orderModel."+method+"("),method);
 const inline=html.split("<script>\n").at(-1).split("</script>")[0];
 assert.doesNotThrow(()=>new Function(inline));
});

test("one read policy guards all views, including unassigned and missing identity",()=>{
 const rows=[{id:"a",assignedUserId:"a"},{id:"b",assignedUserId:"b"},{id:"none"}];
 for(const role of ["owner","manager"])assert.deepEqual(orderPolicy.visibleOrders(rows,role,"actor"),rows);
 assert.deepEqual(orderPolicy.visibleOrders(rows,"master","a").map(o=>o.id),["a"]);
 assert.deepEqual(orderPolicy.visibleOrders(rows,"master",null),[]);
 assert.deepEqual(orderPolicy.visibleOrders(rows,null,"a"),[]);
 assert.equal(orderPolicy.canReadOrder(rows[1],"master","a"),false);
});
test("shared order view respects assignment and preserves configured calendar grouping",()=>{
 const rows=[
  {id:"open",assignedUserId:"a",date:"2026-12-04",time:"11:00",status:"Записан"},
  {id:"done",assignedUserId:"a",date:"2026-12-04",time:"09:00",status:"Выполнен"},
  {id:"cancel",assignedUserId:"a",date:"2026-12-04",time:"10:00",status:"Отменён"},
  {id:"foreign",assignedUserId:"b",date:"2026-12-04",time:"12:00",status:"В работе"}
 ];
 const options={tab:"calendar",date:"2026-12-04",unified:true,now:{date:"2026-12-04",minutes:600}};
 const ids=rows=>rows.map(o=>o.id);
 const owner=orderPolicy.selectOrderView(rows,{...options,role:"owner"});
 const manager=orderPolicy.selectOrderView(rows,{...options,role:"manager"});
 assert.deepEqual(manager,owner);
 assert.deepEqual(ids(owner.shown),["done","open","foreign"]);
 const master=orderPolicy.selectOrderView(rows,{...options,role:"master",userId:"a"});
 assert.deepEqual(ids(master.shown),["open"]);
 assert.deepEqual(ids(master.completedForDay),["done"]);
 assert.deepEqual(ids(master.cancelledForDay),["cancel"]);
 assert.deepEqual(ids(orderPolicy.selectOrderView(rows,{...options,role:"master",userId:"a",tab:"history"}).shown),["done"]);
 let clocks=[];
 const all=orderPolicy.selectOrderView(rows,{...options,role:"master",userId:"a",tab:"all",
   compareUpcoming:(a,b,date,minutes)=>{clocks.push([date,minutes]);return a.id.localeCompare(b.id);}});
 assert.deepEqual(ids(all.shown),["cancel","done","open"]);
 assert.ok(clocks.length>0&&clocks.every(([date,minutes])=>date==="2026-12-04"&&minutes===600));
 assert.equal(rows[0].id,"open","query never changes the source snapshot");
});
test("shared status entry preserves existing owner/manager versioned writes and master RPC",async()=>{
 for(const role of ["owner","manager"]){
  const f=setup({role});
  const order=f.model.readOrder(base);
  const result=await f.model.changeOrderStatus(order,"В работе");
  assert.equal(result.orderId,"111");
  assert.equal(f.calls[0][1],"PATCH");
  assert.match(f.calls[0][0],/updated_at=eq\./);
  assert.deepEqual(f.calls[0][2],{status:"В работе"});
  assert.equal(f.reloads(),1);
 }
 const f=setup({role:"master",actor:"master1",onRequest:async()=>({ok:true})});
 const order=f.model.readOrder(base);
 await f.model.changeOrderStatus(order,"В работе");
 await f.model.changeOrderStatus({...order,status:"В работе"},"Выполнен");
 assert.deepEqual(f.calls,[
  ["rpc/rabota_master_action","POST",{p_order_id:"111",p_action:"accept"}],
  ["rpc/rabota_master_action","POST",{p_order_id:"111",p_action:"complete"}]
 ]);
 assert.equal(f.reloads(),2);
});
test("shared status entry rejects foreign orders, forbidden master transitions and paid orders",async()=>{
 const f=setup({role:"master",actor:"master1"});
 const order=f.model.readOrder(base);
 await assert.rejects(f.model.changeOrderStatus({...order,assignedUserId:"other"},"В работе"),/Нет доступа/);
 await assert.rejects(f.model.changeOrderStatus(order,"Отменён"),/Недопустимый переход/);
 await assert.rejects(f.model.changeOrderStatus(order,"Выполнен"),/Недопустимый переход/);
 await assert.rejects(f.model.changeOrderStatus({...order,paid:true},"В работе"),/защищена/);
 assert.equal(f.calls.length,0);
});

test("booking picker and saving share conflict, unknown time and configured gap facts",()=>{
 const date="2026-12-04",master="Рауль";
 const rows=[
  {id:"near",date,master,time:"10:00",status:"Записан"},
  {id:"exact",date,master,time:"13:00",status:"Записан"},
  {id:"unknown",date,master,time:"25:99",status:"В работе"},
  {id:"cancel",date,master,time:"18:00",status:"Отменён"},
  {id:"foreign",date,master:"Другой",time:"18:00",status:"Записан"}
 ];
 const check=(time,options={})=>orderPolicy.inspectBooking(rows,{date,time,master,gap:200,...options});
 assert.equal(check("13:00").state,"busy","exact collision outranks unknown and nearby");
 assert.equal(check("13:00",{excludeId:"exact"}).state,"unknown");
 assert.equal(check("18:00",{excludeId:"unknown"}).state,"available");
 assert.equal(check("13:00",{excludeId:"exact",gap:180}).tight.length,0);
 assert.equal(check("13:00",{excludeId:"exact",gap:181}).tight[0].id,"near");
 assert.equal(check("99:99").state,"unknown");
 const {model}=setup({orders:rows});
 assert.equal(model.hasConflict(date,"13:00",master),check("13:00").conflict);
 assert.deepEqual(model.findTightBookings(date,"13:00",master),check("13:00").tight);
});
test("all views, status commands and slot suggestions share the model, not role-specific copies",()=>{
 const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
 const availability=fs.readFileSync(path.join(__dirname,"..","order-availability.js"),"utf8");
 assert.match(html,/const incoming=window\.__rdOrderPolicy\.visibleOrders\(items\.map\(readOrder\),currentRole,currentUser\?\.id\)/);
 assert.match(html,/card\.append\(bindPaymentAction\(btn,order\)\)/);
 assert.match(html,/payWrap\.append\(bindPaymentAction\(payment,order\)\)/);
 assert.match(availability,/return inspectBooking\(bookings,/);
 assert.doesNotMatch(availability,/const mins=value=>/);
});
