"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");
const html=read("index.html"),availability=read("order-availability.js");
const css=read("mobile-order-form.css");

test("one owner-style editor retains all canonical inputs and a single save bar",()=>{
 for(const id of ["orderOverlay","orderForm","clientName","clientPhone","clientAddress","clientSource","radiators","floorLoops","price","orderTravelAmount","orderTravelTime","master","orderDate","orderTime","orderStatus","radiatorType","orderDetails","orderMasterNote","orderAdvanced","formStatus","oaWeekStrip","oaTimingSummary","oaTimeWarning"]){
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

test("all roles share the existing date-selection flow and the availability model",()=>{
 assert.match(availability,/\.analyzeDay\(/);
 assert.match(availability,/window\.__rdCalendarUtils\.createNativeDateStrip\(/);
 assert.doesNotThrow(()=>new Function(availability));
});

test("one appearance does not grant Raul new rights or remove payment and collision protections",()=>{
 assert.match(html,/controls\.master\.readOnly=raulCreating/);
 assert.match(html,/controls\.status\.disabled=raulCreating/);
 assert.match(html,/controls\.paid\.disabled=raulCreating/);
 assert.match(html,/orderInternalNoteSection"\)\.hidden=raulCreating/);
 assert.match(html,/if\(status!=="Отменён"&&hasConflict/);
 assert.doesNotMatch(html,/findTightBookings|rejectEstimatedOverlap/);
 assert.match(html,/await persistOrder\(pendingOrder,\{refresh:!payment,attempt:draft,beforeWrite,base:original,resolution,createChoice\}\)/);
});
