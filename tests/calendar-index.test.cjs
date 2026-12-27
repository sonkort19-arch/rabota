"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const timeline=require("../booking-timeline.js");
const {createCalendar}=require("../calendar-load.js");
const {createCalendarModule}=require("../calendar-model.js");
const {createPlanner}=require("../quick-slots.js");

const date="2026-12-11";
const first={master:"Мастер",assignedUserId:"worker-1"};
const second={master:"МАСТЕР",assignedUserId:"worker-2"};
const visit=(id,changes={})=>({...first,id,date,time:"11:00",radiators:1,floorLoops:0,status:"Записан",...changes});

function compareResults(left,right){
  const {check:a,...x}=left,{check:b,...y}=right;
  assert.deepEqual(x,y);
  for(const time of ["11:00","13:00","15:30","18:00",left.earliest])assert.deepEqual(a(time),b(time));
}

test("one-pass dispatch matches single-master selection for IDs, legacy names, aliases and unassigned jobs",()=>{
  const rows=[
    visit(1,{master:"Старое имя"}),
    visit(2,{...second,time:"13:00"}),
    visit(3,{master:"  маСТер ",assignedUserId:null,time:"13:00",serviceType:"diagnostic"}),
    visit(4,{...second,status:"Отменён"}),
    visit(5,{master:"",assignedUserId:null}),
    visit(6,{status:"Выполнен",time:"16:00"}),
    visit(7,{date:"2026-12-10",time:"23:00",radiators:40}),
    visit(8,{...second,time:""})
  ];
  const drafts=[first,second,{master:"мастер"},{master:"Старое имя"},{},{assignedUserId:"worker-2"}];
  const grouped=timeline.createSchedules(rows,drafts);
  for(const [i,draft] of drafts.entries()){
    compareResults(grouped[i].day(date),timeline.createSchedule(rows,draft).day(date));
  }
  assert.equal(grouped[0].day(date).activeCount,2);
  assert.equal(grouped[1].day(date).activeCount,3);
  assert.equal(grouped[0].day(date).check("16:00").exactConflict,true);
  assert.equal(createCalendar(rows,{masters:[first,second],countAllOrders:true}).day(date).activeCount,5);
});

test("calendar and quick slots normalize an unassigned row name at most once per snapshot with explicit roster",()=>{
  let reads=0;
  const rows=Array.from({length:250},(_,i)=>visit(i,{assignedUserId:null}));
  rows.forEach((row,i)=>Object.defineProperty(row,"master",{get(){reads++;return " МАСТЕР "+(i%10)+" ";}}));
  const masters=Array.from({length:50},(_,i)=>({master:"Мастер "+i,assignedUserId:"worker-"+i}));
  const calendar=createCalendar(rows,{masters});
  assert.equal(calendar.day(date).activeCount,250);
  assert.equal(reads,rows.length);
  const planner=createPlanner({masters:masters.map(x=>x.master),masterRefs:masters,orders:rows,now:new Date(date+"T03:00:00Z")});
  assert.equal(planner.day(date,"Мастер 2").activeCount,25);
  assert.equal(planner.day(date,"Мастер 30").activeCount,0);
  assert.equal(reads,2*rows.length);
});

test("draft edits reuse visits, keep the original service check, and recompute route and duration",()=>{
  let reads=0;
  const original=visit(1,{serviceType:"diagnostic"});
  const other=visit(2,{time:"13:00",travelAmount:500});
  const rows=[original,{...other,get date(){reads++;return date;}}];
  const prepare=timeline.prepareDraft(rows,first,{excludeId:1});
  const before=reads;
  for(const changes of [{},{radiators:4},{serviceType:"diagnostic"},{address:"с. Гизель"},{travelAmount:1000}]){
    const draft={...first,radiators:1,floorLoops:0,...changes};
    compareResults(prepare(draft).day(date),timeline.analyzeDay([original,other],date,draft,{excludeId:1}));
  }
  assert.equal(reads,before);
  assert.equal(prepare(first).day(date).check("13:00").blocking,true);
  assert.equal(prepare(first).day(date).check("11:00").exactConflict,false);
});

test("day lookup retains cancelled rows and rejects stale source, revision and reset",()=>{
  const node=()=>({dataset:{},replaceChildren(){},append(){},setAttribute(){},addEventListener(){}});
  let rows=[visit(1),visit(2,{status:"Отменён"}),visit(3,{date:"2026-12-12"})],revision=0;
  const calendar=createCalendarModule({
    elements:{calendarDate:node(),weekDays:node(),ordersWeekDays:node(),ordersDayDateLabel:node()},
    make:node,getOrders:()=>rows,getOrdersRevision:()=>revision,getSelectedDate:()=>date,setSelectedDate(){},
    getCurrentRole:()=>"owner",getCurrentTab:()=>"calendar",setCurrentTab(){},render(){}
  });
  assert.equal(calendar.ordersForDay(date),null);
  calendar.renderCalendar();
  assert.deepEqual(calendar.ordersForDay(date),rows.slice(0,2));
  calendar.ordersForDay(date).reverse();
  assert.deepEqual(calendar.ordersForDay(date),rows.slice(0,2));
  assert.deepEqual(calendar.ordersForDay("2026-12-13"),[]);
  revision++;
  assert.equal(calendar.ordersForDay(date),null);
  calendar.renderCalendar();
  rows=[visit(4)];
  assert.equal(calendar.ordersForDay(date),null);
  calendar.renderCalendar();
  assert.deepEqual(calendar.ordersForDay(date),rows);
  calendar.reset();
  assert.equal(calendar.ordersForDay(date),null);
});

test("browsing years of dates evicts old calculations but retains bookings and conflicts",()=>{
  const plan=timeline.createSchedule([visit(1),visit(2,{status:"Выполнен",time:"16:00"})],first);
  const initial=plan.day(date);
  assert.equal(plan.day(date),initial);
  for(let i=1;i<=400;i++)plan.day(new Date(Date.UTC(2026,11,11+i)).toISOString().slice(0,10));
  const revisited=plan.day(date);
  assert.notEqual(revisited,initial);
  compareResults(revisited,initial);
  assert.equal(revisited.check("11:00").exactConflict,true);
  assert.equal(revisited.check("16:00").exactConflict,true);
});
