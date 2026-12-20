"use strict";
const assert=require("node:assert/strict");
const path=require("node:path");
const {chromium,webkit}=require("playwright");
const root=path.resolve(__dirname,"..");
const engine=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
async function scenario(browser,width){
  const context=await browser.newContext({viewport:{width,height:760},isMobile:width<600,serviceWorkers:"block"});
  try{
    await context.route("**/*",route=>route.abort());
    const page=await context.newPage();
    page.setDefaultTimeout(4500);
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.setContent('<!DOCTYPE html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><body class="rd"><button id="open">Заказ</button></body></html>');
    for(const file of ["ui-theme.css","app-shell.css","order-payment.css"])
      await page.addStyleTag({path:path.join(root,file)});
    for(const file of ["app-services.js","order-model.js","modules/business-settings.js","order-payment.js"])
      await page.addScriptTag({path:path.join(root,file)});
    await page.evaluate(()=>{
      window.__rdBusinessSettings={value:key=>window.__rdBusinessSettingsModel.defaults[key],ready:()=>true};
      window.order={name:"Учебный заказ",serviceType:"flush",price:10000,radiators:5,floorLoops:0,travelAmount:1000};
      window.info={receiver:"master",wallet:true,can_choose:true,can_edit:true,can_pay:true};
      document.getElementById("open").focus();
      window.payment=window.__rdPaymentPrompt(window.order,{info:window.info});
    });
    const checkWidth=async()=>{
      assert.ok(await page.locator(".rd-pay-dialog").evaluate(element=>element.scrollWidth<=element.clientWidth+1));
    };
    const field=name=>page.locator('[name="'+name+'"]');
    const button=label=>page.getByRole("button",{name:label,exact:true});
    await checkWidth();
    assert.equal(await field("receiver").inputValue(),"master");
    await button("Изменить данные").click();
    assert.equal(await field("radiators").inputValue(),"5");
    await field("radiators").fill("8");
    await field("discount").fill("2000");
    await button("Всё верно — принять оплату").click();
    await page.locator(".rd-pay-error").filter({hasText:/причину/}).waitFor();
    await field("discountReason").selectOption("other");
    await button("Всё верно — принять оплату").click();
    await page.locator(".rd-pay-error").filter({hasText:/Поясните/}).waitFor();
    await field("comment").fill("Тестовая скидка");
    await page.getByRole("radio",{name:"Наличные + карта"}).check();
    await field("cash").fill("5000,01");
    assert.equal((await page.locator("#rdPayCard").innerText()).replace(/\s/g,""),"Накарту—9999,99₽");
    await checkWidth();
    await button("Всё верно — принять оплату").click();
    const result=await page.evaluate(()=>window.payment);
    assert.deepEqual(result.moneyData,{radiators:8,loops:0,service:1400000,travel:100000,discount:200000,
      discount_reason:"other",comment:"Тестовая скидка",total:1500000,cash:500001,card:999999,receiver:"master",reason:null});
    assert.equal(await page.evaluate(()=>document.activeElement.id),"open");
    await page.evaluate(data=>{
      window.paid={...window.order,price:14000,radiators:8};
      window.saved={...window.info,...data,can_pay:false,can_choose:false,can_correct:true};
      window.correction=window.__rdPaymentPrompt(window.paid,{correct:true,info:window.saved});
    },result.moneyData);
    assert.equal(await field("receiver").isVisible(),false);
    assert.equal(await field("cash").inputValue(),"5000,01");
    await field("list").fill("16000,02");
    await field("reason").fill("Уточнение до копейки");
    await checkWidth();
    await button("Сохранить исправление").click();
    const corrected=await page.evaluate(()=>window.correction);
    assert.equal(corrected.moneyData.total,1500002);
    assert.equal(corrected.moneyData.card,1000001);
    await page.evaluate(()=>{window.refund=window.__rdRefundPrompt(window.paid,window.saved);});
    await field("payer").selectOption("company");
    await field("allocation").selectOption("custom");
    await field("company").fill("15000,01");
    await button("Учесть полный возврат").click();
    await page.locator(".rd-pay-error").filter({hasText:/Доля компании/}).waitFor();
    await field("company").fill("9000,01");
    await field("trip").selectOption("yes");
    await field("manager").selectOption("cancel");
    await field("reason").fill("Тестовый возврат");
    await checkWidth();
    await button("Учесть полный возврат").click();
    const refund=await page.evaluate(()=>window.refund);
    assert.deepEqual(refund,{payer:"company",allocation:"custom",total:1500000,reason:"Тестовый возврат",
      travel_taken:true,manager:"cancel",company:900001,master:599999});
    await page.evaluate(()=>{window.payment=window.__rdPaymentPrompt(window.order,{info:{...window.info,can_choose:false,can_edit:false}});});
    assert.equal(await field("receiver").isVisible(),false);
    assert.equal(await button("Изменить данные").isVisible(),false);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>window.payment),null);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
async function fullShell(browser,paymentsEnabled=false){
  const {fixture}=require("./module-navigation-browser.cjs");
  const source=process.argv.includes("--built")?path.join(root,"dist"):root;
  const f=await fixture(browser,source,390,"manager",{height:844});
  const {page}=f,actions=[],rows=[];
  const rights={"orders.enabled":true,"orders.full":true,"orders.create":true,"orders.edit":true,"orders.assign":true,
    "orders.pay":true,"orders.complete":true,"calendar.enabled":true,"settings.enabled":true};
  await page.route("**/rabota_members?*",route=>route.fulfill({json:[{user_id:"fixture-manager",
    role:"manager",active:true,access_api:1}]}));
  await page.route("**/rpc/rabota_access_v1*",route=>route.fulfill({json:{user_id:"fixture-manager",
    role:"manager",revision:1,rights,payments_api:paymentsEnabled?1:undefined,
    wallet_master:false,wallet_master_id:"fixture-master"}}));
  await page.route("**/rpc/rabota_assignable_masters_v2",route=>route.fulfill({json:[
    {user_id:"fixture-master",master_name:"Мастер тестовой кассы"}]}));
  await page.route("**/rabota_orders*",route=>{
    const req=route.request();
    if(req.method()==="GET")return route.fulfill({json:rows});
    assert.equal(req.method(),"POST");
    const saved=req.postDataJSON();
    assert.equal(saved.paid,false);
    if(paymentsEnabled){
      assert.equal(saved.status,"Записан");
      assert.equal(saved.completed_at,null);
    }
    assert.equal(saved.master,"Мастер тестовой кассы");
    assert.equal(saved.price,10000);
    assert.equal(saved.radiators,5);
    rows.push({...saved,assigned_user_id:"fixture-master",created_by:"fixture-manager",order_number:12930,
      updated_at:"2026-12-20T01:00:00.123456+00:00"});
    return route.fulfill({json:rows});
  });
  await page.route("**/rpc/rabota_order_money_info_v1",route=>route.fulfill({json:{
    version:rows[0].updated_at,wallet:true,can_edit:true,can_pay:!rows[0].paid,
    can_correct:false,can_refund:false,receiver:"master",can_choose:false}}));
  let receipt;
  await page.route("**/rpc/rabota_order_money_v1",route=>{
    const payload=route.request().postDataJSON();
    assert.equal(payload.p_order_id,rows[0].id);
    assert.equal(payload.p_version,"2026-12-20T01:00:00.123456+00:00");
    assert.match(payload.p_request_id,/^[0-9a-f-]{36}$/);
    actions.push(payload);
    if(payload.p_action==="check")return route.fulfill({json:receipt});
    assert.equal(payload.p_action,"pay");
    const data=payload.p_data;
    assert.equal(data.receiver,"master");
    assert.equal(data.total,1500000);
    assert.equal(data.cash,500000);
    assert.equal(data.card,1000000);
    assert.equal(data.radiators,8);
    assert.equal(data.discount,200000);
    Object.assign(rows[0],{paid:true,status:"Выполнен",payment_amount:data.total/100,payment_method:"mixed",price:14000,
      paid_by:"fixture-manager",payment_received_by:data.receiver,radiators:data.radiators,
      updated_at:"2026-12-20T01:01:00.456789+00:00"});
    receipt={ok:true,order_id:payload.p_order_id,amount:15000,method:"mixed",receiver:"master",replayed:true};
    return route.abort("connectionreset");
  });
  try{
    await page.goto("https://crm.test/?view=orders");
    await page.waitForFunction(()=>window.__rdBusinessSettings?.ready("pricing")&&ordersLoaded);
    await page.locator("#newOrderBtn").click();
    await page.fill("#clientName","Учебный заказ");
    await page.fill("#clientPhone","79000000018");
    await page.selectOption("#clientSource","unknown");
    await page.fill("#master","Мастер тестовой кассы");
    await page.fill("#orderTime","11:00");
    await page.fill("#radiators","5");
    await page.fill("#price","10000");
    await page.fill("#orderTravelAmount","1000");
    await page.locator("#orderAdvanced > summary").click();
    await page.selectOption("#orderStatus","Выполнен");
    const dialog=page.locator(".rd-pay-dialog");
    await dialog.getByText(/Деньги получает Рауль/).waitFor();
    assert.equal(await dialog.locator(".rd-pay-unpaid").isVisible(),!paymentsEnabled);
    assert.equal(await dialog.locator('[name="receiver"]').isVisible(),false);
    await dialog.getByText("Изменить данные").click();
    await dialog.locator('[name="radiators"]').fill("8");
    await dialog.locator('[name="discount"]').fill("2000");
    await dialog.locator('[name="discountReason"]').selectOption("volume");
    await dialog.getByRole("radio",{name:"Наличные + карта"}).check();
    await dialog.locator('[name="cash"]').fill("5000");
    assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    if(process.env.PAYMENT_SCREEN_DIR){
      const fs=require("node:fs");
      fs.mkdirSync(process.env.PAYMENT_SCREEN_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.PAYMENT_SCREEN_DIR,"payment-example.png")});
    }
    await dialog.locator(".rd-pay-confirm").click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(actions.map(op=>op.p_action),["pay","check"]);
    assert.equal(actions[0].p_request_id,actions[1].p_request_id);
    assert.equal(await page.evaluate(()=>getOrders()[0].paid),true);
    assert.equal(await page.evaluate(()=>getOrders()[0].status),"Выполнен");
    assert.equal(await page.evaluate(()=>getOrders()[0].paymentAmount),15000);
    assert.equal(await page.evaluate(()=>getOrders()[0].paidBy),"fixture-manager");
  }finally{await f.close();}
}
(async()=>{
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH||
    (engine===chromium?process.env.CHROMIUM_PATH:undefined)});
  try{
    for(const width of [360,390,430,1280])await scenario(browser,width);
    await fullShell(browser);
    await fullShell(browser,true);
  }
  finally{await browser.close();}
  console.log("PASS",engine.name(),"360,390,430,1280: price, discount, split, correction, refund, focus");
})().catch(error=>{console.error(error);process.exitCode=1;});
