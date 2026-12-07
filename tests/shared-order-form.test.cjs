"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");
const html=read("index.html"),availability=read("order-availability.js");
const css=read("mobile-order-form.css");
const {defaults,suggestedTimes}=require("../modules/business-settings.js");

test("one owner-style editor retains all canonical inputs and a single save bar",()=>{
 for(const id of ["orderOverlay","orderForm","clientName","clientPhone","clientAddress","clientSource","radiators","floorLoops","price","orderTravelAmount","master","orderDate","orderTime","orderStatus","radiatorType","orderDetails","orderMasterNote","orderAdvanced","formStatus","oaWeekStrip"]){
   assert.equal((html.match(new RegExp('id="'+id+'"',"g"))||[]).length,1,id);
 }
 assert.match(html,/<div class="form-title">Система отопления<\/div>/);
 assert.match(html,/<summary>Дополнительные параметры/);
 assert.equal((html.match(/class="order-submit-bar"/g)||[]).length,1);
 for(const id of ["clientName","clientPhone","orderTime"])assert.match(html,new RegExp('id="'+id+'"[^>]*required'));
 assert.match(css,/overflow-y: auto/);
 assert.match(css,/touch-action: pan-x pan-y pinch-zoom/);
});

test("old master-only editor assets and layout switches are absent",()=>{
 for(const file of ["master-quick-order.css","master-quick-premium.css","master-quick-order.js"])assert.equal(fs.existsSync(path.join(root,file)),false,file);
 for(const file of ["index.html","mobile-order-form.css","order-availability.js","client-source.css","app-shell.css","orders-workspace.css"])
   assert.doesNotMatch(read(file),/master-quick|mq-master-only|mq-owner-only|data-mq-step/,file);
});

test("all roles use the owner's configured times and one date-selection flow",()=>{
 assert.deepEqual(suggestedTimes(defaults.schedule),["10:00","15:00","18:00"]);
 assert.deepEqual(suggestedTimes({...defaults.schedule,start:"08:30",end:"17:30"}),["08:30","10:00","15:00","17:30"]);
 assert.match(availability,/suggestedTimes\(rules\(\)\)/);
 assert.match(availability,/const state=timeState\(time,date,master\)/);
 assert.match(availability,/const selectable=!estimatedBusy&&/);
 assert.match(availability,/const spillovers=blocks.filter/);
 assert.match(availability,/window\.__rdCalendarUtils\.createNativeDateStrip\(/);
 assert.doesNotThrow(()=>new Function(availability));
});

test("one appearance does not grant Raul new rights or remove payment and collision protections",()=>{
 assert.match(html,/controls\.master\.readOnly=raulCreating/);
 assert.match(html,/controls\.status\.disabled=raulCreating/);
 assert.match(html,/controls\.paid\.disabled=raulCreating/);
 assert.match(html,/orderInternalNoteSection"\)\.hidden=raulCreating/);
 assert.match(html,/if\(raulCreating&&status!=="Отменён"\)/);
 assert.match(html,/const overlap=window\.__rdBookingTimeline\?\.findAt/);
 assert.match(html,/if\(status!=="Отменён"&&hasConflict/);
 assert.match(html,/const busy=findTightBookings/);
 assert.match(html,/rejectEstimatedOverlap:raulCreating/);
 assert.match(html,/await persistOrder\(order,\{refresh:!payment,attempt:draft,beforeWrite,base:original,resolution,createChoice\}\)/);
});

test("preview card editor retains native quantity inputs and pinned total",()=>{
  for(const id of ["radiators","floorLoops"]){
    for(const delta of ["-1","1"]){
      assert.match(html,new RegExp('type="button"[^>]*data-order-count="'+id+'" data-order-delta="'+delta+'"'));
    }
  }
  assert.match(html,/input\.dispatchEvent\(new Event\("input",\{bubbles:true\}\)\)/);
  assert.match(html,/input\.dispatchEvent\(new Event\("change",\{bubbles:true\}\)\)/);
  assert.match(html,/<div class="order-submit-bar">\s*<div class="order-customer-total" id="orderCustomerTotalRow"/);
  assert.match(css,/#orderOverlay #orderForm \.oc-step\s*\{[^}]*height:44px/);
});

test("compact preview keeps one booking card with collapsible guidance and persistent total",()=>{
  assert.match(html,/<details class="oc-booking-fold" id="ocBookingFold" open>/);
  assert.match(html,/<section id="oaCalendar"[\s\S]*?<input id="orderTime"[^>]*required[\s\S]*?<\/section>/);
  assert.match(html,/<details class="oc-booking-info" id="ocBookingInfo">/);
  assert.match(html,/if\(field===controls.time\)\{\s*document.getElementById\("ocBookingFold"\).open=true/);
  assert.match(html,/document.getElementById\("ocBookingFold"\).open=true/);
  assert.match(availability,/function updateBookingSummary\(\)/);
  assert.match(availability,/timeInput.value=""[\s\S]*?setMonthFromDate\(date\)/);
  assert.match(html,/id="orderCustomerTotalRow">/);
  assert.doesNotMatch(html,/getElementById\("orderCustomerTotalRow"\).hidden/);
  assert.match(html,/total===null\?"Не рассчитано":money\(total\)/);
  assert.match(css,/#clientSource\s*\{[^}]*border:0/);
  assert.match(css,/\.oc-step::before\s*\{[^}]*inset:6px/);
});

test("preview mobile input focus stays within the card and raw numeric values remain canonical",()=>{
  assert.match(css,/\.oc-stepper input:focus\s*\{[^}]*outline-offset:-3px/);
  assert.match(css,/\.mq-client-fields input:focus\s*\{[^}]*box-shadow:inset 0 -1px/);
  for(const id of ["price","orderTravelAmount"]){
    assert.match(html,new RegExp('<input id="'+id+'"[^>]*type="number"[^>]*>\\s*<span class="oc-money-value" aria-hidden="true" hidden>'));
  }
  assert.match(html,/function syncOrderTravelFields\(\)\{\s*syncOrderMoneyDisplay\(\)/);
  assert.match(html,/input\.validity\.valid/);
  assert.match(css,/input:focus \+ \.oc-money-value \{ display:none; \}/);
  assert.match(html,/autocomplete="name"/);
  assert.match(html,/autocomplete="tel"/);
});

test("order keyboard uses visual viewport and scrolls only the form body",()=>{
  const vm=require("node:vm");
  const source=read("app-viewport.js");
  const listeners={};
  const attrs=new Set(),styles=new Map();
  const root={clientWidth:393,clientHeight:800,style:{
    setProperty:(key,value)=>styles.set(key,value),
    removeProperty:key=>styles.delete(key)
  },classList:{contains:()=>true},toggleAttribute:(key,flag)=>flag?attrs.add(key):attrs.delete(key)};
  const vv={height:800,offsetTop:0,scale:1,addEventListener:(key,fn)=>listeners["vv-"+key]=fn};
  let fieldY=480;
  const field={matches:()=>true,disabled:false,readOnly:false,getClientRects:()=>[{}],
    closest:()=>null,getBoundingClientRect:()=>({top:fieldY,bottom:fieldY+34,height:34})};
  const overlay={hidden:false,contains:x=>x===field};
  const scroller={scrollTop:0,contains:x=>x===field,getBoundingClientRect:()=>({top:54,bottom:vv.height,height:vv.height-54})};
  const document={documentElement:root,activeElement:null,
    getElementById:id=>({orderOverlay:overlay,orderFormScroll:scroller,appScreen:{hidden:false,contains:()=>false}}[id]),
    addEventListener:(key,fn)=>listeners[key]=fn};
  const window={visualViewport:vv,matchMedia:()=>({matches:true}),requestAnimationFrame:fn=>fn(),addEventListener:()=>{}};
  vm.runInNewContext(source,{window,document});
  document.activeElement=field;
  listeners.focusin();
  vv.height=410;
  listeners["vv-resize"]();
  assert.ok(attrs.has("data-rd-order-keyboard"));
  assert.equal(styles.get("--rd-order-keyboard-height"),"410px");
  assert.equal(scroller.scrollTop,112);
  assert.ok(!attrs.has("data-rd-consultation-keyboard"));
  fieldY=200;
  listeners["vv-scroll"]();
  assert.equal(scroller.scrollTop,112);
  document.activeElement=null;
  listeners.focusout();
  assert.ok(attrs.has("data-rd-order-keyboard"));
  vv.height=800;
  listeners["vv-resize"]();
  assert.ok(!attrs.has("data-rd-order-keyboard"));
  assert.ok(!styles.has("--rd-order-keyboard-height"));
  assert.match(css,/html\[data-rd-order-keyboard\] #orderOverlay \{/);
});

test("inline errors preserve native validation, show feedback during keyboard entry and reopen booking",()=>{
  assert.match(html,/function showOrderFieldError\(/);
  assert.match(html,/field\.setAttribute\("aria-invalid","true"\)/);
  assert.match(html,/field\.setAttribute\("aria-describedby",\[describedBy,node.id\]/);
  assert.match(html,/form\.addEventListener\("reset",clearOrderFieldError\)/);
  assert.match(html,/form\.addEventListener\("input",clearResolvedOrderError\)/);
  assert.match(html,/showOrderFieldError\(controls.phone,"Укажи правильный номер/);
  assert.match(html,/showOrderFieldError\(controls.time,"У этого мастера уже есть заказ/);
  assert.match(html,/showOrderFieldError\(controls.time,"По расчёту мастер занят/);
  assert.match(html,/error\?\.code==="23505"&&status!=="Отменён"/);
  assert.match(css,/\.oc-field-error\s*\{/);
  assert.match(css,/\.order-submit-bar:has\(#formStatus:empty\):has\(#orderConflict\[hidden\]\)/);
  assert.match(availability,/dayInput\.dispatchEvent\(new Event\("change",\{bubbles:true\}\)\)/);
});

test("native invalid batch lasts through browser microtask checkpoints",()=>{
  assert.match(html,/setTimeout\(\(\)=>\{nativeInvalidBatch=false;\},0\)/);
  assert.doesNotMatch(html,/queueMicrotask\(\(\)=>\{nativeInvalidBatch=false;/);
});
