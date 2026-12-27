"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {normalizePhone}=require("../app-services.js");
const {buildClientIndex,updateClientIndex}=require("../modules/clients.js");

const row=(i,name="Клиент "+i)=>({id:i,name,phone:"79001234567",address:"Дом "+i,date:"2026-03-05",time:"16:10"});

test("editing one visit only reindexes the affected customer, preserving current history",()=>{
 const previous=Array.from({length:1000},(_,i)=>row(i));
 previous[500]=row(500,previous[0].name);
 const index=buildClientIndex(previous,normalizePhone);
 assert.equal(updateClientIndex(previous.slice(),previous,index,normalizePhone),index);
 const orders=previous.slice();
 orders[500]={...previous[500],status:"Выполнен",paid:true,address:"Новый дом"};
 let calls=0;
 const next=updateClientIndex(orders,previous,index,number=>{calls++;return normalizePhone(number);});
 assert.equal(calls,3);
 assert.deepEqual(next,buildClientIndex(orders,normalizePhone));
 assert.equal(next.suggested.filter(group=>index.groups.get(group.key)===group).length,index.groups.size-1);
 assert.equal(next.suggested.find(group=>group.name===orders[0].name).items[1],orders[500]);
 assert.deepEqual(index,buildClientIndex(previous,normalizePhone));
});

test("partial and complete client projections agree on moves, splits, merges, removals, ties and duplicate IDs",()=>{
 const a=row(1,"Анна"),b=row(2,"Анна"),c=row(3,"Иван");
 const previous=[a,b,c,a,{...a,name:"Другой"}];
 const index=buildClientIndex(previous,normalizePhone);
 for(const orders of [
   [{...a,date:"2026-03-04"},b,c,a,previous[4]],
   [a,{...b,date:"2026-04-04"},c,a,previous[4]],
   [a,{...b,name:"Иван"},c,a,previous[4]],
   [a,{...b,phone:""},c,a,previous[4]],
   [a,b,{...c,name:"Анна"},a,previous[4]],
   [{...a,name:"АННА"},b,c,a,previous[4]],
   [a,b,c,{...a,name:"Мария"},previous[4]],
   [a,b,c,a,{...a,name:"Мария"}],
   [a,c,b,a,previous[4]], [a,b,c,a,row(4)], [a,b], [], [...previous,row(5)]
 ]){
   assert.deepEqual(updateClientIndex(orders,previous,index,normalizePhone),buildClientIndex(orders,normalizePhone));
 }
});
