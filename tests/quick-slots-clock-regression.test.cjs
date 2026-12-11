"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {defaults}=require("../modules/business-settings.js");
const {candidateSlots,inspectDay,moscowClock,createPlanner}=require("../quick-slots.js");

const day="2026-11-15",next="2026-11-16";
const morning=new Date(day+"T05:00:00Z");
const snapshot={masters:["Рауль"],orders:[]};

test("suggestions use the Moscow date and become available the next morning after closing",()=>{
  const now=new Date(day+"T20:50:00Z");
  assert.deepEqual(moscowClock(now),{today:day,minutes:23*60+50});
  assert.deepEqual(candidateSlots({...snapshot,now,horizon:2}),[{date:next,time:"11:00",master:"Рауль"}]);
});

test("configured slots preserve the twenty-minute cutoff across Moscow midnight",()=>{
  const now=new Date(day+"T20:50:00Z");
  const rules={...defaults.schedule,start:"00:10",end:"23:59"};
  const planner=createPlanner({...snapshot,now,rules});
  assert.equal(planner.check({date:next,time:"00:10",master:"Рауль"}),false);
  assert.equal(planner.check({date:next,time:"00:11",master:"Рауль"}),true);
  assert.deepEqual(planner.forDate(next,"Рауль"),[{date:next,time:"00:11",master:"Рауль"}]);
});

test("master names are deduplicated case-insensitively and ties use Cyrillic name order",()=>{
  const slots=candidateSlots({masters:[" Рауль ","рауль","АЛАН","Алан",""],orders:[],now:morning,horizon:1});
  assert.deepEqual(slots.map(slot=>slot.master),["АЛАН","Рауль"]);
});

test("selected day applies cutoff to the minute and never offers unknown or past times",()=>{
  const now=new Date(day+"T11:45:00Z"); // 14:45 Moscow
  assert.deepEqual(inspectDay({...snapshot,date:day,now}),[{date:day,time:"15:06",master:"Рауль"}]);
  assert.deepEqual(inspectDay({...snapshot,date:"2026-11-14",now}),[]);
  assert.deepEqual(inspectDay({...snapshot,date:"2026-11-31",now}),[]);
  assert.deepEqual(inspectDay({...snapshot,date:day,now,orders:[{date:day,time:"",master:"Рауль",status:"Записан"}]}),[]);
});
