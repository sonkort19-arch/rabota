"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {runInNewContext}=require("node:vm");
const businessSettings=require("../modules/business-settings.js");
const {candidateSlots,inspectDay,moscowClock}=require("../quick-slots.js");

test("Moscow clock controls near-midnight slot suggestions regardless of UTC day",()=>{
  const now=new Date("2026-11-15T20:50:00Z"); // Moscow: Nov 15, 23:50
  assert.deepEqual(moscowClock(now),{today:"2026-11-15",minutes:23*60+50});
  const checked=[];
  const slots=candidateSlots({masters:["Рауль"],now,horizon:2,limit:10,
    checkTime:(time,date,master)=>{checked.push([time,date,master]);return "available";}});
  assert.equal(slots.length,3);
  assert.ok(slots.every(s=>s.date==="2026-11-16"));
  assert.deepEqual(slots.map(s=>s.time),["10:00","15:00","18:00"]);
  assert.ok(checked.every(([,date])=>date==="2026-11-16"));
});

test("configured slots respect the unchanged 20-minute cutoff over Moscow midnight",()=>{
  const module={exports:{}};
  const schedule={...businessSettings.defaults.schedule,start:"00:10",end:"23:59",bookingTravelMinutes:90};
  runInNewContext(readFileSync(require.resolve("../quick-slots.js"),"utf8"),{
    module,window:{
      __rdBusinessSettings:{value:()=>schedule},
      __rdBusinessSettingsModel:businessSettings
    }
  });
  const now=new Date("2026-11-15T20:50:00Z");
  const options={masters:["Рауль"],now,checkTime:()=>"available"};
  const next="2026-11-16";
  const slots=module.exports.inspectDay({...options,date:next});
  assert.equal(slots.find(slot=>slot.time==="00:10").state,"past");
  assert.equal(slots.find(slot=>slot.time==="10:00").state,"available");
  assert.ok(!module.exports.candidateSlots({...options,horizon:2}).some(slot=>slot.time==="00:10"));
});

test("quick slots deduplicate master names case-insensitively without losing ordering",()=>{
  const slots=candidateSlots({masters:[" Рауль ","рауль","АЛАН","Алан",""],now:new Date("2026-11-15T05:00:00Z"),
    horizon:1,limit:20,checkTime:()=>"available"});
  assert.equal(slots.length,6);
  assert.equal(new Set(slots.map(s=>s.master)).size,2);
  assert.deepEqual([...new Set(slots.map(s=>s.master))],["Рауль","АЛАН"]);
});

test("selected-day inspection never queries expired slots and does not mark uncertain as bookable",()=>{
  const now=new Date("2026-11-15T11:45:00Z"); // Moscow: 14:45
  const checked=[];
  const slots=inspectDay({date:"2026-11-15",masters:["Рауль"],now,
    checkTime:(time)=>{checked.push(time);return "unknown";}});
  assert.deepEqual(checked,["18:00"]);
  assert.deepEqual(slots.map(s=>s.state),["past","past","unknown"]);
  assert.ok(slots.every(s=>s.selectable===false));
});

test("free-first stops after filling the list but still prefers free hours over tight ones",()=>{
  const checked=[];
  const slots=candidateSlots({masters:["Рауль"],now:new Date("2026-11-15T05:00:00Z"),limit:1,
    checkTime:time=>{checked.push(time);return time==="10:00"?"tight":"available";}});
  assert.deepEqual(checked,["10:00","15:00"]);
  assert.deepEqual(slots.map(slot=>slot.time),["15:00"]);
});

test("earliest mode retains chronological and Cyrillic name order without scanning later days",()=>{
  const checked=[];
  const slots=candidateSlots({masters:["Рауль","Алан"],now:new Date("2026-11-15T05:00:00Z"),
    limit:2,sort:"earliest",checkTime:(time,date,master)=>{
      checked.push([time,master]);
      return master==="Алан"?"tight":"available";
    }});
  assert.deepEqual(checked,[["10:00","Алан"],["10:00","Рауль"]]);
  assert.deepEqual(slots.map(slot=>slot.tight),[true,false]);
});
