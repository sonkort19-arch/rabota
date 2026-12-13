"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {normalizePhone}=require("../app-services.js");
const {orderCustomerTotal}=require("../order-model.js");
const {buildClientIndex,matchClient,summarizeConfirmedOrders}=require("../modules/clients.js");

const order=(id,fields={})=>({id,name:"Анна Иванова",phone:"8 (900) 000-00-01",address:"Тестовая улица, 5",
  date:"2026-03-01",time:"15:00",...fields});

test("client projection unifies formatted contacts without merging different people on a shared phone",()=>{
  const older=order("older",{leadId:"lead-1"});
  const newer=order("newer",{name:"АННА  ИВАНОВА",phone:"+79000000001",address:"Новая улица, 14",date:"2026-03-02",leadId:"lead-1"});
  const family=order("family",{name:"Иван Иванов",leadId:"lead-2"});
  const {suggested}=buildClientIndex([older,newer,family,older],normalizePhone);
  assert.equal(suggested.length,2);
  const [anna,ivan]=suggested;
  assert.deepEqual(anna.items.map(item=>item.id),["newer","older"]);
  assert.equal(anna.address,"Новая улица, 14");
  assert.deepEqual([...anna.leads.keys()],["lead-1"]);
  assert.deepEqual([...ivan.leads.keys()],["lead-2"]);
  assert.equal(matchClient(anna,"  Анна    иванова ",normalizePhone),true);
  assert.equal(matchClient(anna,"8 900 000 00 01",normalizePhone),true);
  assert.equal(matchClient(anna,"000-00",normalizePhone),true);
  assert.equal(matchClient(anna,"Тестовая улица",normalizePhone),true);
  assert.equal(matchClient(anna,"---",normalizePhone),false);
  assert.equal(matchClient(ivan,"Новая улица",normalizePhone),false);
});

test("incomplete contact records only group with a second reliable identity field",()=>{
  const {suggested}=buildClientIndex([
    order("same-address-1",{phone:""}),order("same-address-2",{phone:"?"}),
    order("different-address",{phone:"",address:"Другая улица, 6"}),
    order("anonymous-1",{name:"",address:""}),order("anonymous-2",{name:"",address:""}),
    order("unidentified-1",{name:"",phone:"",address:""}),order("unidentified-2",{name:"",phone:"",address:""}),
  ],normalizePhone);
  assert.deepEqual(suggested.map(group=>group.items.length).sort(),[1,1,1,1,1,2]);
});

test("confirmed cost uses stored wash and travel, excluding cancellations, estimates and unpaid work",()=>{
  const orders=[
    order("paid",{status:"Выполнен",paid:true,price:1000.19,travelAmount:50.33}),
    order("missing",{status:"Выполнен",paid:true,price:null}),
    order("unpaid",{status:"Выполнен",paid:false,price:20000}),
    order("refunded",{status:"Отменён",paid:true,price:6000}),
    order("scheduled",{status:"Записан",paid:false,price:8000}),
  ];
  assert.deepEqual(summarizeConfirmedOrders(orders,orderCustomerTotal),{sum:1050.52,count:2,missing:1});
});

test("recent visits cover 30 calendar days, including previously booked clients with a future visit",()=>{
  const {recentStart,matchesFilters}=require("../modules/clients.js");
  const today="2026-01-05",since=recentStart(today);
  assert.equal(since,"2025-12-07");
  const {suggested}=buildClientIndex([
    order("start",{date:since}), order("future",{date:"2026-02-01"}),
    order("old",{name:"Олег",date:"2025-12-06",address:" "}),
    order("upcoming",{name:"Иван",date:"2026-01-06"}),
    order("today",{name:"Вера",date:today,phone:""}),
    order("no-date",{name:"Ирина",date:"",phone:"?"}),
  ],normalizePhone);
  const names=filters=>suggested.filter(group=>matchesFilters(group,filters,today,since)).map(group=>group.name);
  assert.deepEqual(names({quick:"recent"}),["Анна Иванова","Вера"]);
  assert.deepEqual(names({quick:"recent",count:"one",withPhone:true}),[]);
  assert.deepEqual(names({quick:"address",count:"one",withPhone:true}),["Иван"],"placeholder text is not a contact number");
  assert.deepEqual(names({quick:"all",count:"repeat"}),["Анна Иванова"]);
  assert.equal(suggested[0].items.length,2);
});
