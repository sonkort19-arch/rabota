/* Independent report checks through the actual CRM and intercepted, synthetic REST responses. */
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, webkit } = require("playwright");
const { fixture } = require("./module-navigation-browser.cjs");

const root = path.resolve(__dirname, "..");
const origin = "https://crm.test";
const frozen = new Date("2026-06-01T22:30:00Z"); // 2 June, 01:30 in Moscow.
const activated = "2026-01-01T00:00:00Z";
const raul = "fixture-master";
const other = "another-fixture-master";
const endpoint = name => new RegExp("/rest/v1/" + name + "(?:\\?|$)");
const stampFor = day => day + "T09:00:00Z";

function order(id, number, name, price, source, completedAt, options = {}) {
  const travel = options.travel || 0;
  const paid = options.paid ?? true;
  return {
    id, name, order_number: number, client_source: source, price,
    master: options.master === raul ? "Рауль" : "Другой мастер",
    assigned_user_id: options.master || other,
    status: completedAt ? "Выполнен" : "Записан",
    paid, travel_amount: travel,
    payment_amount: paid ? Math.round((price + travel) * 100) / 100 : null,
    payment_method: paid ? "card" : null,
    payment_received_by: paid ? "company" : null,
    paid_at: paid ? completedAt : null,
    completed_at: completedAt,
    created_at: activated, updated_at: activated,
    appointment_date: "2026-06-10", appointment_time: "12:00:00",
  };
}

const avitoToday = order("avito-today", 12345, "Клиент Авито с дорогой", 10000.25, "avito",
  "2026-06-01T21:05:00Z", { master: raul, travel: 1000 });
const avitoYesterday = order("avito-yesterday", 12346, "Клиент Авито без дороги", 5000.75,
  "Авито", "2026-06-01T20:55:00Z", { master: raul });
const missing = order("no-source", 12347, "Клиент без источника", 8000, null, stampFor("2026-06-01"));
const refunded = order("refunded", 12348, "Клиент с полным возвратом", 7000, "vk",
  "2026-06-01T21:09:00Z", { master: raul, travel: 500 });
const unpaid = order("unpaid", 12349, "Клиент с неоплаченной дорогой", 1500, "telegram",
  "2026-06-01T21:12:00Z", { master: raul, travel: 300, paid: false });
const google = order("google", 12350, "Майский заказ", 4000, "google", stampFor("2026-05-31"));
const formula = order("legacy-source", 12351, "Старый заказ", 999.19, "=1+1", stampFor("2026-04-30"));
const booked = order("booked", 12352, "Клиент с будущей записью", 7000, " ", null, { paid: false });
const orders = [avitoToday, avitoYesterday, missing, refunded, unpaid, google, formula, booked];
const expenses = [
  { id: "expense-linked-a", kind: "expense", order_id: avitoToday.id, amount: 125.25 },
  { id: "expense-linked-b", kind: "expense", order_id: avitoToday.id, amount: 2 },
  { id: "expense-linked-legacy", kind: "expense", order_id: null, amount: 7.75,
    note: "[Расходники] Прокладки · Заказ №12345" },
  { id: "expense-linked-c", kind: "expense", order_id: missing.id, amount: 80.01 },
  { id: "expense-void", kind: "expense", order_id: avitoToday.id, amount: 5000, voided_at: activated },
  { id: "expense-general", kind: "expense", order_id: null, amount: 9999, note: "Общий расход" },
  { id: "payout-linked", kind: "raul_payout", order_id: avitoToday.id, amount: 999, master_user_id: raul },
].map(operation => ({ created_at: activated, payment_method: "cash", voided_at: null, ...operation }));

function baseEarning(row, earned, share) {
  return { order_id: row.id, earned_amount: earned, paid_amount: row.price, company_share: share,
    earned_at: row.paid_at, rule_version: 3 };
}
const payroll = {
  version: 3, state: "active", master_id: raul, accounting_version: 1, activated_at: activated,
  earned: 12300.51, paid: 999, due: 11301.51, balance: 11301.51, overpaid: 0, travel_earned: 1800,
  payouts: [{ id: "payout-linked", order_id: avitoToday.id, created_at: activated, amount: 999,
    payment_method: "cash", kind: "raul_payout" }],
  orders: [baseEarning(avitoToday, 6500.13, 3500.12), baseEarning(avitoYesterday, 4000.38, 1000.37)],
  travel_events: [avitoToday, refunded, unpaid].map(row => ({
    id: "travel-event-" + row.id, order_id: row.id, order_number: row.order_number,
    delta: row.travel_amount, occurred_at: row.completed_at,
  })),
  accounting_receipts: orders.filter(row => row.paid).map(row => ({
    order_id: row.id, master_id: row.assigned_user_id, amount: row.payment_amount, travel_amount: row.travel_amount,
    payment_method: row.payment_method, paid_at: row.paid_at, occurred_at: row.paid_at,
  })),
  accounting_refunds: [{ order_id: refunded.id, amount: refunded.payment_amount, travel_amount: 500,
    refunded_at: refunded.completed_at }],
};
payroll.accounting_payouts = payroll.payouts;

const monday=stampFor("2026-06-01");
avitoToday.created_at=monday;
avitoYesterday.created_at=stampFor("2026-05-31");
missing.created_at=monday;
unpaid.created_at=monday;
refunded.status="Отменён";
refunded.cancelled_at=monday;
const historical={...refunded,id:"historical",order_number:12360,cancelled_at:null};
const old={...refunded,id:"earlier",order_number:12361,cancelled_at:stampFor("2026-05-31")};
const emptyCancel={...refunded,assigned_user_id:other,id:"unspecified",order_number:12362,client_source:null};
const fixtures=[...orders,historical,old,emptyCancel];
const number=text=>Number(text.replace(/[\s₽]/g,"").replace(",","."));
async function setup(browser,width,role,{fail=false,large=false,finance={}}={}){
  const f=await fixture(browser,root,width,role,{
    height:width===320?640:width===1280?720:820,touch:width<800,device:width===360?"Pixel 7":"iPhone 13",standalone:width<800,
    shownModules:role==="manager"?["reports"]:[],
    safeArea:{top:47,right:0,bottom:34,left:0}
  });
  const {page}=f;
  page.setDefaultTimeout(25000);
  await page.clock.setFixedTime(frozen);
  const company=fixtures.slice();
  if(large)company.push({...missing,id:"undated",order_number:12363,created_at:activated,paid_at:null});
  if(large)for(let i=0;i<1200;i++)company.push({...booked,id:"extra-"+i,order_number:25000+i,
    client_source:"avito",created_at:monday});
  const visible=company.filter(o=>role==="owner"||(role==="manager"?
    [avitoToday,refunded,booked].includes(o):o.assigned_user_id===raul));
  const reads=[];
  page.on("request",request=>{if(request.url().includes("/rest/v1/"))reads.push(new URL(request.url()).pathname.split("/").pop());});
  const mock=(name,read)=>page.route(endpoint(name),route=>{
    assert.equal(route.request().method(),"GET");
    assert.equal(route.request().headers().authorization,"Bearer fixture-access");
    return route.fulfill({json:read(new URL(route.request().url()).searchParams)});
  });
  await mock("rabota_orders",params=>{
    const all=role==="master"?visible:company;
    const offset=Number(params.get("offset")??0);
    if(params.get("id"))return all.filter(o=>"eq."+o.id===params.get("id"));
    return all.slice(offset,offset+Number(params.get("limit")??all.length));
  });
  if(role==="owner"){
    await mock("rabota_finance_operations",()=>expenses);
    await mock("rpc/rabota_payroll_snapshot_v3",()=>finance.snapshot??payroll);
  }
  await mock("rpc/rabota_order_sources_v1",params=>{
    assert.equal(params.size,0);
    const user_id=fail?"other-user":"fixture-"+role;
    fail=false;
    return {user_id,role,orders:visible.map(o=>({
      id:o.id,status:o.status,created_at:o.created_at,client_source:o.client_source,
      paid_at:o.status==="Выполнен"?o.paid_at:null,
      amount:o.status==="Выполнен"?o.payment_amount:null,cancelled_at:o.cancelled_at||null
    }))};
  });
  await page.goto(origin+"/?view=reports");
  await page.locator("#appScreen").waitFor();
  if(role==="owner")await page.waitForFunction(()=>window.__rdFinanceStatus?.().ready);
  if(role==="master")await page.locator('#mwMasterNav [data-mw-page="reports"]').click();
  await page.getByRole("button",{name:/^Откуда узнали/}).click();
  return {...f,reads,panel:page.locator(".of-report:visible")};
}
const source=(panel,key)=>panel.locator('.of-row[data-source="'+key+'"]');
const period=(panel,key)=>panel.locator('[data-period="'+key+'"]');
const day=(panel,date)=>panel.locator('[data-day="'+date+'"]');
const caption=panel=>panel.locator(".of-caption").innerText();
async function choose(panel,key){
  const trigger=panel.locator(".of-period");
  await trigger.click();
  await period(panel,key).click();
  assert.equal(await trigger.getAttribute("aria-expanded"),"false");
  assert.equal(await panel.locator(".of-switch").isVisible(),false);
  if(key!=="custom")assert.equal(await period(panel,key).getAttribute("aria-pressed"),"true");
}
async function selectDates(panel,from,to){
  await choose(panel,"custom");
  await day(panel,from).click();
  await day(panel,to).click();
  assert.equal(await panel.locator(".of-calendar").isVisible(),false);
  assert.equal(await period(panel,"custom").getAttribute("aria-pressed"),"true");
}
async function checkPicker(page,panel){
  const trigger=panel.locator(".of-period"),menu=panel.locator(".of-switch");
  assert.equal(await menu.isVisible(),false);
  assert.equal(await trigger.locator("strong").innerText(),"Неделя");
  assert.equal(await caption(panel),"1–7 июня 2026");
  const before=await panel.locator(".of-summary").boundingBox();
  await trigger.press("Enter");
  assert.deepEqual(await menu.locator("button").allTextContents(),["Неделя","Месяц","Год","Весь период","Даты"]);
  assert.deepEqual(await panel.locator(".of-summary").boundingBox(),before);
  const items=await menu.locator("button").evaluateAll(buttons=>buttons.map(el=>{
    const icon=el.querySelector("svg"),box=el.getBoundingClientRect();
    return {check:getComputedStyle(icon).visibility,
      color:getComputedStyle(icon).color,background:getComputedStyle(el).backgroundColor,
      fits:box.height>=44&&box.x>=0&&box.right<=innerWidth&&box.bottom<=innerHeight};
  }));
  assert.ok(items.every(item=>item.fits));
  assert.equal(items[0].check,"visible");
  assert.equal(items[0].color,"rgb(96, 46, 225)");
  assert.ok(items.slice(1).every(item=>item.check==="hidden"&&item.background!==items[0].background));
  await fit(page);
  await page.keyboard.press("ArrowDown");
  assert.ok(await period(panel,"month").evaluate(el=>el===document.activeElement));
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate(el=>el===document.activeElement));
  await trigger.click();
  await page.mouse.click(2,2);
  assert.equal(await menu.isVisible(),false);
  assert.equal(await caption(panel),"1–7 июня 2026");
}
async function rotatedPicker(browser){
  const {page,panel,close}=await setup(browser,320,"owner");
  try{
    await panel.locator(".of-summary").waitFor();
    const trigger=panel.locator(".of-period"),calendar=panel.locator(".of-calendar");
    await trigger.tap();
    await page.setViewportSize({width:640,height:320});
    await period(panel,"custom").tap();
    await panel.getByRole("button",{name:"Предыдущий месяц"}).tap();
    await day(panel,"2026-05-31").tap();
    await page.keyboard.press("ArrowRight");
    assert.ok(await day(panel,"2026-06-01").evaluate(el=>el===document.activeElement));
    await page.keyboard.press("Enter");
    assert.equal(await caption(panel),"31 мая – 1 июня 2026");
    await trigger.tap();
    const selected=panel.locator('.of-switch [aria-pressed="true"]');
    assert.equal(await selected.innerText(),"Даты");
    assert.equal(await selected.locator("svg").isVisible(),true);
    await selected.tap();
    await day(panel,"2026-05-25").tap();
    await page.keyboard.press("Escape");
    await calendar.waitFor({state:"hidden"});
    assert.equal(await caption(panel),"31 мая – 1 июня 2026");
    await fit(page);
    console.log("PASS landscape, touch, month boundary, keyboard and dismissed range");
  }finally{await close();}
}
async function fit(page){
  assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    ".of-report,.of-row,.of-order,.of-period,.of-switch,.of-summary,.of-calendar,.of-days,.of-cancel,.of-omissions,.of-head,.of-review,.of-reason"
  )].filter(el=>el.offsetWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[]);
}
async function checkSticky(page,panel){
  const screen=page.locator("#appScreen");
  await screen.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  const top=(await screen.boundingBox()).y;
  const head=await panel.locator(".of-head").boundingBox();
  const first=await panel.locator(".of-row").first().boundingBox();
  assert.ok(first.y<top+head.height,`the first source must scroll under the labels (${first.y}, top ${top})`);
  assert.ok(Math.abs(head.y-top)<2,`column labels at ${head.y} should stay below the header at ${top}`);
  return screen.evaluate(el=>el.scrollTop);
}
async function workflow(browser,width,role){
  const retry=width===320;
  const {page,panel,reads,close}=await setup(browser,width,role,{fail:retry});
  try{
    if(retry){
      await panel.getByText("Повторить").waitFor();
      assert.equal(await panel.locator(".of-row").count(),0);
      await panel.getByText("Повторить").click();
    }
    await panel.locator(".of-summary").waitFor();
    assert.equal(await period(panel,"week").getAttribute("aria-pressed"),"true");
    await checkPicker(page,panel);
    const metrics=async()=>(await panel.locator(".of-summary dd").allTextContents()).map(number);
    const owner=role==="owner";
    assert.deepEqual(await metrics(),owner?[3,24001,12285.48]:role==="manager"?[1,11000.25]:[2,16001]);
    if(!owner){
      assert.doesNotMatch(await panel.innerText(),/прибыль/i);
      assert.equal(await panel.locator(".of-review,.of-pending,.of-reason").count(),0);
      assert.equal(await page.locator("#rdReports .rd-finance-review-entry").count(),0);
      assert.equal(reads.includes("rabota_finance_operations"),false);
    }
    await fit(page);
    const rows=panel.locator(".of-row");
    const counts=(await rows.locator(".of-count").allTextContents()).map(Number);
    assert.deepEqual(counts,[...counts].sort((a,b)=>b-a));
    assert.equal(counts.length,await page.locator("#clientSource option").count()+(owner?1:0));
    assert.equal(await source(panel,"vk").locator(".of-count").innerText(),"0");
    assert.equal(await source(panel,"").getAttribute("title"),"Не указан");
    assert.equal(await source(panel,"avito").locator("img").evaluate(img=>img.naturalWidth>0),true);
    const warning=panel.locator(".of-omissions");
    if(role==="manager")assert.equal(await warning.count(),0);
    else{
      assert.match(await warning.innerText(),/Без даты за всё время\s*1\s+отмена/);
      assert.equal(await warning.locator("p").isVisible(),false);
      await warning.locator("summary").click();
      assert.match(await warning.innerText(),/не учтены в отчёте/);
      await fit(page);
      await warning.locator("summary").press("Enter");
      assert.equal(await warning.locator("p").isVisible(),false);
    }
    const back=page.locator("#rdScreenBack");
    for(const [key,text] of [["month","1–30 июня 2026"],["year","1 января – 31 декабря 2026"],
      ["all","Без ограничения по датам"]]){
      await choose(panel,key);
      assert.equal(await caption(panel),text);
      if(owner&&key==="month")assert.deepEqual(await metrics(),[3,24001,12285.48]);
      if(owner&&["all","year"].includes(key))assert.deepEqual(await metrics(),[7,29000.19,17284.67]);
      await fit(page);
    }
    await choose(panel,"custom");
    await fit(page);
    const calendar=panel.locator(".of-calendar");
    const box=await calendar.boundingBox();
    assert.ok(box.x>=0&&box.x+box.width<=width&&box.y>=0&&box.y+box.height<=page.viewportSize().height);
    const previous=await metrics();
    await day(panel,"2026-06-03").click();
    await day(panel,"2026-06-02").click(); // An earlier date restarts the range.
    assert.deepEqual(await metrics(),previous);
    assert.ok(await calendar.isVisible());
    await day(panel,"2026-06-02").click();
    assert.equal(await calendar.isVisible(),false);
    assert.equal(await caption(panel),"2 июня 2026");
    assert.equal(await rows.first().getAttribute("data-source"),"avito");
    assert.equal(await rows.first().locator(".of-count").innerText(),"0");
    assert.equal(await panel.locator(".of-row:not(.of-empty)").count(),1);
    await rows.first().click();
    assert.match(await panel.locator('.of-tabs [aria-pressed="true"]').innerText(),/Оплаченные/);
    assert.equal(await panel.locator(".of-order").first().getAttribute("data-id"),avitoToday.id);
    await panel.getByRole("button",{name:/^Поступившие/}).click();
    await panel.getByText("Нет заказов за выбранный период.").waitFor();
    await back.click();
    assert.equal(await caption(panel),"2 июня 2026");
    await selectDates(panel,"2026-06-01","2026-06-02");
    await source(panel,"avito").locator(".of-logo").click();
    assert.equal(await panel.locator(".of-order").count(),1);
    const openCard=async()=>{
      await panel.locator(".of-order").first().click();
      const card=page.locator(role==="master"?".master-order-sheet":".rd-order-dialog");
      await card.waitFor();
      await page.keyboard.press("Escape");
      await card.waitFor({state:"hidden"});
      await panel.locator(".of-order").first().waitFor();
      assert.equal(await caption(panel),"1–2 июня 2026");
    };
    await openCard();
    await panel.getByRole("button",{name:/^Оплаченные/}).click();
    assert.equal(await panel.locator(".of-order").count(),role==="manager"?1:2);
    await fit(page);await openCard();
    assert.equal(await panel.locator(".of-tabs button").last().getAttribute("aria-pressed"),"true");
    await back.click();
    assert.equal(await panel.locator(".of-cancel strong").innerText(),owner?"2":"1");
    const scrolled=await checkSticky(page,panel);
    await rows.last().click();
    await back.click();
    assert.ok(Math.abs(await page.locator("#appScreen").evaluate(el=>el.scrollTop)-scrolled)<2);
    await panel.locator(".of-cancel").click();
    assert.equal(await source(panel,"").locator(".of-count").innerText(),owner?"1":"0");
    assert.doesNotMatch(await panel.innerText(),/₽/);
    await checkSticky(page,panel);
    await page.locator("#appScreen").evaluate(el=>{el.scrollTop=0;});
    await source(panel,"vk").click();
    assert.equal(await panel.locator(".of-order").count(),1);
    assert.equal(await panel.locator(".of-tabs").count(),0);
    await openCard();await back.click();await back.click();
    await panel.locator(".of-summary").waitFor();await fit(page);
    assert.equal(reads.filter(r=>r==="rabota_order_sources_v1").length,retry?2:1);
    console.log("PASS",role,width,"periods, totals, scope, lists, standard cards, return, layout");
  }finally{await close();}
}
async function reviewWorkflow(browser,width){
  const reason="Нужно проверить выплату по заказу.";
  const finance={snapshot:{...payroll,
    orders:payroll.orders.slice(1),earned:5800.38,balance:4801.38,due:4801.38,
    holds:[{order_id:avitoToday.id,reason,payroll_on_hold:true,cash_on_hold:false,
      earned_amount:6500.13,credited_amount:0,linked_recorded_amount:0}]}};
  const {page,panel,close}=await setup(browser,width,"owner",{finance});
  try{
    const link=panel.locator(".of-review");
    const back=page.locator("#rdScreenBack");
    const metrics=async()=>(await panel.locator(".of-summary dd").allTextContents()).map(number);
    await link.waitFor();
    assert.deepEqual(await metrics(),[3,24001,8920.36]);
    assert.match(await link.innerText(),/1 заказ на сверке/);
    assert.equal(await panel.locator(".of-pending").count(),1);
    assert.match(await source(panel,"avito").getAttribute("aria-label"),/1\s+000,37\s*₽, 1 на сверке/);
    await fit(page);
    await link.press("Enter");
    assert.equal(await page.locator("#appTitle").innerText(),"Заказы на сверке");
    const order=panel.locator(".of-order");
    assert.equal(await order.count(),1);
    assert.equal(await order.getAttribute("data-id"),avitoToday.id);
    assert.equal(await order.locator(".of-reason").innerText(),reason);
    assert.match(await order.innerText(),/Авито/);
    await fit(page);
    await order.click();
    await page.locator(".rd-order-dialog").waitFor();
    await page.keyboard.press("Escape");
    await order.waitFor();
    assert.equal(await order.getAttribute("data-id"),avitoToday.id);
    await back.click();
    assert.ok(await link.evaluate(el=>el===document.activeElement));
    await source(panel,"avito").click();
    await panel.getByRole("button",{name:/^Оплаченные/}).click();
    assert.equal(await order.count(),2);
    await link.click();
    assert.equal(await order.count(),1);
    await selectDates(panel,"2026-06-01","2026-06-01");
    assert.equal(await order.count(),0);
    await panel.getByText(/нет заказов на сверке/).waitFor();
    await selectDates(panel,"2026-06-02","2026-06-02");
    assert.equal(await order.count(),1);
    await back.click();
    assert.equal(await panel.locator(".of-tabs button").last().getAttribute("aria-pressed"),"true");
    await back.click();
    assert.equal(await caption(panel),"2 июня 2026");
    assert.equal(await panel.locator('[data-metric="profit"] dd').innerText(),"—");
    assert.match(await link.innerText(),/Прибыль уточняется/);
    await choose(panel,"week");
    if(width===390){
      const path=endpoint("rabota_finance_operations");
      const unavailable=route=>route.fulfill({status:503,json:{message:"test offline"}});
      await page.route(path,unavailable);
      await page.evaluate(()=>window.__rdMoneyUi.refreshFinance());
      await panel.getByText(/Не удалось обновить прибыль/).waitFor();
      assert.equal(await link.count(),0);
      assert.equal(await panel.locator('[data-metric="profit"] dd').innerText(),"—");
      await page.unroute(path,unavailable);
      await panel.getByText("Повторить").click();
      await link.waitFor();
    }
    await link.click();
    finance.snapshot=payroll;
    // Let the normal 30s payroll cache expire before requesting a fresh projection.
    await page.clock.setFixedTime(new Date(frozen.getTime()+31000));
    await page.evaluate(()=>window.__rdMoneyUi.refreshFinance());
    await panel.getByText(/нет заказов на сверке/).waitFor();
    await back.click();
    assert.equal(await link.count(),0);
    assert.deepEqual(await metrics(),[3,24001,12285.48]);
    console.log("PASS review",width,"partial profit, order card, dates, source, reconciliation");
  }finally{await close();}
}
async function main(){
  const engine=process.env.TEST_BROWSER||"chromium";
  const browser=await (engine==="webkit"?webkit:chromium).launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{
    await rotatedPicker(browser);
    for(const width of [390,320,360,1280])await reviewWorkflow(browser,width);
    for(const width of [390,320,360,430,1280])
      for(const role of ["owner","manager","master"])await workflow(browser,width,role);
    const {panel,close}=await setup(browser,390,"owner",{large:true});
    try{
      await panel.locator(".of-omissions summary").waitFor();
      assert.match(await panel.locator(".of-omissions").innerText(),/1\s+оплата · 1\s+отмена/);
      await source(panel,"avito").click();
      assert.equal(await panel.locator(".of-order").count(),50);
      await panel.getByText("Показать ещё").click();
      assert.equal(await panel.locator(".of-order").count(),100);
      console.log("PASS",engine,"1212 orders and pagination");
    }finally{await close();}
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
