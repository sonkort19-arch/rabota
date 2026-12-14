"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const vm=require("node:vm");
const model=require("../order-field-report-model.js");
const profit=require("../profit-report.js");
const sources=require("../whatsapp-client.js");

const current="2025-12-31T21:00:00Z",previous="2025-12-31T20:59:59Z";
const today="2026-01-01";
const group=(report,key)=>report.groups.find(row=>row.key===key);
const ids=rows=>rows.map(row=>row.id);
const booked=(id,client_source="avito",created_at=current)=>({id,client_source,created_at,status:"Записан"});
const receipt=(id,amount,extra={})=>({...booked(id),status:"Выполнен",amount,paid_at:current,...extra});
const cancelled=(id,cancelled_at,extra={})=>({...booked(id),status:"Отменён",cancelled_at,...extra});

test("periods span full calendar units in Moscow across year, week and leap-month boundaries",()=>{
  assert.deepEqual(model.PERIODS,[
    ["week","Неделя"],["month","Месяц"],["year","Год"],["all","Весь период"],["custom","Даты"]
  ]);
  assert.equal(model.moscowDay(previous),"2025-12-31");
  assert.equal(model.moscowDay(current),today);
  for(const date of ["2025-12-29",today,"2026-01-04"])
    assert.deepEqual(model.bounds("week",date),["2025-12-29","2026-01-04"]);
  assert.deepEqual(model.bounds("month","2024-02-19"),["2024-02-01","2024-02-29"]);
  assert.deepEqual(model.bounds("month","2026-12-01"),["2026-12-01","2026-12-31"]);
  assert.deepEqual(model.bounds("year",today),["2026-01-01","2026-12-31"]);
  assert.deepEqual(model.bounds("all",today),["",""]);
  const records=[
    booked("sunday","vk","2025-12-28T20:59:59Z"),
    booked("monday","vk","2025-12-28T21:00:00Z"),
    booked("previous","vk",previous),booked("today","vk"),
    booked("last","vk","2026-01-04T20:59:59Z"),
    booked("next","vk","2026-01-04T21:00:00Z"),
    booked("feb","vk","2026-01-31T21:00:00Z"),
    booked("dec","vk","2026-12-31T20:59:59Z"),
    booked("new","vk","2026-12-31T21:00:00Z")
  ];
  const rows=period=>ids(group(model.build(records,{period,today,from:"2025-12-28",to:"2025-12-29"}),"vk").received);
  assert.deepEqual(rows(),["last","today","previous","monday"]);
  assert.deepEqual(rows("month"),["next","last","today"]);
  assert.deepEqual(rows("year"),["dec","feb","next","last","today"]);
  assert.deepEqual(rows("custom"),["monday","sunday"]);
  assert.equal(rows("all").length,records.length);
});

test("created, fully paid and cancelled orders use three independent timestamps",()=>{
  const pastWeek="2025-12-22T12:00:00Z";
  const records=[
    receipt("delayed",500.23,{created_at:pastWeek,completed_at:pastWeek}),
    booked("active"),{...booked("working"),status:"В работе",paid_at:current,amount:200},
    receipt("partial",null,{paid:true,payment_amount:100,price:200}),
    receipt("unpaid",0),
    cancelled("now",current,{created_at:pastWeek,paid_at:current,amount:500}),
    cancelled("before",pastWeek),
    cancelled("undated",null,{updated_at:current}),
    receipt("unknown-time",42,{paid_at:null,completed_at:current,occurred_at:current})
  ];
  const report=model.build([...records,records[0],records[5]],{today});
  const avito=group(report,"avito");
  assert.deepEqual(ids(avito.received),["active","working","partial","unpaid","unknown-time"]);
  assert.deepEqual(ids(avito.paid),["delayed"]);
  assert.deepEqual(ids(avito.cancelled),["now"]);
  assert.deepEqual(report.totals,{count:5,cancelledCount:1,revenue:500.23,profit:null});
  assert.equal(report.missingCancellationDates,1);
  assert.equal(report.missingPaymentDates,1);
  const old=model.build(records,{period:"custom",from:"2025-12-22",to:"2025-12-22"});
  assert.deepEqual(ids(group(old,"avito").received),["delayed"]);
  assert.deepEqual(ids(group(old,"avito").cancelled),["before"]);
  assert.equal(old.totals.revenue,0);
  assert.deepEqual(model.build(records,{period:"all"}).totals,
    {count:6,cancelledCount:2,revenue:500.23,profit:null});
});

test("payments and cancellations follow the same inclusive Moscow bounds even if created last year",()=>{
  const days=[
    "2025-12-28T20:59:59Z","2025-12-28T21:00:00Z",previous,current,
    "2026-01-04T20:59:59Z","2026-01-04T21:00:00Z","2026-01-31T21:00:00Z","2026-12-31T21:00:00Z"
  ];
  const created_at="2025-08-03T00:00:00Z";
  const records=days.flatMap((day,i)=>[
    receipt("p"+i,0.01,{paid_at:day,created_at}),
    cancelled("c"+i,day,{created_at})
  ]);
  for(const [period,indices] of [
    ["week",[4,3,2,1]],["month",[5,4,3]],["year",[6,5,4,3]],["custom",[3,2]]
  ]){
    const report=model.build(records,{today,period,from:"2025-12-31",to:"2026-01-01"});
    assert.equal(report.totals.count,0);
    assert.equal(report.totals.revenue,indices.length/100);
    assert.equal(report.totals.cancelledCount,indices.length);
    assert.deepEqual(ids(group(report,"avito").paid),indices.map(i=>"p"+i));
    assert.deepEqual(ids(group(report,"avito").cancelled),indices.map(i=>"c"+i));
  }
});

test("the order form supplies all groups, even with no events, and legacy labels merge with their codes",()=>{
  const empty=model.build([],{owner:true});
  assert.deepEqual(empty.totals,{count:0,cancelledCount:0,revenue:0,profit:0});
  assert.deepEqual(empty.groups.map(g=>g.key),[...sources.CLIENT_SOURCES.map(s=>s.value),""]);
  assert.ok(empty.groups.every(g=>!g.count&&!g.paid.length&&!g.cancelled.length&&!g.revenue&&!g.profit));
  const records=["vk","ВКонтакте"," VK ","Авито","avito","Неизвестно","   ",null,"Старая акция"]
    .map((source,id)=>booked(String(id),source));
  records.push(cancelled("missing",current,{client_source:null}));
  const report=model.build(records,{today});
  assert.deepEqual(report.groups.slice(0,5).map(g=>[g.label,g.count]),[
    ["ВКонтакте",3],["Авито",2],["Не указан",2],["Неизвестно",1],["Старая акция",1]
  ]);
  assert.deepEqual(ids(group(report,"").cancelled),["missing"]);
  assert.equal(report.totals.count,9);
  // Load the browser module with a future form catalogue entry, without editing the report.
  const window={__rdProfitReportModel:profit,__rdClientWhatsApp:{...sources,
    CLIENT_SOURCES:[...sources.CLIENT_SOURCES,{value:"new",label:"Новый источник"}]}};
  vm.runInNewContext(readFileSync(require.resolve("../order-field-report-model.js"),"utf8"),{window});
  assert.equal(group(window.__rdOrderFieldReportModel.build([]),"new").label,"Новый источник");
});

test("payments from earlier orders precede empty sources without disturbing other ties",()=>{
  const records=[
    receipt("delayed",300,{client_source:null,created_at:previous}),
    receipt("second",150,{client_source:null,created_at:previous}),
    receipt("regular",100,{client_source:"regular",created_at:previous}),
    receipt("old",500,{client_source:"instagram",created_at:previous,paid_at:previous}),
    cancelled("cancel",current,{client_source:"2gis"}),
    receipt("active",200,{client_source:"vk"}),
    booked("first","avito"),booked("one","telegram"),booked("two","telegram")
  ];
  const active=["telegram","avito","vk","regular",""];
  const empty=sources.CLIENT_SOURCES.map(s=>s.value).filter(key=>!active.includes(key));
  for(const owner of [false,true]){
    const report=model.build(records,{period:"month",today,owner});
    assert.deepEqual(report.groups.map(g=>g.key),[...active,...empty]);
    assert.deepEqual(report.groups.slice(0,5).map(g=>g.count),[2,1,1,0,0]);
    assert.deepEqual(ids(group(report,"").paid),["delayed","second"]);
    assert.deepEqual(ids(group(report,"2gis").cancelled),["cancel"]);
    assert.deepEqual(report.totals,{count:4,cancelledCount:1,revenue:750,profit:null});
  }
});

function financialFixture(){
  const records=[
    receipt("visit",11000.01,{created_at:"2025-12-21T11:00:00Z"}),
    receipt("other",4500.23,{client_source:"vk"}),
    receipt("legacy",100,{client_source:""}),
    cancelled("refund",current,{paid_at:current,amount:500}),
    booked("unpaid")
  ];
  const orders=records.map((r,index)=>({
    id:r.id,orderNumber:index+10,createdAt:r.created_at,status:r.status,clientSource:r.client_source,
    paid:!!r.amount,price:r.amount,paymentAmount:r.amount,paidAt:r.paid_at
  }));
  Object.assign(orders[0],{price:10000.01,travelAmount:1000});
  Object.assign(orders[1],{price:4000.23,travelAmount:500});
  orders[2].paymentAmount=null;
  const payroll={
    state:"active",masterId:"master",orders:[{orderId:"visit",actualPaid:10000.01,companyShare:3500.01}],
    travelHistory:[{orderId:"visit",delta:1200},{orderId:"visit",delta:-100},{orderId:"refund",delta:300}],
    accounting:{
      receipts:[
        {orderId:"visit",amount:11000.01,travelAmount:1000,masterId:"master"},
        {orderId:"other",amount:4500.23,travelAmount:500,masterId:"second"},
        {orderId:"legacy",amount:100,masterId:"second"},
        {orderId:"refund",amount:500,masterId:"second"}
      ],
      refunds:[{orderId:"refund",amount:500}]
    }
  };
  const expense=(id,amount,extra={})=>({id,kind:"expense",amount,...extra});
  const operations=[
    expense("direct",300.25,{order_id:"visit",note:"[Транспорт] · Заказ №00011"}),
    expense("canonical",19.6,{note:"[Расходники] материал · Заказ №00010"}),
    expense("duplicate",100.05,{note:"[Расходники] · Заказ №11"}),
    expense("duplicate",100.05,{note:"[Расходники] · Заказ №11"}),
    expense("void",100,{order_id:"visit",voided_at:current}),
    expense("loss",102.01,{order_id:"legacy"}),
    expense("refund",40,{order_id:"refund"}),
    expense("unpaid",18.22,{order_id:"unpaid"}),
    expense("general",1000,{note:"[Реклама] Сумма за месяц"})
  ];
  return {records,options:{owner:true,today,orders,payroll,operations}};
}

test("owner profit reuses verified order projections, reconciles cents and ignores cancelled, unpaid and common expenses",()=>{
  const {records,options}=financialFixture();
  const before=JSON.stringify({records,options});
  const report=model.build([...records,records[0]],options);
  const avito=group(report,"avito");
  assert.equal(avito.count,1);
  assert.equal(avito.profit,3080.16);
  assert.equal(group(report,"vk").profit,3900.18);
  assert.equal(group(report,"").profit,-2.01);
  const paid=profit.filterRows(options.orders,options).filter(r=>["visit","other","legacy"].includes(r.id));
  const {revenue,profit:net}=profit.financialSummary(paid);
  assert.deepEqual(report.totals,{count:3,cancelledCount:1,revenue,profit:net});
  assert.equal(revenue,15600.24);
  assert.equal(net,6978.33);
  for(const key of ["count","revenue","profit"])
    assert.equal(report.groups.reduce((sum,row)=>sum+Math.round(row[key]*100),0)/100,report.totals[key]);
  assert.equal(JSON.stringify({records,options}),before);
});

test("owner can see a verified subtotal without adding disputed margins or dropping their revenue",()=>{
  const {records,options}=financialFixture();
  for(const extra of [
    {orders:options.orders.slice(1)},
    {orders:options.orders.map(row=>row.id==="visit"?{...row,paidAt:previous}:row)},
    {orders:options.orders.map(row=>row.id==="visit"?{...row,price:50}:row)},
    {payroll:{...options.payroll,holds:[{orderId:"visit",payrollOnHold:true,reason:"Проверьте начисление"}]}}
  ]){
    const report=model.build([...records,records[0]],{...options,...extra});
    assert.equal(report.totals.profit,3898.17);
    assert.equal(group(report,"avito").profit,null);
    assert.equal(group(report,"").profit,-2.01);
    assert.deepEqual(ids(report.review),["visit"]);
    assert.deepEqual(ids(group(report,"avito").review),["visit"]);
    assert.equal(report.review[0].label,"Авито");
    assert.ok(report.review[0].reason);
    assert.equal(report.totals.revenue,15600.24);
  }
});

test("mixed source keeps profit after a held payment, with date-scoped review and no duplication",()=>{
  const {records,options}=financialFixture();
  records[1].client_source="avito";
  records[0].paid_at=options.orders[0].paidAt="2026-01-02T09:00:00Z";
  options.payroll.holds=[
    {orderId:"visit",payrollOnHold:true,reason:"Возможный дубль"},
    {orderId:"other",cashOnHold:true,reason:"Проверка кассы"},
    {orderId:"legacy",payrollOnHold:true,reason:"Проверка начисления"},
    {orderId:"refund",payrollOnHold:true},
    {orderId:"unpaid",payrollOnHold:true}
  ];
  const report=model.build([...records,records[0]],options);
  assert.deepEqual(ids(report.review),["visit","legacy"]);
  assert.equal(report.review[0].reason,"Возможный дубль");
  assert.equal(report.review[1].label,"Не указан");
  assert.equal(report.totals.profit,3900.18);
  assert.equal(group(report,"avito").profit,3900.18);
  assert.equal(group(report,"avito").revenue,15500.24);
  assert.equal(group(report,"avito").paid.length,2);
  assert.deepEqual(ids(group(report,"").review),["legacy"]);
  const single=model.build(records,{...options,period:"custom",from:today,to:today});
  assert.deepEqual(ids(single.review),["legacy"]);
  assert.equal(single.totals.profit,3900.18);
  const held=model.build(records,{...options,period:"custom",from:"2026-01-02",to:"2026-01-02"});
  assert.deepEqual(ids(held.review),["visit"]);
  assert.equal(held.totals.profit,null);
  assert.equal(held.totals.revenue,11000.01);
  const reload=model.build(records,{...options,payroll:{...options.payroll,holds:[]}});
  assert.deepEqual(reload.review,[]);
  assert.equal(reload.totals.profit,6978.33);
});

test("zero and negative verified margins are distinct from a missing financial snapshot",()=>{
  const {records,options}=financialFixture();
  options.payroll.holds=[{orderId:"visit",payrollOnHold:true},{orderId:"other",payrollOnHold:true}];
  for(const [cost,expected] of [[102.01,-2.01],[100,0]]){
    options.operations.find(op=>op.id==="loss").amount=cost;
    const report=model.build(records,options);
    assert.equal(report.totals.profit,expected);
    assert.equal(group(report,"").profit,expected);
    assert.equal(report.review.length,2);
  }
  const loading=model.build(records,{...options,payroll:null});
  assert.equal(loading.totals.profit,null);
  assert.equal(loading.totals.revenue,15600.24);
  assert.ok(!("review" in loading));
  assert.equal(model.build([],options).totals.profit,0);
});

test("staff projections do not inspect financial data and see only the server-scoped records",()=>{
  const {records,options}=financialFixture();
  const orders=new Proxy([],{get(){throw Error("unexpected access to the owner's ledger");}});
  for(const scoped of [[records[0]],[records[1],records[3]]]){
    const report=model.build(scoped,{...options,owner:false,orders});
    assert.equal(report.totals.profit,null);
    assert.equal(report.totals.revenue,scoped[0].amount);
    assert.ok(report.groups.every(g=>g.profit===null));
    assert.ok(!("review" in report)&&report.groups.every(g=>!("review" in g)));
    assert.deepEqual(report.groups.flatMap(g=>ids(g.paid)),[scoped[0].id]);
  }
});
