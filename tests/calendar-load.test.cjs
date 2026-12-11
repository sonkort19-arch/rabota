"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createCalendar,estimateDay}=require("../calendar-load.js");
const {defaults:{schedule}}=require("../modules/business-settings.js");
const date="2026-12-12";
const order=(overrides={})=>({
  date,status:"Записан",time:"11:00",master:"Рауль",assignedUserId:"ra",
  radiators:5,floorLoops:0,address:"Владикавказ, Ардонская 196",...overrides
});

test("green for an empty or cancelled-only schedule",()=>{
  for(const rows of [[],[order({status:"Отменён"})],[order({date:"2026-12-13"})]]){
    const day=estimateDay(rows,date);
    assert.equal(day.level,"free");
    assert.equal(day.earliest,"11:00");
  }
});

test("active appointments use only lilac and red depending on real available windows",()=>{
  const one=estimateDay([order()],date);
  assert.equal(one.level,"light");
  assert.equal(one.earliest,"14:40");
  assert.equal(one.workMinutes,180);
  assert.equal(one.travelMinutes,0);
  assert.equal(one.minutes,180);
  const two=estimateDay([order({radiators:2}),order({time:"15:00",radiators:2})],date);
  assert.equal(two.level,"light");
  assert.equal(two.travelMinutes,40);
  assert.equal(estimateDay([order({radiators:17})],date).level,"full");
});

test("calendar preserves completed gray and treats cancelled work as absent",()=>{
  const done=order({status:"Выполнен",radiators:50});
  const day=estimateDay([done,order({status:"Отменён"})],date);
  assert.equal(day.level,"completed");
  assert.equal(day.available,true);
  assert.equal(day.earliest,"11:01");
  assert.equal(day.minutes,0);
  assert.equal(estimateDay([done,order({time:"11:01"})],date).level,"light");
});

test("unified view uses whichever visible master can fit the temporary visit",()=>{
  const raul={master:"Рауль",assignedUserId:"ra"},vadim={master:"Вадим",assignedUserId:"va"};
  const rows=[order({radiators:17}),order({...vadim,time:"13:00",radiators:6})];
  assert.equal(createCalendar(rows,{masters:[raul]}).day(date).level,"full");
  assert.equal(createCalendar(rows,{masters:[vadim]}).day(date).level,"light");
  const all=createCalendar(rows,{masters:[raul,vadim]}).day(date);
  assert.equal(all.level,"light");
  assert.equal(all.activeCount,2);
  assert.equal(all.earliest,"11:00");
});

test("changing the temporary minimum can make a previously available day red",()=>{
  assert.equal(estimateDay([order()],date).level,"light");
  assert.equal(estimateDay([order()],date,{...schedule,generalRadiators:11}).level,"full");
});

test("an all-orders calendar counts visible unassigned work without blocking an assignable master",()=>{
  const rows=[order({master:"Архивный мастер",assignedUserId:"former",radiators:17})];
  const masters=[{master:"Рауль",assignedUserId:"ra"}];
  const all=createCalendar(rows,{masters,countAllOrders:true}).day(date);
  assert.equal(all.level,"light");
  assert.equal(all.activeCount,1);
  assert.equal(all.earliest,"11:00");
  assert.equal(createCalendar(rows,{masters}).day(date).level,"free");
});
