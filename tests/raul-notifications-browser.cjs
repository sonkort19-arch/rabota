"use strict";
// Real UI, intercepted requests only. No subscription or external integration.
const assert=require("node:assert/strict");
const path=require("node:path");
const {chromium,webkit}=require("playwright");
const {fixture}=require("./module-navigation-browser.cjs");
const source=path.resolve(__dirname,"..");
const engine=process.env.TEST_BROWSER||"chromium";
const route=path=>new RegExp("/rest/v1/"+path+"(?:\\?|$)");
const eventId="e0000000-0000-4000-8000-000000000001";
const order={id:"10000000-0000-4000-8000-000000000001",order_number:1234,
  appointment_date:"2032-05-10",appointment_time:"14:30:00",name:"Учебная заявка",phone:"79000000001",
  master:"Учебный мастер",assigned_user_id:"fixture-master",status:"Записан",paid:false,price:10000,
  radiators:5,floor_loops:0,travel_amount:1000,created_at:"2032-05-10T01:00Z",updated_at:"2032-05-10T01:00Z"};
async function run(browser,role,width){
  const scenario=await fixture(browser,source,width,role,{height:844,standalone:true,masterName:order.master});
  const {page}=scenario,actor="fixture-"+role;
  const master=role==="master";
  page.setDefaultTimeout(7500);
  const unread=[{id:eventId,event:master?"departure":"move",order_id:order.id,order_number:order.order_number,
    visit_date:order.appointment_date,visit_time:order.appointment_time}];
  let acknowledgements=0;
  const assignments=[],walletNotices=[];
  try{
    await page.clock.setFixedTime(new Date("2032-05-10T11:00Z"));
    await page.route(route("rabota_members"),r=>r.fulfill({json:[{user_id:actor,role,
      master_name:master?order.master:null,access_api:1,active:true}]}));
    await page.route(route("rpc/rabota_access_v1"),r=>r.fulfill({json:{
      user_id:actor,role,revision:1,work_inbox:true,wallet_master:master,wallet_master_id:"fixture-master",
      rights:{"orders.enabled":true,"orders.full":true,"orders.raul_workspace":master,
        "calendar.enabled":true,"settings.enabled":master,"settings.notifications":master,
        "reminders.enabled":false,"wallet.enabled":master,"wallet.balance":master}}}));
    await page.route(route("rpc/rabota_raul_archive_v1"),r=>r.fulfill({json:{user_id:actor,orders:[]}}));
    await page.route(route("rpc/rabota_wallet_v1"),r=>r.fulfill({json:{count:0,master,balance:0,notices:walletNotices}}));
    await page.route(route("rabota_order_notifications"),r=>r.fulfill({json:assignments}));
    await page.route(route("rabota_orders"),r=>r.fulfill({json:[order]}));
    if(master)await page.route(route("rpc/rabota_raul_orders_v1"),r=>{
      assert.equal(r.request().method(),"GET");
      return r.fulfill({json:[order]});
    });
    await page.route(route("rpc/rabota_raul_inbox_v1"),r=>{
      assert.equal(r.request().method(),"GET");
      return r.fulfill({json:{user_id:actor,notices:unread}});
    });
    await page.route(route("rpc/rabota_raul_inbox_read_v1"),r=>{
      assert.equal(r.request().method(),"POST");
      assert.deepEqual(r.request().postDataJSON(),{p_read:eventId});
      acknowledgements++;
      unread.length=0;
      return r.fulfill({json:{user_id:actor,notices:unread}});
    });
    const modal=page.locator(master?".master-order-sheet":".rd-order-dialog");
    await page.goto("https://crm.test/?work_event="+eventId);
    await modal.waitFor();
    assert.equal(new URL(page.url()).searchParams.has("work_event"),false);
    assert.ok((await modal.innerText()).includes(order.name));
    await modal.locator(master?".mw-order-modal-close":".rd-order-close").click();
    const list=page.locator(".push-work-list"),badge=page.locator("#pushUnreadCount");
    const bell=page.locator("#pushBellBtn");
    assert.equal(await badge.innerText(),"1");
    await bell.click();
    await list.getByText(master?/Скоро выезд/:/Визит перенесён/).waitFor();
    assert.ok(await list.evaluate(node=>node.scrollWidth<=node.clientWidth+1&&node.getBoundingClientRect().right<=innerWidth+1));
    await list.getByRole("button",{name:"Открыть заказ"}).click();
    await modal.waitFor();
    await modal.locator(master?".mw-order-modal-close":".rd-order-close").click();
    assert.equal(acknowledgements,0);
    await bell.click();
    await list.getByRole("button",{name:"Прочитано"}).click();
    await badge.waitFor({state:"hidden"});
    assert.equal(acknowledgements,1);
    await page.goto("https://crm.test/?work_event="+eventId);
    await page.waitForFunction(()=>!new URL(location.href).searchParams.has("work_event"));
    assert.equal(await modal.count(),0,"Stale link opened a hidden order");
    if(master){
      assignments.push({id:9,order_id:order.id,client_name:order.name,visit_date:order.appointment_date});
      await page.goto("https://crm.test/?assignment=9");
      await modal.waitFor();
      assert.equal(new URL(page.url()).searchParams.has("assignment"),false);
      await modal.locator(".mw-order-modal-close").click();
      assignments.length=0;
      unread.push({id:eventId,event:"transfer",status:"rejected"});
      walletNotices.push({id:eventId,kind:"transfer",created_at:order.updated_at,
        detail:{status:"rejected",reason:"Учебный отказ",amount:123000}});
      await bell.click();
      await list.getByRole("button",{name:"Открыть кассу"}).click();
      await page.locator("dialog.wl-sheet").getByText("Учебный отказ").waitFor();
      assert.equal(acknowledgements,1,"Opening a result must not confirm or dismiss it");
    }
  }finally{await scenario.close();}
}
(async()=>{
  const browser=await ({chromium,webkit})[engine].launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const [role,width] of [["master",360],["manager",390],["owner",1280]])await run(browser,role,width);
    console.log("PASS",engine,"work notices and event navigation, no reminder module");
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
