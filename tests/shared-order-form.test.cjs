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
  assert.match(html,/if\(!overlay.hidden&&event.target===controls.time\)document.getElementById\("ocBookingFold"\).open=true/);
  assert.match(html,/document.getElementById\("ocBookingFold"\).open=true/);
  assert.match(availability,/function updateBookingSummary\(\)/);
  assert.match(availability,/timeInput.value=""[\s\S]*?setMonthFromDate\(date\)/);
  assert.match(html,/id="orderCustomerTotalRow">/);
  assert.doesNotMatch(html,/getElementById\("orderCustomerTotalRow"\).hidden/);
  assert.match(html,/total===null\?"Не рассчитано":money\(total\)/);
  assert.match(css,/#clientSource\s*\{[^}]*border:0/);
  assert.match(css,/\.oc-step::before\s*\{[^}]*inset:6px/);
});
