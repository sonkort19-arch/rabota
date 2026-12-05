"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const core=require("../quick-slots.js");
const source=fs.readFileSync(path.join(__dirname,"../order-availability.js"),"utf8");
const calendarSource=fs.readFileSync(path.join(__dirname,"../calendar-model.js"),"utf8");

function availability(rows) {
  const window={};
  const elements=new Map();
  const document={
    getElementById(id){
      if(!elements.has(id))elements.set(id,{addEventListener(){}});
      return elements.get(id);
    }
  };
  // Load the shared calendar dependency just as the browser does before the editor.
  vm.runInNewContext(calendarSource,{window,Date,Intl,console});
  vm.runInNewContext(source,{window,document,Date,Intl,console});
  const api=window.__rdOrderAvailability;
  assert.ok(api,"Existing editor availability module is available");
  api.refresh(rows);
  return api;
}
// Test full candidate set: UI mode deliberately lists free slots before tight ones.
const slotTest=(api,masters,now,limit=1000)=>core.candidateSlots({
  masters,now:new Date(now),limit,
  checkTime:(time,date,master)=>api.checkTime(time,date,master)
});
// Тестовые даты всегда в будущем: availability не предлагает записи в прошедшие дни.
const futureYear=new Date().getUTCFullYear()+2;
const date0=futureYear+"-11-10",date1=futureYear+"-11-11",date2=futureYear+"-11-12";
test("Moscow clock not device timezone; excludes already-started and imminent slots",()=>{
  const now=new Date("2026-11-09T06:50:00Z"); // 09:50 Moscow
  assert.deepEqual(core.moscowClock(now),{today:"2026-11-09",minutes:590});
  const result=slotTest(availability([]),["Рауль"],now.toISOString());
  assert.equal(result[0].date,"2026-11-09");
  assert.equal(result[0].time,"15:00");
  assert.ok(!result.some(s=>s.date==="2026-11-09"&&s.time==="10:00"));
  assert.equal(core.addDay("2026-12-31",1),"2027-01-01");
});
test("Two or more orders in a day do not block distinct times",()=>{
  const api=availability([
    {date:date0,time:"10:00",master:"Рауль",status:"Записан"},
    {date:date0,time:"15:00",master:"Рауль",status:"В работе"}
  ]);
  const found=slotTest(api,["Рауль"],date0+"T05:00:00Z");
  assert.ok(found.some(x=>x.date===date0&&x.time==="18:00"&&x.tight));
  assert.equal(api.checkTime("18:00",date0,"Рауль"),"tight");
});
test("200-minute gap, exact collision, unknown time and canceled orders",()=>{
  const api=availability([
    {date:date0,time:"15:00",master:"Рауль",status:"Записан"},
    {date:date1,time:"",master:"Рауль",status:"Новый"},
    {date:date2,time:"10:00",master:"Рауль",status:"Отменён"}
  ]);
  assert.equal(api.checkTime("15:00",date0,"Рауль"),"busy");
  assert.equal(api.checkTime("18:00",date0,"Рауль"),"tight");
  assert.equal(api.checkTime("10:00",date0,"Рауль"),"available");
  assert.equal(api.checkTime("10:00",date1,"Рауль"),"unknown");
  assert.equal(api.checkTime("10:00",date2,"Рауль"),"available");
  const found=slotTest(api,["Рауль"],date0+"T05:00:00Z");
  assert.ok(found.some(s=>s.date===date0&&s.time==="10:00"));
  assert.ok(found.some(s=>s.date===date0&&s.time==="18:00"&&s.tight));
  assert.ok(!found.some(s=>s.date===date1));
});
test("Two different masters can book the same time; names deduplicate case-insensitively",()=>{
  const api=availability([
    {date:date0,time:"10:00",master:"Рауль",status:"Записан"}
  ]);
  assert.equal(api.checkTime("10:00",date0,"Рауль"),"busy");
  assert.equal(api.checkTime("10:00",date0,"Олег"),"available");
  const found=slotTest(api,["Рауль","Олег","ОЛЕГ"],date0+"T05:00:00Z");
  assert.equal(found.filter(s=>s.date===date0&&s.time==="10:00").length,1);
  assert.equal(found.find(s=>s.date===date0&&s.time==="10:00").master,"Олег");
});
test("new booking snapshot replaces index and preserves per-master date and time scope",()=>{
  const api=availability([
    {id:"a",date:date0,time:"",master:"  РАУЛЬ ",status:"Записан"},
    {id:"b",date:date0,time:"15:00",master:"Рауль",status:"В работе"}
  ]);
  assert.equal(api.checkTime("15:00",date0,"рауль"),"busy");
  assert.equal(api.checkTime("18:00",date0,"рауль"),"unknown");
  assert.equal(api.checkTime("15:00",date1,"Рауль"),"available");
  api.inspect(date0,"рауль").all.length=0;
  assert.equal(api.checkTime("15:00",date0,"Рауль"),"busy");
  api.refresh([{id:"b",date:date0,time:"15:00",master:"Рауль",status:"Отменён"}]);
  assert.equal(api.checkTime("15:00",date0,"Рауль"),"available");
});
test("Quick selection fills unsaved order and refreshes before display/selection",()=>{
  const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
  const redesign=fs.readFileSync(path.join(__dirname,"../redesign.js"),"utf8");
  const read=html.slice(html.indexOf("window.__rdQuickSlotsRead=async"),html.indexOf("window.__rdQuickSlotFill="));
  assert.ok(read.includes("await Promise.all([loadOrderData(),readAssignableMasters()]);"));
  assert.ok(html.includes('dbRequest("rpc/rabota_assignable_masters","GET"'));
  assert.ok(!read.includes("reloadOrders"));
  assert.ok(html.includes("window.__rdQuickSlotFill="));
  assert.ok(html.includes("window.__rdCalendarUtils.canPrefillSlot("));
  assert.ok(html.includes("window.__rdOrderAvailability?.checkTime(slotTime,slotDate,slotMaster)"));
  assert.ok(html.includes("openForm();"));
  assert.match(html,/src="\/quick-slots\.js\?v=[^"]+"/);
  assert.match(html,/src="\/modules\/dashboard\.js\?v=[^"]+"/);
  assert.ok(redesign.includes("window.__rdCreateDashboardView({"));
  assert.ok(redesign.includes("rd-cal-slots"));
  assert.ok(redesign.includes("rd-orders-quick-slots"));
});

test("Exact start time still blocked with four existing bookings, even for small orders",()=>{
  const date=date0;
  const rows=[
    {date,time:"07:00",master:"Рауль",status:"Записан"},
    {date,time:"09:00",master:"Рауль",status:"В работе"},
    {date,time:"13:00",master:"Рауль",status:"Записан"},
    {date,time:"16:00",master:"Рауль",status:"Записан"}
  ];
  const api=availability(rows);
  assert.equal(api.checkTime("13:00",date,"Рауль"),"busy");
  assert.equal(api.checkTime("18:00",date,"Рауль"),"tight");
  assert.equal(api.checkTime("23:00",date,"Рауль"),"available");
});

test("Exact occupied time wins even if another booking is within 200 minutes",()=>{
  const date=date1;
  const api=availability([
    {date,time:"10:00",master:"Рауль",status:"Записан"},
    {date,time:"13:00",master:"Рауль",status:"Записан"},
    {date,time:"15:00",master:"Рауль",status:"Записан"}
  ]);
  assert.equal(api.checkTime("13:00",date,"Рауль"),"busy");
  assert.equal(api.checkTime("15:00",date,"Рауль"),"busy");
  assert.equal(api.checkTime("18:00",date,"Рауль"),"tight");
  const found=slotTest(api,["Рауль"],date1+"T05:00:00Z");
  assert.ok(!found.some(item=>item.date===date&&item.time==="15:00"),
    "must not offer occupied exact start even if there is a nearby booking");
  assert.ok(found.some(item=>item.date===date&&item.time==="18:00"&&item.tight));
});
