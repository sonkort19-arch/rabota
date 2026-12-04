"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {build,csvFor,appointmentMonthStats}=require("../modules/order-analytics.js");

const orders=[
  {id:"a",date:"2026-12-01",createdAt:"2026-11-30T21:15:00Z",status:"Выполнен",paid:true,amount:10.01},
  {id:"b",date:"2026-12-03",createdAt:"2026-11-29T11:00:00Z",status:"Отменён",paid:true,amount:5},
  {id:"c",date:"2026-12-04",createdAt:"2026-12-01T22:00:00Z",status:"В работе",paid:false},
  {id:"d",date:"2026-12-05",createdAt:"2026-12-02T18:00:00Z",status:"Записан",paid:false},
  {id:"e",status:"Не назначен",paid:false},
  {id:"f",date:"2026-12-04",createdAt:"2026-12-04T13:00:00Z",status:"Выполнен",paid:true,amount:2.33}
];

test("appointment analytics preserve zero dates, exclude future dates and partition status counts",()=>{
  const report=build(orders,{today:"2026-12-04"});
  assert.deepEqual(report.totals,{total:4,scheduled:0,inProgress:1,completed:2,cancelled:1,other:0});
  assert.deepEqual(report.timeline.map(item=>[item.date,item.total]),[
    ["2026-12-01",1],["2026-12-02",0],["2026-12-03",1],["2026-12-04",2]
  ]);
  assert.equal(report.undated,1);
});

test("creation cohorts use Moscow days and include undated orders in all-time totals",()=>{
  const december=build(orders,{basis:"created",today:"2026-12-04"});
  assert.equal(december.totals.total,4);
  assert.equal(december.timeline[0].completed,1);
  const all=build(orders,{period:"all",basis:"created",today:"2026-12-04"});
  assert.equal(all.totals.total,6);
  assert.equal(all.totals.other,1);
  assert.deepEqual(all.timeline.map(item=>[item.date,item.total]),[["",1],["2026-11",1],["2026-12",4]]);
  assert.match(csvFor(all),/^\uFEFF"Период";"Всего";.*\r\n"Без даты";1;0;0;0;0;1\r\n/u);
  assert.match(csvFor(all),/"Итого";6;1;1;2;1;1$/u);
});

test("appointment KPIs preserve recorded price and deduplicate current-month clients",()=>{
  const withClients=orders.map((order,index)=>({...order,
    name:["Анна","Борис","Раиса","РАИСА"][index],phone:index===0?"+7 900":index===5?"7900":""
  }));
  const stats=(month)=>appointmentMonthStats(withClients,month,order=>order.amount,
    phone=>phone.replace(/\D/g,""));
  assert.deepEqual(stats("2026-12"),{paid:12.34,customers:2});
  assert.deepEqual(stats("2026-11"),{paid:0,customers:0});
});
