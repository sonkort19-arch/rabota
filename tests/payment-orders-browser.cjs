"use strict";
// Full shell, isolated HTTP fixture and fictitious orders only.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {chromium,webkit}=require("playwright");
const {fixture}=require("./module-navigation-browser.cjs");
const root=path.resolve(__dirname,"..");
const source=process.argv.includes("--built")?path.join(root,"dist"):root;
const engine=process.env.TEST_BROWSER==="webkit"?webkit:chromium;

async function scenario(browser,width,role="owner"){
  const app=await fixture(browser,source,width,role,{height:844,touch:width<600});
  const {page}=app,actor="fixture-"+role;
  const day="2032-05-10",stamp=day+"T06:00:00Z";
  const member={user_id:actor,role,active:true,access_api:1};
  const rights=Object.fromEntries(["orders.enabled","orders.full","orders.complete","orders.edit",
    "orders.pay","orders.history","calendar.enabled"].map(key=>[key,true]));
  const order={id:"10000000-0000-4000-8000-000000000001",order_number:1234,
    appointment_date:day,appointment_time:"14:30:00",name:"Учебный клиент",phone:"79000000001",address:"Тестовый дом",
    master:"Учебный мастер",assigned_user_id:"fixture-master",status:"В работе",paid:false,price:10000,
    radiators:5,floor_loops:0,travel_amount:1000,created_at:stamp,updated_at:stamp};
  const paid={...order,id:"10000000-0000-4000-8000-000000000002",order_number:1235,appointment_time:"16:00:00",
    name:"Учебная оплата",status:"Выполнен",paid:true,payment_amount:11000,paid_at:stamp,
    payment_received_by:"master",payment_method:"cash",paid_by:"fixture-master"};
  const transfer="10000000-0000-4000-8000-000000000003";
  let wallet=true,allowed=true,show=true;
  const calls=[];
  const dialog=page.locator(".rd-pay-dialog"),panel=page.locator(".rd-paid-income");
  const field=name=>dialog.locator('[name="'+name+'"]');
  const fit=async element=>assert.ok(await element.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  try{
    await page.clock.setFixedTime(new Date(stamp));
    await page.route("**/rabota_members?*",route=>route.fulfill({json:[member]}));
    await page.route("**/rpc/rabota_access_v1*",route=>route.fulfill({json:{
      ...member,payments_api:1,revision:1,rights,wallet_master:false,wallet_master_id:"fixture-master"}}));
    await page.route("**/rpc/rabota_wallet_v1",route=>route.fulfill({json:{count:0}}));
    await page.route("**/rabota_orders*",route=>route.fulfill({json:[order,paid]}));
    await page.route("**/rpc/rabota_order_money_info_v1",route=>{
      const isPaid=route.request().postDataJSON().p_order_id===paid.id;
      const income={revenue:1100000,master:750000,helper:0,manager:25000,expense:51,
        profit:324949,verified:show,receiver:"master",settlement:{open:0,confirmed_at:stamp,transfer_ids:[transfer]}};
      return route.fulfill({json:{wallet,receiver:wallet?"master":"company",version:stamp,total:1100000,
        travel:100000,service:1000000,discount:0,cash:1100000,card:0,can_edit:false,can_correct:false,
        can_pay:!isPaid,can_refund:allowed&&isPaid,income:isPaid?income:undefined}});
    });
    let receipt;
    await page.route("**/rpc/rabota_order_money_v1",route=>{
      const payload=route.request().postDataJSON();
      calls.push(payload);
      if(payload.p_action==="check")return route.fulfill({json:receipt});
      receipt={ok:true,order_id:paid.id,amount:11000,method:"cash",receiver:"master",replayed:true};
      Object.assign(paid,{status:"Отменён"});
      return route.abort("connectionreset");
    });
    await page.goto("https://crm.test/?view=orders");
    await page.waitForFunction(()=>window.__rdRights?.paymentsEnabled?.()&&ordersLoaded);
    const open=async id=>assert.ok(await page.evaluate(id=>window.__rdOpenOrderDetail(id),id));
    const close=()=>page.evaluate(()=>window.__rdCloseOrderDetail());
    await open(order.id);
    await page.getByRole("button",{name:"Завершить заказ",exact:true}).click();
    await dialog.waitFor();
    assert.equal(await dialog.locator(".rd-pay-unpaid").isVisible(),false);
    await fit(dialog);
    await page.keyboard.press("Escape");
    await close();
    assert.equal(calls.length,0);
    await open(paid.id);
    await page.locator(".rd-paid-actions button.secondary").first().waitFor();
    if(role!=="owner"){
      assert.equal(await panel.count(),0);
      assert.equal(await page.evaluate(id=>window.__rdRefundPayment(id),paid.id),false);
      return;
    }
    await panel.waitFor();
    assert.match((await panel.locator("summary").innerText()).replace(/\s/g,""),/Мойзаработок3249,49₽/);
    await panel.locator("summary").click();
    const text=await panel.innerText();
    assert.match(text,/Учтено в передаче/);
    assert.match(text,/Мастер и дорога/);
    assert.match(text,/0,51/);
    await fit(panel);
    if(process.env.PAYMENT_SCREEN_DIR&&width===390){
      fs.mkdirSync(process.env.PAYMENT_SCREEN_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.PAYMENT_SCREEN_DIR,"payment-order.png")});
    }
    await page.evaluate(()=>{window.__rdPayments={openOrderHistory:(...args)=>{window.link=args;}};});
    await panel.locator(".rd-paid-history").click();
    assert.deepEqual(await page.evaluate(()=>window.link),[paid.id,[transfer]]);
    show=false;
    await open(paid.id);
    await panel.getByText("Нужна сверка").waitFor();
    assert.equal(await panel.locator(".rd-paid-income-line").count(),0);
    await close();
    allowed=false;
    const warning=page.waitForEvent("dialog");
    const denied=page.evaluate(id=>window.__rdRefundPayment(id),paid.id);
    await (await warning).dismiss();
    assert.equal(await denied,false);
    allowed=true;
    wallet=false;
    await page.evaluate(id=>{window.cancelledRefund=window.__rdRefundPayment(id);},paid.id);
    await dialog.waitFor();
    assert.equal(await field("payer").isVisible(),false);
    assert.equal(await field("allocation").isVisible(),false);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>window.cancelledRefund),false);
    wallet=true;
    await page.evaluate(id=>{window.action=window.__rdRefundPayment(id);},paid.id);
    await dialog.waitFor();
    assert.equal(await page.evaluate(id=>window.__rdRefundPayment(id),paid.id),false);
    await field("payer").selectOption("company");
    await field("refundMethod").selectOption("mixed");
    await field("refundCash").fill("11000,01");
    await dialog.locator(".rd-pay-confirm").click();
    await dialog.locator(".rd-pay-error").filter({hasText:/наличными/}).waitFor();
    assert.equal(calls.length,0);
    await field("refundCash").fill("6999,99");
    assert.equal((await dialog.locator("#rdRefundCard").innerText()).replace(/\s/g,""),"Накарту—4000,01₽");
    await field("trip").selectOption("yes");
    await field("reason").fill("Учебный возврат");
    await fit(dialog);
    await dialog.locator(".rd-pay-confirm").click();
    assert.equal(await page.evaluate(()=>window.action),true);
    assert.deepEqual(calls.map(p=>p.p_action),["refund","check"]);
    assert.equal(calls[0].p_request_id,calls[1].p_request_id);
    assert.deepEqual(calls[0].p_data,{payer:"company",total:1100000,reason:"Учебный возврат",travel_taken:true,
      manager:"keep",allocation:"original",refund_cash:699999,refund_card:400001});
  }finally{await app.close();}
}
(async()=>{
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH||
    (engine===chromium?process.env.CHROMIUM_PATH:undefined)});
  try{
    for(const width of [360,390,430,1280])await scenario(browser,width);
    await scenario(browser,390,"manager");
  }finally{await browser.close();}
  console.log("PASS",engine.name(),"360,390,430,1280: full payment, owner earnings and full refund");
})().catch(error=>{console.error(error);process.exitCode=1;});
