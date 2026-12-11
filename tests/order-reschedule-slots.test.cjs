"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {rescheduleSlots,rescheduleTimeState,rescheduleTimeCheck}=require("../quick-slots.js");

const now=new Date("2026-11-25T05:00:00Z");
const move={id:"moving",date:"2026-11-25",time:"15:00",status:"Записан",
  master:"Рауль",assignedUserId:"raul",radiators:4,floorLoops:2,address:"Владикавказ"};
const booking=fields=>({...move,id:"other",...fields});
const times=slots=>slots.map(({date,time})=>date+" "+time);
const state=(date,time,orders=[],order=move)=>rescheduleTimeState({date,time,orders,order,now});

test("returns three exact choices for the selected master and recommends the first",()=>{
  const slots=rescheduleSlots({order:move,now,orders:[
    move,
    booking({time:"11:00"}),
    booking({id:"other-master",time:"14:35",assignedUserId:"second-master"}),
    booking({id:"canceled",time:"14:35",status:"Отменён"})
  ]});
  assert.deepEqual(times(slots),["2026-11-25 14:35","2026-11-26 11:00","2026-11-27 11:00"]);
  assert.deepEqual(slots.map(slot=>slot.recommended),[true,false,false]);
});

test("excludes the order being moved from occupancy without suggesting the unchanged time",()=>{
  assert.equal(state(move.date,"14:45",[move]),"available");
  assert.equal(state(move.date,move.time,[move]),"same");
  assert.equal(state(move.date,"15:15",[move]),"available");
  const orders=[booking({time:"11:25"})];
  assert.equal(rescheduleSlots({order:move,orders,now,date:move.date})[0].time,"15:01");
});

test("checks work spilling beyond midnight and the drive to the next appointment",()=>{
  const yearEnd="2026-12-31",newYear="2027-01-01";
  const late=booking({date:yearEnd,time:"23:00",radiators:26,floorLoops:0});
  assert.equal(state(newYear,"11:24",[late]),"busy");
  assert.equal(state(newYear,"11:25",[late]),"available");
});

test("heating circuits and both addresses affect the exact transfer boundary",()=>{
  const outside={...move,address:"Беслан",radiators:2,floorLoops:3};
  const earlier=booking({time:"10:00",address:"Владикавказ",radiators:2,floorLoops:3});
  assert.equal(state(move.date,"13:14",[earlier],outside),"busy");
  assert.equal(state(move.date,"13:15",[earlier],outside),"available");
  assert.equal(state(move.date,"11:00",[booking({time:"14:14"})],outside),"busy");
  assert.equal(state(move.date,"11:00",[booking({time:"14:15"})],outside),"available");
});

test("reschedule uses the saved destination fare on both sides of the work",()=>{
  const order={...move,travelAmount:2000};
  const earlier=booking({radiators:5,floorLoops:0,time:"11:00",travelAmount:0});
  assert.equal(state(move.date,"16:59",[earlier],order),"busy");
  assert.equal(state(move.date,"17:00",[earlier],order),"available");
  const later=booking({time:"15:55",travelAmount:1000});
  assert.equal(state(move.date,"11:00",[later],order),"available");
  assert.equal(state(move.date,"11:01",[later],order),"busy");
});

test("completed work keeps only the timestamp protected by the existing server constraint",()=>{
  const unknown=booking({time:"11:00",address:"село Фиагдон",radiators:null,floorLoops:0});
  assert.equal(state(move.date,"15:54",[unknown]),"busy");
  assert.equal(state(move.date,"15:55",[unknown]),"available");
  const completed={...unknown,status:"Выполнен"};
  assert.equal(state(move.date,"11:00",[completed]),"busy");
  assert.equal(state(move.date,"11:01",[completed]),"available");
});

test("legacy names are trimmed and matched case-insensitively while IDs win over names",()=>{
  assert.equal(state(move.date,"11:00",[booking({time:"11:00",master:" РаУЛь ",assignedUserId:null})]),"busy");
  assert.equal(state(move.date,"11:00",[booking({time:"11:00",master:"Р. Алиев"})]),"busy");
  assert.equal(state(move.date,"11:00",[booking({time:"11:00",assignedUserId:"somebody-else"})]),"available");
  const order={...move,master:""};
  const orders=[booking({time:"11:00",master:""})];
  assert.equal(rescheduleSlots({order,orders,now})[0].time,"14:35");
});

test("manual validation reports past and workday boundaries without conflating them with overlap",()=>{
  const late=new Date("2026-11-25T20:50:00Z");
  const clockState=(date,time)=>rescheduleTimeState({date,time,now:late,order:move,orders:[]});
  assert.equal(clockState("2026-11-26","00:09"),"past");
  assert.equal(clockState("2026-11-26","00:11"),"outside");
  assert.equal(clockState("2026-11-31","10:00"),"unknown");
  assert.equal(clockState("2026-11-26","00:11:10"),"unknown");
  const date="2026-11-26",time="18:00";
  const visit={...move,radiators:3,floorLoops:0};
  const result=rescheduleTimeCheck({order:visit,orders:[],now,date,time});
  assert.equal(result.conflict,false);
  assert.equal(result.arrivalOutsideHours,false);
  assert.equal(result.afterClosing,true);
  assert.equal(result.alternative,"11:00");
});

test("a server-rejected minute is excluded from reschedule suggestions and unavailable for retry",()=>{
  const date="2026-12-30",unavailable=[{date,time:"11:00"}];
  const slots=rescheduleSlots({order:move,orders:[],now,date,unavailable});
  assert.deepEqual(times(slots),["2026-12-30 11:01"]);
  assert.equal(slots[0].recommended,true);
  assert.equal(rescheduleTimeState({order:move,orders:[],now,date,time:"11:00",unavailable}),"rejected");
  assert.equal(rescheduleTimeState({order:move,orders:[],now,date,time:"12:25",unavailable}),"available");
});
