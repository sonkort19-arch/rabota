"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {filterOrderRows,isOrderOverdue}=require("../orders-workspace.js");
const {orderReference}=require("../order-model.js");
const {normalizePhone}=require("../app-services.js");
const {appointmentMinutes}=require("../calendar-load.js");

const now={date:"2026-12-01",minutes:12*60};
const timeMinutes=time=>appointmentMinutes(time)??-1;
const base={date:now.date,time:"11:45",status:"Записан",assignedUserId:"master-a",master:"Рауль"};

test("overdue includes missed scheduled visits and unfinished visits from prior dates",()=>{
  const overdue=fields=>isOrderOverdue({...base,...fields},now,timeMinutes);
  assert.equal(overdue({}),true);
  assert.equal(overdue({time:"12:00"}),false);
  assert.equal(overdue({time:""}),false);
  assert.equal(overdue({date:""}),false);
  assert.equal(overdue({date:"2026-12-02"}),false);
  assert.equal(overdue({status:"В работе"}),false);
  assert.equal(overdue({status:"В работе",date:"2026-11-30"}),true);
  assert.equal(overdue({status:"Отменён",date:"2026-11-30"}),false);
  assert.equal(overdue({status:"Выполнен",date:"2026-11-30"}),false);
});

test("worklist shortcuts, overdue and formatted search intersect role scope and filters",()=>{
  const rows=[
    {...base,id:"ours",phone:"8 (900) 123-45-67",referenceCode:"№00123",orderNumber:123},
    {...base,id:"another",assignedUserId:"master-b",master:"Другой мастер"},
    {...base,id:"completed",status:"Выполнен",paid:false},
    {...base,id:"cancelled",status:"Отменён"},
    {...base,id:"unassigned",assignedUserId:null,master:""},
  ];
  const filter=(criteria={})=>filterOrderRows(rows,{normalize:orderReference.normalize,normalizePhone,
    now,timeMinutes,role:"owner",...criteria}).map(row=>row.id);
  assert.deepEqual(filter({quick:"overdue",role:"master",userId:"master-a"}),["ours"]);
  assert.deepEqual(filter({role:"master"}),[]);
  assert.deepEqual(filter({status:"unpaid"}),["completed"]);
  assert.deepEqual(filter({status:"Отменён"}),["cancelled"]);
  assert.deepEqual(filter({quick:"unassigned"}),["unassigned"]);
  assert.deepEqual(filter({query:"+7 (900) 123 45 67"}),["ours"]);
  assert.deepEqual(filter({query:"№00123"}),["ours"]);
  assert.deepEqual(filter({status:"Выполнен",master:"Рауль",date:"2026-11-30"}),[]);
});

test("search text is built once per order object and never bypasses visibility or fresh data",()=>{
  const cache=new WeakMap(),first={...base,id:"first",name:"Тест"},other={...base,id:"second",assignedUserId:"b"};
  let terms=0;
  const normalize=value=>{if(value.includes("2026-"))terms++;return orderReference.normalize(value);};
  const find=(rows,query,options={})=>filterOrderRows(rows,{role:"master",userId:"master-a",normalize,
    normalizePhone,query,...options},cache);
  assert.deepEqual(find([first,other],"те"),[first]);
  assert.equal(cache.has(other),false);
  assert.deepEqual(find([first,other],"тест"),[first]);
  assert.equal(terms,1);
  assert.deepEqual(find([first],"тест",{userId:"b"}),[]);
  assert.deepEqual(find([first],"тест",{status:"Выполнен"}),[]);
  assert.deepEqual(find([{...first,name:"Новое имя"}],"тест"),[]);
  assert.equal(terms,2);
});

test("free diagnostics are searchable but never counted as unpaid work",()=>{
  const closed={...base,status:"Выполнен",paid:false,price:0,travelAmount:0};
  const rows=[closed,{...closed,serviceType:"diagnostic"},{...closed,serviceType:"diagnostic",travelAmount:1000}];
  const filter=criteria=>filterOrderRows(rows,{normalize:orderReference.normalize,normalizePhone,role:"owner",...criteria});
  assert.deepEqual(filter({status:"unpaid"}),[rows[0],rows[2]]);
  assert.deepEqual(filter({query:"диагностика"}),[rows[1],rows[2]]);
  assert.deepEqual(filter({query:"промывка"}),[rows[0]]);
});
