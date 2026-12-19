"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {build,bounds,periods}=require("../modules/prospect-report.js");
const sourceReport=require("../order-field-report-model.js");

const entered="2026-12-24T21:00:00Z"; // 25 December, 00:00 Moscow
const recorded="2026-12-28T07:00:00Z";
const paid="2027-01-04T21:00:00Z"; // 5 January, 00:00 Moscow
const manager="manager",closer="closer";
const inquiry=(id,extra={})=>({id,prospect_id:"p"+id,created_by:manager,
  source:"avito",created_at:entered,status:"active",mode:"call",...extra});
const order=(id,inquiry_id,extra={})=>({id,inquiry_id,created_by:closer,created_at:recorded,status:"Записан",...extra});
const event=(id,inquiry_id,extra={})=>({id,inquiry_id,actor_id:closer,created_at:recorded,action:"missed",call_attempt:true,...extra});
const sample=(inquiries=[],orders=[],events=[])=>({inquiries,orders,events});
const all={period:"all"};
const ids=items=>items.map(item=>item.id);

test("all eight ranges use full calendar weeks and inclusive Moscow dates",()=>{
  const today="2027-01-01";
  assert.deepEqual(periods.map(([key])=>bounds(key,today,"2026-12-29","2027-01-05")),[
    [today,today],["2026-12-31","2026-12-31"],["2026-12-28","2027-01-03"],["2026-12-21","2026-12-27"],
    ["2027-01-01","2027-01-31"],["2026-12-01","2026-12-31"],["2026-12-29","2027-01-05"],["",""]
  ]);
  assert.deepEqual(bounds("previous","2024-03-01"),["2024-02-01","2024-02-29"]);
  const data=sample([inquiry("before",{created_at:"2026-12-24T20:59:59Z"}),inquiry("exact")]);
  assert.deepEqual(ids(build(data,{period:"today",today:"2026-12-25"}).rows.inquiries),["exact"]);
  assert.deepEqual(ids(build(data,{period:"yesterday",today:"2026-12-25"}).rows.inquiries),["before"]);
  assert.equal(build(sample(),all).conversion,null);
});

test("one client, two inquiries, multiple calls and a booking on a later date",()=>{
  const initial=inquiry("a",{status:"unreachable"});
  const repeat=inquiry("b",{prospect_id:initial.prospect_id,is_repeat:true,status:"booked"});
  const data=sample([initial,repeat,initial],[order("visit","b")],
    [event(1,"a"),event(2,"a"),event(3,"a",{action:"unreachable"}),event(3,"a",{action:"unreachable"})]);
  const {rows,conversion}=build(data,all);
  assert.equal(rows.clients.length,1);
  assert.equal(rows.inquiries.length,2);
  assert.equal(rows.repeated.length,1);
  assert.equal(rows.attempts.length,3);
  assert.equal(rows.unreachable.length,1);
  assert.equal(rows.booked.length,1);
  assert.equal(conversion,50);
  assert.equal(build(data,{today:"2026-12-25"}).rows.booked.length,0);
  assert.equal(build(data,{today:"2026-12-25"}).conversion,50);
  assert.equal(build(data,{today:"2026-12-28"}).conversion,null);
  assert.equal(build(data,{today:"2026-12-28"}).rows.booked.length,1);
});

test("three bookings now and two later update the original cohort to 50% regardless of creator",()=>{
  const data=sample(Array.from({length:10},(_,i)=>inquiry(i)),[0,1,2].map(i=>order("now"+i,i,{created_at:entered})));
  const options={today:"2026-12-25"};
  assert.equal(build(data,options).conversion,30);
  data.orders.push(order("later1",3),order("later2",4));
  const owner=build(data,options);
  assert.equal(owner.conversion,50);
  assert.equal(owner.rows.orders.length,3);
  assert.equal(owner.rows.converted.length,5);
  const added=build(data,{...options,employee:manager});
  assert.equal(added.rows.inquiries.length,10);
  assert.equal(added.conversion,50);
  assert.equal(added.rows.booked.length,0);
  const booked=build(data,{...options,employee:closer});
  assert.equal(booked.rows.inquiries.length,0);
  assert.equal(booked.rows.booked.length,3);
  assert.equal(booked.conversion,null);
});

test("a confirmed booking, cancellation and rebooking count once for conversion and twice for orders",()=>{
  const first=order("initial","a",{cancelled_at:paid,status:"Отменён"});
  const next=order("replacement","a");
  const data=sample([inquiry("a")],[first,next,next,first]);
  const {rows,conversion}=build(data,all);
  assert.equal(rows.clients.length,1);
  assert.equal(rows.inquiries.length,1);
  assert.equal(rows.booked.length,1);
  assert.equal(rows.orders.length,2);
  assert.equal(rows.cancelled.length,1);
  assert.equal(conversion,100);
  assert.equal(build(data,{today:"2026-12-28"}).rows.cancelled.length,0);
  assert.equal(build(data,{today:"2027-01-05"}).rows.cancelled.length,1);
});

test("attempts and refusal shares respect source, actor and event date together",()=>{
  const declined=(id,inquiryId,reason,extra)=>event(id,inquiryId,{action:"decline",reason,...extra});
  const data=sample([inquiry("a"),inquiry("b"),inquiry("c"),inquiry("d",{source:"vk"}),inquiry("e"),inquiry("f")],[],[
    declined(1,"a","expensive"),declined(2,"b","other",{call_attempt:false}),declined(3,"c","expensive"),
    declined(4,"d","other"),declined(5,"e","solved",{actor_id:manager}),declined(6,"f","timing",{created_at:paid})
  ]);
  const options={today:"2026-12-28",employee:closer,source:"avito"};
  const report=build(data,options);
  assert.deepEqual(ids(report.rows.attempts),[1,3]);
  assert.equal(report.rows.declined.length,3);
  assert.equal(report.reasons.length,2);
  assert.equal(report.reasons[0].key,"expensive");
  assert.equal(report.reasons[0].percent,200/3);
  assert.deepEqual(ids(report.reasons[0].items),[1,3]);
  assert.equal(report.reasons[1].percent,100/3);
  assert.equal(build(data,{...options,source:"vk"}).rows.declined.length,1);
  assert.equal(build(data,{...options,employee:manager}).rows.declined.length,1);
  assert.equal(build(data,{...options,period:"all"}).rows.declined.length,4);
});

test("active, waiting and overdue respect the scheduled boundary and exclude closed inquiries",()=>{
  const data=sample([inquiry("a",{mode:"client",due_at:paid,overdue_at:paid}),inquiry("b",{mode:"whatsapp",due_at:recorded,overdue_at:recorded}),
    inquiry("c",{mode:"client",status:"booked",overdue_at:entered}),inquiry("d",{overdue_at:entered})]);
  const {rows}=build(data,{...all,now:Date.parse(recorded)+1});
  assert.deepEqual(ids(rows.active),["a","b","d"]);
  assert.deepEqual(ids(rows.waiting),["a"]);
  assert.deepEqual(ids(rows.overdue),["b","d"]);
});

test("financial totals use only confirmed linked receipts, one copy of each order and verified profit",()=>{
  const valid=order("one","a",{status:"Выполнен",amount:11000.01,paid_at:paid});
  const disputed=order("two","b",{status:"Выполнен",amount:300,paid_at:paid});
  const ignored=order("three","b",{status:"Отменён",amount:100,paid_at:paid,cancelled_at:paid});
  const undated=order("four","b",{status:"Выполнен",amount:100,paid_at:null});
  const data=sample([inquiry("a"),inquiry("b",{source:"vk"})],
    [valid,valid,disputed,ignored,undated,{...valid,id:"external",inquiry_id:"unlinked"}]);
  const finance={
    orders:[{id:"one",orderNumber:10,price:10000.01,travelAmount:1000,paid:true,paidAt:paid,
      status:"Выполнен",createdAt:recorded,paymentAmount:11000.01}],
    payroll:{state:"active",masterId:"master",orders:[{orderId:"one",actualPaid:10000.01,companyShare:3500.01}],
      travelHistory:[{orderId:"one",delta:1100}],
      accounting:{receipts:[{orderId:"one",amount:11000.01,travelAmount:1000,masterId:"master"}]}},
    operations:[{id:"expense",order_id:"one",kind:"expense",amount:100.25}]
  };
  const expected=sourceReport.build([valid,disputed],{...all,...finance,owner:true}).totals;
  const report=build(data,{...all,finance});
  assert.equal(report.revenue,11300.01);
  assert.equal(report.revenue,expected.revenue);
  assert.equal(report.profit,3299.76);
  assert.equal(report.profit,expected.profit);
  assert.deepEqual(ids(report.rows.profit),["one"]);
  assert.deepEqual(ids(report.rows.review),["two"]);
  assert.equal(report.missingPaymentDates,1);
  assert.equal(build(data,{...all,source:"vk",finance}).profit,null);
  assert.equal(build(data,{...all,source:"avito",finance}).revenue,11000.01);
  assert.equal(build(data,{...all,employee:manager,finance}).revenue,0);
  assert.equal(build(data,{...all,employee:closer,finance}).revenue,11300.01);
  assert.equal(build(data,{today:"2026-12-28",finance}).revenue,0);
  assert.equal(build(data,{today:"2027-01-05",finance}).revenue,11300.01);
  assert.equal(build(data,{period:"custom",from:"2027-01-05",to:"2027-01-05"}).profit,null);
  assert.equal(build(sample(),all).profit,0);
});
