"use strict";
// Real staff editor with all HTTP requests handled locally. No provider, push or live employee.
const assert=require("node:assert/strict");
const {existsSync,readFileSync,mkdirSync}=require("node:fs");
const path=require("node:path");
const {chromium,webkit}=require("playwright");
const root=path.resolve(__dirname,".."),origin="https://crm.test";
const catalog=JSON.parse(readFileSync(path.join(root,"sql/20261220011030_rabota_personal_access.sql"),"utf8").split("$json$")[1]);
const owner="10000000-0000-4000-8000-000000000001";
const manager="10000000-0000-4000-8000-000000000002";
const stamp="2026-12-20T01:00:00Z";
const defaults=Object.fromEntries(catalog.flatMap(row=>[
  [row.key+".enabled",["orders","prospects","calendar","settings","clients","salary","home"].includes(row.key)],
  ...row.actions.map(action=>[row.key+"."+action.key,row.key==="orders"&&["full","create","edit","pay"].includes(action.key)]),
  ...(row.scopes?[[row.key+".scope","all"]]:[])
]));
function readMembership(url,user_id,role,queries){
  // Return only requested columns. A permissive fixture would hide a missing
  // access_api in the real PostgREST select and leave the legacy editor in use.
  const columns=(url.searchParams.get("select")||"").split(",");
  if(columns.includes("user_id"))queries.push(columns);
  const member={user_id,active:true,access_api:1,role,master_name:null,full_name:null,
    archived_at:null,blocked_at:null};
  return [Object.fromEntries(columns.map(name=>[name,member[name]]))];
}
async function run(browser){
  const context=await browser.newContext({viewport:{width:390,height:850},serviceWorkers:"block"});
  const errors=[],saves=[],queries=[],subjects=[];
  let revision=1,overrides={"orders.edit":false,"ai.enabled":true,"ai.chat":true};
  const subject={user_id:manager,role:"manager",active:true,status:"active",kind:"member",
    full_name:"Менеджер · тест",email:"test@example.invalid",activated_at:stamp,revision};
  const read=()=>({...subject,catalog,defaults,overrides,rights:{...defaults,...overrides},revision,
    staff:[{id:manager,name:subject.full_name}],cashboxes:[{id:"cash",name:"Наличные"},{id:"card",name:"Карта"}]});
  await context.route("**/*",route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin){
      const file=path.resolve(root,url.pathname==="/"?"index.html":"."+url.pathname);
      if(!file.startsWith(root+path.sep)||!existsSync(file))return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(!url.hostname.endsWith(".supabase.co"))return route.abort();
    const json=value=>route.fulfill({json:value});
    switch(url.pathname.split("/").at(-1)){
      case "user":return json({id:owner,email:"qa@example.invalid"});
      case "rabota_members":return json(readMembership(url,owner,"owner",queries));
      case "rabota_staff_list":return json([subject]);
      case "rabota_staff_detail":return json({member:subject,audit:[]});
      case "rabota_access_v1":
        subjects.push([req.method(),url.searchParams.get("p_user_id")]);
        return json(url.searchParams.get("p_user_id")===manager?read():
        {user_id:owner,role:"owner",revision:1,rights:{}});
      case "rabota_set_access_v1":{
        const intent=req.postDataJSON();
        assert.equal(intent.p_user_id,manager);
        saves.push(intent);
        if(saves.length===1)return route.abort("connectionreset");
        if(saves.length===2)assert.deepEqual(intent,saves[0]);
        assert.equal(intent.p_revision,revision);
        overrides=intent.p_overrides;revision++;
        return json(read());
      }
      default:return json([]);
    }
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7500);
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
    access_token:"fixture-access",refresh_token:"fixture-refresh",expires_at:4102444800})));
  try{
    await page.goto(origin+"/?view=settings");
    await page.locator('#rdSettings [data-settings-page="staff"]').click();
    await page.locator('[data-settings-member="'+manager+'"]').click();
    await page.locator('[data-staff-section="permissions"]').click();
    const form=page.locator(".staff-rights form");
    const wallet=form.getByRole("checkbox",{name:"Доступ к кассе Рауля"});
    const receive=form.getByRole("checkbox",{name:"Принимать деньги от Рауля"});
    const check=form.getByRole("checkbox",{name:"Сверка и детализация"});
    const btn=name=>form.getByRole("button",{name,exact:true});
    const expand=()=>form.locator('[aria-controls="staff-rights-wallet"]').click();
    const save=()=>btn("Сохранить права").click();
    assert.equal(await wallet.isChecked(),false);
    assert.equal(await form.locator("#staff-rights-ai").count(),0);
    assert.doesNotMatch(await form.textContent(),/ИИ/);
    assert.ok(queries.length>0&&queries.every(columns=>columns.includes("access_api")));
    assert.ok(subjects.some(([method,id])=>method==="GET"&&id===owner));
    assert.ok(subjects.some(([method,id])=>method==="GET"&&id===manager));
    await expand();
    await btn("Приём и сверка").click();
    assert.equal(await receive.isChecked(),true);assert.equal(await check.isChecked(),true);
    for(const width of [360,375,390,430,1280]){
      await page.setViewportSize({width,height:850});
      assert.ok(await form.evaluate(node=>node.scrollWidth<=node.clientWidth+1&&
        document.getElementById("appScreen").scrollWidth<=window.innerWidth+1),"Layout at "+width);
      if(width===390&&process.env.RIGHTS_SCREEN_DIR){
        mkdirSync(process.env.RIGHTS_SCREEN_DIR,{recursive:true});
        await form.locator('[aria-controls="staff-rights-wallet"]').evaluate(node=>node.scrollIntoView({block:"start"}));
        await page.screenshot({path:path.join(process.env.RIGHTS_SCREEN_DIR,"staff-rights.png")});
      }
    }
    await btn("Приём денег").click();
    assert.equal(await receive.isChecked(),true);assert.equal(await check.isChecked(),false);
    assert.equal(await form.getByLabel("Видеть сумму и состояние расчётов").isChecked(),false);
    await save();
    await page.getByText(/Сохранение не подтверждено/).waitFor();
    await save();
    await page.getByText("Права сохранены.").waitFor();
    assert.deepEqual(overrides,{"orders.edit":false,"ai.enabled":true,"ai.chat":true,"wallet.enabled":true,"wallet.receive":true});
    await expand();
    await btn("Только просмотр").click();
    assert.equal(await receive.isChecked(),false);
    assert.equal(await form.getByLabel("Видеть сумму и состояние расчётов").isChecked(),true);
    await wallet.uncheck();
    assert.equal(await receive.isDisabled(),true);
    assert.equal(await form.locator(".staff-rights-summary").textContent().then(s=>s.includes("Касса Рауля")),false);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
async function delegated(browser,role,full=true){
  const context=await browser.newContext({viewport:{width:390,height:850},serviceWorkers:"block"});
  const errors=[],writes=[],queries=[];
  const employee="10000000-0000-4000-8000-000000000003";
  let revision=1;
  const details=role==="manager";
  const rights={...defaults,"orders.full":full,"orders.scope":"own","orders.edit":false,"orders.create":false,
    "orders.pay":false,"calendar.enabled":false,"reports.enabled":true,"reports.orders":full,
    "reports.sources":full,"reports.details":details,"reports.amounts":false,"reports.profit":full,
    "expenses.enabled":true,"expenses.create":false,"payments.enabled":true,"payments.create":true,
    "payments.staff":[manager],"payments.cashboxes":["card"],"salary.enabled":true,
    "salary.payout":true,"salary.staff":[employee],"salary.cashboxes":["cash"],
    "business.enabled":true,"business.pricing":true,"settings.system":true,"ai.enabled":true,"ai.chat":true};
  await context.route("**/*",route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin){
      const file=path.resolve(root,url.pathname==="/"?"index.html":"."+url.pathname);
      if(!file.startsWith(root+path.sep)||!existsSync(file))return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(!url.hostname.endsWith(".supabase.co"))return route.abort();
    const json=value=>route.fulfill({json:value});
    switch(url.pathname.split("/").at(-1)){
      case "user":return json({id:manager,email:"staff@example.invalid"});
      case "rabota_members":return json(readMembership(url,manager,role,queries));
      case "rabota_access_v1":return json({user_id:manager,role,revision,rights});
      case "rabota_order_sources_v1":return json({user_id:manager,role,orders:[]});
      case "rabota_finance_access_v1":return json({receipts:[],expenses:[],refunds:[],cashbook:[],staff:[],
        profit:!rights["reports.profit"]?[]:details?
          [{order_number:1191,net_profit:3250.15,pending:false},{order_number:1192,net_profit:-1.02,pending:false},
            {order_number:1193,net_profit:null,pending:true}]:
          [{net_profit:3249.13,pending:false},{net_profit:null,pending:true}],
        salaries:[{employee_id:employee,employee_name:"Сотрудник · тест",role:"helper",earned:3000,paid:1800,due:1200}]});
      case "rabota_helper_payout_v1":{
        writes.push(req.postDataJSON());
        return json({id:"10000000-0000-4000-8000-000000000004"});
      }
      default:return json([]);
    }
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7500);
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
    access_token:"fixture-access",refresh_token:"fixture-refresh",expires_at:4102444800})));
  const click=key=>page.locator('#rdMobileNav [data-page="'+key+'"]').click();
  try{
    await page.goto(origin+(role==="helper"?"/?view=ai":"/?view=orders"));
    await page.locator(full?"#ordersArea":"#rdAssignments").waitFor({state:"visible"});
    assert.equal(await page.locator('#aiChatLink,[data-page="ai"]').count(),0);
    assert.equal(await page.evaluate(()=>window.__rdNavigate("ai")),false);
    assert.equal(await page.locator("#newOrderBtn").isVisible(),false);
    await click("settings");
    assert.equal(await page.locator('#rdSettings [data-settings-page="staff"]').isVisible(),false);
    await page.locator('#rdSettings [data-settings-page="system"]').click();
    assert.equal(await page.getByText("Открыть резервные копии в Supabase").isVisible(),false);
    await click("reports");
    const report=page.locator("#rdReports");
    const profit=report.locator('[data-report="profit"]');
    if(full){
      await profit.click();
      const net=report.locator("[data-profit-total]");
      await net.waitFor();
      assert.equal((await net.textContent()).replace(/\s/g,""),"3249,13₽");
      assert.equal(await report.locator("[data-profit-row]").count(),details?3:0);
      assert.equal(await report.getByText("Заказ № 1191").isVisible(),details);
      assert.equal(await report.getByText("На сверке",{exact:true}).isVisible(),details);
      assert.equal(await report.getByText("Скачать CSV").isVisible(),false);
      await page.locator("#rdScreenBack").click();
      await report.locator('[data-report="orders"]').click();
      assert.equal(await report.getByText("Скачать CSV").isVisible(),false);
    }else assert.equal(await profit.isVisible(),false);
    await click("expenses");
    assert.equal(await page.locator("#exMain").isVisible(),true);
    assert.equal(await page.locator("#newExpenseBtn").isVisible(),false);
    await click("payments");
    const panel=page.locator("#rdEmployeeFinance");
    await panel.getByText("Оформить поступление").waitFor();
    assert.deepEqual(await panel.locator("select option").allTextContents(),["Карта"]);
    await click("salary");
    const payout=panel.getByText("Оформить выплату");
    await payout.waitFor();
    assert.deepEqual(await panel.locator("select option").allTextContents(),["Наличные"]);
    await panel.getByLabel("Сумма, ₽").fill("1200,01");
    await panel.getByLabel("Основание").fill("Тест");
    await payout.click();
    assert.equal(writes.length,0);
    await panel.getByLabel("Сумма, ₽").fill("1200");
    await payout.click();
    await panel.getByText("Операция проведена.").waitFor();
    assert.equal(writes.length,1);
    assert.equal(writes[0].p_member,employee);
    assert.equal(writes[0].p_amount,1200);
    assert.equal(writes[0].p_method,"cash");
    rights["salary.enabled"]=false;rights["salary.payout"]=false;rights["reports.profit"]=false;revision++;
    await page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await page.locator('#rdMobileNav [data-page="salary"]').waitFor({state:"hidden",timeout:22000});
    assert.equal(await panel.textContent(),"");
    assert.ok(queries.length>=2&&queries.every(columns=>columns.includes("access_api")));
    await click("reports");
    assert.equal(await profit.isVisible(),false);
    assert.equal(await report.locator("[data-profit-total]").count(),0);
    assert.deepEqual(errors,[]);
  }catch(error){
    if(errors.length)console.error(errors);
    throw error;
  }finally{await context.close();}
}
(async()=>{
  const engine=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);await delegated(browser,"manager");await delegated(browser,"helper");await delegated(browser,"helper",false);console.log("PASS",engine.name(),"session marker, scoped net profit, delegation, wallet presets, retry, 360–430 px and desktop");}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
