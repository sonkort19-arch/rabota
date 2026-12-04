/* Single existing owner order form, shared by every authorized role. */
"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
const read=name=>fs.readFileSync(path.join(root,name),"utf8");
const html=read("index.html");
const css=read("mobile-order-form.css");
const availability=read("order-availability.js");

test("shared owner form has one real input for every original order field",()=>{
  for(const id of ["clientName","clientPhone","clientAddress","radiators","floorLoops",
    "price","master","orderDate","orderTime","orderStatus","radiatorType","orderDetails",
    "orderMasterNote"]){
    assert.equal((html.match(new RegExp('id="'+id+'"',"g"))||[]).length,1,id);
  }
  assert.match(html,/id="clientName"[^>]*required/);
  assert.match(html,/id="clientPhone"[^>]*required/);
  assert.match(html,/id="orderTime"[^>]*required/);
  assert.match(html,/id="orderAdvanced"/);
  assert.equal((html.match(/class="order-submit-bar"/g)||[]).length,1);
  assert.match(html,/id="formStatus" role="status" aria-live="polite"/);
});

test("all authorized roles use the original owner form, without alternate presentation files",()=>{
  assert.equal((html.match(/id="orderForm"/g)||[]).length,1);
  assert.doesNotMatch(html,/master-quick|mq-master-only|mq-owner-only|data-mq-step/);
  assert.doesNotMatch(css,/master-quick/);
  assert.doesNotMatch(availability,/master-quick|raulQuick/);
  for(const name of ["master-quick-order.css","master-quick-premium.css","master-quick-order.js"])
    assert.equal(fs.existsSync(path.join(root,name)),false,name);
  assert.match(html,/href="\/mobile-order-form\.css\?v=[^"]+"/);
  assert.match(css,/#orderOverlay \.sheet\s*\{/);
  assert.match(html,/Система отопления<\/div>/);
  assert.match(html,/Дополнительные параметры/);
});

test("saving, conflicts, confirmation, finance guard and role restrictions remain original",()=>{
  assert.match(html,/const raulCreating=raulCanCreateOrder\(\)/);
  assert.match(html,/if\(orderSaving\|\|!draft\|\|overlay\.hidden\)return/);
  assert.match(html,/if\(status!=="Отменён"&&hasConflict/);
  assert.match(html,/const busy=findTightBookings/);
  assert.match(html,/if\(!confirm\("Внимание:/);
  assert.match(html,/await persistOrder\(order,\{refresh:!payment,attempt:draft,beforeWrite,base:original,resolution,createChoice\}\)/);
  assert.match(html,/price:controls\.price\.value===""\?null:Number\(controls\.price\.value\)/);
  assert.match(html,/advanced\.open=Boolean\(existing\)/);
  assert.match(html,/controls\.master\.readOnly=raulCreating/);
});

test("role permissions and occupancy estimates are independent of presentation",()=>{
  assert.match(html,/if\(orderSaving\|\|!canCreateOrder\(\) \|\| \(currentRole==="master" && \(id!==undefined \|\| !raulCreating\)\)\)return/);
  assert.match(html,/controls\.master\.readOnly=raulCreating/);
  assert.match(html,/getElementById\("orderMasterField"\)\.hidden=raulCreating/);
  assert.match(html,/controls\.status\.disabled=raulCreating/);
  assert.match(html,/controls\.paid\.disabled=raulCreating/);
  assert.match(html,/getElementById\("orderInternalNoteSection"\)\.hidden=raulCreating/);
  assert.match(html,/open\(getOrders\(\),editingId,\{estimateOccupancy:raulCreating\}\)/);
  assert.match(availability,/estimateOccupancy=options\.estimateOccupancy===true/);
  assert.match(availability,/visible=false;\s*editingId=null;\s*estimateOccupancy=false/);
  assert.match(html,/const overlap=window\.__rdBookingTimeline\?\.findAt/);
  assert.match(availability,/const selectable=!estimatedBusy&&/);
  assert.match(availability,/renderBookingRows\(existing,rows\)/);
  assert.match(availability,/el\("div","oa-booking-row"\)/);
  assert.match(availability,/helper\.format\(block\.start\)/);
  assert.match(availability,/helper\.format\(block\.end\)/);
});

test("configured suggestions and time selection keep existing business checks",()=>{
  const {defaults,suggestedTimes}=require("../modules/business-settings.js");
  assert.deepEqual(suggestedTimes(defaults.schedule),["10:00","15:00","18:00"]);
  assert.deepEqual(suggestedTimes(defaults.schedule,true),["10:00","12:30","15:00","18:00"]);
  assert.match(availability,/suggestedTimes\(rules\(\),estimateOccupancy\)/);
  assert.match(availability,/const state=timeState\(time,date,master\)/);
  assert.match(availability,/button\.disabled=!selectable/);
  assert.match(availability,/timeInput\.dispatchEvent\(new Event\("change"/);
});

test("new order has a clickable seven-day strip using existing master workload colours",()=>{
  assert.match(html,/id="oaWeekStrip" class="oa-week-strip"/);
  assert.match(html,/id="oaCalendarBody" class="oa-calendar-body" hidden/);
  assert.match(availability,/const monday=new Date\(selected\.getFullYear\(\)/);
  assert.match(availability,/window\.__rdCalendarLoad\?\.estimateDay\(stats\.all,date\)/);
  assert.match(availability,/button\.addEventListener\("click",\(\)=>selectDate\(date\)\)/);
  assert.match(availability,/renderMonth\(\);\s*renderWeek\(\);\s*renderDay\(\)/);
});
