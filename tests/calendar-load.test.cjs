/* Read-only estimates only: no database writes or booking restrictions. */
"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {estimateDay,travelMinutes,quantity,appointmentMinutes}=require("../calendar-load.js");
const date="2026-11-17";
const order=(overrides={})=>({
  date,status:"Записан",time:"10:00",radiators:5,floorLoops:0,
  address:"Владикавказ, Ардонская 196",...overrides
});
test("green only when no active orders; cancelled bookings never block",()=>{
  assert.equal(estimateDay([],date).level,"free");
  assert.equal(estimateDay([order({status:"Отменён"})],date).level,"free");
  assert.equal(estimateDay([order({date:"2026-11-18"})],date).level,"free");
});
test("one standard five-radiator city booking is yellow",()=>{
  const r=estimateDay([order()],date);
  assert.equal(r.level,"light");assert.equal(r.count,1);
  assert.equal(r.workMinutes,100);assert.equal(r.travelMinutes,30);
  assert.equal(r.minutes,130);
});
test("two small jobs can be orange, while a large job can be red",()=>{
  const two=estimateDay([order({radiators:4}),order({radiators:4,time:"13:00"})],date);
  assert.equal(two.minutes,220);
  assert.equal(two.level,"busy");
  const big=estimateDay([order({radiators:23})],date);
  assert.equal(big.minutes,490);
  assert.equal(big.level,"full");
});
test("floor contours count as ten minutes; explicit far trips count as an hour",()=>{
  const r=estimateDay([order({radiators:4,floorLoops:6,address:"с. Гизель"})],date);
  assert.equal(r.workMinutes,4*20+6*10);
  assert.equal(r.travelMinutes,60);
  assert.equal(r.minutes,200);
  assert.equal(r.level,"busy");
  assert.equal(travelMinutes("ул. Ардонская, 196, Владикавказ"),30);
  assert.equal(travelMinutes("СНТ Наука"),60);
  assert.equal(travelMinutes("Верхний Фиагдон"),60);
  assert.equal(travelMinutes("пос. Южный"),60);
});
test("fragmented 10-18 schedule can be full despite moderate nominal minutes",()=>{
  const r=estimateDay([
    order({time:"10:00"}),
    order({time:"13:00"}),
    order({time:"16:00"})
  ],date);
  assert.equal(r.minutes,390);
  assert.ok(r.longestFreeMinutes<130);
  assert.equal(r.level,"full");
});
test("08:00 and 19:00 remain valid flexible appointments",()=>{
  const early=estimateDay([order({time:"08:00"})],date);
  const late=estimateDay([order({time:"19:00"})],date);
  assert.equal(appointmentMinutes("08:00"),480);
  assert.equal(appointmentMinutes("19:00"),1140);
  assert.equal(early.count,1);assert.equal(late.count,1);
  assert.equal(early.level,"light");assert.equal(late.level,"light");
});
test("incomplete order data never masquerades as a free day",()=>{
  const r=estimateDay([order({radiators:null,floorLoops:null,time:""})],date);
  assert.equal(r.level,"light");
  assert.equal(r.incomplete,true);
  assert.match(r.label,/неполная/);
  assert.equal(quantity(""),null);
  assert.equal(quantity(-5),null);
});

test("grey only when at least one genuine order exists and all non-cancelled orders are completed",()=>{
  const completed=order({status:"Выполнен"});
  assert.equal(estimateDay([completed],date).level,"completed");
  assert.equal(estimateDay([completed,order({status:"Выполнен",time:"13:00"})],date).level,"completed");
  assert.equal(estimateDay([completed,order({status:"Отменён"})],date).level,"completed");
  assert.match(estimateDay([completed],date).label,/Все заказы выполнены/);
  assert.equal(estimateDay([],date).level,"free");
  assert.equal(estimateDay([order({status:"Отменён"})],date).level,"free");
});
test("an unfinished order keeps the day in the workload palette; completed jobs do not inflate the load",()=>{
  const finished=order({status:"Выполнен",radiators:25});
  const active=order({status:"Записан",radiators:5});
  const mixed=estimateDay([finished,active],date);
  assert.equal(mixed.level,"light","only active work affects capacity");
  assert.equal(mixed.count,1);
  assert.equal(mixed.minutes,130);
  assert.equal(estimateDay([finished,order({status:"В работе",radiators:5})],date).level,"light");
  assert.equal(estimateDay([finished,order({status:"Новый",radiators:5})],date).level,"light");
  assert.equal(estimateDay([finished,order({status:"Записан",radiators:25})],date).level,"full");
});


// The experimental colours count complete 150-minute windows, not work percentages.
const {createCapacityPlanner,planningClock,freeWindows}=require("../calendar-load.js");
const capacityDate="2026-12-10";
const clock={date:"2026-12-09",minutes:600};
const booking=(time,more={})=>({id:time,date:capacityDate,master:"Рауль",status:"Записан",
  time,radiators:5,floorLoops:0,address:"Владикавказ",...more});
const plan=(rows,options={})=>createCapacityPlanner(rows,{masters:["Рауль"],now:clock,...options})(capacityDate);
test("three, two, one and zero complete windows correspond to the four capacity colours",()=>{
  assert.equal(plan([]).standardMinutes,150);
  assert.deepEqual([plan([]).capacity,plan([]).level],[3,"free"]);
  assert.deepEqual([plan([booking("10:00")]).capacity,plan([booking("10:00")]).level],[2,"light"]);
  const two=[booking("10:00"),booking("13:00")];
  assert.deepEqual([plan(two).capacity,plan(two).level],[1,"busy"]);
  const three=[...two,booking("16:00")];
  assert.deepEqual([plan(three).capacity,plan(three).level],[0,"full"]);
});
test("fragmentation does not combine unusable gaps",()=>{
  assert.deepEqual(freeWindows([[670,800],[900,1030]],600,1080),[[600,670],[800,900],[1030,1080]]);
  const rows=[booking("11:30"),booking("15:30")];
  assert.equal(plan(rows).capacity,0);
  assert.equal(plan(rows).level,"full");
});
test("today excludes elapsed time, completed and cancelled bookings free their windows",()=>{
  const now={date:capacityDate,minutes:16*60};
  assert.equal(plan([],{now}).capacity,0);
  assert.equal(plan([],{now}).level,"full");
  assert.equal(plan([booking("10:00",{status:"Выполнен"}),booking("13:00",{status:"Отменён"})]).capacity,3);
  assert.equal(plan([],{now:{date:"2026-12-11",minutes:600}}).level,"completed");
  assert.equal(plan([],{isWorkingDay:()=>false}).level,"completed");
});
test("multiple masters have independent windows and their remaining capacity is added",()=>{
  const rows=[booking("10:00"),booking("13:00"),booking("16:00")];
  assert.equal(plan(rows,{masters:["Рауль","Алан","рауль"]}).capacity,3);
  assert.equal(plan(rows,{masters:["Рауль"]}).capacity,0);
});
test("unknown time, work, overlapping bookings, and unassigned orders do not masquerade as available",()=>{
  for(const rows of [[booking("")],[booking("10:00",{radiators:null,floorLoops:null})],
    [booking("10:00"),booking("10:30")],[booking("10:00",{master:""})]]){
    assert.equal(plan(rows).capacity,null);
    assert.equal(plan(rows).level,"full");
  }
  assert.equal(plan([],{ready:false}).capacity,null);
  assert.equal(plan([],{masters:[]}).capacity,null);
});
test("a late job spills into the next day's working interval",()=>{
  const rows=[booking("23:00",{date:"2026-12-09",radiators:40})];
  assert.equal(plan(rows).capacity,2);
});
test("an overdue active job makes today's remaining availability uncertain",()=>{
  const now={date:capacityDate,minutes:15*60};
  assert.equal(plan([booking("10:00",{status:"В работе"})],{now}).capacity,null);
});
test("editing excludes the current order without cancelling it",()=>{
  const row=booking("10:00",{id:"edit"});
  assert.equal(plan([row],{excludeId:"edit"}).capacity,3);
  assert.equal(row.status,"Записан");
});
test("reserve and travel respect settings; Moscow date does not depend on device timezone",()=>{
  assert.deepEqual(planningClock(new Date("2026-12-09T22:30:00Z")),{date:capacityDate,minutes:90});
  const schedule={...require("../modules/business-settings.js").defaults.schedule,bookingTravelMinutes:40};
  assert.equal(plan([],{schedule}).standardMinutes,170);
  assert.equal(plan([],{schedule}).capacity,2);
});
