"use strict";
// Browser tests use only synthetic data and intercept every request.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {chromium,webkit}=require("playwright");
const root=path.resolve(__dirname,"..");
const engine=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
const stamp="2032-01-01T22:15:34.235Z"; // Moscow Jan 2, 01:15
const normal={wallet:false,receiver:"master",can_choose:false,can_pay:true,can_edit:false,
  can_backdate:true,backdate_days:7,server_now:stamp,till_opened_at:"2031-12-01T00:00:00+03:00",
  wallet_started_at:"2026-12-20T00:00:00+03:00",can_reconcile_opening:false};
const owner={...normal,can_choose:true,backdate_days:null,can_reconcile_opening:true};
const origin="https://crm.test";
async function timePicker(browser,width){
  const context=await browser.newContext({viewport:{width,height:740},timezoneId:"America/Los_Angeles",
    serviceWorkers:"block",isMobile:width<600});
  try{
    await context.route("**/*",route=>route.abort());
    const page=await context.newPage();
    page.setDefaultTimeout(4000);
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.setContent('<!DOCTYPE html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><body class="rd"><button id="open">Заказ</button></body></html>');
    for(const file of ["ui-theme.css","app-shell.css","order-payment.css"])
      await page.addStyleTag({path:path.join(root,file)});
    for(const file of ["app-services.js","order-model.js","order-payment.js"])
      await page.addScriptTag({path:path.join(root,file)});
    const open=info=>page.evaluate(info=>{
      document.querySelector("#open").focus();
      window.payment=window.__rdPaymentPrompt({name:"Учебная заявка",master:"Тестовый мастер",
        serviceType:"flush",price:12512,radiators:5,floorLoops:0,travelAmount:321},{info});
    },info);
    const dialog=page.locator(".rd-pay-dialog"),field=name=>dialog.locator('[name="'+name+'"]');
    const submit=()=>dialog.locator(".rd-pay-confirm").click();
    const result=async()=>{await submit();return page.evaluate(async()=>(await window.payment).moneyData);};
    const fit=async()=>assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&
      Array.from(el.querySelectorAll("input,select")).filter(n=>n.getClientRects().length)
        .every(n=>n.getBoundingClientRect().right<=el.getBoundingClientRect().right)));
    await open(normal);
    assert.equal(await field("payWhen").inputValue(),"now");
    assert.equal(await field("paidTime").isVisible(),false);
    assert.equal(await field("receiver").isVisible(),false);
    assert.match(await dialog.innerText(),/Деньги получает Тестовый мастер/);
    const fast=await result();
    assert.equal("paid_at" in fast,false);
    assert.equal(fast.receiver,"master");
    await open({...normal,receiver:"company",can_backdate:false});
    assert.equal(await field("payWhen").isVisible(),false);
    const locked=await result();
    assert.equal(locked.receiver,"company");
    assert.equal("paid_at" in locked,false);
    await open(normal);
    await field("payWhen").selectOption("yesterday");
    assert.equal(await field("paidDay").inputValue(),"2032-01-01");
    assert.ok(await field("paidDay").isDisabled());
    await submit();
    assert.match(await dialog.locator(".rd-pay-error").innerText(),/время/);
    await field("paidTime").fill("19:48");
    await fit();
    const late=await result();
    assert.equal(late.paid_at,"2032-01-01T19:48:00+03:00");
    assert.equal("before_opening" in late,false);
    await open(normal);
    await field("payWhen").selectOption("date");
    assert.equal(await field("paidDay").getAttribute("min"),"2031-12-26");
    assert.equal(await field("paidDay").getAttribute("max"),"2032-01-02");
    await field("paidDay").fill("2031-12-25");
    await field("paidTime").fill("22:01");
    await submit();
    assert.match(await dialog.locator(".rd-pay-error").innerText(),/дату/);
    await field("paidDay").fill("2032-01-02");
    await submit();
    assert.match(await dialog.locator(".rd-pay-error").innerText(),/будущем/);
    await field("paidDay").fill("2031-12-26");
    assert.equal((await result()).paid_at,"2031-12-26T22:01:00+03:00");
    await open({...normal,receiver:"company",till_opened_at:stamp});
    await field("payWhen").selectOption("yesterday");
    await field("paidTime").fill("23:45");
    assert.equal(await field("opening").isVisible(),false);
    await submit();
    assert.match(await dialog.locator(".rd-pay-error").innerText(),/только владелец/);
    await field("payWhen").selectOption("now");
    assert.equal("paid_at" in await result(),false);
    await open({...owner,wallet:true});
    await field("payWhen").selectOption("date");
    await field("paidDay").fill("2026-12-18");
    await field("paidTime").fill("17:23");
    assert.equal(await field("paidDay").getAttribute("min"),null);
    assert.ok(await field("opening").isVisible());
    await submit();
    assert.match(await dialog.locator(".rd-pay-error").innerText(),/Подтвердите/);
    await field("opening").check();
    await field("receiver").selectOption("company");
    assert.equal(await field("opening").isChecked(),false);
    assert.match(await dialog.locator("#rdPayOpening").innerText(),/начальном остатке/);
    await fit();
    await field("opening").check();
    const early=await result();
    assert.equal(early.before_opening,true);
    assert.equal(early.receiver,"company");
    assert.equal(early.paid_at,"2026-12-18T17:23:00+03:00");
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
async function staff(browser,role){
  const manager=role==="manager";
  const member={user_id:"10000000-0000-4000-8000-000000000003",role,active:true,status:"active",kind:"member",
    full_name:"Учебный сотрудник",email:"member@example.invalid",activated_at:stamp,revision:1};
  const actor={user_id:"10000000-0000-4000-8000-000000000004",role:"owner",active:true,access_api:1};
  const context=await browser.newContext({viewport:{width:360,height:800},serviceWorkers:"block"});
  const writes=[],errors=[],reads=[];
  let policy={receiver:"choice",receiver_configured:false,backdate:true,revision:8};
  await context.route("**/*",route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin){
      const file=path.resolve(root,url.pathname==="/"?"index.html":"."+url.pathname);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(!url.hostname.endsWith(".supabase.co"))return route.abort();
    const json=value=>route.fulfill({json:value});
    switch(url.pathname.split("/").at(-1)){
      case "user":return json({id:actor.user_id,email:"owner@example.invalid"});
      case "rabota_members":return json([actor]);
      case "rabota_staff_list":return json([member]);
      case "rabota_staff_detail":return json({member,audit:[]});
      case "rabota_access_v1":return json(url.searchParams.get("p_user_id")===member.user_id?
        {...member,rights:{},defaults:{},overrides:{},catalog:[{key:"orders",label:"Заказы",actions:[]}]}:
        {...actor,earnings_api:1,payments_api:1,revision:1,rights:{}});
      case "rabota_payment_policy_v1":{
        const intent=req.postDataJSON();
        assert.equal(intent.p_member,member.user_id);
        if(!intent.p_data){reads.push(intent);return json(policy);}
        writes.push(intent);
        if(writes.length===1)return route.abort("connectionreset");
        assert.deepEqual(writes[1],writes[0]);
        assert.equal(intent.p_revision,8);
        policy={...policy,...intent.p_data,revision:9,receiver_configured:!manager,
          audit:[{at:stamp,by:"Тестовый владелец",receiver:"company",backdate:false}]};
        return json(policy);
      }
      default:return json([]);
    }
  });
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
    access_token:"fixture-access",refresh_token:"fixture-refresh",expires_at:4102444800})));
  try{
    await page.goto(origin+"/?view=settings");
    await page.locator('#rdSettings [data-settings-page="staff"]').click();
    await page.locator('[data-settings-member="'+member.user_id+'"]').click();
    await page.locator('[data-staff-section="permissions"]').click();
    const section=page.locator(".staff-payment-policy");
    await section.waitFor();
    assert.equal(reads.length,0);
    await section.locator("summary").click();
    const toggle=section.getByRole("checkbox");
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(),true);
    assert.equal(await section.locator("select").count(),manager?0:1);
    if(!manager){
      assert.equal(await section.locator("select").inputValue(),"legacy");
      await section.locator("select").selectOption("company");
    }
    await toggle.uncheck();
    assert.ok(await section.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const save=section.getByRole("button",{name:"Сохранить приём оплаты"});
    await save.click();
    await section.getByText(/Сервер не подтвердил сохранение/).waitFor();
    await save.click();
    await section.getByText("Условия приёма оплаты сохранены.").waitFor();
    assert.deepEqual(writes[0].p_data,manager?{backdate:false}:{receiver:"company",backdate:false});
    assert.equal(await save.isDisabled(),true);
    await section.locator(".staff-audit summary").click();
    assert.match(await section.innerText(),/Тестовый владелец/);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
async function newOrder(browser){
  const {fixture}=require("./module-navigation-browser.cjs");
  const app=await fixture(browser,process.argv.includes("--built")?path.join(root,"dist"):root,390,"manager",{height:844});
  const {page}=app,actions=[],rows=[],drafts=[];
  const member={user_id:"fixture-manager",role:"manager",active:true,access_api:1};
  const rights=Object.fromEntries(["orders.enabled","orders.full","orders.create","orders.edit","orders.assign",
    "orders.pay","orders.complete","calendar.enabled","settings.enabled"].map(k=>[k,true]));
  const policy={...normal,receiver:"company",wallet:true};
  await page.route("**/rabota_members?*",route=>route.fulfill({json:[member]}));
  await page.route("**/rpc/rabota_access_v1*",route=>route.fulfill({json:{
    ...member,role:"manager",revision:1,rights,payments_api:1,earnings_api:1,wallet_master_id:"fixture-master"}}));
  await page.route("**/rpc/rabota_assignable_masters_v2",route=>route.fulfill({json:[
    {user_id:"fixture-master",master_name:"Мастер тестовой кассы"}]}));
  await page.route("**/rpc/rabota_payment_draft_v1",route=>{
    drafts.push(route.request().postDataJSON());
    return route.fulfill({json:policy});
  });
  await page.route("**/rabota_orders*",route=>{
    const req=route.request();
    if(req.method()==="POST")rows.push({...req.postDataJSON(),assigned_user_id:"fixture-master",
      created_by:member.user_id,order_number:12345,updated_at:stamp});
    return route.fulfill({json:rows});
  });
  await page.route("**/rpc/rabota_order_money_info_v1",route=>route.fulfill({json:{
    ...policy,version:stamp,can_edit:true,can_pay:!rows[0].paid}}));
  let receipt;
  await page.route("**/rpc/rabota_order_money_v1",route=>{
    const payload=route.request().postDataJSON();
    actions.push(payload);
    if(payload.p_action==="check")return route.fulfill({json:receipt});
    const data=payload.p_data;
    Object.assign(rows[0],{status:"Выполнен",paid:true,payment_amount:data.total/100,
      paid_by:member.user_id,payment_received_by:data.receiver,payment_method:"cash",paid_at:data.paid_at});
    receipt={ok:true,order_id:payload.p_order_id,amount:data.total/100,
      method:"cash",receiver:data.receiver,replayed:true};
    return route.abort("connectionreset");
  });
  try{
    await page.goto(origin+"/?view=orders");
    await page.waitForFunction(()=>window.__rdBusinessSettings?.ready("pricing")&&ordersLoaded);
    await page.locator("#newOrderBtn").click();
    await page.fill("#clientName","Учебный заказ");
    await page.fill("#clientPhone","79000000018");
    await page.selectOption("#clientSource","unknown");
    await page.fill("#master","Мастер тестовой кассы");
    await page.fill("#orderTime","11:00");
    await page.fill("#radiators","5");
    await page.fill("#price","10400");
    await page.locator("#orderAdvanced > summary").click();
    await page.selectOption("#orderStatus","Выполнен");
    const dialog=page.locator(".rd-pay-dialog");
    await dialog.getByText(/Деньги получает компания/).waitFor();
    assert.deepEqual(drafts,[{p_master:"fixture-master"}]);
    await dialog.locator('[name="payWhen"]').selectOption("yesterday");
    await dialog.locator('[name="paidTime"]').fill("21:03");
    await dialog.locator(".rd-pay-confirm").click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(actions.map(op=>op.p_action),["pay","check"]);
    assert.equal(actions[0].p_request_id,actions[1].p_request_id);
    assert.equal(actions[0].p_data.paid_at,"2032-01-01T21:03:00+03:00");
    assert.equal(actions[0].p_data.receiver,"company");
  }finally{await app.close();}
}
(async()=>{
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH||
    (engine===chromium?process.env.CHROMIUM_PATH:undefined)});
  try{
    for(const width of [360,375,390,430,1120])await timePicker(browser,width);
    for(const role of ["master","manager"])await staff(browser,role);
    await newOrder(browser);
  }finally{await browser.close();}
  console.log("PASS",engine.name(),"receiver policy, retry, Moscow payment day, limits and prior settlement");
})().catch(error=>{console.error(error);process.exitCode=1;});
