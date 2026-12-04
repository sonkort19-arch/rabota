/* Regression tests for Raul's compact owner-style cards and modal navigation.
 * Synthetic data only; no external requests or financial writes.
 */
"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {createMasterUI}=require("../master-ui.js");
const {sharedCardStub}=require("./fixtures/shared-order-card.cjs");
const root=path.resolve(__dirname,"..");
const html=fs.readFileSync(path.join(root,"index.html"),"utf8");
const masterCss=["master-dense.css","master-dense-enhancements.css"]
  .map(file=>fs.readFileSync(path.join(root,file),"utf8")).join("");
const ownerCss=fs.readFileSync(path.join(root,"orders-list.css"),"utf8");
class Node {
  constructor(tag,cls="",value=""){
    this.tagName=tag.toUpperCase();this.className=cls;this.textContent=value;
    this.children=[];this.dataset={};this.attributes={};this.listeners={};this.hidden=false;
  }
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=[...nodes]}
  setAttribute(name,value){this.attributes[name]=String(value)}
  getAttribute(name){return this.attributes[name]}
  addEventListener(name,callback){this.listeners[name]=callback}
}
const make=(tag,cls,value)=>new Node(tag,cls,value);
const flat=node=>[node,...node.children.flatMap(flat)];
const dates={
  parse:s=>{const p=s.split("-").map(Number);return new Date(p[0],p[1]-1,p[2],12);},
  format:s=>s||"Без даты"
};
function fixture({tab="all",rows=[],collections={}}={}){
  const ordersNode=make("div","orders"),opened=[];
  const ui=createMasterUI({
    make,parseDate:dates.parse,formatDate:dates.format,
    getOrders:()=>rows,collectionForOrder:id=>collections[id]||null,
    getCurrentRole:()=>"master",getCurrentTab:()=>tab,
    doc:{getElementById:()=>make("div"),querySelectorAll:()=>[]},
    ordersNode,makeOrderCard:sharedCardStub(make,order=>opened.push(order.id)),openMasterOrderDialog:order=>opened.push(order.id),
    STATUSES:["Записан","В работе","Выполнен","Отменён"]
  });
  return {ui,ordersNode,opened};
}
test("master schedules use the same order-row factory as owner",()=>{
  const f=fixture(),order={id:"booking-42",date:"2026-11-12",time:"18:00",name:"Давид",status:"Записан"};
  const card=f.ui.makeMasterScheduleRow(order,true);
  assert.equal(card.dataset.orderId,"booking-42");
  assert.ok(card.className.includes("rd-list-row"));
  assert.ok(card.className.includes("is-next"));
  card.children[0].listeners.click();
  assert.deepEqual(f.opened,["booking-42"]);
  const source=fs.readFileSync(path.join(root,"master-ui.js"),"utf8");
  assert.match(source,/const card=makeOrderCard\(order\)/);
  assert.doesNotMatch(source,/make\("article","master-schedule-card/);
  assert.match(html,/makeOrderCard:order=>makeCompactOwnerOrder\(order\)/);
});
test("Raul's history displays compact rows grouped by booking dates",()=>{
  const viewStart=html.indexOf("    function render() {");
  const viewEnd=html.indexOf("    let formPaymentChoice=null;",viewStart);
  assert.ok(viewStart>=0&&viewEnd>viewStart,"main order-view renderer remains");
  const view=html.slice(viewStart,viewEnd);
  assert.match(view,/const sourceOrders=unified\?workspace\.filterOrders\(getOrders\(\)\):getOrders\(\)/);
  assert.match(view,/if \(currentTab === "history"\) \{\s*shown = sourceOrders.filter\(o=>o.status==="Выполнен"\)/);
  assert.match(view,/else if\(currentRole==="master"\)\{\s*ordersNode.removeAttribute\("aria-busy"\);\s*renderMasterSchedule\(pageRows,\{compactEmpty:completedForDay.length>0,allRows:shown,dayCounts:workspace\?\.dayCounts\(\)\}\);/);
  const rows=[{id:"old-1",date:"2026-11-11",name:"Завершённый",status:"Выполнен",paid:true},
    {id:"old-2",date:"2026-11-10",name:"Оплаченный",status:"Выполнен",paid:true}];
  const x=fixture({tab:"history",rows});
  x.ui.renderMasterSchedule(rows);
  assert.equal(x.ordersNode.children.length,4);
  assert.equal(x.ordersNode.children.filter(n=>n.className==="owner-day-heading").length,2);
  assert.equal(x.ordersNode.children.filter(n=>n.className.includes("rd-list-row")).length,2);
  assert.ok(!flat(x.ordersNode).some(n=>String(n.textContent).includes("Проверить дату")));
  const empty=fixture({tab:"history"});
  empty.ui.renderMasterSchedule([]);
  assert.equal(empty.ordersNode.children[0].textContent,"Выполненных заказов нет");
});

test("owner and master use one date heading component",()=>{
  const source=fs.readFileSync(path.join(root,"master-ui.js"),"utf8");
  const owner=fs.readFileSync(path.join(root,"owner-parity.js"),"utf8");
  assert.match(source,/const heading=makeOrderDayHeading\(make,date,today,/);
  assert.match(owner,/window\.__rdMakeOrderDayHeading\(make,key,today,/);
  assert.doesNotMatch(source,/make\("div","master-day-heading"\)/);
});
