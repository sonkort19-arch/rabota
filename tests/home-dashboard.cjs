"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {createDashboardView}=require("../modules/dashboard.js");
 const source=fs.readFileSync("redesign.js","utf8");
const index=fs.readFileSync("index.html","utf8");
const styles=fs.readFileSync("ui-alignment-mobile.css","utf8");
const sharedStyles=fs.readFileSync("ui-alignment-home-calendar.css","utf8");

class Node {
 constructor(tag,cls="",value){
  this.tag=tag;this.className=cls;this.textContent=value??"";
  this.children=[];this.handlers={};this.attributes={};this.dataset={};this.style={};this.disabled=false;
  this.classList={add:(...names)=>{this.className+=" "+names.join(" ");}};
 }
 append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node);}}
 replaceChildren(){for(const child of this.children)child.parentNode=null;this.children=[];}
 addEventListener(name,fn){this.handlers[name]=fn}
 setAttribute(name,value){this.attributes[name]=value}
 querySelector(selector){
  const [className,state]=selector.slice(1).split(":");
  return traverse(this).find(node=>hasClass(node,className)&&(!state||node.disabled));
 }
 replaceWith(node){
  node.parentNode=this.parentNode;
  this.parentNode.children[this.parentNode.children.indexOf(this)]=node;
  this.parentNode=null;
 }
}
const traverse=node=>[node,...node.children.flatMap(traverse)];
const hasClass=(node,cls)=>node.className.split(" ").includes(cls);
function renderDashboard({orders=[],role="owner",openAssignOrder=()=>false,
 isOrdersLoaded=()=>true,canOpenOrders=()=>true,canOpenLeads=()=>true,overdueOrders=()=>[],
 todayMoscow=()=>"2026-11-24",canOpenPayments=()=>true,canOpenReports=()=>true}={}){
 const calls=[];
 const stats=[];
 const home=new Node("section");
 home.ownerDocument={createElement:tag=>new Node(tag),createElementNS:(_namespace,tag)=>new Node(tag)};
 const view=createDashboardView({
  root:home,makeNode:(...params)=>new Node(...params),uiIcon:name=>new Node("svg",name),
  stats:(_root,items)=>stats.push(items),isActive:()=>true,getOrders:()=>orders,
  todayMoscow,parseDate:date=>new Date(date+"T12:00:00"),dateLong:date=>date,
  cash:amount=>amount+" ₽",normalizePhone:phone=>phone,customerAmount:order=>order.price??null,
  openDashboardOrders:filter=>calls.push({type:"orders",filter}),openAssignOrder,
  isOrdersLoaded,canOpenOrders,overdueOrders,
  canAssignOrders:()=>role!=="master"&&canOpenOrders(),
  canShowHistory:()=>role==="manager"&&canOpenOrders(),
  getControls:()=>{
   const entries=[];
   const add=(icon,title,key)=>entries.push({icon,title,description:key,action:()=>calls.push({type:key})});
   if(role!=="master"&&canOpenLeads())add("leads","Контроль продаж","leads");
   if(role==="owner"){add("wallet","Финансы","finance");add("clients","Сотрудники","staff");}
   if(role==="master"){
    if(canOpenPayments())add("payments","Платежи","payments");
    if(canOpenReports())add("reports","Отчёты","reports");
   }
   return entries;
  }
 });
 view.draw();
 return {calls,home,view,stats};
}

test("all roles use the same compact home geometry and no duplicate operational screens",()=>{
 for(const role of ["owner","manager","master"]){
  const {home,calls}=renderDashboard({role});
  assert.equal(home.querySelector(".rd-home-metrics").children.length,2);
  assert.ok(home.querySelector(".rd-home-control-panel"));
  assert.equal(home.querySelector(".rd-home-upcoming"),undefined);
  assert.equal(home.querySelector(".rd-home-actions"),undefined);
  assert.equal(home.querySelector(".rd-home-slot-picker"),undefined);
  assert.equal(home.querySelector(".rd-home-paid-summary"),undefined);
  assert.equal(home.querySelector(".rd-home-all-clear"),undefined);
  home.querySelector(".rd-home-control-rows").children[0].handlers.click();
  assert.deepEqual(calls,[{type:"orders",filter:{}}]);
 }
 assert.doesNotMatch(sharedStyles,/rd-owner\s+#rdHome/);
});

test("manager keeps allowed sales and history controls without owner finance or staff",()=>{
 const {home,calls}=renderDashboard({role:"manager"});
 const rows=home.querySelector(".rd-home-control-rows").children;
 assert.equal(rows.length,3);
 assert.deepEqual(rows.slice(0,2).map(row=>row.attributes["aria-label"]),["Контроль заказов","Контроль продаж"]);
 assert.equal(rows[2].children[0].attributes["aria-label"],"Аналитика и история");
 rows[1].handlers.click();
 assert.deepEqual(calls,[{type:"leads"}]);
});

test("master gets only permitted destinations and no assignment or owner controls",()=>{
 const {home,calls}=renderDashboard({role:"master",orders:[{status:"Записан",date:"2026-11-24"}],canOpenReports:()=>false});
 const rows=home.querySelector(".rd-home-control-rows").children;
 assert.deepEqual(rows.map(row=>row.attributes["aria-label"]),["Контроль заказов","Платежи"]);
 assert.equal(home.querySelector(".rd-home-attention"),undefined);
 rows[1].handlers.click();
 assert.deepEqual(calls,[{type:"payments"}]);
});

test("owner dashboard is a compact control center without duplicate operations or payment metrics",()=>{
 const assigned=[];
 const {home,calls}=renderDashboard({orders:[{id:"needs-master",name:"Синтетический заказ",date:"2026-11-25",status:"Записан"},
  {id:"unpaid",date:"2026-11-24",status:"Выполнен",paid:false,master:"Рауль"}],
  openAssignOrder:id=>{assigned.push(id);return false;}});
 assert.equal(home.children[0].querySelector(".rd-home-metrics").children.length,2);
 assert.equal(home.querySelector(".rd-home-upcoming"),undefined);
 assert.equal(home.querySelector(".rd-home-actions"),undefined);
 assert.equal(home.querySelector(".rd-home-slot-picker"),undefined);
 assert.equal(home.querySelector(".rd-home-all-clear"),undefined);
 assert.ok(!traverse(home).some(node=>/Ожидают оплаты|Неоплаченные заказы/.test(String(node.textContent))));
 assert.equal(home.querySelector(".rd-home-paid-summary"),undefined);
 assert.equal(home.querySelector(".rd-home-analytics"),undefined);
 const attention=home.querySelector(".rd-home-attention");
 assert.ok(traverse(attention).some(node=>node.textContent.startsWith("2026-11-25")));
 attention.querySelector(".rd-row").handlers.click();
 assert.deepEqual(assigned,["needs-master"]);
 assert.deepEqual(calls,[{type:"orders",filter:{filter:"unassigned"}}]);
 for(const button of home.querySelector(".rd-home-control-rows").children)button.handlers.click();
 assert.deepEqual(calls.slice(1).map(call=>call.type),["orders","leads","finance","staff"]);
 assert.ok(index.includes("window.__rdQuickSlotsSnapshot="));
 assert.ok(index.includes("window.__rdQuickSlotFill="));
  assert.ok(styles.includes("rd-nav-more"));
});

test("slot refresh hook updates only a changed dashboard date and performs no slot reads",()=>{
 let date="2026-11-24";
 const {home,view}=renderDashboard({role:"manager",todayMoscow:()=>date});
 const metrics=home.querySelector(".rd-home-metrics");
 view.refreshSlots();
 assert.equal(home.querySelector(".rd-home-metrics"),metrics);
 date="2026-11-25";
 view.refreshSlots();
 assert.notEqual(home.querySelector(".rd-home-metrics"),metrics);
 assert.equal(home.dataset.date,date);
 assert.equal(home.querySelector(".rd-home-slot-picker"),undefined);
});

test("closed analytics reads no history; opening renders the chart once for the current snapshot",()=>{
 let historyReads=0;
 const orders=[
  {id:"first",date:"2026-11-24",status:"Выполнен",paid:true,price:1234.56,phone:"123",get createdAt(){historyReads++;return "2026-11-24";}},
  {id:"next",date:"2026-11-25",status:"Записан",master:"Рауль",phone:"123",createdAt:"2026-11-25"}
 ];
 const {home,view,stats}=renderDashboard({orders,role:"manager"});
 const first=home.querySelector(".rd-home-analytics");
 assert.equal(first.open,false);
 assert.equal(first.children.length,1);
 assert.equal(historyReads,0);
 assert.deepEqual(stats,[]);
 assert.equal(home.querySelector(".rd-home-paid-total"),undefined);
 first.open=true;
 first.handlers.toggle();
 assert.equal(home.querySelector(".rd-home-paid-total").textContent,"1234.56 ₽");
 assert.ok(first.querySelector(".rd-chart-v2"));
 assert.deepEqual(stats[0].map(value=>value.value),["1","1"]);
 assert.ok(historyReads>0);
 first.handlers.toggle();
 assert.equal(stats.length,1);
 view.draw();
 const current=home.querySelector(".rd-home-analytics");
 assert.equal(current.open,true);
 assert.ok(current.querySelector(".rd-chart-v2"));
 view.reset();
 assert.deepEqual(home.children,[]);
 assert.equal(home.dataset.date,undefined);
 current.handlers.toggle();
 view.draw();
 assert.equal(home.querySelector(".rd-home-analytics").open,false);
 assert.equal(home.querySelector(".rd-chart-v2"),undefined);
});

test("history keeps only the five latest orders and preserves the input order of ties",()=>{
 const dates=[null,"2026-11-20","2026-11-25","2026-10-31","2026-11-25","2026-11-21","2026-11-25","2026-11-20"];
 let historyReads=0;
 const orders=dates.map((date,index)=>({id:String(index),name:"Заказ "+index,status:"Выполнен",
  get createdAt(){historyReads++;return date;}}));
 const {home}=renderDashboard({orders,role:"manager"});
 const details=home.querySelector(".rd-home-analytics");
 details.open=true;
 details.handlers.toggle();
 const history=traverse(details).find(node=>hasClass(node,"rd-panel")&&
  traverse(node).some(child=>child.textContent==="Последние заказы"));
 assert.deepEqual(history.children.filter(child=>hasClass(child,"rd-row")).map(row=>row.children[0].children[0].textContent),
  ["Заказ 2","Заказ 4","Заказ 6","Заказ 5","Заказ 1"]);
 assert.equal(historyReads,dates.length);
});

test("dashboard links overdue work to the matching order view and respects hidden modules",()=>{
 const order={id:"overdue",date:"2026-11-23",status:"Записан",master:"Рауль"};
 const {home,calls}=renderDashboard({orders:[order],overdueOrders:rows=>rows});
 const attention=home.querySelector(".rd-home-attention");
 attention.querySelector(".rd-row").handlers.click();
 assert.deepEqual(calls,[{type:"orders",filter:{filter:"overdue"}}]);

 const restricted=renderDashboard({role:"manager",canOpenOrders:()=>false,canOpenLeads:()=>false});
 assert.equal(restricted.home.querySelector(".rd-home-control-rows"),undefined);
 assert.equal(restricted.home.querySelector(".rd-home-analytics"),undefined);
 assert.ok(restricted.home.querySelector(".rd-home-metrics").children.every(metric=>metric.tag==="div"));

 const loading=renderDashboard({isOrdersLoaded:()=>false});
 assert.ok(loading.home.querySelector(".rd-home-metrics").children.every(metric=>metric.children[0].textContent==="—"));
 assert.equal(loading.home.querySelector(".rd-home-all-clear"),undefined);
});

test("fixed mobile navigation exposes additional sections through the More menu",()=>{
 assert.ok(source.includes('mobile.append(navMore);'));
 assert.ok(source.includes('navMore.setAttribute("aria-controls","rdMobileMoreSheet");'));
 assert.ok(source.includes('navMore.setAttribute("aria-expanded",String(opening));'));
 assert.ok(source.includes('moreSheet.hidden=!opening;'));
});
