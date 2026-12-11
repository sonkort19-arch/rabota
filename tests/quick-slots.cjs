"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {candidateSlots,inspectDay,createPlanner,addDay}=require("../quick-slots.js");

const date="2026-11-10",now=new Date(date+"T05:00:00Z");
const draft={radiators:10,floorLoops:0,address:"ул. Тестовая"};
const order=(id,time,radiators,extra={})=>({id,date,time,radiators,floorLoops:0,master:"Рауль",status:"Записан",...extra});
const options={masters:["Рауль"],now,date,draft};

test("offers the exact earliest appointment for the actual draft volume and drive",()=>{
  const orders=[order("a","11:00",5)];
  assert.deepEqual(inspectDay({...options,orders}),[{date,time:"14:40",master:"Рауль"}]);
  assert.deepEqual(inspectDay({...options,orders,draft:{...draft,address:"село Гизель"}}),[]);
  assert.equal(addDay("2026-12-31",1),"2027-01-01");
});

test("offers a slot using the known destination fare even for an out-of-town address",()=>{
  const orders=[order("a","11:00",5)];
  const outside={...draft,address:"село Гизель"};
  assert.deepEqual(inspectDay({...options,orders,draft:{...outside,travelAmount:0}}).map(slot=>slot.time),["14:40"]);
  assert.deepEqual(inspectDay({...options,orders,draft:{...outside,travelAmount:500}}),[]);
  const later=order("later","13:00",2,{travelAmount:1000});
  assert.deepEqual(inspectDay({...options,orders:[later],draft:{...draft,radiators:1}}).map(slot=>slot.time),["15:25"]);
});

test("returns the earliest minute of each fitting gap and checks the later appointment",()=>{
  const orders=[order("a","13:00",2)];
  const small={...options,orders,draft:{...draft,radiators:1}};
  assert.deepEqual(inspectDay(small).map(s=>s.time),["11:00","15:25"]);
  const planner=createPlanner(small);
  assert.equal(planner.check({date,time:"11:00",master:"Рауль"}),true);
  assert.equal(planner.check({date,time:"11:01",master:"Рауль"}),false);
  assert.equal(planner.check({date,time:"15:24",master:"Рауль"}),false);
  assert.equal(planner.check({date,time:"15:25",master:"Рауль"}),true);
});

test("shares the eligible master identity and rechecks suggestions after refreshed orders",()=>{
  const available={...options,orders:[order("a","11:00",10,{master:"Старое имя",assignedUserId:"one"})],
    masters:["Рауль","Алан"],masterRefs:[{master:"Рауль",assignedUserId:"one"},{master:"Алан",assignedUserId:"two"}]};
  const candidate=candidateSlots({...available,limit:1})[0];
  assert.deepEqual(candidate,{date,time:"11:00",master:"Алан"});
  assert.equal(createPlanner(available).check(candidate),true);
  assert.equal(createPlanner({...available,orders:[...available.orders,order("b","11:00",1,{master:"Алан",assignedUserId:"two"})]}).check(candidate),false);
});

test("finished work releases capacity and canceled orders leave no hold",()=>{
  const orders=[order("a","11:00",10,{status:"Выполнен"}),order("b","11:01",10,{status:"Отменён"})];
  assert.deepEqual(inspectDay({...options,orders}),[{date,time:"11:01",master:"Рауль"}]);
});

test("quick selection opens the unsaved order form and reloads the schedule first",()=>{
  const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
  const source=fs.readFileSync(path.join(__dirname,"../quick-slots.js"),"utf8");
  const read=html.slice(html.indexOf("window.__rdQuickSlotsRead=async"),html.indexOf("window.__rdQuickSlotFill="));
  const choose=source.slice(source.indexOf("async function chooseSlot("),source.indexOf("async function book("));
  assert.match(read,/await Promise\.all\(\[loadOrderData\(\),readAssignableMasters\(\)\]\)/);
  assert.match(choose,/await readFresh\(\)/);
  assert.match(choose,/createPlanner\(data\)\.check\(slot\)/);
  assert.match(choose,/window\.__rdQuickSlotFill/);
  assert.match(html,/window\.__rdCalendarUtils\.canPrefillSlot/);
});
