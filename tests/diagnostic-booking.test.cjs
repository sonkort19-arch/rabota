"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {defaults:{schedule}}=require("../modules/business-settings.js");
const {workMinutes,analyzeDay,format,minute}=require("../booking-timeline.js");
const {createCalendar}=require("../calendar-load.js");
const {inspectDay,rescheduleSlots,rescheduleTimeCheck}=require("../quick-slots.js");
const date="2031-02-20",now=new Date(date+"T05:00:00Z");
const identity={master:"Мастер",assignedUserId:"m1"};
const visit={...identity,date,time:"11:00",status:"Записан",travelAmount:0};
const diagnostic={...visit,id:"d",serviceType:"diagnostic"};
const wash={...visit,id:"w",radiators:1,floorLoops:0};

test("a diagnostic visit skips all washing norms and can finish exactly at closing",()=>{
  const day=analyzeDay([],date,{...diagnostic,radiators:12,floorLoops:50,travelAmount:5000});
  assert.equal(day.general,false);
  assert.equal(day.duration,30);
  assert.deepEqual(day.windows,[{start:minute("11:00"),end:minute("19:30")}]);
  assert.equal(day.check("10:59").blocking,true);
  assert.equal(day.check("11:00").next,"12:10");
  assert.equal(format(day.check("19:30").end),"20:00");
  assert.equal(day.check("19:30").available,true);
  assert.equal(day.check("19:31").blocking,true);
  assert.match(day.check("19:31").arrivalHint,/19:30/);
  assert.equal(workMinutes(diagnostic,{...schedule,setupMinutes:70,packMinutes:120}),30);
  assert.equal(analyzeDay([],date,wash).check("18:01").available,false);
});

test("a change to duration or closing affects the final window, booked visits keep their duration",()=>{
  for(const [serviceMinutes,last] of [[15,"19:45"],[45,"19:15"],[120,"18:00"]]){
    const changed={...diagnostic,serviceMinutes};
    const day=analyzeDay([],date,changed);
    assert.equal(day.check(last).available,true);
    assert.equal(day.check(format(minute(last)+1)).blocking,true);
    assert.equal(analyzeDay([changed],date,diagnostic).earliest,format(660+serviceMinutes+40));
  }
  const rules={...schedule,start:"12:00",end:"19:20",lastArrival:"17:00"};
  assert.deepEqual(analyzeDay([],date,diagnostic,{rules}).windows,[{start:720,end:1130}]);
});

test("a diagnostic visit uses each shared tariff, including custom rates, only on the incoming leg",()=>{
  for(const [travelAmount,earliest] of [[0,"12:10"],[500,"12:30"],[1000,"13:30"],[2000,"14:30"],[5000,"15:30"]]){
    const day=analyzeDay([{...diagnostic,travelAmount:5000}],date,{...diagnostic,travelAmount});
    assert.equal(day.earliest,earliest);
    assert.equal(day.check(format(minute(earliest)-1)).blocking,true);
    assert.equal(day.check(earliest).available,true);
  }
  const rules={...schedule,travelTariffs:[{amount:0,minutes:25},{amount:100,minutes:75}]};
  const day=analyzeDay([diagnostic],date,{...diagnostic,travelAmount:100},{rules});
  assert.equal(day.earliest,"12:45");
  assert.equal(day.check("12:45").next,"13:40");
});

test("mixed jobs share both travel boundaries, master assignment and the existing calendar colors",()=>{
  const after={...wash,id:"after",time:"15:30",travelAmount:1000};
  const day=analyzeDay([wash,after],date,diagnostic);
  assert.deepEqual(day.windows[0],{start:780,end:780});
  assert.equal(day.check("12:59").blocking,true);
  assert.equal(day.check("13:00").blocking,false);
  assert.equal(day.check("13:01").blocking,true);
  const calendar=createCalendar([diagnostic],{masters:[identity]}).day(date);
  assert.equal(calendar.level,"light");
  assert.equal(calendar.earliest,"12:10");
  assert.equal(calendar.incomplete,false);
  assert.equal(calendar.workMinutes,30);
  assert.equal(calendar.check("12:09").blocking,true);
  assert.equal(analyzeDay([{...diagnostic,time:"13:00"}],date,wash).check("11:01").blocking,true);
  assert.equal(analyzeDay([{...diagnostic,assignedUserId:"m2"}],date,wash).earliest,"11:00");
  assert.equal(analyzeDay([{...diagnostic,status:"Отменён"}],date,wash).level,"free");
  const done=analyzeDay([{...diagnostic,status:"Выполнен"}],date,diagnostic);
  assert.equal(done.level,"completed");
  assert.equal(done.earliest,"11:01");
});

test("switching service type rechecks the full work interval without reserving the original slot",()=>{
  const next={...wash,id:"next",time:"12:10"};
  const asWash=analyzeDay([diagnostic,next],date,wash,{excludeId:diagnostic.id});
  assert.equal(asWash.check("11:00").blocking,true);
  assert.equal(asWash.check("14:10").available,true);
  const asDiagnostic=analyzeDay([wash,next],date,diagnostic,{excludeId:wash.id});
  assert.equal(asDiagnostic.check("11:00").available,true);
  assert.equal(asDiagnostic.check("11:01").blocking,true);
  assert.equal(analyzeDay([next],date,wash).check("11:00").blocking,false,"wash-only estimates stay advisory");
  const mixed=analyzeDay([{...wash,time:"13:00"},{...diagnostic,time:"15:00"}],date,{...wash,radiators:8});
  assert.equal(mixed.check("12:00").blocking,true,"an earlier wash cannot mask a later diagnostic overlap");
});

test("quick booking and rescheduling use the same rules and exclude the moving visit",()=>{
  const order={...diagnostic,serviceMinutes:45,time:"14:15"};
  const input={order,orders:[order,wash],now,date};
  assert.equal(rescheduleSlots(input)[0].time,"13:00");
  assert.equal(rescheduleTimeCheck({...input,time:"12:59"}).blocking,true);
  assert.equal(rescheduleTimeCheck({...input,time:"14:16"}).state,"available");
  assert.equal(rescheduleTimeCheck({...input,time:"19:15"}).state,"available");
  assert.equal(rescheduleTimeCheck({...input,time:"19:16"}).blocking,true);
  assert.equal(rescheduleTimeCheck({...input,order:wash,time:"12:16"}).blocking,true);
  assert.equal(inspectDay({now,date,masters:[wash.master],orders:[diagnostic],draft:wash})[0].time,"12:10");
});
