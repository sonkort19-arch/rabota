"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {
  analyzeDay,createSchedule,format,minute,quantity,appointmentMinute,travelMinutes,transitionMinutes,workMinutes
}=require("../booking-timeline.js");
const {defaults:{schedule}}=require("../modules/business-settings.js");
const date="2026-12-12";
const job=(overrides={})=>({id:"job",date,time:"11:00",master:"Рауль",assignedUserId:"ra",
  status:"Записан",radiators:5,floorLoops:0,address:"Владикавказ",...overrides});
const draft=(radiators,floorLoops=0,extra={})=>({master:"Рауль",assignedUserId:"ra",
  radiators,floorLoops,address:"Владикавказ",...extra});

test("10 radiators occupy 5 h 5 min and leave one 40-minute trip to the next city job",()=>{
  const selected=analyzeDay([],date,draft(10)).check("11:00");
  assert.equal(selected.duration,305);
  assert.equal(format(selected.end),"16:05");
  assert.equal(selected.next,"16:45");
  const next=analyzeDay([job({radiators:10})],date,draft(1));
  assert.equal(next.level,"light");
  assert.equal(next.earliest,"16:45");
  assert.equal(next.check("16:44").conflict,true);
  assert.equal(next.check("16:45").available,true);
});

test("15 radiators and 2 loops fit at opening; no later arrival within 18:00",()=>{
  const selected=analyzeDay([],date,draft(15,2)).check("11:00");
  assert.equal(selected.duration,450);
  assert.equal(format(selected.end),"18:30");
  assert.equal(selected.available,true);
  assert.equal(selected.next,null);
  assert.equal(analyzeDay([job({radiators:15,floorLoops:2})],date,draft(1)).level,"full");
});

test("last arrival and closing are inclusive and manual errors suggest a real time",()=>{
  const allowed=analyzeDay([],date,draft(2)).check("18:00");
  assert.equal(allowed.available,true);
  assert.equal(format(allowed.end),"19:45");
  const over=analyzeDay([],date,draft(3)).check("18:00");
  assert.equal(over.available,false);
  assert.equal(over.afterClosing,true);
  assert.equal(over.arrivalOutsideHours,false);
  assert.equal(format(over.end),"20:10");
  assert.equal(over.alternative,"11:00");
  assert.equal(analyzeDay([],date,draft(1)).check("18:01").arrivalOutsideHours,true);
  assert.equal(analyzeDay([],date,draft(1)).check("10:59").arrivalOutsideHours,true);
  const rules={...schedule,packMinutes:45};
  const atClose=analyzeDay([],date,draft(2),{rules}).check("18:00");
  assert.equal(format(atClose.end),"20:00");
  assert.equal(atClose.available,true);
});

test("5 radiators leave a starting time of 14:40 for a 10-radiator city job",()=>{
  const offer=analyzeDay([job()],date,draft(10));
  assert.equal(offer.level,"light");
  assert.equal(offer.earliest,"14:40");
  assert.equal(format(offer.check("14:40").end),"19:45");
  assert.equal(offer.check("14:30").alternative,"14:40");
  const outskirts=analyzeDay([job()],date,draft(10,0,{address:"село Гизель"}));
  assert.equal(outskirts.level,"full");
  assert.equal(outskirts.available,false);
});

test("a gap must fit the work and one trip on each side of an inserted job",()=>{
  const schedule=analyzeDay([
    job({radiators:2}),job({id:"next",time:"15:30",radiators:2})
  ],date,draft(1));
  assert.equal(schedule.earliest,"13:25");
  assert.deepEqual(schedule.windows[0],{start:805,end:810});
  assert.equal(schedule.check("13:31").overlap.id,"next");
  assert.equal(schedule.check("13:25").next,"17:55");
  const bothRural=analyzeDay([job({address:"Ардон",radiators:2})],date,draft(1,0,{address:"с. Гизель"}));
  assert.equal(bothRural.earliest,"13:45");
  assert.equal(transitionMinutes("Владикавказ, Ардонская 196","с. Гизель"),60);
  assert.equal(transitionMinutes("с. Гизель","с. Гизель"),60);
  assert.equal(travelMinutes("ул. Ардонская"),40);
});

test("master changes, edits and draft changes never add a reservation to other days",()=>{
  const source=Object.freeze([Object.freeze(job())]);
  const raul=createSchedule(source,draft(18));
  assert.equal(raul.day(date).available,false);
  assert.equal(raul.day("2026-12-13").earliest,"11:00");
  assert.equal(raul.day("2026-12-14").earliest,"11:00");
  assert.strictEqual(raul.day(date),raul.day(date));
  assert.equal(createSchedule(source,draft(18,0,{master:"Вадим",assignedUserId:"va"})).day(date).earliest,"11:00");
  assert.equal(createSchedule(source,draft(18),{excludeId:"job"}).day(date).earliest,"11:00");
  assert.equal(source.length,1);
});

test("completed work leaves the timeline while the preexisting exact-start constraint remains",()=>{
  const complete=analyzeDay([job({status:"Выполнен",radiators:30}),job({status:"Отменён",time:"11:01"})],
    date,draft(1));
  assert.equal(complete.level,"completed");
  assert.equal(complete.available,true);
  assert.equal(complete.earliest,"11:01");
  assert.equal(complete.check("11:00").exactConflict,true);
  assert.equal(complete.check("11:01").available,true);
  assert.equal(complete.workMinutes,0);
  assert.equal(complete.travelMinutes,0);
  assert.match(complete.label,/Можно записать с 11:01/);
});

test("general workload uses the temporary configurable volume; persisted single-service counts are supported",()=>{
  const general=analyzeDay([],date,draft(10,""),{rules:{...schedule,generalRadiators:3}});
  assert.equal(general.general,true);
  assert.equal(general.duration,130);
  assert.equal(analyzeDay([],date,draft(10,""),{existingOrder:true}).duration,305);
  assert.equal(workMinutes({floorLoops:5}),105);
  assert.equal(workMinutes({}),235);
  assert.equal(quantity(""),null);
  assert.equal(minute("18:00:00"),1080);
  assert.equal(appointmentMinute("2026-02-30","11:00"),null);
});

test("prior-day overruns, missing appointment times, and later existing closing are visible",()=>{
  const prior=job({date:"2026-12-11",time:"22:00",radiators:32});
  const day=analyzeDay([prior],date,draft(1));
  assert.equal(day.earliest,"12:55");
  assert.equal(day.blocks[0].offsetMinutes,-1440);
  assert.equal(day.check("12:54").overlap.id,"job");
  const missing=analyzeDay([job({time:""})],date,draft(1));
  assert.equal(missing.incomplete,true);
  assert.equal(missing.level,"full");
  assert.equal(missing.check("12:00").available,false);
  const late=analyzeDay([job({time:"18:00",radiators:3})],date,draft(1));
  assert.equal(late.existingOverrun,true);
  assert.equal(late.level,"full");
  assert.equal(late.earliest,"11:00");
});

test("overlapping legacy jobs retain the longer transition out of town",()=>{
  const offer=analyzeDay([
    job({radiators:2,address:"Ардон"}),job({id:"city",time:"11:05",radiators:2})
  ],date,draft(1));
  assert.equal(offer.earliest,"13:45");
  assert.equal(offer.check("13:40").overlap.id,"job");
});
