"use strict";

// Cold mobile startup against the actual app. All HTTP traffic stays in this fixture.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { chromium, webkit, devices } = require("playwright");
const { assertDock, assertHeaderLayout } = require("./module-navigation-browser.cjs");
const built = process.argv.includes("--built");
const root = path.resolve(__dirname, "..", built ? "dist" : ".");
const bundleSources = {core:"/staff-invite.js", workspace:"/orders-workspace.js",
  finance:"/money-workspace.js", style1:"/redesign.css"};
function sourcePath(pathname) {
  if (!built) return pathname;
  const name = pathname.match(/^\/crm-([a-z0-9]+)-[a-f0-9]{20}\.(js|css)$/)?.[1];
  return bundleSources[name] || pathname;
}
if (built) {
  const html = fs.readFileSync(path.join(root,"index.html"),"utf8");
  const links = [...html.matchAll(/(?:src|href)="(\/crm-[^"?]+)\?v=([a-f0-9]+)"/g)];
  const paths = new Set(links.map(match=>match[1]));
  assert.equal(paths.size,8);
  for (const name of Object.values(bundleSources)) assert.ok([...paths].some(file=>sourcePath(file)===name));
  for (const [,file,version] of links) {
    const bytes=fs.readFileSync(path.join(root,file));
    const hash=require("node:crypto").createHash("sha256").update(bytes).digest("hex").slice(0,20);
    assert.equal(hash,version);
    assert.ok(file.includes("-"+hash+"."));
  }
}
const fixtureManagerUuid = "10000000-0000-4000-8000-000000000001";

function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return {promise, release};
}

async function session(browser, {role = "master", active = true, delayModule = "", view = "", abortFirstAccess = false,
  hangFirstOrders = false, holdLogout = false, hangFirstAccess = "", loginManually = false,
  mode = "safari", width = 390, safeArea = null, failEssentialBundle = false, jwtSubject = "",
  hiddenModules = [], shownModules = [], editModuleVisibility = false, legacyVisibilitySchema = false,
  includeForeignOrder = false, reminders = []} = {}) {
  const androidMode = mode.startsWith("android-");
  const device = androidMode ? (devices["Pixel 7"] || devices["Pixel 5"]) : devices["iPhone 13"];
  const inAppUserAgent = device.userAgent.replace(/\sVersion\/[^\s]+|\sSafari\/[^\s]+/g, "") + " Telegram";
  const context = await browser.newContext({
    ...device, viewport: {...device.viewport, width}, screen: {...device.screen, width},
    ...(mode === "embedded" ? {userAgent: inAppUserAgent} : {}),
    ...(mode === "android-samsung" ? {userAgent: device.userAgent + " SamsungBrowser/27.0"} : {}),
    timezoneId: "Europe/Moscow", reducedMotion: "reduce", serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const master = {user_id: "fixture-raul", master_name: "Рауль", role: "master", active: role === "master" ? active : true};
  const member = role === "master" ? master : {user_id: jwtSubject ? fixtureManagerUuid : "fixture-" + role, role, active};
  const visibility = new Map(), visibilityWrites = [];
  function setModuleVisibility(userId, hidden, shown) {
    const row = {user_id: userId, hidden_modules: hidden, shown_modules: shown,
      revision: (visibility.get(userId)?.revision || 0) + 1};
    visibility.set(userId, row);
    return row;
  }
  if (hiddenModules.length || shownModules.length)
    setModuleVisibility(member.user_id, hiddenModules, shownModules);
  const day = new Intl.DateTimeFormat("sv-SE", {timeZone: "Europe/Moscow"}).format(new Date());
  const order = {
    id: "fixture-appointment", name: "Тестовый выезд", status: "Записан",
    assigned_user_id: master.user_id, master: master.master_name, price: 10000,
    appointment_date: day, appointment_time: "12:00:00", created_at: day + "T05:00:00Z",
  };
  const paidAt = day + "T06:00:00Z";
  const paid = {...order,id:"fixture-paid",name:"Тестовая оплата",price:10000,status:"Выполнен",
    paid:true,payment_amount:10000,payment_method:"cash",paid_at:paidAt,completed_at:paidAt};
  const payroll = {
    version:3,accounting_version:1,state:"active",master_id:master.user_id,activated_at:paidAt,
    earned:6500,paid:0,due:6500,payouts:[],refunds:[],holds:[],
    orders:[{order_id:paid.id,paid_amount:10000,earned_amount:6500,company_share:3500,
      earned_at:paidAt,rule_version:3}],
    accounting_receipts:[{order_id:paid.id,master_id:master.user_id,amount:10000,
      payment_method:"cash",paid_at:paidAt,occurred_at:paidAt}]
  };
  if(role==="owner")payroll.accounting_payouts=[];
  const finance = gate(), notices = gate(), module = gate(), moduleRequested = gate();
  const ordersGate=gate(),logoutGate=gate(),logoutRequested=gate(),accessGate=gate(),accessSettled=gate();
  const firstOrdersRequested = gate(), controlledReads = new Set(), verifiedUser = gate();
  const firstAccessHeld = gate(), membershipRequested = gate();
  const requests = [], writes = [], errors = [], documents = [];
  const accessRequests=[];
  let heldAccess=false, heldModule=false, failedBundle=false, nextOrderRead=null;
  page.on("pageerror", error => errors.push(error.message));
  const token = jwtSubject ? "fixture." + Buffer.from(JSON.stringify({sub: jwtSubject, session_id: "fixture-id"})).toString("base64url") + ".fixture" : "fixture";
  await context.addInitScript(({loginManually,expired,mode,token}) => {
    window.fixtureDocument = crypto.randomUUID();
    if (mode === "standalone" || mode === "android-chrome" || mode === "android-samsung") {
      if(mode === "standalone")Object.defineProperty(navigator, "standalone", {value: true});
      const match = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const result = match(query);
        if (query === "(display-mode: standalone)") Object.defineProperty(result, "matches", {value: true});
        return result;
      };
    }
    if(loginManually)return;
    if (sessionStorage.getItem("fixture-opened")) return;
    if (!localStorage.getItem("rabota-auth-session-v1")) {
      localStorage.setItem("rabota-auth-session-v1",
        JSON.stringify({access_token:token,refresh_token:"fixture",expires_at:expired?1:4102444800}));
    }
    sessionStorage.setItem("fixture-opened","1");
  },{loginManually,expired:hangFirstAccess==="refresh",mode,token});
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname === "crm.test") {
      if (request.isNavigationRequest()) documents.push(url.pathname + url.search);
      if (url.pathname === "/session-observer")
        return route.fulfill({contentType:"text/html",body:"<!doctype html><title>Session observer</title>"});
      const file = path.resolve(root, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file))
        return route.fulfill({status: 404, body: ""});
      if (failEssentialBundle && sourcePath(url.pathname) === "/orders-workspace.js" && !failedBundle) {
        failedBundle = true;
        return route.fulfill({status: 503, body: "Temporary CDN failure"});
      }
      if (sourcePath(url.pathname) === delayModule && !heldModule) {
        heldModule = true;
        moduleRequested.release();
        await module.promise;
        return route.fulfill({path: file}).catch(() => {});
      }
      if (safeArea && /\.(css|html)$/.test(file)) {
        const body = fs.readFileSync(file, "utf8").replace(
          /env\(\s*safe-area-inset-(top|right|bottom|left)(?:\s*,[^)]*)?\)/g,
          (_, edge) => safeArea[edge] + "px"
        );
        return route.fulfill({contentType: file.endsWith(".css") ? "text/css" : "text/html", body});
      }
      return route.fulfill({path: file});
    }
    if (!url.hostname.endsWith(".supabase.co")) return route.abort();
    const endpoint = url.pathname.split("/").pop();
    requests.push(endpoint);
    if (endpoint === "rabota_prospect_read") {
      if(request.method()==="GET")return route.fulfill({json:{count:0}});
      const action=request.postDataJSON().p_query.action;
      if(action==="lookup")return route.fulfill({json:{item:null}});
      assert.equal(action,"list");
      return route.fulfill({json:{items:[],staff:[],count:0,pending:null,more:false}});
    }
    if (endpoint === "rabota_staff_list") return route.fulfill({ status:404,json:{code:"PGRST202"} });
    const grant=url.searchParams.get("grant_type");
    const accessStage=endpoint==="user"?"session":
      endpoint==="rabota_members"&&url.searchParams.has("user_id")?"role":
      endpoint==="token"&&grant==="refresh_token"?"refresh":"";
    if(accessStage)accessRequests.push(accessStage);
    if(accessStage==="role")membershipRequested.release();
    if(accessStage&&accessStage===hangFirstAccess&&!heldAccess){
      heldAccess=true;
      firstAccessHeld.release();
      await accessGate.promise;
      return route.fulfill({status:401,json:{message:"Поздний ответ первой проверки"}}).catch(()=>{}).finally(accessSettled.release);
    }
    if(endpoint==="token"&&(grant==="password"||grant==="refresh_token")){
      if(grant==="password")assert.deepEqual(request.postDataJSON(),{email:"qa@example.test",password:"fixture-qa-password"});
      return route.fulfill({json:{access_token:"fixture",refresh_token:"fixture",expires_in:3600}});
    }
    if (endpoint === "user" && abortFirstAccess) {
      abortFirstAccess = false;
      return route.abort("internetdisconnected");
    }
    if(endpoint==="logout"&&holdLogout){
      assert.equal(request.method(),"POST");
      assert.equal(request.headers().authorization,"Bearer fixture");
      assert.equal(url.searchParams.get("scope"),"local");
      logoutRequested.release();
      await logoutGate.promise;
      return route.fulfill({json:{}});
    }
    if(endpoint==="rabota_module_visibility"){
      const method=request.method();
      const userId=url.searchParams.get("user_id")?.slice(3) || member.user_id;
      if(method==="GET"){
        const row=visibility.get(userId);
        if(legacyVisibilitySchema){
          if(url.searchParams.get("select")?.includes("shown_modules"))
            return route.fulfill({status:400,json:{code:"42703"}});
          return route.fulfill({json:row?[{hidden_modules:row.hidden_modules}]:[]});
        }
        return route.fulfill({json:row?[row]:[]});
      }
      if(role==="owner"&&editModuleVisibility&&["POST","PATCH"].includes(method)){
        const body=request.postDataJSON();
        const revision=url.searchParams.get("revision");
        visibilityWrites.push({method,userId:body.user_id||userId,revision,body,prefer:request.headers().prefer});
        if(method==="POST"&&visibility.has(body.user_id))return route.fulfill({status:409,json:{code:"23505"}});
        if(method==="PATCH"&&revision!=="eq."+visibility.get(userId)?.revision)return route.fulfill({json:[]});
        const row=setModuleVisibility(body.user_id||userId,body.hidden_modules,body.shown_modules);
        return route.fulfill({status:method==="POST"?201:200,json:[row]});
      }
    }
    if (request.method() !== "GET") { writes.push(endpoint); return route.abort(); }
    let data = [];
    if (endpoint === "user") {
      if (jwtSubject) await verifiedUser.promise;
      data = {id: member.user_id};
    }
    if (endpoint === "rabota_members") data = url.searchParams.has("user_id") ? [member] : [master];
    if (endpoint === "rabota_reminders") data = {total:reminders.length, pending:reminders};
    if (endpoint === "rabota_orders") {
      firstOrdersRequested.release();
      if (hangFirstOrders) {
        const delayedRows=hangFirstOrders==="success"?[order,paid]:[{...order,name:"Устаревший выезд"},paid];
        hangFirstOrders = false;
        await ordersGate.promise;
        return route.fulfill({json: delayedRows}).catch(() => {});
      }
      if (nextOrderRead) {
        const pending = nextOrderRead;
        nextOrderRead = null;
        pending.requested.release();
        const result = await pending.response.promise;
        controlledReads.delete(pending.response);
        if (result === "offline") return route.abort("internetdisconnected");
      }
      data = [order, paid];
      if(includeForeignOrder)data.push({...order,id:"fixture-other-order",name:"Клиент другого мастера",
        assigned_user_id:"fixture-other-master",master:"Другой мастер"});
    }
    if (endpoint === "rabota_finance_operations" && role === "owner") data = [
      {id:"fixture-expense",kind:"expense",amount:100,payment_method:"card",created_at:paidAt,note:"Материалы"},
      {id:"fixture-void",kind:"expense",amount:600,payment_method:"cash",created_at:paidAt,
        voided_at:day+"T07:00:00Z",note:"Отменённая запись"}
    ];
    if (endpoint === "rabota_payroll_snapshot_v3") {
      if(await finance.promise==="error")
        return route.fulfill({status:503,json:{message:"Временная ошибка чтения"}});
      data=payroll;
    }
    if (endpoint === "rabota_order_notifications") await notices.promise;
    return route.fulfill({json: data});
  });
  await page.goto("https://crm.test/" + (view ? "?view=" + view : ""), {waitUntil: "commit"});
  async function close() {
    finance.release(); notices.release(); module.release(); ordersGate.release(); logoutGate.release(); accessGate.release();
    verifiedUser.release();
    for (const response of controlledReads) response.release();
    await context.close();
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }
  return {page, context, finance, notices, module, moduleRequested, requests, documents, ordersGate, firstOrdersRequested,
    logoutRequested, logoutGate, accessGate, accessSettled, accessRequests, verifiedUser, firstAccessHeld,
    membershipRequested, close, visibilityWrites,
    setModuleVisibility: ({hidden = [], shown = [], userId = member.user_id}) => setModuleVisibility(userId, hidden, shown),
    blockOrderRead() {
      const requested = gate(), response = gate();
      controlledReads.add(response);
      nextOrderRead = {requested, response};
      return {requested: requested.promise, release: response.release};
    },
    deactivateMember() { member.active = false; },
  };
}

async function masterStartup(browser, failFinance) {
  const s = await session(browser);
  try {
    const schedule = s.page.locator("#orders .master-schedule-card").filter({hasText: "Тестовый выезд"});
    await schedule.waitFor();
    await s.page.locator('#mwMasterNav [data-mw-page="payments"]').click();
    const payments = s.page.locator("#mwMasterPayments");
    assert.match(await payments.innerText(), /загруз|загруж|получаем|обновляем/i);
    const receipt = payments.locator('[data-order-id="fixture-paid"][data-payment-type="receipt"]');
    assert.equal(await receipt.count(), 0);

    const reports = s.page.locator("#mwMasterReports");
    await s.page.locator('#mwMasterNav [data-mw-page="reports"]').click();
    await reports.getByRole("button",{name:/зарплата/i}).click();
    const salary = reports.locator(".fp-master-payroll");
    await salary.getByText(/загружаем данные зарплаты/i).waitFor();
    await s.page.locator('#mwMasterNav [data-mw-page="payments"]').click();

    s.finance.release(failFinance ? "error" : "ok");
    if (failFinance) {
      const alert = payments.getByRole("alert");
      await alert.first().waitFor();
      assert.match(await alert.first().innerText(), /ошибк|не удал|недоступ/i);
      assert.equal(await receipt.count(), 0);
    } else {
      await receipt.waitFor();
      assert.match(await receipt.innerText(), /10\s?000\s*₽/);
    }
    assert.equal(await payments.getByRole("button",{name:/передач/i}).count(),0);
    await s.page.locator('#mwMasterNav [data-mw-page="reports"]').click();
    if(failFinance)await salary.getByRole("alert").waitFor();
    else {
      await salary.locator(".fp-balance-value").waitFor();
      assert.match(await salary.locator(".fp-balance-value").innerText(),/6\s?500(?:,00)?\s*₽/);
    }
    assert.equal(await salary.locator(".fp-v3-actions").count(),0);
    s.notices.release();
    await s.page.locator('#mwMasterNav [data-mw-page="orders"]').click();
    assert.equal(await s.page.locator('#owViewSwitch [data-ow-mode="calendar"]').getAttribute("aria-selected"), "true");
    await schedule.waitFor();
  } finally { await s.close(); }
}

async function ownerFinance(browser) {
  const s = await session(browser, {role: "owner", view: "finance"});
  try {
    const panel = s.page.locator("#financePanel");
    await panel.waitFor();
    await panel.getByText(/загруз|загруж|получаем/i).first().waitFor();
    assert.equal(await s.page.locator("#mwMasterNav:visible").count(), 0);
    s.finance.release(); s.notices.release();
    await panel.locator('[data-order-id="fixture-paid"][data-kind="receipt"]').waitFor();
    const voided = panel.locator('[data-kind="expense"][data-status="voided"]');
    assert.match(await voided.innerText(), /Отменён/);
    const expenseTotal = panel.locator(".mw-money-stat").filter({hasText:"Расходы"});
    assert.match(await expenseTotal.innerText(), /100,00\s*₽/);
  } finally { await s.close(); }
}

async function lateModule(browser) {
  const reminders = [{id:"20000000-0000-4000-8000-000000000001", name:"Анна", phone:"79001112233",
    time:"11:00", version:"2026-12-13T08:30:00Z"}];
  const s = await session(browser, {delayModule: "/money-workspace.js", reminders});
  try {
    s.finance.release(); s.notices.release();
    await s.moduleRequested.promise;
    // The core workspace becomes usable while the finance renderer is still downloading.
    await s.page.locator("#appScreen").waitFor();
    await s.page.locator("#orders .master-schedule-card").filter({hasText: "Тестовый выезд"}).waitFor();
    await s.page.locator("#rdReminders .rd-reminder-row").waitFor({state:"attached"});
    assert.deepEqual(s.accessRequests, ["session", "role"]);
    s.module.release();
    await s.page.waitForLoadState("domcontentloaded");
    await s.page.locator('#mwMasterNav [data-mw-page="reminders"] .rd-reminder-badge').filter({hasText:/^1$/}).waitFor();
    await s.page.locator('#mwMasterNav [data-mw-page="payments"]').click();
    await s.page.locator('#mwMasterPayments [data-order-id="fixture-paid"][data-payment-type="receipt"]').waitFor();
    assert.equal(await s.page.locator("#mwMasterNav").count(), 1);
    assert.equal(await s.page.locator('#mwMasterNav [data-mw-page="payments"]').count(), 1);
  } finally { await s.close(); }
}

async function stalledBundleOffersRetry(browser, path, mode="safari") {
  const s = await session(browser, {role: "manager", delayModule: path, view: "orders", mode});
  try {
    await s.moduleRequested.promise;
    const recovery = s.page.locator("#bootstrapRecovery");
    await recovery.waitFor({timeout: 15000});
    assert.deepEqual(s.accessRequests, []);
    assert.deepEqual(s.documents, ["/?view=orders"], "delayed assets must not force an automatic reload");
    const retry = recovery.getByRole("button", {name: "Повторить запуск", exact: true});
    await retry.evaluate(button => document.addEventListener("click", event => {
      if(event.target===button)sessionStorage.setItem("fixture-restarting", document.documentElement.dataset.rdBootFailed || "");
    }, {once:true}));
    // WebKit can defer animation frames while an intercepted stylesheet is pending.
    // Hit-test the actual control and use mobile input without a frame-stability preflight.
    const point = await retry.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
      return document.elementFromPoint(x, y) === node ? {x, y} : null;
    });
    assert.ok(point, path + " held: the recovery button receives touch input");
    await s.page.touchscreen.tap(point.x, point.y);
    s.module.release();
    await s.page.locator("#appScreen").waitFor();
    assert.deepEqual(s.documents, ["/?view=orders", "/?view=orders"], "the explicit retry opens the same view");
    assert.ok(await s.page.evaluate(() => sessionStorage.getItem("fixture-restarting")),
      "the old document blocks late startup scripts as soon as reload is requested");
    assert.deepEqual(s.accessRequests, ["session", "role"]);
  } finally { await s.close(); }
}

async function failedEssentialBundleOffersRetry(browser) {
  const s = await session(browser, {role: "manager", failEssentialBundle: true});
  try {
    await s.page.waitForLoadState("domcontentloaded");
    assert.deepEqual(s.accessRequests, [], "missing required code cannot start an incomplete workspace");
    await s.page.getByRole("button", {name: "Повторить запуск", exact: true}).click({timeout: 15000});
    await s.page.locator("#appScreen").waitFor();
    assert.deepEqual(s.accessRequests, ["session", "role"]);
    assert.deepEqual(s.documents, ["/", "/"]);
  } finally { await s.close(); }
}

async function accessBoundaries(browser) {
  for (const active of [false, true]) {
    const s = await session(browser, {role: "manager", active});
    try {
      const screen = s.page.locator(active ? "#appScreen" : "#accessScreen");
      await screen.waitFor();
      if (active) await s.firstOrdersRequested.promise;
      assert.equal(await s.page.locator("#mwMasterNav:visible").count(), 0);
      assert.equal(s.requests.includes("rabota_finance_operations"), false);
      assert.equal(s.requests.includes("rabota_order_notifications"), false);
      assert.equal(s.requests.includes("rabota_orders"), active);
      if (!active) assert.equal(s.requests.includes("rabota_reminders"), false);
    } finally { await s.close(); }
  }
}

async function roleChangeHidesOrdersDuringReload(browser) {
  const s = await session(browser, {role:"owner", view:"orders"});
  const {page} = s, resume = gate(), observed = gate();
  try {
    await page.locator("#orders").getByText("Тестовый выезд",{exact:true}).first().waitFor();
    const member = {role:"manager",active:true,user_id:"fixture-another-user"};
    await page.route("https://*.supabase.co/**", route => {
      const endpoint = new URL(route.request().url()).pathname.split("/").pop();
      if(endpoint==="user")return route.fulfill({json:{id:member.user_id}});
      if(endpoint==="rabota_members")return route.fulfill({json:[member]});
      if(endpoint==="rabota_module_visibility")
        return route.fulfill({json:[{hidden_modules:["orders"],shown_modules:[]}]});
      if(endpoint==="rabota_orders")return route.fulfill({json:[]});
      return route.fallback();
    });
    // Inspect the old document during the pending reload, before the next page commits.
    await page.exposeFunction("recordAccountSwitch", observed.release);
    await page.evaluate(()=>{
      const observer = new MutationObserver(()=>{
        if(currentRole!=="manager"||!ordersLoaded)return;
        observer.disconnect();
        const hidden=id=>document.getElementById(id).hidden;
        window.recordAccountSwitch({app:hidden("appScreen"),header:hidden("rdScreenHeader"),
          splash:hidden("startupScreen"),orders:document.getElementById("orders").childElementCount});
      });
      observer.observe(document.getElementById("appScreen"),{attributes:true,attributeFilter:["hidden"]});
    });
    await page.route("https://crm.test/?view=orders",async route=>{
      await resume.promise;
      await route.fallback();
    });
    const reload = page.waitForRequest(request=>request.isNavigationRequest());
    const tab = await s.context.newPage();
    await tab.goto("https://crm.test/session-observer");
    await tab.evaluate(()=>localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
      access_token:"fixture-new",refresh_token:"fixture-new",expires_at:4102444800
    })));
    await reload;
    const state = await Promise.race([observed.promise,new Promise(resolve=>setTimeout(resolve,1500))]);
    assert.deepEqual(state,{app:true,header:true,splash:false,orders:0});
    resume.release();
    await page.locator('body[data-rd-role="manager"] #appScreen').waitFor();
    assert.equal(await page.locator("#orders").isVisible(),false);
  } finally { resume.release();await s.close(); }
}

async function reconnectAndSignOutAcrossTabs(browser) {
  const s = await session(browser,{role:"owner",view:"expenses",abortFirstAccess:true});
  try {
    await s.page.locator("#resumeSession").waitFor();
    await s.page.locator("#resumeSession").click();
    await s.page.locator("#exMain").waitFor();
    assert.equal(s.requests.filter(endpoint=>endpoint==="user").length,2);
    await s.page.locator("#rdMobileNav > [data-page=settings]").click();
    await s.page.locator('#rdSettings [data-settings-page="staff"]').click();
    await s.page.locator("#teamMembers").getByText("Рауль",{exact:true}).waitFor();
    const tab = await s.context.newPage();
    await tab.goto("https://crm.test/session-observer");
    await tab.evaluate(()=>localStorage.removeItem("rabota-auth-session-v1"));
    await s.page.locator("#loginScreen").waitFor();
    assert.equal(await s.page.locator("#appScreen").isVisible(),false);
    assert.equal(await s.page.locator("#rdMobileNav").isVisible(),false);
    assert.equal(await s.page.locator("#teamMembers").innerText(),"");
  }finally {await s.close();}
}

async function logoutHidesBothTabsBeforeServerResponse(browser) {
  const fixture=await session(browser,{role:"manager",holdLogout:true});
  try{
    const second=await fixture.context.newPage();
    await second.goto("https://crm.test/");
    await Promise.all([fixture.page.locator("#appScreen").waitFor(),second.locator("#appScreen").waitFor()]);
    await fixture.page.locator("#rdProfileTrigger").click();
    await fixture.page.locator("#logoutBtn").click();
    await fixture.logoutRequested.promise;
    for(const tab of [fixture.page,second]){
      await tab.locator("#loginScreen").waitFor({timeout:1800});
      assert.equal(await tab.locator("#appScreen").isVisible(),false);
      assert.equal(await tab.evaluate(()=>localStorage.getItem("rabota-auth-session-v1")),null);
    }
    fixture.logoutGate.release();
  }finally{await fixture.close();}
}

async function slowScheduleHasBoundedRetry(browser, role) {
  const fixture = await session(browser, {role, hangFirstOrders: true});
  try{
    const {page, accessRequests, requests} = fixture;
    fixture.finance.release();
    fixture.notices.release();
    await fixture.firstOrdersRequested.promise;
    const status = page.locator("#startupScheduleStatus");
    await page.locator("#startupScreen").waitFor();
    await status.getByText(/загружаем/i).waitFor();
    assert.equal(await page.locator("#appScreen").isVisible(),false);
    assert.equal(await page.locator("#rdScreenHeader").isVisible(),false);
    assert.equal(await page.locator("#rdMobileNav:visible, #mwMasterNav:visible").count(),0);
    const retry = page.locator("#retryStartupSchedule");
    await retry.waitFor({timeout:8500});
    assert.match(await status.innerText(), /загруз|обнов/i);
    assert.equal(await page.locator("#appScreen").isVisible(),false,"timed out initial read never reveals a false empty schedule");
    await retry.click();
    await page.locator("#appScreen").waitFor();
    await page.getByText("Тестовый выезд",{exact:true}).first().waitFor();
    assert.equal(await page.locator("#startupScreen").isVisible(),false);
    assert.equal(await retry.isVisible(), false);
    assert.deepEqual(accessRequests, ["session", "role"], "schedule retry does not repeat auth or role checks");
    assert.equal(requests.filter(endpoint => endpoint === "rabota_orders").length, 2);
    fixture.ordersGate.release();
    await page.waitForLoadState("networkidle");
    assert.equal(await page.getByText("Устаревший выезд", {exact: true}).count(), 0,
      "the abandoned first read does not overwrite the result of the retry");
  }finally{await fixture.close();}
}

async function delayedScheduleOpensOnlyWhenReady(browser,role){
  const fixture=await session(browser,{role,hangFirstOrders:"success"});
  try{
    const {page}=fixture;
    await fixture.firstOrdersRequested.promise;
    await page.locator("#startupScheduleStatus").getByText(/загружаем/i).waitFor();
    assert.equal(await page.locator("#startupScreen").isVisible(),true);
    assert.equal(await page.locator("#appScreen").isVisible(),false);
    assert.equal(await page.locator("#rdScreenHeader").isVisible(),false);
    assert.equal(await page.locator("#rdMobileNav:visible, #mwMasterNav:visible").count(),0);
    // Capture the first revealed workspace synchronously, before any subsequent render.
    await page.evaluate(()=>{
      const app=document.getElementById("appScreen");
      window.fixtureFirstVisible=null;
      const observer=new MutationObserver(()=>{
        if(app.hidden)return;
        window.fixtureFirstVisible={
          loaded:ordersLoaded,count:document.getElementById("orderCount").textContent,
          selectedClass:document.querySelector("#weekDays .day.active")?.className,
          hasOrder:document.getElementById("orders").textContent.includes("Тестовый выезд")
        };
        observer.disconnect();
      });
      observer.observe(app,{attributes:true,attributeFilter:["hidden"]});
    });
    fixture.ordersGate.release();
    await page.locator("#appScreen").waitFor();
    await page.getByText("Тестовый выезд",{exact:true}).first().waitFor();
    const first=await page.evaluate(()=>window.fixtureFirstVisible);
    assert.ok(first?.loaded&&first.hasOrder&&first.count!=="—","first visible frame has confirmed orders: "+JSON.stringify(first));
    assert.match(first.selectedClass,/workload-(light|busy|full)/,"today uses actual order workload");
    assert.equal(await page.locator("#startupScreen").isVisible(),false);
    assert.deepEqual(fixture.accessRequests,["session","role"]);
    // The payroll and notification gates are still held: they cannot delay opening.
  }finally{await fixture.close();}
}

async function slowAccessHasBoundedRetry(browser,stage){
  const fixture=await session(browser,{role:"manager",hangFirstAccess:stage});
  try{
    const status=fixture.page.locator("#startupScheduleStatus");
    await fixture.firstAccessHeld.promise;
    // Wait past the former caption delay while the access request is still pending.
    await fixture.page.waitForTimeout(500);
    assert.equal(await fixture.page.locator("#startupScreen").isVisible(),true);
    assert.equal(await status.isVisible(),false);
    const retry=fixture.page.getByRole("button",{name:"Повторить проверку доступа",exact:true});
    await retry.waitFor({timeout:8500});
    assert.equal(await fixture.page.locator("#appScreen").isVisible(),false);
    assert.equal(fixture.requests.includes("rabota_orders"),false);
    assert.match(await status.innerText(),/Не удалось вовремя проверить доступ/);
    await retry.click();
    await fixture.page.locator("#appScreen").waitFor();
    assert.equal(fixture.accessRequests.filter(value=>value===stage).length,2);
    fixture.accessGate.release();
    await fixture.accessSettled.promise;
    assert.equal(await fixture.page.locator("#appScreen").isVisible(),true);
    assert.equal(await retry.isVisible(),false);
  }finally{await fixture.close();}
}

async function jwtSubjectIsOnlyAHint(browser, matching) {
  const s = await session(browser, {
    role: "manager", jwtSubject: matching ? fixtureManagerUuid : "10000000-0000-4000-8000-000000000002",
  });
  try {
    const {page} = s;
    await s.membershipRequested.promise;
    assert.deepEqual(s.accessRequests, ["session", "role"], "the membership read can run before /user responds");
    assert.equal(await page.locator("#appScreen").isVisible(), false);
    assert.equal(s.requests.includes("rabota_orders"), false);
    s.verifiedUser.release();
    if (matching) {
      await page.locator("#appScreen").waitFor();
      await s.firstOrdersRequested.promise;
    } else {
      await page.locator("#loginScreen").waitFor();
      assert.equal(await page.locator("#appScreen").isVisible(), false);
      assert.equal(s.requests.includes("rabota_orders"), false, "mismatched verified identity exposes no data");
    }
  } finally { await s.close(); }
}

async function logoutClearsPasswordFromManualLogin(browser){
  const fixture=await session(browser,{role:"manager",loginManually:true,holdLogout:true});
  try{
    const password=fixture.page.locator("#loginPassword");
    await fixture.page.locator("#loginEmail").fill("qa@example.test");
    await password.fill("fixture-qa-password");
    await fixture.page.locator("#loginSubmit").click();
    await fixture.page.locator("#appScreen").waitFor();
    await fixture.page.locator("#rdProfileTrigger").click();
    await fixture.page.locator("#logoutBtn").click();
    await fixture.logoutRequested.promise;
    await fixture.page.locator("#loginScreen").waitFor();
    assert.equal(await password.inputValue(),"");
    fixture.logoutGate.release();
  }finally{await fixture.close();}
}

async function iphoneEntryMode(browser, mode, width) {
  const standalone = mode === "standalone";
  const safeArea = {top: standalone ? 47 : 0, bottom: standalone ? 34 : 0, left: 0, right: 0};
  const s = await session(browser, {role: "owner", mode, width, safeArea, view: "orders"});
  try {
    s.finance.release(); s.notices.release();
    const {page} = s;
    await page.locator("#appScreen").waitFor();
    assert.ok(!s.requests.includes("rabota_staff_list"), "Orders only needs the assignment roster");
    const launch = await page.evaluate(async () => {
      const manifest = document.querySelector('link[rel="manifest"]');
      const settings = await fetch(manifest.href).then(response => response.json());
      return {
        userAgent: navigator.userAgent,
        iosStandalone: Boolean(navigator.standalone),
        displayStandalone: matchMedia("(display-mode: standalone)").matches,
        nativeMode: settings.display,
        startUrl: settings.start_url,
        scope: settings.scope,
        browserFullscreen: Boolean(document.fullscreenElement || document.webkitFullscreenElement),
        iosInstallation: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content,
        viewport: document.querySelector('meta[name="viewport"]')?.content,
      };
    });
    assert.match(launch.userAgent, mode === "embedded" ? /iPhone.*Telegram/ : /iPhone.*Safari\//);
    assert.equal(launch.iosStandalone, standalone);
    assert.equal(launch.displayStandalone, standalone);
    assert.equal(launch.nativeMode, "standalone");
    assert.equal(launch.startUrl, "/");
    assert.equal(launch.scope, "/");
    assert.equal(launch.iosInstallation, "yes");
    assert.match(launch.viewport, /viewport-fit=cover/);
    assert.equal(launch.browserFullscreen, false, "the app does not request fullscreen from a browser tab");
    const initial = await assertHeaderLayout(page, "orders");
    assert.equal(initial.safeTop, safeArea.top);
    const dock = await page.locator("#rdMobileNav").evaluate(nav => ({
      end: nav.getBoundingClientRect().bottom,
      viewport: window.innerHeight,
      touchEnd: Math.max(...Array.from(nav.querySelectorAll("button"), button => button.getBoundingClientRect().bottom)),
    }));
    assert.ok(Math.abs(dock.end + Math.max(12,safeArea.bottom) - dock.viewport) <= 1 && dock.touchEnd <= dock.end,
      "the capsule clears the home indicator");
    await page.locator('#rdMobileNav [data-page="finance"]').click();
    await page.locator('#financePanel [data-finance-section="expenses"]').click();
    await page.locator("#exMain").waitFor();
    await assertHeaderLayout(page, "expenses", initial);
    await page.locator('#rdMobileNav [data-page="orders"]').click();
    await assertHeaderLayout(page, "orders", initial);
    assert.deepEqual(s.accessRequests, ["session", "role"]);
    assert.deepEqual(s.documents, ["/?view=orders"]);
  } finally { await s.close(); }
}

async function foregroundReconnectPreservesWorkspace(browser) {
  const s = await session(browser, {role: "master", mode: "standalone"});
  try {
    s.finance.release(); s.notices.release();
    const {page} = s;
    const order = page.locator("#orders .master-schedule-card").filter({hasText: "Тестовый выезд"});
    await order.waitFor();
    await page.waitForLoadState("networkidle");
    const doc = await page.evaluate(() => window.fixtureDocument);
    const readsBeforeWake = s.requests.filter(endpoint => endpoint === "rabota_orders").length;
    const nextRead = s.blockOrderRead();
    const refresh = page.waitForRequest(request => new URL(request.url()).pathname.endsWith("/rabota_orders"), {timeout: 2500});
    // The desktop browser cannot suspend an iPhone app. Drive the same DOM lifecycle signals.
    await page.evaluate(() => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + 45000;
      window.dispatchEvent(new PageTransitionEvent("pageshow", {persisted: true}));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    await Promise.all([nextRead.requested, refresh]);
    await page.locator('#mwMasterNav [data-mw-page="reports"]').click();
    await page.locator("#mwMasterReports").waitFor();
    assert.equal(s.requests.filter(endpoint => endpoint === "rabota_orders").length, readsBeforeWake + 1,
      "the persisted page, visibility, focus and online signals share one order refresh");
    assert.deepEqual(s.accessRequests, ["session", "role", "session", "role"],
      "a master rechecks access after 30 seconds without showing startup again");
    assert.equal(await page.locator("#startupScreen").isVisible(), false);
    await page.locator('#mwMasterNav [data-mw-page="orders"]').click();
    await order.waitFor();
    nextRead.release("offline");
    await page.locator("#retryOrderSync").waitFor();
    assert.equal(await order.isVisible(), true, "a background error keeps the last confirmed order list visible");
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator("#retryOrderSync").waitFor({state: "hidden"});
    assert.equal(await order.isVisible(), true);
    assert.equal(await page.evaluate(() => window.fixtureDocument), doc);
    assert.deepEqual(s.documents, ["/"]);
  } finally { await s.close(); }
}

async function outdatedAccessIsRecheckedOnResume(browser) {
  const s = await session(browser, {role: "manager", mode: "standalone"});
  try {
    s.finance.release(); s.notices.release();
    const {page} = s;
    await page.locator("#appScreen").waitFor();
    await page.waitForLoadState("networkidle");
    const previousDocument = await page.evaluate(() => window.fixtureDocument);
    const requestsBeforeWake = s.requests.filter(endpoint => endpoint === "rabota_orders").length;
    s.deactivateMember();
    await page.evaluate(() => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + 6 * 60000;
      window.dispatchEvent(new PageTransitionEvent("pageshow", {persisted: true}));
    });
    await page.locator("#accessScreen").waitFor();
    assert.equal(await page.locator("#appScreen").isVisible(), false);
    assert.equal(await page.locator("#rdMobileNav").isVisible(), false);
    assert.deepEqual(s.accessRequests, ["session", "role", "session", "role"]);
    assert.equal(s.requests.filter(endpoint => endpoint === "rabota_orders").length, requestsBeforeWake,
      "after an old session resumes, no new protected reads run before the role is verified");
    assert.equal(await page.evaluate(() => window.fixtureDocument), previousDocument);
  } finally { await s.close(); }
}

async function ownerSavesEmployeeModules(browser) {
  const s = await session(browser, {role: "owner", view: "settings", editModuleVisibility: true});
  try {
    s.finance.release(); s.notices.release();
    await s.page.locator('#rdSettings [data-settings-page="staff"]').click();
    const employee = s.page.locator('#teamMembers [data-settings-member="fixture-raul"]');
    const editor = s.page.locator('#teamMemberDetail .team-visibility');
    await employee.click();
    const reports = editor.getByRole("checkbox", {name: "Отчёты", exact: true});
    const prospects = editor.getByRole("checkbox", {name: "Потенциальные клиенты", exact: true});
    const payments = editor.getByRole("checkbox", {name: "Платежи", exact: true});
    const expenses = editor.getByRole("checkbox", {name: "Расходы", exact: true});
    const growth = editor.getByRole("checkbox", {name: "Развитие MOBA", exact: true});
    const save = editor.getByRole("button", {name: "Сохранить", exact: true});
    const saved = editor.getByText("Настройки сохранены.", {exact: true});
    await reports.waitFor();
    assert.equal(await editor.getByRole("checkbox").count(), 9);
    assert.equal(await editor.getByRole("checkbox", {name: /ИИ/}).count(), 0);
    assert.equal(await reports.isChecked(), true);
    assert.equal(await payments.isChecked(), true);
    assert.equal(await expenses.isChecked(), false);
    assert.equal(await growth.isChecked(), false);
    assert.equal(await prospects.isChecked(),false,"prospects start disabled for masters");
    await prospects.check();
    await reports.uncheck();
    await expenses.check();
    await save.click();
    await saved.waitFor();
    await payments.uncheck();
    await save.click();
    await saved.waitFor();
    assert.deepEqual(s.visibilityWrites, [
      {method:"POST",userId:"fixture-raul",revision:null,
        body:{user_id:"fixture-raul",hidden_modules:["reports"],shown_modules:["prospects","expenses"]},prefer:"return=representation"},
      {method:"PATCH",userId:"fixture-raul",revision:"eq.1",
        body:{hidden_modules:["payments","reports"],shown_modules:["prospects","expenses"]},prefer:"return=representation"},
    ]);
    await s.page.reload({waitUntil:"commit"});
    await editor.waitFor();
    await reports.waitFor();
    assert.equal(await reports.isChecked(), false);
    assert.equal(await payments.isChecked(), false);
    assert.equal(await expenses.isChecked(), true);
    assert.equal(await prospects.isChecked(),true,"an explicit prospect grant survives reload");
    s.setModuleVisibility({userId:"fixture-raul",hidden:["settings"],shown:["growth"]});
    await reports.check();
    await save.click();
    await editor.getByText(/Настройки изменились/).waitFor();
    assert.equal(await reports.isChecked(), true);
    assert.equal(await payments.isChecked(), true);
    assert.equal(await expenses.isChecked(), false);
    assert.equal(await growth.isChecked(), true);
    assert.equal(await prospects.isChecked(),false,"conflict restores the revoked prospect grant");
    assert.equal(await editor.getByRole("checkbox", {name: "Настройки", exact: true}).isChecked(), false);
  } finally { await s.close(); }
}

async function assertShortDock(page, role, view, expected) {
  const {buttons, max, portWidth} = await assertDock(page, role, view, expected);
  const widths = buttons.map(button => button.width);
  assert.ok(max <= 1, "short menus do not need horizontal scrolling");
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, "short menus share space evenly");
  assert.ok(buttons.at(-1).right - buttons[0].left >= portWidth - 1, "buttons fill the capsule");
}

async function managerCannotOpenHiddenModules(browser) {
  const s = await session(browser, {role: "manager", view: "calendar", hiddenModules: ["orders", "leads", "prospects"],
    legacyVisibilitySchema: true});
  try {
    // The scenario checks access after startup, not delayed finance/notification loading.
    // Release fixture-only response gates before waiting for network idle.
    s.finance.release(); s.notices.release();
    const {page} = s;
    await page.locator("#rdHome").waitFor();
    await assertShortDock(page, "manager", "home", ["home", "clients", "salary", "reminders", "settings"]);
    assert.equal(await page.locator('#rdMobileNav [data-page="orders"]').isVisible(), false);
    assert.equal(await page.locator('#rdSideNav [data-page="orders"]').evaluate(el => el.hidden), true);
    assert.equal(await page.evaluate(()=>window.__rdNavigate("prospects")),false);
    assert.equal(await page.locator("#rdProspects").isVisible(),false);
    assert.equal(s.requests.includes("rabota_prospect_read"),false);
    // An old permission entry cannot bring the archived interface back.
    assert.equal(await page.locator('#rdMobileNav [data-page="leads"],#rdSideNav [data-page="leads"]').count(),0);
    assert.equal(await page.evaluate(()=>window.__rdNavigate("leads")),false);
    await page.evaluate(() => {
      window.__rdNavigate("calendar");
      history.replaceState(null, "", "/?view=leads");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    assert.equal(await page.locator("#ordersArea").isVisible(), false);
    assert.equal(await page.locator("#rdLeads").isVisible(), false);
    await page.locator('#rdMobileNav [data-page="clients"]').click();
    await page.locator("#rdClients").waitFor();
    assert.equal(await page.locator("#rdClientTabs").isVisible(),false);
    assert.equal(await page.evaluate(()=>typeof window.__rdLeadDirectoryAvailable),"undefined");
    assert.equal(await page.evaluate(()=>typeof window.__rdGoToLeadDirectory),"undefined");
    assert.equal(await page.locator("#rdLeads").isVisible(),false);
    await page.waitForLoadState("networkidle");
    assert.equal(s.requests.includes("rabota_leads"),false);
  } finally { await s.close(); }
}

async function masterModuleVisibilityIsRechecked(browser) {
  const s = await session(browser, {role: "master", hiddenModules: ["orders", "reports"]});
  try {
    s.finance.release(); s.notices.release();
    const {page} = s;
    await page.locator("#mwMasterPayments").waitFor();
    await assertShortDock(page, "master", "payments", ["payments", "salary", "reminders", "settings"]);
    assert.equal(await page.locator('#mwMasterNav [data-mw-page="salary"]').isVisible(),true,"Personal salary does not require the Reports module");
    for(const key of ["orders", "reports"])
      assert.equal(await page.locator(`#mwMasterNav [data-mw-page="${key}"]`).isVisible(), false);
    await page.evaluate(() => {
      window.__rdMasterNavigate("day");
      window.__rdMasterNavigate("reports");
    });
    assert.equal(await page.locator("#ordersArea").isVisible(), false);
    assert.equal(await page.locator("#mwMasterReports").isVisible(), false);
    await page.waitForLoadState("networkidle");
    const previousDocument=await page.evaluate(() => window.fixtureDocument);
    s.setModuleVisibility({hidden:["orders", "payments", "reports", "settings"]});
    await page.evaluate(() => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + 6 * 60000;
      window.dispatchEvent(new PageTransitionEvent("pageshow", {persisted: true}));
    });
    await page.locator("#rdNoModules").waitFor();
    assert.equal(await page.locator("#mwMasterSalary").isVisible(),false,"No work modules means no visible salary tab");
    await page.evaluate(() => window.__rdMasterNavigate("reminders"));
    assert.equal(await page.locator("#rdReminders").isVisible(), false, "No work modules means reminders stay closed");
    assert.equal(await page.locator("#mwMasterNav").isVisible(), false);
    assert.equal(await page.locator("#mwMasterPayments").isVisible(), false);
    assert.equal(await page.locator("#rdProfileTrigger").isVisible(), true);
    assert.equal(await page.evaluate(() => window.fixtureDocument), previousDocument);
  } finally { await s.close(); }
}

async function managerCanSeeEnabledExtrasWithoutOwnerAccess(browser) {
  const extras = new Map([["finance", "Платежи"], ["reports", "Аналитика и отчёты"], ["expenses", "Расходы"],
    ["growth", "Развитие MOBA"]]);
  const s = await session(browser, {role: "manager", view: "finance",
    shownModules: ["payments", "reports", "expenses", "growth", "ai"]});
  try {
    s.finance.release(); s.notices.release();
    const {page} = s;
    const restricted = page.locator("#rdRestrictedModule");
    await restricted.waitFor();
    assert.equal(await page.locator("#appTitle").innerText(), "Платежи");
    const dock=page.locator("#rdMobileNav");
    await assertDock(page, "manager", "payments", ["orders", "home", "clients", "prospects", "salary", "reminders", "expenses",
      "payments", "reports", "growth", "settings"]);
    assert.equal(await page.evaluate(()=>window.__rdNavigate("ai")),false,"legacy grants cannot restore retired modules");
    await dock.locator('[data-page="expenses"]').click();
    assert.equal(await page.locator("#appTitle").innerText(), "Расходы");
    for (const [key,label] of extras) {
      await page.evaluate(key => window.__rdNavigate(key), key);
      assert.equal(await page.locator("#appTitle").innerText(), label);
      assert.equal(await restricted.isVisible(), key !== "reports");
      if(key === "reports"){
        const reports = page.locator("#rdReports");
        assert.equal(await reports.getByRole("button",{name:/^Откуда узнали/}).isVisible(),true);
        assert.equal(await reports.locator(".rd-report-item").count(),1);
      }
    }
    assert.equal(await page.locator("#financePanel").isVisible(), false);
    assert.equal(await page.locator("#rdReports").isVisible(), false);
    assert.equal(await page.locator("#exMain").isVisible(), false);
    assert.equal(await page.locator("#gwMain").isVisible(), false);
    await page.waitForLoadState("networkidle");
    assert.equal(s.requests.some(endpoint => ["rabota_finance_operations", "rabota_growth_plan", "rabota_ai_chats"].includes(endpoint)), false);
    assert.deepEqual(s.documents, ["/?view=finance"]);
  } finally { await s.close(); }
}

async function masterCanSeeEnabledExtrasWithRoleBoundaries(browser) {
  const s = await session(browser, {role: "master", shownModules: ["home", "clients", "leads", "ai", "prospects"],
    includeForeignOrder: true});
  try {
    s.finance.release(); s.notices.release();
    const {page} = s;
    const dock = page.locator("#mwMasterNav");
    const restricted = page.locator("#rdRestrictedModule");
    await assertDock(page, "master", "orders", ["orders", "prospects", "payments", "reports", "salary", "reminders", "settings",
      "home", "clients"]);
    await dock.locator('[data-mw-page="home"]').click();
    const home=page.locator("#rdHome");
    await home.waitFor();
    assert.equal(await page.locator("#appTitle").innerText(), "Главная");
    await home.getByRole("button",{name:"Контроль заказов",exact:true}).waitFor();
    assert.equal(await home.locator(".rd-home-metrics button").count(),2);
    assert.equal(await home.locator(".rd-home-actions, .rd-home-upcoming, .rd-home-slot-picker").count(),0);
    assert.equal(await home.getByRole("button",{name:"Финансы",exact:true}).count(),0);
    assert.equal(await home.getByRole("button",{name:"Сотрудники",exact:true}).count(),0);
    assert.equal(await home.getByRole("button",{name:"Контроль продаж",exact:true}).count(),0);
    await home.getByRole("button",{name:"Платежи",exact:true}).waitFor();
    await home.getByRole("button",{name:"Отчёты",exact:true}).waitFor();
    await dock.locator('[data-mw-page="clients"]').click();
    const clients = page.locator("#rdClients");
    await clients.getByText("Тестовый выезд", {exact:true}).waitFor();
    assert.equal(await clients.getByText("Клиент другого мастера", {exact:true}).count(), 0);
    await clients.getByRole("button",{name:"История",exact:true}).first().click();
    const history=clients.getByRole("region",{name:"История заказов клиента"});
    await history.waitFor();
    assert.equal(await history.getByRole("heading",{name:"Связанные обращения"}).count(),0);
    await page.getByRole("button",{name:"Назад к клиентам"}).click();
    assert.equal(await dock.locator('[data-mw-page="leads"]').count(),0);
    await dock.locator('[data-mw-page="prospects"]').click();
    await page.getByRole("button",{name:"Перезвонить",exact:true}).waitFor();
    assert.equal(await restricted.isVisible(),false);
    for (const key of ["ai","expenses"]) {
      await page.evaluate(key => window.__rdMasterNavigate(key),key);
      assert.equal(await page.locator("#rdProspects").isVisible(),true,"retired or denied modules stay closed");
      assert.equal(await restricted.isVisible(),false);
    }
    assert.equal(s.requests.includes("rabota_leads"), false);
    assert.deepEqual(s.documents, ["/"]);
  } finally { await s.close(); }
}

async function androidSplashHandoff(browser, mode) {
  const s = await session(browser, {role:"manager", mode, hangFirstOrders:"success"});
  try {
    await s.firstOrdersRequested.promise;
    await s.page.locator("#startupScreen").waitFor();
    const art = await s.page.evaluate(() => {
      const root=document.documentElement;
      const splash=document.getElementById("startupScreen");
      const svg=splash.querySelector(".rd-startup-radiator");
      const track=svg.querySelector(".rd-startup-track");
      const rect=svg.getBoundingClientRect(), screen=splash.getBoundingClientRect();
      return {android:root.hasAttribute("data-rd-android-launch"),
        bg:getComputedStyle(splash).backgroundColor, rootBg:getComputedStyle(root).backgroundColor,
        width:rect.width, screenWidth:screen.width,
        centerError:Math.abs(rect.x+rect.width/2-(screen.x+screen.width/2)),
        animation:getComputedStyle(svg).animationName, track:getComputedStyle(track).stroke,
        highlightOpacity:getComputedStyle(svg.querySelector(".rd-startup-flow")).opacity,
        favicon:document.querySelector('link[rel="icon"]').getAttribute("href")};
    });
    const installed=mode!=="android-tab";
    assert.equal(art.android, installed);
    if(installed){
      assert.equal(art.bg, "rgb(251, 252, 255)");
      assert.equal(art.rootBg, art.bg);
      assert.ok(Math.abs(art.width-Math.min(240,art.screenWidth*.60))<1.5, JSON.stringify(art));
      assert.ok(art.centerError<2, JSON.stringify(art));
      assert.equal(art.animation,"none");
      assert.match(art.track,/rd-startup-blue-flow/);
      assert.equal(art.highlightOpacity,"0");
      assert.equal(art.favicon,"/icons/rabota-android-192-v1.png");
    }else{
      assert.equal(art.favicon,"/icons/rabota-soft-blue-192.png");
    }
    assert.equal(await s.page.locator("#appScreen").isVisible(), false);
    s.ordersGate.release();
    s.finance.release();s.notices.release();
    await s.page.locator("#appScreen").waitFor();
    await s.page.getByText("Тестовый выезд",{exact:true}).first().waitFor();
    assert.equal(await s.page.locator("#startupScreen").isVisible(),false);
    await s.page.reload({waitUntil:"commit"});
    await s.page.locator("#appScreen").waitFor();
    await s.page.getByText("Тестовый выезд",{exact:true}).first().waitFor();
    assert.equal(await s.page.locator("#startupScreen").isVisible(),false);
  } finally { await s.close(); }
}


(async () => {
  const type=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser = await type.launch({executablePath: process.env.TEST_BROWSER_PATH||process.env.CHROMIUM_PATH,
    args:type===chromium?["--no-sandbox"]:[]});
  try {
    await masterStartup(browser, false);
    await masterStartup(browser, true);
    await ownerFinance(browser);
    await lateModule(browser);
    await Promise.all([
      stalledBundleOffersRetry(browser, "/orders-workspace.js"),
      stalledBundleOffersRetry(browser, "/redesign.css"),
      failedEssentialBundleOffersRetry(browser),
    ]);
    if(type===chromium) {
      await Promise.all(["android-chrome","android-samsung","android-tab"].map(mode=>androidSplashHandoff(browser,mode)));
      await stalledBundleOffersRetry(browser,"/staff-invite.js","android-chrome");
      console.log("Passed Android Chrome and Samsung UA handoff, cold/reload, and early bundle recovery (browser emulation)");
    }
    await accessBoundaries(browser);
    await roleChangeHidesOrdersDuringReload(browser);
    await reconnectAndSignOutAcrossTabs(browser);
    await logoutHidesBothTabsBeforeServerResponse(browser);
    await Promise.all(["master", "manager", "owner"].map(role => delayedScheduleOpensOnlyWhenReady(browser,role)));
    await Promise.all(["master", "manager", "owner"].map(role => slowScheduleHasBoundedRetry(browser, role)));
    await Promise.all(["session","role","refresh"].map(stage=>slowAccessHasBoundedRetry(browser,stage)));
    await Promise.all([true, false].map(matching => jwtSubjectIsOnlyAHint(browser, matching)));
    await logoutClearsPasswordFromManualLogin(browser);
    await Promise.all([["safari", 375], ["embedded", 320], ["standalone", 430]]
      .map(([mode, width]) => iphoneEntryMode(browser, mode, width)));
    await foregroundReconnectPreservesWorkspace(browser);
    await outdatedAccessIsRecheckedOnResume(browser);
    await Promise.all([ownerSavesEmployeeModules(browser), managerCannotOpenHiddenModules(browser),
      masterModuleVisibilityIsRechecked(browser), managerCanSeeEnabledExtrasWithoutOwnerAccess(browser),
      masterCanSeeEnabledExtrasWithRoleBoundaries(browser)]);
    console.log("Passed mobile startup, delayed assets, all roles, iPhone entry modes, recovery, access revalidation and module visibility");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
