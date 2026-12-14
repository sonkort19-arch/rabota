"use strict";

// Playwright regression and before/after benchmark with the same isolated HTTP fixtures.
// Run with TEST_BROWSER=chromium or webkit; BASELINE_ROOT can point to a git archive of main.
// Set BENCHMARK_ONLY=1 to measure navigation without the layout and interaction checks.
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { chromium, webkit, devices } = require("playwright");
const { checkFieldKeyboard, setVisualViewport } = require("./fixtures/mobile-keyboard.cjs");
const { assertUiTheme } = require("./fixtures/ui-theme.cjs");

const root = path.resolve(__dirname, "..");
const browserName = process.env.TEST_BROWSER || "chromium";
const widths = [320, 375, 390, 430];
const delayMs = 75;
const origin = "https://crm.test";
const expenseRecordRpc = "rabota_record_expense_v1";
const growthCreateRpc = "rabota_growth_create_item_v1";
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(new Date());
const stamp = today + "T08:00:00Z";
const lastYearMonth = (Number(today.slice(0,4))-1) + today.slice(4,7);
const safeAreaInsets = { top: 47, right: 29, bottom: 34, left: 21 };
const fixtureMaster = { user_id: "fixture-master", role: "master", active: true, master_name: "Рауль" };
const fixturePayrollManager = { user_id:"00000000-0000-4000-8000-000000000033", role:"manager", active:true, full_name:"Тестовый менеджер" };
const expense = { id: "fixture-expense", kind: "expense", amount: 1200, note: "[Запчасти] Тестовый расход",
  created_at: stamp, voided_at: null, order_id: null };
const task = { id: "fixture-task", owner_id: "fixture-owner", kind: "day", title: "Тестовая задача",
  start_on: today, end_on: today, sort_order: 0, completed: false };
const leads = [
  { id: "fixture-lead-1", name: "Марина тестовый лид", phone: "79001112233", status: "new", updated_at: stamp },
  { id: "fixture-lead-2", name: "Олег тестовый лид", phone: "79134445566", status: "new", updated_at: stamp },
];
const notification = {id:"fixture-notice-1", client_name:"Тестовая заявка для мастера",
  visit_date:today, visit_time:"12:30:00", created_at:stamp};
const roles = ["owner", "manager", "master"];
const trace = endpoint => ["user", "membership", "orders", "expenses", "operations", "payroll", "growth"].includes(endpoint);
const sectionRoots = {
  home: "#rdHome", orders: "#ordersArea", expenses: "#exMain", growth: "#gwMain", reminders: "#rdReminders",
  leads: "#rdLeads", clients: "#rdClients", settings: "#rdSettings", reports: "#rdReports",
  finance: "#financePanel", masterSettings: "#mwMasterSettings", masterReports: "#mwMasterReports",
  masterPayments: "#mwMasterPayments", salary:"#rdManagerSalary",masterSalary:"#mwMasterSalary",
};
const sectionsByRole = {
  owner: ["home", "expenses", "growth", "finance", "reports", "clients", "reminders", "settings", "orders"],
  manager: ["clients", "settings", "home", "salary", "reminders", "orders"],
  master: ["payments", "reports", "salary", "reminders", "settings", "orders"],
};
const dockTabs = {
  owner:["home","orders","finance","clients","reminders","reports","growth","settings","ai"],
  manager:["orders","home","clients","salary","reminders","settings"],
  master:["orders","payments","reports","salary","reminders","settings"],
};
const sectionTitles = {
  reminders: "Напоминания",
  home: "Главная", orders: "Заказы", calendar: "Заказы", expenses: "Финансы", growth: "Развитие MOBA",
  finance: "Финансы", payments: "Платежи", reports: "Аналитика и отчёты", leads: "Консультация", clients: "Клиенты", settings: "Настройки",salary:"Зарплата",
};
const slowReads = { owner: ["operations", "growth"], manager: ["rabota_leads"], master: ["payroll"] };

function deferred() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

async function fixture(browser, source, width, role, {safeArea = null, standalone = false, height = 760, touch = true, device = "iPhone 13",
  hiddenModules = [], shownModules = [], masterName = fixtureMaster.master_name, clientLedger = false, ownerPayroll = false,
  masterId = fixtureMaster.user_id, consultationRows = null, allowLeadCreation = false, repeatVisit = false} = {}) {
  const masterFixture={...fixtureMaster,user_id:masterId};
  const leadRows = [...(consultationRows || leads)];
  const context = await browser.newContext({
    ...(touch ? devices[device] : {}), viewport: { width, height }, screen: { width, height },
    timezoneId: "Europe/Moscow", reducedMotion: "reduce", serviceWorkers: "block",
  });
  const state = { expenses: [{ ...expense }], tasks: [{ ...task }], fail: new Set(),
    loseResponse: new Set(), loseBeforeWrite: new Set(), invalidReceipt: new Set(), gates: new Map(),
    staleGrowthRead: null, failGrowthRead: false, assignableMasters: null, managerPayouts: [] };
  const expenseReceipts = new Map();
  const orders = Array.from({ length: 18 }, (_, i) => ({
    id: "fixture-order-" + i, name: "Тестовый заказ " + i, assigned_user_id: masterFixture.user_id,
    master: fixtureMaster.master_name, status: "Записан", price: 1000, appointment_date: today,
    appointment_time: "12:00:00", created_at: stamp, updated_at: stamp,
  }));
  orders[0].phone = "+7 (900) 123-45-67";
  orders[1].phone = "89001234567";
  if (repeatVisit) orders.push({...orders[0], id:"fixture-return-order", phone:orders[1].phone});
  if(clientLedger)Object.assign(orders[0],{lead_id:leads[0].id,order_number:123,status:"Выполнен",
    paid:true,travel_amount:250,address:"Клиентская улица, 9"});
  const member = role === "master" ? {...masterFixture, master_name:masterName} :
    {user_id:"fixture-"+role,role,active:true};
  const requests = [], documents = [], writes = [], errors = [];
  await context.addInitScript(standalone => {
    if (standalone) {
      Object.defineProperty(navigator, "standalone", {value: true});
      const match = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const result = match(query);
        if (query === "(display-mode: standalone)") Object.defineProperty(result, "matches", {value: true});
        return result;
      };
    }
    window.fixtureDocument = crypto.randomUUID();
    window.observeFixtureNavigation = () => {
      const transition = JSON.parse(sessionStorage.getItem("fixture-transition") || "null");
      if (!transition) return;
      const { start, selectors } = transition;
      const visibleAt = {};
      function frame() {
        const elapsed = performance.timeOrigin + performance.now() - start;
        for (const selector of selectors) {
          const node = document.querySelector(selector);
          if (node?.getClientRects().length && getComputedStyle(node).visibility === "visible")
            visibleAt[selector] ??= elapsed;
        }
        if (selectors.every(selector => Object.hasOwn(visibleAt, selector))) {
          window.fixtureVisibleAt = visibleAt;
          sessionStorage.removeItem("fixture-transition");
        } else if (elapsed < 10000) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    };
    window.observeFixtureNavigation();
  }, standalone);
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (request.isNavigationRequest()) documents.push(url.pathname + url.search);
      const name = url.pathname === "/" ? "/index.html" : url.pathname;
      const file = path.resolve(source, "." + name);
      if (!file.startsWith(source + path.sep) || !existsSync(file))
        return route.fulfill({ status: 404, body: "" });
      if (safeArea && /\.(css|html)$/.test(file)) {
        // Desktop Playwright has no configurable native screen cutout. Replace the
        // environment values while keeping the application's layout rules intact.
        const body = readFileSync(file, "utf8").replace(
          /env\(\s*safe-area-inset-(top|right|bottom|left)(?:\s*,[^)]*)?\)/g,
          (_, edge) => safeArea[edge] + "px"
        );
        return route.fulfill({contentType: file.endsWith(".css") ? "text/css" : "text/html", body});
      }
      return route.fulfill({ path: file });
    }
    if (!url.hostname.endsWith(".supabase.co")) return route.abort();
    assert.equal(request.headers().authorization, "Bearer fixture-access");
    const endpoint = url.pathname.split("/").pop();
    const bucket = ({
      rabota_orders: "orders", rabota_growth_plan: "growth", rabota_payroll_snapshot_v3: "payroll",
      rabota_finance_operations: url.searchParams.has("kind") ? "expenses" : "operations",
      rabota_members: url.searchParams.has("user_id") ? "membership" : "staff",
    })[endpoint] || endpoint;
    requests.push(bucket);
    if (bucket === "growth" && request.method() === "GET" && state.staleGrowthRead) {
      const { started, finish } = state.staleGrowthRead;
      const captured = state.tasks.map(task => ({ ...task }));
      state.staleGrowthRead = null;
      started.release();
      await finish.promise;
      return route.fulfill({ json: captured });
    }
    await new Promise(resolve => setTimeout(resolve, delayMs));
    await state.gates.get(bucket)?.promise;
    if (bucket === "growth" && request.method() === "GET" && state.failGrowthRead) {
      state.failGrowthRead = false;
      return route.abort("internetdisconnected");
    }
    if (state.fail.delete(bucket)) return route.abort("internetdisconnected");
    let json = [];
    if (endpoint === "rabota_staff_list" || (endpoint === "rabota_assignable_masters" && state.assignableMasters === null))
      return route.fulfill({ status:404,json:{code:"PGRST202",message:"Function not available in the pre-migration fixture"} });
    if (endpoint === "rabota_assignable_masters") {
      assert.ok(["owner","manager"].includes(role));
      assert.equal(request.method(),"GET");
      return route.fulfill({json:state.assignableMasters.map(master_name=>({master_name}))});
    }
    if(endpoint==="rabota_manager_payroll_v1"){
      assert.ok(role==="manager"||role==="owner"&&ownerPayroll);
      if(state.denyPayroll)return route.fulfill({status:403,json:{code:"42501",message:"Forbidden"}});
      const employee=role==="owner"?fixturePayrollManager:member;
      assert.deepEqual(request.postDataJSON(),{p_member:role==="owner"?employee.user_id:null});
      const accruals=[{id:"fixture-salary-order",order_id:"fixture-order",order_number:1,kind:"order",gross:12000,amount:250,occurred_at:stamp}];
      const payouts=[...state.managerPayouts];
      const months=[{month:today.slice(0,7),minimum:15000,earned:250,topup:14750,closed:false,first_day:20}];
      if(role==="manager"){
        const occurred_at=lastYearMonth+"-10T08:00:00Z";
        accruals.push({id:"old-accrual",order_id:"old-order",order_number:2,kind:"order",gross:16000,amount:500,occurred_at});
        payouts.push({id:"old-payout",method:"card",note:"Архивная выплата",amount:500,occurred_at});
        months.push({month:lastYearMonth,minimum:500,earned:500,topup:0,closed:true,first_day:20});
      }
      const earned=accruals.reduce((sum,row)=>sum+row.amount,0);
      const paid=payouts.reduce((sum,row)=>sum+row.amount,0);
      return route.fulfill({json:{employee_id:employee.user_id,employee_name:"Тестовый менеджер",configured:true,today,
        terms:{revision:1,threshold1:15000,threshold2:25000,fee1:250,fee2:500,fee3:700,minimum:15000,first_day:20},
        earned,paid,due:earned-paid,overpaid:0,accruals,payouts,months}});
    }
    if(ownerPayroll&&endpoint==="rabota_staff_payroll_v1"){
      assert.equal(role,"owner");
      assert.deepEqual(request.postDataJSON(),{p_member_id:fixturePayrollManager.user_id,p_history:true});
      return route.fulfill({json:{employee_id:fixturePayrollManager.user_id,employee_name:"Тестовый менеджер",
        employee_role:"manager",active_master:false,terms:null,payouts:[]}});
    }
    if(ownerPayroll&&endpoint==="rabota_manager_payroll_payout_v1"){
      assert.equal(role,"owner");
      const payload=request.postDataJSON();
      writes.push({endpoint,method:request.method(),payload});
      assert.equal(payload.p_member,fixturePayrollManager.user_id);
      assert.ok(["cash","card"].includes(payload.p_method));
      assert.ok(payload.p_amount>0&&payload.p_note);
      assert.match(payload.p_request,/^[\da-f-]{36}$/i);
      let receipt=state.managerPayouts.find(row=>row.id===payload.p_request);
      const paid=state.managerPayouts.reduce((sum,row)=>sum+row.amount,0);
      if(!receipt){
        assert.ok(payload.p_amount<=250-paid);
        receipt={id:payload.p_request,amount:payload.p_amount,method:payload.p_method,note:payload.p_note,occurred_at:stamp};
        state.managerPayouts.push(receipt);
      }
      return route.fulfill({json:{id:receipt.id,amount:receipt.amount,
        due:250-state.managerPayouts.reduce((sum,row)=>sum+row.amount,0),overpaid:0}});
    }
    if (allowLeadCreation && endpoint === "rabota_leads" && request.method() === "POST") {
      assert.ok(["owner","manager"].includes(role) && !hiddenModules.includes("leads"));
      const payload = request.postDataJSON();
      writes.push({endpoint, method:request.method(), payload});
      const row = {...payload, id:"fixture-lead-" + (leadRows.length + 1), updated_at:stamp};
      leadRows.unshift(row);
      return route.fulfill({status:201, json:[row]});
    }
    if (request.method() !== "GET") {
      assert.equal(role, "owner", "fixture owner-only mutation");
      const payload = request.postDataJSON();
      writes.push({ endpoint, method: request.method(), payload });
      if (state.loseBeforeWrite.delete(endpoint)) return route.abort("connectionreset");
      if (endpoint === expenseRecordRpc) {
        assert.match(payload.p_request_id, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
        const previous = expenseReceipts.get(payload.p_request_id);
        if (previous) {
          assert.deepEqual(payload, previous.payload);
          json = previous.id;
        } else {
          json = "a0000001-0000-4000-8000-" + String(expenseReceipts.size + 1).padStart(12, "0");
          expenseReceipts.set(payload.p_request_id, { id: json, payload });
          state.expenses.push({ ...expense, id: json, request_id: payload.p_request_id,
            created_by: member.user_id, amount: payload.p_amount, note: payload.p_note });
        }
      } else if (endpoint === "rabota_finance_void") {
        const item = state.expenses.find(row => row.id === payload.p_operation_id);
        item.voided_at = stamp;
      } else if (endpoint === growthCreateRpc) {
        assert.match(payload.p_id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
        const existing = state.tasks.find(item => item.id === payload.p_id);
        assert.equal(payload.p_kind, "day");
        json = existing || {
          ...task, id:payload.p_id, title:payload.p_title, details:payload.p_details,
          start_on:payload.p_date, end_on:payload.p_date, updated_at:stamp
        };
        if (!existing) state.tasks.push(json);
      } else if (endpoint === "rabota_growth_plan" && request.method() === "PATCH") {
        assert.equal(url.searchParams.get("owner_id"), "eq.fixture-owner");
        const item = state.tasks.find(row => url.searchParams.get("id") === "eq." + row.id);
        Object.assign(item, payload);
        json = [item];
      } else assert.fail("Unexpected write to " + endpoint);
      if (state.loseResponse.delete(endpoint)) return route.abort("connectionreset");
      if (state.invalidReceipt.delete(endpoint)) return route.fulfill({ json: true });
    } else {
      if (endpoint === "user") json = { id: member.user_id, email: member.user_id + "@test.invalid" };
      if (bucket === "membership") json = url.searchParams.has("role") && role !== "owner" ? [] : [member];
      if (bucket === "staff") json = [member, masterFixture,...(ownerPayroll?[fixturePayrollManager]:[])];
      if (endpoint === "rabota_module_visibility" && (hiddenModules.length || shownModules.length))
        json = [{user_id: member.user_id, hidden_modules: hiddenModules, shown_modules: shownModules, revision: 1}];
      if (bucket === "orders") json = orders;
      if (endpoint === "rabota_reminders") json = {total:0, pending:[]};
      if (bucket === "growth") json = role === "owner" ? state.tasks : [];
      if (bucket === "rabota_leads" && role !== "master") json = leadRows;
      if (endpoint === "rabota_business_settings_v1"){
        const {defaults}=require("../modules/business-settings.js");
        const sections=["pricing","schedule","payments"];
        if(role==="owner")sections.push("expenses");
        json=Object.fromEntries(sections.map(section=>[section,{revision:1,settings:defaults[section]}]));
        if(url.searchParams.get("p_services")==="true"){
          const {price,durationMinutes}=defaults.diagnostic;
          json.diagnostic={revision:1,settings:role==="owner"?defaults.diagnostic:{price,durationMinutes}};
        }
      }
      if (endpoint === "rabota_ai_settings_snapshot") {
        assert.equal(role, "owner");
        json = {revision:0, instructions:"", allow_create:true, allow_move:true, history:[]};
      }
      if (bucket === "rabota_order_notifications" && role === "master") json = [notification];
      if (["expenses", "operations"].includes(bucket)) {
        const requestId=url.searchParams.get("request_id");
        json=role!=="owner"?[]:requestId?state.expenses.filter(row=>"eq."+row.request_id===requestId):state.expenses;
      }
      if (bucket === "payroll") {
        json = {version: 3, accounting_version: 1, activated_at: stamp,
          state: role === "manager" ? "not_applicable" : "active"};
        if (role !== "manager") Object.assign(json, {master_id: masterFixture.user_id,
          earned: 0, paid: 0, due: 0, orders: [], payouts: [], accounting_receipts: []});
        if (role === "owner") json.accounting_payouts = [];
      }
    }
    return route.fulfill({ json });
  });
  async function newPage() {
    const tab = await context.newPage();
    tab.setDefaultTimeout(8000);
    tab.on("pageerror", error => errors.push(error.message));
    return tab;
  }
  const page = await newPage();
  await page.addInitScript(() => {
    if (!localStorage.getItem("rabota-auth-session-v1"))
      localStorage.setItem("rabota-auth-session-v1", JSON.stringify({
        access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: 4102444800,
      }));
  });
  async function close() {
    for (const gate of state.gates.values()) gate.release();
    await context.close();
    assert.deepEqual(errors, []);
  }
  return { page, state, requests, documents, writes, close, newPage };
}

async function destination(page, view) {
  await page.locator("#rdMobileNav").waitFor();
  const expenses = page.locator('#financePanel [data-finance-section="expenses"]');
  if (view === "expenses" && await expenses.count()) {
    if (!(await expenses.isVisible())) await page.locator('#rdMobileNav [data-page="finance"]').click();
    return expenses;
  }
  return page.locator('#rdMobileNav > [data-page="' + view + '"]');
}

async function go(page, view) {
  await (await destination(page, view)).click();
}

async function switchSection(page, role, view) {
  if (role === "master") await page.locator('#mwMasterNav [data-mw-page="' + view + '"]').click();
  else await go(page, view);
  const key = role === "master" && !["orders", "reminders"].includes(view) ? "master" + view[0].toUpperCase() + view.slice(1) : view;
  await page.locator(sectionRoots[key]).waitFor();
}

async function watchTransition(page, button, shell, content) {
  // Measure the first frame where each selector is visible using the same clock across documents.
  await button.evaluate((element, selectors) => {
    element.addEventListener("click", () => {
      window.fixtureVisibleAt = null;
      sessionStorage.setItem("fixture-transition", JSON.stringify({
        start: performance.timeOrigin + performance.now(), selectors,
      }));
      window.observeFixtureNavigation();
    }, { once: true, capture: true });
  }, [shell, content]);
  await button.click();
  const firstVisibleFrame = await page.waitForFunction(() => window.fixtureVisibleAt);
  const times = await firstVisibleFrame.jsonValue();
  return { interfaceMs: Math.round(times[shell]), dataMs: Math.round(times[content]) };
}

async function ownerBenchmark(browser, source, width, standaloneModules = false) {
  const s = await fixture(browser, source, width, "owner");
  const { page, requests, documents } = s;
  try {
    await page.goto(origin);
    await page.locator("#rdMobileNav").waitFor();
    await page.waitForFunction(() => document.getElementById("calendarPanel")?.getClientRects().length);
    const documentId = await page.evaluate(() => window.fixtureDocument);
    // Keep startup reads outside the switch counters.
    await page.waitForLoadState("networkidle");
    const result = {};
    async function measure(view, button, shell, content) {
      const requestStart = requests.length, documentStart = documents.length;
      result[view] = {
        ...await watchTransition(page, button, shell, content),
        requests: requests.slice(requestStart).filter(trace),
        documents: documents.length - documentStart,
      };
    }
    await measure("expenses", await destination(page, "expenses"), "#exMain", "#exList .ex-item");
    let growth;
    if (standaloneModules) {
      await page.locator("#exMoreButton").click();
      growth = page.locator('#exMore a[href="/growth.html"]');
    } else {
      growth = await destination(page, "growth");
      // BASELINE_ROOT may point at an archived release with a separate overflow menu.
      if (source !== root && !await growth.count()) {
        await page.getByRole("button", {name:/^Ещё:/}).click();
        growth = page.getByRole("navigation", {name:"Дополнительные разделы"}).locator('[data-page="growth"]');
      }
    }
    await measure("growth", growth, "#gwMain", "#gwContent .gw-task");
    await measure("orders", standaloneModules ? page.locator('#gwBottom a[href="/?view=orders"]') : await destination(page, "orders"),
      "#ordersArea", "#calendarPanel");
    if (!standaloneModules) {
      assert.equal(await page.evaluate(() => window.fixtureDocument), documentId, "same browser document");
      for (const entry of Object.values(result)) {
        assert.equal(entry.documents, 0, "switch must not load an HTML document");
        assert.ok(entry.requests.every(name => !["user", "membership", "orders", "expenses"].includes(name)),
          "switch must reuse auth and shared reads: " + JSON.stringify(entry));
      }
      assert.equal(result.growth.requests.filter(name => name === "growth").length, 1);
    }
    return result;
  } finally { await s.close(); }
}

async function assertDockCentered(nav) {
  const position = await nav.evaluate(async node => {
    const active = node.querySelector('[aria-current="page"]');
    const start = performance.now();
    for (;;) {
      const item = active.getBoundingClientRect();
      const center = node.getBoundingClientRect().left + node.clientLeft + node.clientWidth / 2;
      const left = node.scrollLeft;
      const target = Math.max(0, Math.min(node.scrollWidth - node.clientWidth, left + item.left + item.width / 2 - center));
      if (Math.abs(left - target) <= 1 || performance.now() - start > 1000) return {left, target};
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  assert.ok(Math.abs(position.left - position.target) <= 1, "center the selected tab within scroll limits " + JSON.stringify(position));
  return position.target;
}

async function assertDock(page, role, view, expected = dockTabs[role]) {
  const nav = page.locator(role === "helper" ? "#helperScreen .rd-helper-nav" : role === "master" ? "#mwMasterNav" : "#rdMobileNav");
  await nav.waitFor();
  await assertDockCentered(nav);
  const state = await nav.evaluate(node => {
    const { bottom, top, left } = node.getBoundingClientRect();
    const box = node => {
      const { top, bottom, left, right, width } = node.getBoundingClientRect();
      return { top, bottom, left, right, width };
    };
    const buttons = [...node.querySelectorAll(":scope > button")].filter(button => button.getClientRects().length)
      .map(button => {
        const bounds = box(button), icon = button.querySelector("svg"), label = button.lastElementChild;
        const svg = getComputedStyle(icon), glyph = box(icon), caption = box(label);
        const appearance = {width:glyph.width, height:glyph.bottom-glyph.top, stroke:parseFloat(svg.strokeWidth),
          cap:svg.strokeLinecap, join:svg.strokeLinejoin};
        const name = button.getAttribute("aria-label") || label.textContent.trim();
        const readable = name && !label.hidden && getComputedStyle(label).display !== "none" &&
          getComputedStyle(label).visibility === "visible" && caption.width <= 1 &&
          Math.abs(glyph.left+glyph.width/2-bounds.left-bounds.width/2) < 1 &&
          Math.abs((glyph.top+glyph.bottom-bounds.top-bounds.bottom)/2) < 1;
        return {...bounds, key:button.dataset.page || button.dataset.mwPage, appearance, readable,
          current:button.getAttribute("aria-current") === "page", background:getComputedStyle(button).backgroundColor};
      });
    return { bottom, top, buttons, inset:parseFloat(getComputedStyle(document.body).getPropertyValue("--rd-safe-bottom"))||0,
      radius:parseFloat(getComputedStyle(node).borderRadius), portLeft:left+node.clientLeft,
      parent:node.parentElement?.tagName, position:getComputedStyle(node).position,
      left:node.scrollLeft, max:node.scrollWidth-node.clientWidth, overflow:getComputedStyle(node).overflowX,
      portWidth:node.clientWidth, portRight:left+node.clientLeft+node.clientWidth,
      viewport: innerHeight, width: innerWidth, documentWidth: document.documentElement.scrollWidth };
  });
  assert.deepEqual(state.buttons.map(button => button.key), expected, role + ": permitted tabs in dock order");
  if (expected.length > 5) {
    assert.match(state.overflow, /^(auto|scroll)$/);
    assert.ok(state.max > 0, "the dock scrolls horizontally");
    const edge = state.portRight - state.left;
    assert.ok(Math.abs(state.buttons[4].right-edge)<=1 && Math.abs(state.buttons[5].left-edge)<=1,
      role + ": five whole tabs fit without clipping the sixth");
  } else {
    assert.ok(state.max <= 1, "up to five tabs fit without horizontal scrolling");
  }
  assert.ok(state.radius >= (state.bottom-state.top)/2 && state.portWidth < state.width,
    "navigation floats inside a rounded capsule");
  assert.equal(state.parent, role === "helper" ? "SECTION" : "BODY", "fixed navigation stays in its shell");
  assert.equal(state.position, "fixed");
  assert.ok(Math.abs(state.bottom + Math.max(12,state.inset) - state.viewport) <= 1, JSON.stringify(state));
  assert.ok(state.documentWidth <= state.width + 1, "page must not overflow horizontally: " + JSON.stringify(state));
  const appearance = state.buttons[0].appearance;
  assert.deepEqual([appearance.width,appearance.height,appearance.stroke], [23,23,2],
    role + ": consistent navigation glyphs");
  for (const [index, button] of state.buttons.entries()) {
    assert.ok(button.readable, role + ": centered icon with accessible name on " + button.key + " at " + state.width + "px");
    assert.deepEqual(button.appearance, appearance, role + ": uniform icon and caption styling");
    assert.ok(button.width >= 44 && button.bottom - button.top >= 44 &&
      Math.abs(button.top - state.buttons[0].top) < 1 &&
      Math.abs(button.bottom - state.buttons[0].bottom) < 1 &&
      (index === 0 || state.buttons[index - 1].right <= button.left + 1), JSON.stringify(state));
  }
  const active = state.buttons.filter(button => button.current);
  assert.equal(active.length, 1, "exactly one visible dock section is selected");
  assert.deepEqual(state.buttons.filter(button => button.background !== "rgba(0, 0, 0, 0)"), active,
    "only the active dock item has selected styling");
  if (view) assert.equal(active[0].key, view === "expenses" ? "finance" : view);
  assert.ok(active[0].left >= state.portLeft - 1 && active[0].right <= state.portRight + 1, "the selected tab is fully visible");
  return state;
}

async function scrollDockOnly(page, role, dock) {
  const nav = page.locator(role === "master" ? "#mwMasterNav" : "#rdMobileNav");
  const url = page.url();
  const top = await page.locator("#appScreen").evaluate(el => el.scrollTop);
  // Synthetic touches exercise the gesture handlers. Drive the native scroll separately.
  await swipeOn(nav, -120);
  const end = await nav.evaluate(async node => {
    node.scrollTo({left:node.scrollWidth, behavior:"instant"});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return node.scrollLeft;
  });
  assert.ok(Math.abs(end-dock.max) <= 1, "all tabs can be reached without activating one");
  assert.equal(page.url(), url);
  assert.equal(await nav.locator('[aria-current="page"]').evaluate(node => node.dataset.page || node.dataset.mwPage), "orders");
  assert.equal(await page.locator("#appScreen").evaluate(el => el.scrollTop), top);
  assert.equal(await page.locator("#ordersArea").isVisible(), true);
  await nav.evaluate((node,left) => node.scrollTo({left,behavior:"instant"}), dock.left);
}

async function assertHeaderLayout(page, view, initial = null, detail = null) {
  const header = page.locator("#rdScreenHeader");
  await header.waitFor();
  assert.equal(await header.count(), 1);
  const isMasterReport = view === "reports" && await page.locator("#mwMasterReports").isVisible();
  const title = detail?.title || (isMasterReport ? "Отчёты" : sectionTitles[view]);
  assert.equal(await header.locator("#appTitle").innerText(), title, view + ": title matches the active route");
  assert.equal(await page.getByRole("heading", {name:title, exact:true}).count(), 1, view + ": one visible title");
  const back = header.locator("#rdScreenBack");
  assert.equal(await back.isVisible(), Boolean(detail), "only a detail screen has Back");
  if (detail) assert.equal(await back.getAttribute("aria-label"), detail.back);
  assert.equal(await page.locator(".rd-top, #rdTopSearch, #rdProfileToggle, #rdShellProfileMenu").count(), 0);
  assert.doesNotMatch(await header.innerText(), /Supabase|Синхронизац|Московское время|МСК/i);
  const profile = header.getByRole("button", {name:"Открыть меню профиля", exact:true});
  const bell = header.getByRole("button", {name:/Открыть уведомления/});
  await profile.waitFor();
  await bell.waitFor();
  assert.equal(await profile.getAttribute("id"), "rdProfileTrigger");
  assert.equal(await bell.getAttribute("id"), "pushBellBtn");

  const layout = await header.evaluate(node => {
    const box = element => {
      const {left,right,top,bottom,width,height} = element.getBoundingClientRect();
      return {left,right,top,bottom,width,height};
    };
    const action = id => {
      const element = document.getElementById(id), bounds = box(element);
      const center = document.elementFromPoint((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2);
      return {...bounds, clickable:element.contains(center), radius:getComputedStyle(element).borderTopLeftRadius};
    };
    const app = document.getElementById("appScreen"), style = getComputedStyle(node);
    const dock = [...document.querySelectorAll("#rdMobileNav, #mwMasterNav")].find(element => element.getClientRects().length);
    return {
      header:box(node), app:box(app), title:box(document.getElementById("appTitle")),
      profile:action("rdProfileTrigger"), bell:action("pushBellBtn"), back:action("rdScreenBack"),
      safeTop:parseFloat(getComputedStyle(document.body).getPropertyValue("--rd-safe-top")) || 0,
      viewport:innerWidth, viewportBottom:innerHeight, dockTop:dock ? box(dock).top : null,
      fixed:style.position === "fixed" && node.parentElement === document.body,
      border:parseFloat(style.borderBottomWidth), background:style.backgroundColor,
      clip:getComputedStyle(app).clipPath, scrollWidth:app.scrollWidth, clientWidth:app.clientWidth,
    };
  });
  const {header:bounds, app, profile:avatar, bell:notice, safeTop, title:caption} = layout;
  assert.ok(layout.fixed && Math.abs(bounds.bottom - safeTop - 56) <= 1,
    "the fixed header is 56 CSS pixels plus the top safe area " + JSON.stringify(layout));
  assert.ok(layout.border > 0 && layout.border <= 2 && (layout.background.match(/\d+/g) || []).slice(0,3).every(channel => +channel > 225),
    "the shared header has a light surface and thin divider");
  assert.ok(Math.abs(app.top - bounds.bottom) <= 1, "the work area begins at the header edge");
  if (layout.dockTop !== null) assert.ok(Math.abs(app.bottom - layout.viewportBottom) <= 1, "the work area extends under the floating dock");
  assert.equal(layout.clip, "none", "a separate header does not require an avatar notch in the work area");
  assert.ok(layout.scrollWidth <= layout.clientWidth + 1, "the scroller fits the visible width");
  for (const button of [avatar, notice, ...(detail ? [layout.back] : [])]) {
    assert.ok(button.width >= 44 && button.height >= 44 && button.top >= safeTop - 1 && button.bottom <= bounds.bottom + 1 && button.clickable,
      "header actions have full touch targets within the safe row " + JSON.stringify(button));
  }
  assert.ok(Math.abs(avatar.width - avatar.height) < 1 &&
    (avatar.radius === "50%" || parseFloat(avatar.radius) >= avatar.width / 2), "the profile is round");
  assert.ok(caption.right <= notice.left + 1 && notice.right <= avatar.left + 1 && avatar.right <= layout.viewport,
    "title, bell and profile fit in one row without overlap " + JSON.stringify(layout));
  if (detail) assert.ok(layout.back.right <= caption.left + 1, "Back does not cover the detail title");
  if (initial) {
    assert.deepEqual(bounds, initial.header, view + ": the header stays fixed on navigation and scroll");
    assert.deepEqual(avatar, initial.profile, view + ": the profile stays anchored");
    assert.deepEqual(notice, initial.bell, view + ": the bell stays anchored");
  }
  return layout;
}

async function assertPeriodControls(page, selector, count) {
  const controls = page.locator(selector);
  assert.equal(await controls.count(), count);
  for (const control of await controls.all()) {
    const box = await control.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, "period controls have a 44 px touch target");
  }
}

async function assertFloatingAction(page, selector, dock, insets = {left:0, right:0}) {
  const action = page.locator(selector);
  await action.waitFor();
  assert.equal(await action.evaluate(node => node.parentElement === document.body), true);
  const box = await action.boundingBox();
  assert.ok(box.x >= insets.left - 1 && box.x + box.width <= dock.width - insets.right + 1 &&
    box.y + box.height <= dock.top + 1, selector + " stays inside the safe area above the dock");
  await action.click({trial:true});
}

async function assertInlineOrderAction(page,dock,insets={left:0,right:0}){
  const action=page.locator("#newOrderBtn");
  await action.waitFor();
  assert.equal(await action.evaluate(node=>node.closest(".list-head")!==null&&getComputedStyle(node).position!=="fixed"),true);
  const scroller=page.locator("#appScreen");
  const originalScroll=await scroller.evaluate(node=>node.scrollTop);
  await action.scrollIntoViewIfNeeded();
  const box=await action.boundingBox();
  assert.ok(box&&box.width>=44&&box.height>=44&&box.x>=insets.left-1&&box.x+box.width<=dock.width-insets.right+1&&box.y+box.height<=dock.top+1,"Inline order action fits above the dock");
  await scroller.evaluate((node,top)=>{node.scrollTop=top;},originalScroll);
  await page.waitForFunction(top=>document.getElementById("appScreen").scrollTop===top,originalScroll);
}
async function assertScrollRestored(page, role) {
  const scroller = page.locator("#appScreen");
  const orderModes = page.locator("#owViewSwitch");
  await orderModes.locator('[data-ow-mode="all"]').click();
  if (role !== "master") {
    await page.locator("#owFilterToggle").click();
    await page.locator("#owFilterStatus").selectOption("Записан");
    await page.locator("#owFilterApply").click();
  }
  const header = await assertHeaderLayout(page, "orders");
  const scroll = await scroller.evaluate(node => {
    node.scrollTop = 350;
    window.scrollTo(0, 350);
    return {content:node.scrollTop, document:document.scrollingElement.scrollTop};
  });
  assert.ok(scroll.content > 100, "fixture must contain a long order list");
  assert.equal(scroll.document, 0, "the shared content element is the only document scroller");
  await assertHeaderLayout(page, "orders", header);
  await assertDock(page, role, "orders");
  const waitForScroll = () => page.waitForFunction(previous =>
    Math.abs(document.getElementById("appScreen").scrollTop - previous) <= 2, scroll.content);
  await switchSection(page, role, "settings");
  if (role === "master") await switchSection(page, role, "orders");
  else {
    const filterRenders = await page.evaluate(() => {
      const summary = document.getElementById("owFilterSummary");
      const observer = new MutationObserver(() => {});
      observer.observe(summary, { childList: true });
      document.querySelector('#rdMobileNav [data-page="orders"]').click();
      const records = observer.takeRecords();
      observer.disconnect();
      return records.filter(record => [...record.addedNodes].some(node => node.nodeName === "BUTTON")).length;
    });
    assert.ok(filterRenders <= 1, "one order render updates the filter summary");
    assert.match(await page.locator("#owFilterSummary").innerText(), /Записан/);
  }
  await waitForScroll();
  if (role !== "master") {
    await switchSection(page, role, "settings");
    await page.goBack();
    await page.locator("#ordersArea").waitFor();
    await waitForScroll();
  }
  assert.equal(await orderModes.locator('[data-ow-mode="all"]').getAttribute("aria-selected"), "true");
  await assertHeaderLayout(page, "orders", header);
  await assertDock(page, role, "orders");
}

async function assertProfileTargets(page, role) {
  await switchSection(page, role, "settings");
  const trigger = page.locator("#rdProfileTrigger");
  const bell = page.locator("#rdScreenHeader #pushBellBtn");
  const notifications = page.locator("#rdScreenHeader #pushPopover");
  const menuId = await trigger.getAttribute("aria-controls");
  const menu = page.locator("#" + menuId);
  assert.equal(await menu.count(), 1, "profile trigger resolves to one menu");
  assert.equal(menuId, "rdProfileMenu");
  await trigger.press("Enter");
  await menu.waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.equal(await menu.evaluate(node => node.contains(document.activeElement)), true,
    "keyboard opening advances focus into the profile menu");
  assert.equal(await menu.getByRole("button", {name:/Выйти/}).count(), 1);
  assert.equal(await menu.locator("#rdProfileRole").innerText(),
    {owner:"Владелец", manager:"Менеджер", master:"Мастер"}[role]);
  const viewport = page.viewportSize(), bounds = await menu.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width + 1,
    "account dropdown stays inside the viewport");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
  await trigger.click();
  await menu.waitFor();
  assert.equal(await menu.locator("#pushBellBtn").count(), 0, "notifications have their own header action");
  await bell.press("Enter");
  await notifications.waitFor();
  await menu.waitFor({state:"hidden"});
  assert.equal(await bell.getAttribute("aria-controls"), "pushPopover");
  assert.equal(await bell.getAttribute("aria-expanded"), "true");
  const badge = bell.locator("#pushUnreadCount");
  if (role === "master") {
    await notifications.getByText("Новая заявка: " + notification.client_name, {exact:true}).waitFor();
    assert.equal(await badge.innerText(), "1", "only the seeded unread notification counts towards the badge");
    assert.equal(await notifications.getByRole("button", {name:"Прочитано", exact:true}).count(), 1);
  } else {
    await notifications.locator("#pushRoleMessage").getByText("Уведомления о новых заявках доступны мастерам.", {exact:true}).waitFor();
    assert.equal(await badge.isVisible(), false, "the unavailable inbox has no fabricated count");
    assert.equal(await notifications.locator("#pushToggle").isVisible(), false);
    assert.equal(await notifications.getByRole("button", {name:"Прочитано", exact:true}).count(), 0);
  }
  await page.keyboard.press("Escape");
  await notifications.waitFor({state:"hidden"});
  assert.equal(await bell.evaluate(node => node === document.activeElement), true);
  await bell.click();
  await notifications.waitFor();
  await trigger.click();
  await notifications.waitFor({state:"hidden"});
  await menu.waitFor();
  const work = await page.locator("#appScreen").boundingBox();
  await page.mouse.click(work.x + 2, work.y + 2);
  await menu.waitFor({state:"hidden"});
  await trigger.click();
  await menu.waitFor();
  await switchSection(page, role, "orders");
  await menu.waitFor({state:"hidden"});
  await bell.click();
  await notifications.waitFor();
  await switchSection(page, role, "settings");
  await notifications.waitFor({state:"hidden"});
  assert.equal(await bell.getAttribute("aria-expanded"), "false");
  await switchSection(page, role, "orders");
}

async function assertRapidNavigation(page, role) {
  const main = page.locator("#appScreen");
  const nav = page.locator(role === "master" ? "#mwMasterNav" : "#rdMobileNav");
  const navHandle = await nav.elementHandle();
  const visibilityObserver = await page.evaluateHandle(role => {
    const failures = [];
    const selectors = ["rdScreenHeader", "appScreen", role === "master" ? "mwMasterNav" : "rdMobileNav"];
    const observer = new MutationObserver(records => {
      for (const { target, oldValue } of records) {
        if (target.hidden || oldValue !== null) failures.push(target.id);
      }
    });
    for (const id of selectors) observer.observe(document.getElementById(id), {
      attributes: true, attributeFilter: ["hidden"], attributeOldValue: true,
    });
    return { observer, failures };
  }, role);
  try {
    const views = role === "owner" ? ["finance", "expenses", "growth", "finance", "orders"] :
      role === "manager" ? ["clients", "settings", "clients", "orders"] :
        ["payments", "reports", "payments", "orders"];
    // Keep the requests held at the fixture while taps change the selected view.
    for (const view of views) {
      await switchSection(page, role, view);
      assert.ok(await main.isVisible());
      assert.ok(await nav.isVisible());
    }
    const current = await nav.evaluate((node, previous) => node === previous, navHandle);
    assert.equal(current, true, "the dock is not rebuilt while changing sections");
    assert.deepEqual(await visibilityObserver.evaluate(({ failures }) => failures), [],
      "the authenticated shell and dock stay visible");
  } finally {
    await visibilityObserver.evaluate(({ observer }) => observer.disconnect());
    await visibilityObserver.dispose();
    await navHandle.dispose();
  }
}

async function assertManagerSalary(page) {
  const salary=page.locator("#rdManagerSalary");
  const period=salary.locator(".fp-summary-period");
  const rows=salary.locator(".fp-ledger-row");
  const forecast=salary.locator(".fp-guarantee");
  const compact=text=>text.replace(/\s/g,"");
  async function checkTotals(earned,paid){
    const totals=await salary.locator(".fp-person-summary-item strong").allTextContents();
    assert.deepEqual(totals.map(compact),[earned+"₽",paid+"₽"]);
    assert.equal(compact(await salary.locator(".fp-balance-value").innerText()),"250₽");
    assert.equal(await salary.locator(".fp-v3-actions,.fp-balance-payout").count(),0);
  }
  assert.equal(await period.inputValue(),today.slice(0,7));
  assert.equal(await salary.locator(".fp-v3-balance ~ .fp-period-header ~ .fp-person-summary").count(),1);
  assert.equal(await salary.locator(".fp-person-summary-item").evaluateAll(items=>{
    const [a,b]=items.map(item=>item.getBoundingClientRect());
    return a.top===b.top&&a.right<=b.left;
  }),true,"The two month totals fit side by side");
  assert.doesNotMatch(await salary.innerText(),/График выплат|Следующая выплата/);
  assert.equal(await salary.locator(".fp-payday-row").count(),0);
  await checkTotals(250,0);
  await forecast.getByText("Ожидаемая зарплата",{exact:true}).waitFor();
  assert.equal(compact(await forecast.locator(".fp-forecast-value").innerText()),"15000₽");
  assert.match(compact(await forecast.innerText()),/1,7%.*Доплата:?14750₽/);
  assert.match(compact(await rows.innerText()),/№00001.*12000₽.*\+250₽/);
  await salary.getByText("Как формируется зарплата",{exact:true}).click();
  await salary.getByText("Начисление после выполнения и полной оплаты заказа.",{exact:true}).waitFor();
  assert.equal(await salary.locator(".fp-terms-card").getAttribute("open"),"");
  await salary.getByText("Как формируется зарплата",{exact:true}).click();
  assert.equal(await salary.locator(".fp-terms-card").getAttribute("open"),null);
  await salary.getByRole("button",{name:"Выплаты",exact:true}).click();
  assert.equal(await rows.count(),0);
  assert.match(await salary.locator(".fp-empty-history").innerText(),/Выплат/);
  await period.selectOption(lastYearMonth);
  await checkTotals(500,500);
  assert.equal(compact(await forecast.locator(".fp-forecast-value").innerText()),"500₽");
  assert.match(await forecast.innerText(),/100%/);
  assert.match(await rows.innerText(),/Архивная выплата/);
  await salary.getByRole("button",{name:"Начисления",exact:true}).click();
  assert.match(compact(await rows.innerText()),/№00002.*16000₽.*\+500₽/);
  const quietMonth=new Date(today.slice(0,7)+"-01T00:00:00Z");
  quietMonth.setUTCMonth(quietMonth.getUTCMonth()-1);
  await period.selectOption(quietMonth.toISOString().slice(0,7));
  await checkTotals(0,0);
  assert.equal(await forecast.count(),0);
  assert.equal(await rows.count(),0);
  assert.match(await salary.locator(".fp-empty-history").innerText(),/Начислений/);
  await period.selectOption("all");
  await checkTotals(750,500);
  assert.equal(await rows.count(),2);
  assert.equal(await forecast.count(),0);
}

async function roleLayout(browser, width, role) {
  const s = await fixture(browser, root, width, role);
  const { page, state, requests, documents } = s;
  for (const read of slowReads[role]) state.gates.set(read, deferred());
  const access = deferred();
  state.gates.set("membership", access);
  try {
    await page.goto(origin + (role === "owner" ? "/" : "/?view=growth"));
    assert.equal(await page.locator("#rdScreenHeader").isVisible(), false, "header actions are hidden until the account is verified");
    state.gates.delete("membership");
    access.release();
    await page.locator("#appScreen").waitFor();
    await page.locator("#ordersArea").waitFor();
    await assertDock(page, role, "orders");
    const identity = await page.evaluate(() => window.fixtureDocument);
    await page.evaluate(() => { window.fixtureHeader = document.getElementById("rdScreenHeader"); });
    let initialHeader;
    for (const view of sectionsByRole[role]) {
      await switchSection(page, role, view);
      const dock = await assertDock(page, role, view);
      const header = await assertHeaderLayout(page, view, initialHeader);
      await assertUiTheme(page, role, view);
      if (view === "reminders") await page.locator("#rdReminders").getByText("На завтра нет заказов", {exact:true}).waitFor();
      initialHeader ??= header;
      if(role==="manager"&&view==="clients"){
        await page.locator('#rdClientTabs [data-client-tab="leads"]').click();
        await page.locator("#rdLeads").waitFor();
        await page.locator('#rdClientTabs [data-client-tab="clients"]').click();
      }
      if(role==="manager"&&view==="salary")await assertManagerSalary(page);
      assert.equal(await page.evaluate(() => window.fixtureHeader === document.getElementById("rdScreenHeader")),
        true, "navigation retains the same header element");
      if (role === "owner" && ["expenses", "growth"].includes(view)) {
        if (view === "expenses") {
          await assertPeriodControls(page, "#exPrev, #exNext", 2);
          await assertFloatingAction(page, "#newExpenseBtn", dock);
          assert.equal(await page.locator("#exForm").isVisible(), false);
        }
        else await assertPeriodControls(page, ".gw-tabs button", 4);
      }
      if (role !== "owner" || view !== "expenses")
        assert.equal(await page.locator("#newExpenseBtn").isVisible(), false, "expense entry only appears in the owner module");
      if (role !== "master" && view === "orders") {
        await assertInlineOrderAction(page,dock);
      }
    }
    await scrollDockOnly(page, role, await assertDock(page, role, "orders"));
    await assertRapidNavigation(page, role);
    await assertScrollRestored(page, role);
    await assertProfileTargets(page, role);
    assert.equal(await page.evaluate(() => window.fixtureDocument), identity);
    assert.equal(documents.length, 1);
    assert.equal(requests.filter(name => name === "user").length, 1);
    assert.equal(requests.filter(name => name === "membership").length, 1);
    assert.equal(requests.includes("rabota_order_notifications"), role === "master");
    if (role !== "master") assert.equal(requests.includes("rabota_push_subscriptions"), false);
    if (role !== "owner") {
      assert.equal(await page.locator("#exMain:visible, #gwMain:visible").count(), 0);
      assert.ok(!requests.includes("growth") && !requests.includes("expenses") && !requests.includes("operations"),
        JSON.stringify(requests));
      assert.equal(await page.locator('#rdMobileNav [data-page="expenses"], #rdMobileNav [data-page="growth"]').count(), 0);
    }
    for (const read of slowReads[role]) {
      assert.ok(requests.includes(read), "fixture exercised the delayed " + read + " request");
      state.gates.get(read).release();
    }
    const reopenedView = role === "owner" ? "growth" : role === "manager" ? "clients" : "settings";
    await switchSection(page, role, reopenedView);
    // Reopen in the same browser profile with only the session the app persisted.
    const reopenUrl=page.url();
    await page.close();
    const reopened=await s.newPage();
    await reopened.goto(reopenUrl,{waitUntil:"commit",timeout:20000});
    await reopened.waitForFunction(previous=>Boolean(window.fixtureDocument&&window.fixtureDocument!==previous),
      identity,{timeout:20000});
    await reopened.locator(sectionRoots[role === "master" ? "orders" : reopenedView]).waitFor({timeout:20000});
    await assertDock(reopened, role, role === "master" ? "orders" : reopenedView);
    await assertHeaderLayout(reopened, role === "master" ? "orders" : reopenedView, initialHeader);
    assert.equal(documents.length, 2, "only the explicit reopen requested a new document");
    assert.equal(requests.filter(name => name === "user").length, 2);
    if (role === "owner") {
      await reopened.getByRole("checkbox", { name: task.title }).waitFor();
      await reopened.locator('.gw-tabs [data-period="week"]').click();
      await assertPeriodControls(reopened, ".gw-period-selector button", 2);
      await assertDock(reopened, role);
    }
    assert.deepEqual(s.writes, []);
  } finally { await s.close(); }
}

async function assertWorkScroll(page, layout) {
  const filter = page.locator("#owFilterToggle");
  await filter.waitFor();
  const placed = await filter.boundingBox();
  assert.ok(placed.y >= layout.header.bottom - 1 && placed.y <= layout.header.bottom + 16,
    "the opening order filters remain just below the shared header");
  if (layout.viewport <= 430) {
    const rightGap = await filter.evaluate(node => {
      const app = document.getElementById("appScreen");
      return app.getBoundingClientRect().right - parseFloat(getComputedStyle(app).paddingRight) - node.getBoundingClientRect().right;
    });
    assert.ok(Math.abs(rightGap) <= 8, "the filter row can use the work area's full width");
  }
  await filter.click({trial:true});

  const row = page.locator("#orders :is(.rd-list-toggle, .master-schedule-toggle)").nth(3);
  await row.waitFor();
  const displacement = await row.evaluate(button => {
    const scroller = document.getElementById("appScreen");
    const header = document.getElementById("rdScreenHeader");
    const before = scroller.scrollTop;
    scroller.scrollTop += button.getBoundingClientRect().top - header.getBoundingClientRect().bottom + 8;
    return scroller.scrollTop - before;
  });
  assert.ok(displacement > 100, "the fixture exercised real content scrolling");
  const rowBox = await row.boundingBox();
  assert.ok(rowBox.y < layout.header.bottom && rowBox.y + rowBox.height > layout.header.bottom,
    "the row crossed the top of the working viewport");
  assert.equal(await page.evaluate(({x,y}) =>
    document.getElementById("appScreen").contains(document.elementFromPoint(x,y)),
  {x:rowBox.x + rowBox.width / 2, y:layout.header.bottom - 2}), false,
  "scrolling clips the order row at the header edge");
  await assertHeaderLayout(page, "orders", layout);
  await row.click({trial:true});
  await filter.evaluate(button => button.scrollIntoView({block:"start", behavior:"instant"}));
  await filter.click({trial:true});
}

function assertDockInsets(dock, insets) {
  // Check both ends of the strip at their respective scroll limits.
  assert.ok(dock.buttons[0].left + dock.left >= insets.left - 1);
  assert.ok(dock.buttons.at(-1).right + dock.left - dock.max <= dock.width - insets.right + 1);
  for (const button of dock.buttons) {
    if (button.current || !dock.max) assert.ok(button.left >= insets.left - 1 && button.right <= dock.width - insets.right + 1,
      "the selected tab stays inside the safe area " + JSON.stringify({button, dockWidth:dock.width, insets}));
    assert.ok(button.bottom <= dock.viewport - insets.bottom + 1,
      "dock controls clear the bottom home indicator " + JSON.stringify({button, insets}));
  }
}

// Playwright's touchscreen API supports taps. Send the same swipe sequence in both engines.
async function touchSequence(target, points) {
  return target.evaluate((node, points) => {
    let preview = false;
    for (const [type,clientX,timeStamp,clientY=350,extra=false] of points) {
      const finger = {identifier:1, target:node, clientX, clientY};
      const touches = type === "touchend" || type === "touchcancel" ? [] : [finger];
      if (extra) touches.push({...finger, identifier:2, clientY:420});
      const event = Object.assign(new Event(type, {bubbles:true, cancelable:true}), {touches, changedTouches:[finger]});
      Object.defineProperty(event, "timeStamp", {value:timeStamp});
      if (!node.dispatchEvent(event) && node.closest("nav")) throw Error("dock touches must allow native scrolling");
      preview ||= !!document.querySelector("[data-rd-swipe-preview]");
    }
    return preview;
  }, points);
}

async function swipeOn(target, dx, {x=195, dy=5, cancel=false, multi=false, stale=false} = {}) {
  const points = [["touchstart", x, 10]];
  if (multi) points.push(["touchstart", x, 12, 350, true]);
  points.push(["touchmove", x+dx/2, 30, 350+dy/2]);
  if (stale) points.push(["touchmove", x+dx/2, 0, 100]);
  points.push([cancel ? "touchcancel" : "touchend", x+dx, 50, 350+dy]);
  assert.equal(await touchSequence(target, points), false, "reduced motion never mounts a preview");
}

// Compare the shell to its own palette, regardless of which module is selected.
function shellReader(dock, {from,to}) {
  const box = node => {
    const {x,y,width,height} = node.getBoundingClientRect();
    return [x,y,width,height];
  };
  const surface = node => {
    const style = getComputedStyle(node);
    return [box(node),style.backgroundColor,style.backgroundImage,style.borderColor,style.borderRadius,style.boxShadow];
  };
  return () => {
    const title = document.getElementById("appTitle"), style = getComputedStyle(title);
    const fixed = {
      body:surface(document.body), backdrop:surface(document.getElementById("rdWorkspaceBackdrop")),
      header:surface(document.getElementById("rdScreenHeader")), dock:surface(dock),
      // The title text (and hence its width) changes. Its anchor and typography must not.
      title:[...box(title).slice(0,2),style.paddingLeft,style.fontSize,style.fontWeight,style.color],
      actions:[...document.querySelectorAll("#pushBellBtn,.rd-helper-bell,#rdProfileTrigger")]
        .filter(node => node.getClientRects().length).map(node => [...surface(node),getComputedStyle(node).color]),
      tabs:{},
    };
    const colors = {};
    for (const button of dock.querySelectorAll("button")) {
      if (!button.getClientRects().length) continue;
      const key = button.dataset.page || button.dataset.mwPage;
      const icon = button.querySelector("svg"), style = getComputedStyle(button);
      const paint = [style.backgroundColor,style.color,getComputedStyle(icon).stroke];
      // The strip can scroll. Its controls keep their relative positions and sizes.
      const tabBox = box(button), iconBox = box(icon);
      iconBox[0] = Math.round(iconBox[0] - tabBox[0]);
      tabBox[0] = button.offsetLeft;
      fixed.tabs[key] = [tabBox,iconBox,style.fontSize];
      if (key === from || key === to) colors[button.getAttribute("aria-current") === "page" ? "on" : "off"] = paint;
      else fixed.tabs[key].push(paint);
    }
    return {fixed,colors};
  };
}

async function assertContinuousSwipe(page, nav, from, to) {
  const helper = await page.locator("#helperScreen").isVisible();
  if (helper) await assertDock(page, "helper", from, ["home","orders","salary","settings"]);
  const screen = page.locator(helper ? "#helperScreen" : "#appScreen");
  const content = screen.locator(helper ? ".rd-helper-content" : "#ordersArea").first();
  const target = helper ? content : screen;
  const preview = page.locator("[data-rd-swipe-preview]");
  const current = () => nav.locator('[aria-current="page"]').evaluate(node => node.dataset.page || node.dataset.mwPage);
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.waitForFunction(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
  await frame();
  const reader = await nav.evaluateHandle(shellReader, {from,to});
  const shell = () => reader.evaluate(read => read());
  const initial = await shell();
  const startLeft = await assertDockCentered(nav);
  let nextLeft;
  assert.notDeepEqual(initial.colors.on, initial.colors.off);
  async function tap(key) {
    await nav.locator('[data-page="'+key+'"],[data-mw-page="'+key+'"]').click();
    assert.deepEqual((await shell()).fixed, initial.fixed, "a tap keeps the shell stable");
    await nav.evaluate(node => Promise.all(node.getAnimations({subtree:true}).map(a => a.finished.catch(() => {}))));
    assert.deepEqual(await shell(), initial, "a tap transfers the same selected and idle colors");
    return assertDockCentered(nav);
  }
  async function release(point) {
    // Sample the handoff before a second CSS transition could hide a one-frame flash.
    const handoff = await preview.evaluateHandle((panel, read) => {
      const result = {};
      const observer = new MutationObserver(() => {
        if (panel.isConnected) return;
        observer.disconnect();
        result.first = read();
      });
      observer.observe(panel.parentNode, {childList:true});
      return result;
    }, reader);
    await touchSequence(target, [point]);
    return handoff;
  }
  async function checkHandoff(handoff) {
    await preview.waitFor({state:"detached"});
    assert.deepEqual(await handoff.evaluate(result => result.first), initial, "stable shell at swipe completion");
    await handoff.dispose();
    assert.deepEqual(await shell(), initial);
    await assertDockCentered(nav);
  }
  if (!helper) {
    const strip = page.locator("#weekDays");
    await page.waitForFunction(() => document.getElementById("weekDays").scrollLeft > 0);
    const left = await strip.evaluate(node => node.scrollLeft);
    nextLeft = await tap(to);
    for (const end of ["touchcancel","touchend"]) {
      await touchSequence(target, [["touchstart",80,10],["touchmove",260,210]]);
      await frame();
      assert.equal(await current(), to);
      assert.equal(await preview.locator("#ordersArea").isVisible(), true);
      assert.ok(Math.abs((await strip.evaluate(node => node.scrollLeft))-left) <= 1, "same week in preview");
      assert.deepEqual((await shell()).fixed, initial.fixed);
      await checkHandoff(await release([end,260,350]));
    }
    assert.equal(await current(), from);
    assert.ok(Math.abs((await strip.evaluate(node => node.scrollLeft))-left) <= 1, "same week on return");
    await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
    await page.locator("#orders :is(.rd-list-toggle,.master-schedule-toggle)").nth(3).waitFor();
    await screen.evaluate(node => { node.scrollTop = 90; });
  } else {
    nextLeft = await tap(to);
    await tap(from);
  }
  await frame();
  const url = page.url(), area = await screen.boundingBox(), start = await content.boundingBox();
  for (const action of ["cancel", "reverse", "commit"]) {
    // Hold the finger in place beyond the old 700 ms deadline.
    await touchSequence(target, [["touchstart",270,10], ["touchmove",100,110], ["touchmove",100,950]]);
    await frame();
    const next = await preview.boundingBox({timeout:1000});
    assert.ok(next && Math.abs(next.x - (area.x + area.width - 170)) <= 1, "the adjacent page follows the finger");
    for (const key of ["y","width","height"]) assert.ok(Math.abs(next[key]-area[key]) <= 1, key);
    assert.ok(await preview.evaluate(node => node.inert && node.childElementCount > 0));
    const section = {home:"#rdHome",clients:"#rdClients",finance:"#financePanel",payments:"#mwMasterPayments",orders:".rd-helper-content"}[to];
    assert.ok(await preview.locator(section).isVisible(), "the adjacent module renders during the gesture");
    assert.ok(await page.locator("#rdWorkspaceBackdrop svg").evaluate(node =>
      node.animationsPaused() && node.querySelector("path").getPointAtLength(0).y > 13));
    assert.ok(Math.abs((await content.boundingBox()).x - start.x + 170) <= 1);
    assert.deepEqual((await shell()).fixed, initial.fixed, "only the two changing tabs may interpolate");
    const expectedLeft = startLeft + (nextLeft-startLeft)*170/area.width;
    assert.ok(Math.abs(await nav.evaluate(node => node.scrollLeft) - expectedLeft) <= 2, "the strip follows the drag");
    assert.equal(await current(), from);
    assert.equal(page.url(), url);
    if (action === "cancel") {
      // Exercise exactly 100% progress before release, when the animation can lose its fill.
      await touchSequence(target, [["touchmove",270-area.width,1100]]);
      await frame();
      assert.deepEqual((await shell()).colors, {on:initial.colors.off, off:initial.colors.on});
    } else if (action === "reverse") {
      await touchSequence(target, [["touchmove",254,1150]]);
      await frame();
      assert.ok(Math.abs((await content.boundingBox()).x - start.x + 16) <= 1);
    }
    const finish = action === "cancel" ? "touchcancel" : "touchend";
    const handoff = await release([finish, {reverse:254, cancel:270-area.width, commit:100}[action], 1300]);
    if (action === "commit") {
      await frame();
      const x = await preview.evaluateAll(nodes => nodes[0]?.getBoundingClientRect().x);
      assert.ok(x === undefined || x < next.x, "release continues toward the adjacent page");
    }
    await checkHandoff(handoff);
    assert.ok(await page.locator("#rdWorkspaceBackdrop svg").evaluate(node =>
      !node.animationsPaused() && node.querySelector("path").getPointAtLength(0).y === 13));
    assert.equal(await current(), action === "commit" ? to : from);
    if (action !== "commit") {
      assert.equal(page.url(), url);
      assert.equal((await content.boundingBox()).x, start.x);
      if (!helper) assert.equal(await screen.evaluate(node => node.scrollTop), 90);
    }
  }
  if (to === "finance") {
    // Orders and Finance both fit near the leading edge. Drag toward Clients to move the strip.
    await touchSequence(target, [["touchstart",270,10], ["touchmove",100,110]]);
    await frame();
    assert.ok(await nav.evaluate(node => node.scrollLeft) > nextLeft + 1, "the strip follows a drag past its center");
    await touchSequence(target, [["touchcancel",100,210]]);
    await preview.waitFor({state:"detached"});
    assert.equal(await current(), to);
    assert.ok(Math.abs(await nav.evaluate(node => node.scrollLeft) - nextLeft) <= 1, "cancel restores the strip");
  }
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.waitForFunction(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  await frame();
  await swipeOn(target, 44);
  assert.equal(await current(), from, "a short fast flick switches back immediately");
  assert.deepEqual(await shell(), initial);
  await reader.dispose();
  if (!helper) await page.waitForFunction(() => document.getElementById("appScreen").scrollTop === 90);
}

async function managerSalarySwipe(browser) {
  const f=await fixture(browser,root,393,"manager",{height:694,hiddenModules:["settings"]});
  const {page,requests,state}=f;
  const rpc="rabota_manager_payroll_v1", reads=()=>requests.filter(name=>name===rpc).length;
  const screen=page.locator("#appScreen"), title=page.locator("#appTitle");
  const preview=screen.locator('[data-rd-swipe-preview="salary"]'), report=screen.locator("#rdManagerSalary");
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  async function drag(){
    await touchSequence(screen,[["touchstart",354,10],["touchmove",40,210]]);
    await frame();
    assert.equal(await title.innerText(),"Зарплата");
    assert.equal(await preview.locator(".rd-swipe-loading").count(),0);
    assert.equal(await preview.locator(".fp-balance-hero").isVisible(),true);
  }
  async function layout(panel){
    assert.match(await panel.locator(".fp-balance-value:visible").innerText(),/^250\s*₽$/);
    assert.match(await panel.locator(".fp-ledger-row:visible").innerText(),/№00001/);
    assert.equal(await panel.getByText("Обновляем зарплату…",{exact:true}).isVisible(),false);
    return panel.evaluate(node=>[".fp-balance-hero",".fp-ledger-row"].map(selector=>
      node.querySelector(selector).getBoundingClientRect().top));
  }
  try{
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.goto(origin+"/?view=clients");
    await page.locator("#rdClients").waitFor();
    await page.waitForFunction(()=>!!window.__rdPayrollReport);
    for(const warm of [false,true]){
      await drag();
      if(warm)await layout(preview);
      else assert.doesNotMatch(await preview.locator(".fp-balance-hero").innerText(),/\d/);
      await touchSequence(screen,[["touchcancel",40,260]]);
      await preview.waitFor({state:"detached"});
      assert.equal(await title.innerText(),"Клиенты");
      assert.equal(reads(),warm?1:0,"Cancelling a salary swipe must not read payroll");
      if(!warm){
        await go(page,"salary");
        await report.locator(".fp-balance-value").filter({hasText:/250\s*₽/}).waitFor();
        await go(page,"clients");
      }
    }
    const gate=deferred();
    state.gates.set(rpc,gate);
    await drag();
    const before=await layout(preview);
    assert.equal(reads(),1);
    await Promise.all([page.waitForRequest("**/rpc/"+rpc),touchSequence(screen,[["touchend",40,260]])]);
    await preview.waitFor({state:"detached"});
    assert.equal(await title.innerText(),"Зарплата");
    const pending=await layout(report);
    assert.equal(await report.locator('.fp-master-payroll[aria-busy="true"]').isVisible(),true);
    gate.release();
    await report.locator('.fp-master-payroll[aria-busy="false"]').waitFor();
    const after=await layout(report);
    const footer=await report.locator(".fp-footer").boundingBox(),dock=await page.locator("#rdMobileNav").boundingBox();
    assert.ok(footer.y+footer.height<=dock.y,"The first operation and both footer controls clear the dock");
    for(const i of [0,1]){
      const positions=[before[i],pending[i],after[i]];
      assert.ok(Math.max(...positions)-Math.min(...positions)<2,"Salary moved during swipe: "+positions);
    }
    assert.equal(reads(),2);
    state.gates.delete(rpc);
    await go(page,"clients");
    state.managerPayouts.push({id:"during-swipe",method:"cash",amount:100,note:"Тестовая выплата",occurred_at:stamp});
    await drag();
    await layout(preview);
    await touchSequence(screen,[["touchend",40,260]]);
    await preview.waitFor({state:"detached"});
    await report.locator('.fp-master-payroll[aria-busy="false"]').waitFor();
    assert.match(await report.locator(".fp-balance-value").innerText(),/^150\s*₽$/);
    assert.equal(reads(),3);
    await page.setViewportSize({width:320,height:568});
    await frame();
    const first=await report.locator(".fp-ledger-row").first().boundingBox();
    const smallDock=await page.locator("#rdMobileNav").boundingBox();
    assert.ok(first.y+first.height<=smallDock.y,"The first operation clears the dock at 320 × 568");
    await screen.evaluate(node=>{node.scrollTop=node.scrollHeight;});
    const controls=await report.locator(".fp-footer").boundingBox();
    assert.ok(controls.y+controls.height<=smallDock.y,"Both controls scroll clear of the dock");
    assert.deepEqual(f.writes,[]);
  }finally{await f.close();}
}

async function moduleSwipes(browser) {
  for (const [role, items, hiddenModules = [], shownModules = []] of [
    ...Object.entries(dockTabs),
    ["manager", ["orders","clients","salary","reminders","settings"], ["home"]],
    ["manager", ["orders","home","clients","salary","reminders","reports","settings"], [], ["reports"]],
    ["master", [...dockTabs.master,"home","clients"], [], ["home","clients"]],
  ]) {
    // The owner's final AI button opens a separate document.
    const tabs = items.filter(key => key !== "ai");
    const f = await fixture(browser, root, 390, role, {standalone:true, hiddenModules, shownModules});
    const {page} = f;
    try {
      await page.goto(origin);
      await switchSection(page, role, "orders");
      const nav = page.locator(role === "master" ? "#mwMasterNav" : "#rdMobileNav");
      assert.equal(await page.locator("#rdMobileMoreBtn,#rdMobileMoreSheet,#mwMasterMoreBtn,#mwMasterMoreSheet").count(), 0);
      await assertDock(page, role, "orders", items);
      async function swipe(dx, expected, {target="#appScreen", ...options} = {}) {
        await swipeOn(page.locator(target).first(), dx, options);
        assert.equal(await nav.locator('[aria-current="page"]').evaluate(node => node.dataset.page || node.dataset.mwPage),
          expected, JSON.stringify({role,target,dx,...options}));
      }
      if (role === "owner") {
        await swipe(-16, "orders");
        await swipe(-100, "orders", {dy:180});
        await swipe(120, "orders", {x:4});
        await swipe(-120, "orders", {cancel:true});
        await swipe(-120, "orders", {multi:true});
        await swipe(-120, "orders", {target:"#weekDays"});
        await page.locator("#owFilterToggle").click();
        await swipe(-120, "orders");
        await page.locator("#owFilterCancel").click();
        await page.locator("#owSearchToggle").click();
        await swipe(-120, "orders", {target:"#owSearchInput"});
        await checkFieldKeyboard(page.locator("#owSearchInput"), () => swipe(-120, "orders"));
        await page.locator("#owSearchClose").click();
        await page.locator("#newOrderBtn").click();
        await swipe(-120, "orders");
        await page.locator("#closeOrderBtn").click();
      }
      await assertContinuousSwipe(page, nav, "orders", tabs[tabs.indexOf("orders")+1]);
      const card = "#orders :is(.rd-list-toggle, .master-schedule-toggle)";
      await swipe(-120, tabs[tabs.indexOf("orders")+1], {target:card, stale:true});
      assert.equal(await page.locator("dialog[open]:visible,[role=dialog]:visible").count(), 0);
      assert.equal(await page.locator("#appScreen").evaluate(el=>el.getAnimations().length), 0,
        "reduced motion switches tabs without sliding");
      await switchSection(page, role, tabs[0]);
      await swipe(120, tabs[0]);
      for (const tab of tabs.slice(1)) {
        await swipe(-120, tab);
        await assertDockCentered(nav);
      }
      if (!items.includes("ai")) await swipe(-120, tabs.at(-1));
      for (const tab of tabs.slice(0,-1).reverse()) {
        await swipe(120, tab);
        await assertDockCentered(nav);
      }
      assert.equal(f.documents.length, 1);
      if (role === "owner") {
        await switchSection(page, role, "settings");
        await swipe(-120, "settings", {cancel:true});
        assert.equal(f.documents.length, 1, "cancelled swipes stay in the CRM");
        await swipeOn(page.locator("#appScreen"), -120);
        await page.waitForURL(origin + "/ai.html?from=settings");
        assert.equal(f.documents.length, 2, "one confirmed swipe opens the separate chat once");
        await page.locator("#crmBack").click();
        await nav.locator('[data-page="settings"][aria-current="page"]').waitFor();
        await assertDockCentered(nav);
      }
      assert.deepEqual(f.writes, []);
    } finally { await f.close(); }
  }
}

async function checkModuleWaves(page, role) {
  const svg = page.locator("#rdWorkspaceBackdrop svg");
  const other = role === "master" ? "payments" : "home";
  // Sample the SVG timeline deterministically, even on a busy runner.
  const sample = seconds => svg.evaluate(async (node, delta) => {
    node.setCurrentTime(node.getCurrentTime() + delta);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return Array.from(node.querySelectorAll("path"), path => path.getPointAtLength(0).y);
  }, seconds);
  await svg.evaluate(node => node.pauseAnimations());
  const rest = await sample(0);
  assert.deepEqual(rest, [13,70]);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await switchSection(page, role, other);
  const moving = await sample(.32);
  assert.ok(moving[0] > rest[0] && moving[1] < rest[1], "the two waves move in opposite directions");
  assert.deepEqual(await sample(1), rest, "the wave settles after a single transition");
  await switchSection(page, role, other);
  assert.deepEqual(await sample(.32), rest, "reselecting a module keeps the background still");
  await page.emulateMedia({reducedMotion:"reduce"});
  await switchSection(page, role, "orders");
  assert.deepEqual(await sample(.32), rest, "reduced motion keeps the original curves");
  await svg.evaluate(node => node.unpauseAnimations());
}

async function safeAreaLayout(browser, width, role, height = 760, insets = safeAreaInsets) {
  const s = await fixture(browser, root, width, role, {safeArea:insets, standalone:true, height});
  const {page, documents, writes} = s;
  try {
    await page.goto(origin);
    await switchSection(page, role, "orders");
    if (width === 320) await checkModuleWaves(page, role);
    assert.match(await page.locator('meta[name="viewport"]').getAttribute("content"), /viewport-fit=cover/);
    assert.equal(await page.evaluate(() => navigator.standalone && matchMedia("(display-mode: standalone)").matches), true);
    await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
    const header = await assertHeaderLayout(page, "orders");
    assert.ok(header.safeTop === insets.top && header.title.left >= insets.left &&
      header.profile.right <= width - insets.right + 1 && header.app.left >= insets.left &&
      header.app.right <= width - insets.right + 1,
      "the header and work area respect the top and side safe areas " + JSON.stringify({header, insets}));
    if (width <= 430) assert.ok(Math.abs(header.app.left - insets.left) <= 1 &&
      Math.abs(header.app.right - (width - insets.right)) <= 1,
      "the shared scroller uses the phone's safe width");
    const dock = await assertDock(page, role, "orders");
    assertDockInsets(dock, insets);
    await page.locator("#owSearchToggle").click();
    await checkFieldKeyboard(page.locator("#owSearchInput"));
    const waves = await page.locator("#rdWorkspaceBackdrop svg").boundingBox();
    assert.ok(Math.abs(waves.y + waves.height - dock.viewport) < 1, "waves extend behind the floating dock");
    await page.locator("#owSearchClose").click();
    assertDockInsets(await assertDock(page, role, "orders"), insets);
    const bell = page.locator("#rdScreenHeader #pushBellBtn"), popup = page.locator("#pushPopover");
    await bell.click();
    await popup.waitFor();
    const popupBox = await popup.boundingBox();
    assert.ok(popupBox.x >= insets.left - 1 && popupBox.x + popupBox.width <= width - insets.right + 1 &&
      popupBox.y >= header.header.bottom - 1 && popupBox.y + popupBox.height <= dock.top + 1,
      "the notifications popup fits between the safe edges and navigation");
    await page.keyboard.press("Escape");
    await popup.waitFor({state:"hidden"});
    assert.ok(await page.locator("#appScreen").evaluate((node, dockTop) => {
      const style = getComputedStyle(node);
      const covered = node.getBoundingClientRect().bottom - dockTop;
      return covered > 0 && parseFloat(style.paddingBottom) >= covered &&
        parseFloat(style.scrollPaddingBottom) >= covered;
    }, dock.top), "the last row and keyboard focus can clear the dock");
    if (width > height && role === "owner") {
      await page.locator("#newOrderBtn").click();
      const price = page.locator("#price");
      await checkFieldKeyboard(price);
      assert.ok(await price.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === node;
      }), "the active field is still reachable when the landscape sheet regains its footer");
      await page.locator("#closeOrderBtn").click();
    }
    await assertWorkScroll(page, header);
    const scrolled = await page.locator("#appScreen").evaluate(node => {
      node.scrollTop = 280;
      window.scrollTo(0, 280);
      return {content:node.scrollTop, document:document.scrollingElement.scrollTop};
    });
    assert.deepEqual(scrolled, {content:280, document:0}, "only the shared working area scrolls");
    await assertHeaderLayout(page, "orders", header);
    assertDockInsets(await assertDock(page, role, "orders"), insets);
    await assertInlineOrderAction(page,dock,insets);

    if (role === "owner") {
      await switchSection(page, role, "expenses");
      await assertFloatingAction(page, "#newExpenseBtn", dock, insets);
      const editor = await openExpenseDialog(page);
      const box = await editor.boundingBox();
      assert.ok(box.x >= insets.left - 1 && box.x + box.width <= width - insets.right + 1 &&
        box.y >= insets.top - 1 && box.y + box.height <= height - insets.bottom + 1,
        "the expense form stays within the safe viewport in portrait and landscape");
      if (width === 320) await checkFieldKeyboard(editor.locator("#exOrder"));
      await editor.locator("#exSave").click({trial:true});
      await editor.locator("#exClose").click();
      await editor.waitFor({state:"hidden"});

      await switchSection(page, role, "reports");
      await page.locator("#rdReports").getByRole("button", {name:/^Прибыль по заказам/}).click();
      await assertHeaderLayout(page, "reports", header, {title:"Прибыль по заказам", back:"Назад к отчётам"});
      await assertUiTheme(page, role, "profit");
      const back = page.locator("#rdScreenHeader").getByRole("button", {name:"Назад к отчётам"});
      await back.click();
      await assertHeaderLayout(page, "reports", header);
      await switchSection(page, role, "orders");
      await page.waitForFunction(previous => document.getElementById("appScreen").scrollTop === previous, scrolled.content);
    }

    await scrollDockOnly(page, role, dock);
    const view = role === "owner" ? "growth" : "settings";
    await switchSection(page, role, view);
    assertDockInsets(await assertDock(page, role, view), insets);
    await switchSection(page, role, "orders");
    await page.waitForFunction(previous => document.getElementById("appScreen").scrollTop === previous, scrolled.content);
    await assertHeaderLayout(page, "orders", header);
    assertDockInsets(await assertDock(page, role, "orders"), insets);
    assert.equal(documents.length, 1);
    assert.deepEqual(writes, []);
  } finally { await s.close(); }
}

async function desktopScrollLayout(browser) {
  const s = await fixture(browser, root, 1366, "owner", {height:800, touch:false});
  try {
    const {page} = s;
    await page.goto(origin);
    await page.locator('.rd-shell [data-page="orders"]').click();
    assert.equal(await page.locator("#rdMobileNav").isVisible(), false, "desktop retains sidebar navigation");
    await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
    const header = await assertHeaderLayout(page, "orders");
    await assertWorkScroll(page, header);
    const scroll = await page.locator("#appScreen").evaluate(node => {
      node.scrollTop = 300;
      window.scrollTo(0, 300);
      return {content:node.scrollTop, document:document.scrollingElement.scrollTop};
    });
    assert.deepEqual(scroll, {content:300, document:0});
    await assertHeaderLayout(page, "orders", header);
    await page.locator('.rd-shell [data-page="finance"]').click();
    await page.locator('#financePanel [data-finance-section="expenses"]').click();
    await assertHeaderLayout(page, "expenses");
    assert.equal(await page.locator("#appScreen").evaluate(node => node.scrollTop), 0);
    await page.locator('.rd-shell [data-page="orders"]').click();
    await page.waitForFunction(() => document.getElementById("appScreen").scrollTop === 300);
    await page.locator("#owSearchToggle").click();
    await page.locator("#owSearchInput").focus();
    await setVisualViewport(page, {offsetTop: 0, height: 480, scale: 1});
    assert.equal(await page.locator("html[data-rd-keyboard-open]").count(), 0, "desktop resizing isn't a keyboard");
    assert.equal(await page.locator("#rdSideNav").isVisible(), true);
    await setVisualViewport(page, null);
    assert.equal(s.documents.length, 1);
    assert.deepEqual(s.writes, []);
  } finally { await s.close(); }
}

async function openExpenseDialog(page) {
  await page.locator("#newExpenseBtn").click();
  const dialog = page.getByRole("dialog", {name:"Новый расход"});
  await dialog.waitFor();
  await assertUiTheme(page, "owner", "expenseForm");
  return dialog;
}

async function dataFlow(browser) {
  const s = await fixture(browser, root, 390, "owner");
  const { page, state, requests, documents, writes } = s;
  state.gates.set("orders", deferred());
  state.gates.set("growth", deferred());
  state.gates.set("operations", deferred());
  state.fail.add("growth");
  try {
    await page.goto(origin + "/?view=growth");
    await page.locator("#startupScheduleStatus").getByText(/загружаем/i).waitFor();
    assert.equal(await page.locator("#appScreen").isVisible(),false,"the cold splash waits for the authoritative schedule");
    state.gates.get("orders").release();
    await page.locator("#gwMain").waitFor();
    await page.locator("#rdMobileNav").waitFor();
    assert.equal(await page.locator("#gwContent .gw-task").count(), 0);
    assert.equal(await page.locator("#startupScreen:visible, #gwGate:visible").count(), 0);
    state.gates.get("growth").release();
    await page.locator("#gwRetry").click();
    await page.getByRole("checkbox", { name: task.title }).waitFor();
    await page.getByRole("checkbox", { name: task.title }).check();
    await page.waitForFunction(() => document.querySelector("#gwContent .gw-task.is-complete"));
    await go(page, "expenses");
    assert.equal(requests.filter(value => value === "operations").length, 1, "startup and Expenses share the running ledger read");
    assert.equal(await page.locator("#exList .ex-item").count(), 0);
    assert.equal(await page.locator("#exMonth").isVisible(), true);
    assert.equal(await page.locator("#exMonthlyTotal").isVisible(), true);
    assert.equal(await page.getByRole("heading", {name:"История расходов"}).isVisible(), true);
    assert.equal(await page.locator("#exForm").isVisible(), false, "the history is available without the expense editor");
    state.gates.get("operations").release();
    await page.locator("#exList").getByText("Тестовый расход").waitFor();

    let editor = await openExpenseDialog(page);
    await editor.locator("#exAmount").fill("77,23");
    await editor.locator("#exClose").click();
    await editor.waitFor({state:"hidden"});
    assert.equal(await page.locator("#newExpenseBtn").evaluate(node => node === document.activeElement), true);
    editor = await openExpenseDialog(page);
    const amount = editor.locator("#exAmount"), save = editor.locator("#exSave");
    assert.equal(await amount.inputValue(), "", "cancel discards an ordinary draft");
    await amount.fill("0");
    await save.click();
    await editor.locator("#exMessage").getByText(/сумму от 0,01/i).waitFor();
    assert.deepEqual(writes.map(write => write.endpoint), ["rabota_growth_plan"], "cancel and invalid input never write expenses");
    await amount.fill("99,50");
    await editor.locator("#exCategory").selectOption("Расходники");
    await editor.locator("#exDetail").fill("Тестовая запись");
    await editor.locator("#exOrder").fill("12345");
    const savingExpense = deferred();
    state.gates.set(expenseRecordRpc, savingExpense);
    state.fail.add("operations");
    await save.click();
    assert.equal(await save.isDisabled(), true);
    assert.equal(await editor.locator("#exClose").isDisabled(), true);
    await page.keyboard.press("Escape");
    assert.equal(await editor.isVisible(), true, "a pending write cannot be dismissed as canceled");
    savingExpense.release();
    await editor.waitFor({state:"hidden"});
    assert.equal(await page.locator("#newExpenseBtn").evaluate(node => node === document.activeElement), true);
    await page.locator("#exStatus").getByText(/сохранён/i).waitFor();
    await page.locator("#exRetry").waitFor();
    await page.locator("#exList").getByText("Тестовый расход").waitFor();
    const {p_request_id:createdExpenseId,...createdExpensePayload}=writes.at(-1).payload;
    assert.ok(createdExpenseId);
    assert.deepEqual(createdExpensePayload, {p_amount:99.5,p_note:"[Расходники] Тестовая запись · Заказ №12345"});
    await page.locator("#exRetry").click();
    const savedExpense = page.locator("#exList .ex-item").filter({ hasText: "Тестовая запись" });
    await savedExpense.waitFor();
    const monthlyTotal = await page.locator("#exMonthlyTotal").innerText();
    assert.equal(Number(monthlyTotal.replace(/[\s₽]/g, "").replace(",", ".")), 1299.5);
    assert.equal(documents.length, 1, "acknowledged expense and recovery remain in the same document");
    page.once("dialog", dialog => dialog.accept());
    await savedExpense.getByRole("button", { name: /отменить/i }).click();
    await savedExpense.waitFor({ state: "hidden" });
    // The cancel path removes the row before its authoritative ledger refresh returns.
    await page.waitForLoadState("networkidle");
    await go(page, "orders");
    state.expenses[0].note = "[Запчасти] Обновлённый расход";
    state.tasks[0].title = "Обновлённая задача";
    state.fail.add("operations");
    await go(page, "expenses");
    await page.locator("#exRetry").waitFor();
    await page.locator("#exList").getByText("Тестовый расход").waitFor();
    await page.locator("#exRetry").click();
    await page.locator("#exList").getByText("Обновлённый расход").waitFor();
    const previousGrowthReads = requests.filter(value => value === "growth").length;
    state.gates.set("growth", deferred());
    await go(page, "growth");
    await page.getByRole("checkbox", { name: task.title }).waitFor();
    await go(page, "expenses");
    await go(page, "growth");
    assert.equal(requests.filter(value => value === "growth").length, previousGrowthReads + 1,
      "an in-flight growth read is reused on reentry");
    state.gates.get("growth").release();
    await page.getByRole("checkbox", { name: "Обновлённая задача" }).waitFor();
    await page.goBack();
    await page.locator("#exMain").waitFor();
    await page.goForward();
    await page.locator("#gwMain").waitFor();
    assert.equal(documents.length, 1, "browser history remains within the SPA");
    assert.equal(requests.filter(value => value === "user").length, 1);
    assert.equal(requests.filter(value => value === "membership").length, 1);
    assert.deepEqual(writes.map(value => value.endpoint), ["rabota_growth_plan", expenseRecordRpc, "rabota_finance_void"]);

    await go(page, "expenses");
    async function submitExpense(tab,note,value="40"){
      const dialog=await openExpenseDialog(tab);
      await dialog.locator("#exAmount").fill(value);
      await dialog.locator("#exDetail").fill(note);
      await dialog.locator("#exSave").click();
      return dialog;
    }
    async function closeExpense(dialog){
      await dialog.locator("#exClose").click();
      await dialog.waitFor({state:"hidden"});
    }
    async function reloadExpenses(tab){
      const previousDocument=await tab.evaluate(()=>window.fixtureDocument);
      // Recovery needs the new app document and the Expenses UI. The full load
      // event also waits for resources outside this receipt scenario.
      await tab.reload({waitUntil:"domcontentloaded"});
      const currentDocument=await tab.evaluate(()=>window.fixtureDocument);
      assert.ok(currentDocument&&currentDocument!==previousDocument,"the same tab loaded a fresh app document");
      await tab.locator("#exMain").waitFor();
    }
    state.loseResponse.add(expenseRecordRpc);
    const lostNote="Сбой доставки ответа";
    editor=await submitExpense(page,lostNote);
    await editor.locator("#exMessage").getByText(/Не удалось подтвердить запись/).waitFor();
    const pendingId=writes.at(-1).payload.p_request_id;
    await closeExpense(editor);
    const committed=page.locator("#exList .ex-item").filter({hasText:lostNote});
    await committed.waitFor();

    await reloadExpenses(page);
    editor=await submitExpense(page,"Сбой  доставки ответа","40,00");
    await editor.locator("#exMessage").getByText("Предыдущий расход уже сохранён.").waitFor();
    const beforeAcknowledgement=writes.length;
    await editor.getByRole("button",{name:"Закрыть без новой записи"}).click();
    await editor.waitFor({state:"hidden"});
    await page.locator("#exStatus").getByText(/сохранён/i).waitFor();
    assert.equal(writes.length,beforeAcknowledgement,"known receipt closes the previous attempt without a second POST");
    assert.equal(await committed.count(),1);

    editor=await submitExpense(page,lostNote);
    await editor.waitFor({state:"hidden"});
    assert.notEqual(writes.at(-1).payload.p_request_id,pendingId,"a genuine second expense with equal requisites gets a fresh ID");
    await committed.nth(1).waitFor();
    assert.equal(await committed.count(),2);
    assert.equal(state.expenses.filter(row=>row.note.includes(lostNote)).reduce((total,row)=>total+row.amount,0),80);

    const twoTabsNote="Два независимых расхода в разных вкладках";
    state.loseBeforeWrite.add(expenseRecordRpc);
    editor=await submitExpense(page,twoTabsNote,"42,75");
    await editor.locator("#exMessage").getByText(/Не удалось подтвердить запись/).waitFor();
    const firstTabId=writes.at(-1).payload.p_request_id;
    await closeExpense(editor);

    const secondTab=await s.newPage();
    await secondTab.goto(origin+"/?view=expenses");
    const secondEditor=await submitExpense(secondTab,twoTabsNote,"42,75");
    await secondEditor.waitFor({state:"hidden"});
    assert.notEqual(writes.at(-1).payload.p_request_id,firstTabId,"an independent tab never inherits the first tab's pending ID");
    await secondTab.close();

    await reloadExpenses(page);
    editor=await submitExpense(page,twoTabsNote,"42.75");
    await editor.locator("#exMessage").getByText(/Предыдущий расход .* не подтверждён/).waitFor();
    state.invalidReceipt.add(expenseRecordRpc);
    await editor.getByRole("button",{name:"Проверить и повторить предыдущий расход"}).click();
    await editor.locator("#exMessage").getByText(/Не удалось подтвердить запись/).waitFor();
    assert.equal(writes.at(-1).payload.p_request_id,firstTabId,"the explicit retry reuses the same ID after reload");
    assert.equal(await page.locator("#exStatus").textContent(),"","a boolean response does not acknowledge the expense");
    const beforeRetry=writes.length;
    await editor.getByRole("button",{name:"Проверить и повторить предыдущий расход"}).click();
    await editor.waitFor({state:"hidden"});
    assert.equal(writes.length,beforeRetry,"an exact lookup reconciles a committed malformed response");
    await page.locator("#exList .ex-item").filter({hasText:twoTabsNote}).nth(1).waitFor();

    await page.evaluate(()=>{
      const setItem=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(this===sessionStorage)throw new DOMException("Synthetic storage quota","QuotaExceededError");
        return setItem.call(this,key,value);
      };
    });
    const beforeQuota=writes.length;
    editor=await submitExpense(page,"Расход без доступного хранения");
    await editor.locator("#exMessage").getByText(/Запись не отправлена/).waitFor();
    assert.equal(writes.length,beforeQuota,"no expense POST without a persisted request ID");
    await closeExpense(editor);
  } finally { await s.close(); }
}

async function growthRecovery(browser) {
  const s = await fixture(browser, root, 390, "owner");
  const { page, state, writes, documents } = s;
  const stale = { started: deferred(), finish: deferred() };
  const currentTask = page.getByRole("checkbox", {name:task.title,exact:true});
  const status = page.locator("#gwNotice");
  try {
    await page.goto(origin + "/?view=growth");
    await currentTask.waitFor();
    assert.equal(await currentTask.isChecked(), false);

    // The old GET captures an incomplete task before the successful PATCH.
    await go(page, "orders");
    state.staleGrowthRead = stale;
    await go(page, "growth");
    await stale.started.promise;
    state.loseResponse.add("rabota_growth_plan");
    await currentTask.click();
    await status.getByText("Отметка сохранена.", {exact:true}).waitFor();
    assert.equal(await currentTask.isChecked(), true);
    assert.equal(await currentTask.isEnabled(), true);
    stale.finish.release();
    await page.waitForLoadState("networkidle");
    assert.equal(await currentTask.isChecked(), true, "a pre-write GET cannot undo a reconciled checkbox");

    // The second write also commits, but its reply and the immediate reading are lost.
    state.loseResponse.add("rabota_growth_plan");
    state.failGrowthRead = true;
    await currentTask.click();
    await page.locator("#gwRetry").waitFor();
    assert.equal(await currentTask.evaluate(input => input.indeterminate && input.disabled), true);
    assert.equal(state.tasks[0].completed, false);
    await page.locator("#gwRetry").click();
    await status.getByText("Отметка сохранена.", {exact:true}).waitFor();
    assert.equal(await currentTask.evaluate(input => !input.indeterminate && !input.disabled && !input.checked), true);
    assert.equal(writes.length, 2, "retry only reconciles the existing writes");
    assert.equal(documents.length, 1, "reconciliation stays in the same app document");
  } finally {
    stale.finish.release();
    await s.close();
  }
}

async function legacyLinks(browser) {
  for (const role of roles) {
    const s = await fixture(browser, root, 390, role);
    try {
      for (const [legacy, view, selector] of [
        ["/expenses.html", "expenses", "#exList .ex-item"], ["/growth.html", "growth", "#gwContent .gw-task"],
      ]) {
        const destination = origin + "/?view=" + view;
        // Owners see integrated modules after the initial schedule, without waiting for the team read.
        // Observe this redirected document's team read before replacing it.
        const staffRead = role === "owner" ? s.page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.pathname === "/rest/v1/rabota_members" && !url.searchParams.has("user_id") &&
            response.request().frame().url() === destination;
        }) : null;
        const [, staff] = await Promise.all([s.page.goto(origin + legacy, { waitUntil: "commit" }), staffRead]);
        await s.page.waitForURL(destination, {waitUntil:"commit"});
        await s.page.locator(role === "owner" ? selector : "#ordersArea").waitFor();
        if (staff) {
          assert.ok(staff.ok());
          assert.equal(await staff.finished(), null);
        }
        await s.page.waitForLoadState("networkidle");
        if (role === "owner") assert.equal(new URL(s.page.url()).searchParams.get("view"), view);
      }
    } finally { await s.close(); }
  }
}

function summarize(results) {
  const out = {};
  for (const view of ["expenses", "growth", "orders"]) {
    const times = key => results.map(result => result[view][key]).sort((a, b) => a - b);
    const median = values => Math.round((values[values.length / 2 - 1] + values[values.length / 2]) / 2);
    out[view] = {
      medianInterfaceMs: median(times("interfaceMs")), medianDataMs: median(times("dataMs")),
      requests: results.map(result => result[view].requests),
      documents: results.map(result => result[view].documents),
    };
  }
  return out;
}

async function assertFocus(locator, message) {
  assert.equal(await locator.evaluate(node => node === document.activeElement), true, message);
}

async function assertModalKeyboard(page, dialog, background, save, close) {
  assert.equal(await dialog.getAttribute("aria-modal"), "true");
  await background.evaluate(node => node.focus());
  assert.equal(await background.evaluate(node => node === document.activeElement), false);
  assert.equal(await background.evaluate(node => Boolean(node.closest("[inert]"))), true);

  await save.focus();
  await page.keyboard.press("Tab");
  await assertFocus(close, "Tab from Save must return to Close");
  await page.keyboard.press("Shift+Tab");
  await assertFocus(save, "Shift+Tab from Close must return to Save");
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let i = 0; i < 18; i++) {
      await page.keyboard.press(key);
      assert.equal(await dialog.evaluate(node => node.contains(document.activeElement)), true,
        key + " must keep focus in the dialog");
    }
  }
}

async function cashbookFocus(browser) {
  const f = await fixture(browser, root, 390, "owner");
  try {
    const { page } = f;
    await page.goto(origin + "/?view=finance");
    const create = page.locator(".mw-owner-create");
    const expenses = page.locator('#financePanel [data-finance-section="expenses"]');
    await create.click();
    await page.getByRole("button", { name: "− Создать расход", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Создать расход" });
    await dialog.waitFor();
    await assertModalKeyboard(page, dialog, expenses,
      dialog.getByRole("button", { name: "Сохранить", exact: true }),
      dialog.getByRole("button", { name: "Закрыть окно", exact: true }));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await assertFocus(create, "Escape restores the cashbook Create opener");
    await expenses.focus();
    await page.keyboard.press("Enter");
    await page.locator("#exMain").waitFor();
    assert.deepEqual(f.writes, [], "Keyboard navigation and cancellation must not record an expense");
  } finally { await f.close(); }
}

async function orderFocus(browser, role, width) {
  const f = await fixture(browser, root, width, role);
  try {
    const { page } = f;
    await page.goto(origin + "/?view=orders");
    if (role !== "master") await go(page, "orders");
    const create = page.locator("#newOrderBtn");
    const background = page.locator(role === "master"
      ? '#mwMasterNav [data-mw-page="reports"]'
      : '#rdMobileNav [data-page="orders"]');
    await create.click();
    const dialog = page.getByRole("dialog", { name: "Новый заказ" });
    await dialog.waitFor();
    await assertUiTheme(page, role, "orderForm");
    await assertModalKeyboard(page, dialog, background,
      dialog.getByRole("button", { name: "Сохранить заказ", exact: true }),
      dialog.getByRole("button", { name: "Закрыть", exact: true }));

    if (role === "owner") {
      await dialog.locator("#orderAdvanced summary").click();
      await dialog.locator("#price").fill("1200");
      await dialog.locator("#orderStatus").selectOption("Выполнен");
      const payment = page.getByRole("dialog", { name: "Завершение заказа" });
      await payment.waitFor();
      await page.keyboard.press("Escape");
      await payment.waitFor({ state: "hidden" });
      assert.equal(await dialog.isVisible(), true, "Escape only dismisses the top payment dialog");
    }

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await assertFocus(create, "Escape restores the new order opener");
    assert.equal(await background.evaluate(node => Boolean(node.closest("[inert]"))), false);
    assert.deepEqual(f.writes, [], "Keyboard navigation and cancellation must not create an order");
  } finally { await f.close(); }
}

const newContactNote = "Новый контакт сохраняется в лидах до оформления заказа.";

async function assertClientTotals(page, clients, leads) {
  const tabs = page.locator("#rdClientTabs");
  for (const [name, total] of [["Клиенты", clients], ["Лиды", leads]]) {
    const tab = tabs.getByRole("button", {name, exact:true});
    await tab.filter({hasText:"(" + total + ")"}).waitFor();
    assert.equal((await tab.innerText()).replace(/\s+/g,""), name + "(" + total + ")");
    const description = await tab.evaluate(button => document.getElementById(button.getAttribute("aria-describedby"))?.textContent);
    assert.equal(description?.replace(/\D/g,""), String(total), name + " count is accessible");
  }
}

async function assertClientControls(page) {
  const directory = page.locator("#rdClients");
  const create = directory.getByRole("button", {name:"+ Новый клиент", exact:true});
  await create.locator("svg").waitFor();
  assert.equal((await create.innerText()).trim(), "", "the named add button is icon-only");
  assert.equal(await directory.getByText(newContactNote, {exact:true}).isVisible(), false);
  const rows = await directory.evaluate(node => {
    const rects = selector => [...node.querySelectorAll(selector)].map(control => {
      const {top, left, bottom, right, width, height} = control.getBoundingClientRect();
      return {top, left, bottom, right, width, height};
    });
    return [
      [...rects("#rdClientTabs button"), ...rects("#rdClientAdd")],
      [...rects("#rdClientSearch"), ...rects(".rd-client-more")],
      rects(".rd-client-filters button")
    ];
  });
  assert.deepEqual(rows.map(row => row.length), [3,2,3]);
  const add = rows[0][2];
  assert.ok(Math.abs(add.width - add.height) <= 1, "square add button next to the tabs");
  let previousBottom = 0;
  for (const row of rows) {
    const center = item => (item.top + item.bottom) / 2;
    for (const [i, control] of row.entries()) {
      assert.ok(control.top >= previousBottom - 1 && control.right <= page.viewportSize().width + 1);
      assert.ok(control.left >= (row[i-1]?.right || 0) - 1, "controls do not overlap");
      assert.ok(Math.abs(center(control) - center(row[0])) <= 1, "controls are aligned in their row");
    }
    previousBottom = Math.max(...row.map(control => control.bottom));
  }
}

async function clientFilters(browser) {
  const f = await fixture(browser, root, 320, "manager", {height:568, clientLedger:true});
  const {page} = f;
  try {
    await page.goto(origin+"/?view=clients");
    const toolbar=page.locator("#rdClientToolbar");
    const cards=page.locator("#rdClientsList .rd-client");
    const filter=name=>toolbar.getByRole("button",{name,exact:true});
    const search=toolbar.getByRole("searchbox");
    await cards.nth(17).waitFor();
    await assertClientTotals(page,18,2);
    await assertClientControls(page);
    await filter("С адресом").click();
    assert.equal(await cards.count(),1);
    await assertClientTotals(page,18,2);
    await filter("Недавние").click();
    assert.equal(await cards.count(),18);
    await filter("Дополнительные фильтры").click();
    await toolbar.getByLabel("Есть телефон").check();
    assert.equal(await cards.count(),2);
    const count=toolbar.getByLabel("Количество заказов");
    await count.selectOption("repeat");
    await page.getByText("Клиенты не найдены",{exact:true}).waitFor();
    await assertClientTotals(page,18,2);
    await count.selectOption("one");
    await count.press("Escape");
    assert.equal(await count.isVisible(),false);
    assert.equal(await filter("Дополнительные фильтры").evaluate(el=>document.activeElement===el),true);
    await search.fill("заказ 1");
    assert.equal(await cards.count(),1);
    await cards.getByRole("button",{name:"История",exact:true}).click();
    await page.getByRole("button",{name:"Назад к клиентам"}).click();
    assert.equal(await search.inputValue(),"заказ 1");
    await search.fill("");
    assert.equal(await cards.count(),2);
    await filter("Все").click();
    assert.equal(await cards.count(),18);
    await filter("Дополнительные фильтры").click();
    await count.selectOption("repeat");
    await filter("Сбросить").click();
    assert.equal(await cards.count(),18);
    // A card must actually paint on both sides of and underneath the capsule.
    const underlay=await cards.nth(9).evaluate(card=>{
      const app=document.getElementById("appScreen");
      const nav=document.getElementById("rdMobileNav");
      const dock=nav.getBoundingClientRect();
      app.scrollTop+=card.getBoundingClientRect().top-dock.top+5;
      const y=dock.top+dock.height/2, x=dock.left+dock.width/2;
      return card.contains(document.elementFromPoint(dock.left-6,y)) &&
        card.contains(document.elementFromPoint(dock.right+6,y)) &&
        nav.contains(document.elementFromPoint(x,y)) &&
        document.elementsFromPoint(x,y).includes(card);
    });
    assert.ok(underlay,"the capsule stays tappable over the scrolling list");
    const layout=await page.locator("#appScreen").evaluate(app=>{
      app.scrollTop=app.scrollHeight;
      const last=app.querySelector(".rd-client:last-child").getBoundingClientRect();
      return {overflow:app.scrollWidth-app.clientWidth,clearance:document.getElementById("rdMobileNav").getBoundingClientRect().top-last.bottom};
    });
    assert.ok(layout.overflow<=1 && layout.clearance>=0,JSON.stringify(layout));
    await cards.last().getByRole("button",{name:"История",exact:true}).click({trial:true});
    assert.deepEqual(f.writes,[]);
  } finally {await f.close()}
}

async function newClientLead(browser) {
  for (const role of ["owner", "manager"]) {
    const initialLeads = role === "owner" ? [] : leads;
    const f = await fixture(browser, root, 390, role, {
      allowLeadCreation:true, repeatVisit:true, consultationRows:initialLeads,
    });
    try {
      const {page} = f;
      await page.goto(origin + "/?view=clients");
      const name = "Тестовый контакт без заказов";
      const tabs = page.locator("#rdClientTabs");
      const directory = page.locator("#rdLeadsMount");
      // Nineteen orders include two visits for one client.
      await assertClientTotals(page,18,initialLeads.length);
      await assertClientControls(page);
      await page.getByRole("button", {name:"+ Новый клиент", exact:true}).click();
      await directory.getByText(newContactNote, {exact:true}).waitFor();
      assert.equal(await page.locator("#rdClientAdd").isVisible(), false, "No duplicate action in the editor");
      await directory.getByPlaceholder("Имя клиента").fill(name);
      await directory.getByLabel("Номер телефона").fill("8 (900) 000-00-01");
      await directory.getByRole("button", {name:"Сохранить лид", exact:true}).click();
      const savedLead = directory.getByText(name, {exact:true});
      await savedLead.waitFor();
      assert.equal(await directory.getByText(newContactNote, {exact:true}).isVisible(),false);
      assert.equal(await page.getByRole("button",{name:"+ Новый лид",exact:true}).count(),1);
      await assertClientTotals(page,18,initialLeads.length+1);
      assert.equal(await tabs.locator('[data-client-tab="leads"]').getAttribute("aria-pressed"), "true");
      await tabs.locator('[data-client-tab="clients"]').click();
      await page.getByRole("searchbox", {name:"Поиск клиентов"}).fill(name);
      await page.locator("#rdClientsList").getByText("Клиенты не найдены").waitFor();
      await assertClientTotals(page,18,initialLeads.length+1);
      await tabs.locator('[data-client-tab="leads"]').click();
      await savedLead.waitFor();
      await page.reload();
      await savedLead.waitFor();
      await assertClientTotals(page,18,initialLeads.length+1);
      assert.deepEqual(f.writes.map(row => [row.method,row.endpoint]), [["POST","rabota_leads"]]);
      const {payload} = f.writes[0];
      assert.equal(payload.name, name);
      assert.equal(payload.phone_normalized, "79000000001");
      assert.equal(payload.status, "new");
      assert.equal(payload.history[0].event, "Лид создан");
    } finally { await f.close(); }
  }
}

async function clientsAndStaff(browser) {
  for (const role of ["owner", "manager"]) {
    const f = await fixture(browser, root, 390, role, {clientLedger:true});
    try {
      const {page} = f;
      await page.goto(origin + (role==="manager"?"/?view=leads":"/"));
      await page.locator("#ordersArea").waitFor();
      assert.equal(await page.locator('#rdMobileNav [data-page="leads"], #rdSideNav [data-page="leads"]').count(),0);
      assert.equal(await page.locator("#rdLeads").isVisible(),false);
      assert.equal(await page.evaluate(()=>window.__rdNavigate("leads")),false);
      assert.equal(await page.evaluate(()=>window.__rdOpenConsultation()),false);
      assert.equal(await page.evaluate(()=>window.__rdLeadsEnter("consultation")),false);
      await go(page,"home");
      assert.equal(await page.locator("#rdHome").getByRole("button",{name:"Консультация",exact:true}).count(),0);
      await go(page, "clients");
      {
        assert.equal(await page.getByRole("button",{name:"+ Новый клиент",exact:true}).isVisible(),true);
        assert.equal(await page.getByRole("button",{name:"Начать консультацию",exact:true}).count(),0);
      }
      const search = page.getByRole("searchbox", {name:"Поиск клиентов"});
      await checkFieldKeyboard(search, () => search.fill("79001234567"));
      const cards = page.locator("#rdClientsList .rd-client");
      await cards.nth(1).waitFor();
      assert.equal(await cards.count(), 2, "Shared numbers keep distinct client names");
      await cards.filter({hasText:"Тестовый заказ 0"}).getByRole("button", {name:"История",exact:true}).click();
      const history = page.getByRole("region", {name:"История заказов клиента"});
      await history.waitFor();
      assert.equal(await page.locator("#rdClientAdd").isVisible(),false,"No create action in client history");
      await history.getByText("Клиентская улица, 9",{exact:true}).first().waitFor();
      await assertUiTheme(page, role, "history");
      assert.match(await history.locator(".rd-client-total").innerText(),/1\s?250/);
      await history.getByRole("button", {name:"Открыть заявку"}).click();
      const readOnlyOrder=page.locator(".rd-order-dialog");
      await readOnlyOrder.waitFor();
      await assertUiTheme(page, role, "orderDetails");
      assert.match(await readOnlyOrder.innerText(),/Тестовый заказ 0/);
      assert.equal(await page.locator("#orderOverlay").isVisible(),false,"Paid orders open the details, not the edit form");
      await page.keyboard.press("Escape");
      await history.waitFor();
      await page.getByRole("button", {name:"Назад к клиентам"}).click();
      assert.equal(await search.inputValue(), "79001234567");
      await search.fill("Клиентская улица");
      assert.equal(await cards.count(),1,"Address search returns the matching customer");
      await cards.first().getByRole("button",{name:"История",exact:true}).click();
      await history.getByRole("button",{name:"Обращение по заказу №00123"}).click();
      const lead=page.locator("#rdLeadsMount").getByPlaceholder("Имя клиента");
      await lead.waitFor();
      assert.equal(await page.getByText(newContactNote,{exact:true}).isVisible(),false,"No creation hint on an existing lead");
      await assertUiTheme(page, role, "leadEditor");
      assert.equal(await lead.inputValue(),leads[0].name,"Client card opens the explicitly associated lead");
      await checkFieldKeyboard(lead, () => lead.fill("Обновлённое имя"));
      assert.equal(await lead.inputValue(), "Обновлённое имя", "client edits survive keyboard dismissal");
      await lead.fill(leads[0].name);
      assert.equal(await page.getByRole("button",{name:"Начать консультацию",exact:true}).count(),0);

      await go(page, "settings");
      const panel = page.locator("#teamPanel");
      if(role==="owner"){
        await page.locator('#rdSettings [data-settings-page="staff"]').click();
        await panel.getByText("Рауль", {exact:true}).waitFor();
        const previousCount=f.requests.filter(item=>item==="staff").length;
        const staffResponse=page.waitForResponse(response=>response.url().includes("/rabota_members?")&&
          !new URL(response.url()).searchParams.has("user_id"));
        await panel.getByRole("button", {name:"Обновить"}).click();
        await staffResponse;
        assert.equal(f.requests.filter(item=>item==="staff").length, previousCount+1);
      }else{
        assert.equal(await panel.isVisible(), false);
        assert.equal(f.requests.includes("staff"), false);
      }
      assert.deepEqual(f.writes, []);
    } finally { await f.close(); }
  }
  const restricted=await fixture(browser,root,390,"manager",{clientLedger:true,hiddenModules:["leads"]});
  try{
    const {page}=restricted;
    await page.goto(origin+"/");
    await go(page,"clients");
    const client=page.locator("#rdClientsList .rd-client").filter({hasText:"Тестовый заказ 0"});
    assert.equal(await page.getByRole("button",{name:"+ Новый клиент",exact:true}).isVisible(),false);
    await client.getByRole("button",{name:"История",exact:true}).click();
    const history=page.getByRole("region",{name:"История заказов клиента"});
    await history.waitFor();
    assert.equal(await history.getByRole("heading",{name:"Связанные обращения"}).count(),0);
    assert.equal(await page.locator("#rdClientTabs").isVisible(),false,"No lead tab without the existing leads permission");
    assert.equal(await page.locator('#rdMobileNav [data-page="leads"]').isVisible(),false);
    await page.goto(origin+"/?view=clients&section=leads");
    await page.locator("#rdClientsList .rd-client").first().waitFor();
    assert.equal(await page.locator("#rdLeads").isVisible(),false);
    assert.equal(restricted.requests.includes("rabota_leads"),false,"Client history never requests hidden Sales data");
  }finally{await restricted.close();}
}

async function settingsHubLayout(browser) {
  const screenshotDirectory = process.env.RABOTA_SETTINGS_SCREENSHOTS;
  if (screenshotDirectory) mkdirSync(screenshotDirectory, {recursive:true});
  const expectedPages = {
    owner:["account","aiRules","diagnostic","expenseCategories","paymentMethods","payrollRules","pricing","schedule","scheduleRules","staff","system","whatsapp"],
    manager:["account","schedule","whatsapp"],
    master:["account","notifications","whatsapp"],
  };
  for (const width of [360,390,430,1440]) {
    for (const role of roles) {
      const desktop = width >= 1000;
      const f = await fixture(browser, root, width, role, {standalone:!desktop, touch:!desktop, height:desktop?900:844,
        masterName:"Тестовый мастер"});
      try {
        const {page} = f;
        await page.goto(origin);
        await page.locator("#appScreen").waitFor();
        if (role === "master") await page.locator('#mwMasterNav [data-mw-page="settings"]').click();
        else if (desktop) await page.locator('#rdSideNav [data-page="settings"]').click();
        else await go(page,"settings");
        const settings = page.locator(role === "master"?"#mwMasterSettings":"#rdSettings");
        const entries = settings.locator("[data-settings-page]:visible");
        const panels = settings.locator("[data-settings-panel]:visible");
        const back = page.locator("#rdScreenBack");
        const title = page.locator("#appTitle");
        async function assertFits(view) {
          const layout = await settings.evaluate(node => {
            const app = document.getElementById("appScreen").getBoundingClientRect();
            const header = document.getElementById("rdScreenHeader").getBoundingClientRect();
            const dock = [...document.querySelectorAll("#rdMobileNav,#mwMasterNav")]
              .find(element => element.getClientRects().length)?.getBoundingClientRect();
            return {rootWidth:document.documentElement.scrollWidth, viewport:innerWidth,
              settingsWidth:node.clientWidth, settingsScrollWidth:node.scrollWidth,
              appTop:app.top, appBottom:app.bottom, viewportBottom:innerHeight, headerBottom:header.bottom, dockTop:dock?.top,
              endPadding:parseFloat(getComputedStyle(document.getElementById("appScreen")).paddingBottom)};
          });
          assert.ok(layout.rootWidth <= layout.viewport + 1 && layout.settingsScrollWidth <= layout.settingsWidth + 1,
            `${role} ${width}px ${view} fits without horizontal scrolling: ${JSON.stringify(layout)}`);
          assert.ok(layout.appTop>=layout.headerBottom-1 && (layout.dockTop==null ||
            (Math.abs(layout.appBottom-layout.viewportBottom)<=1 && layout.appBottom-layout.endPadding<=layout.dockTop+1)),
            `${role} ${width}px ${view} stays between the header and dock: ${JSON.stringify(layout)}`);
        }
        async function capture(name, captureWidth = 390) {
          if (!screenshotDirectory || width !== captureWidth) return;
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({path:path.join(screenshotDirectory, name + ".png"),animations:"disabled"});
        }
        assert.equal(await title.innerText(), "Настройки");
        const pages = await entries.evaluateAll(nodes => nodes.map(node => node.dataset.settingsPage).sort());
        assert.deepEqual(pages, expectedPages[role], `${role} sees only their Settings sections`);
        assert.equal(await panels.count(), 0, "the hub contains entry rows only");
        assert.equal(await back.isVisible(), false);
        await assertFits("hub");
        const targets=await entries.evaluateAll(nodes=>nodes.map(node=>{
          const rect=node.getBoundingClientRect();return [rect.width,rect.height];
        }));
        assert.ok(targets.every(([w,h])=>w>=44&&h>=44), "rows are large enough for touch");
        if (role === "owner") {
          await capture("settings-hub-390");
          await capture("settings-hub-1440",1440);
        }

        for (const subsection of expectedPages[role]) {
          const entry = settings.locator(`[data-settings-page="${subsection}"]`);
          const panel = settings.locator(`[data-settings-panel="${subsection}"]`);
          const stableDocument = await page.evaluate(() => window.fixtureDocument);
          const loadingAI = subsection === "aiRules" ? deferred() : null;
          if (loadingAI) f.state.gates.set("rabota_ai_settings_snapshot", loadingAI);
          await entry.click();
          await panel.waitFor();
          assert.equal(await panels.count(), 1);
          assert.equal(await entries.count(), 0);
          assert.equal(await back.isVisible(), true);
          await assertFits(subsection);

          if (loadingAI) {
            await panel.getByText("Загружаем настройки…").waitFor();
            await back.click();
            await entry.waitFor();
            assert.equal(await panel.isVisible(), false, "Back works while the settings read is pending");
            f.state.gates.delete("rabota_ai_settings_snapshot");
            loadingAI.release();
            await entry.click();
            await panel.getByText("Настройки загружены. Версия 0.").waitFor();
          } else if (subsection === "diagnostic") {
            await panel.getByText("Текущая версия 1.").waitFor();
            assert.equal(await panel.locator("input:enabled").count(),4);
            await assertFits(subsection);
            await capture("settings-diagnostic-390");
          } else if (subsection === "staff") {
            const employee = panel.locator('[data-settings-member="fixture-master"]');
            await employee.waitFor();
            await capture("settings-staff-list-390");
            await employee.click();
            const detail = panel.locator("#teamMemberDetail");
            await detail.getByRole("checkbox", {name:"Заказы и календарь",exact:true}).waitFor();
            assert.equal(await title.innerText(), "Рауль");
            assert.equal(await panel.locator("#teamList").isVisible(), false);
            await assertFits("employee detail");
            await capture("settings-staff-member-390");
            await page.goBack();
            await employee.waitFor();
            assert.equal(await detail.isVisible(), false);
          } else if (subsection === "schedule") {
            const picker = panel.getByRole("button", {name:"Подбор времени",exact:true});
            await picker.waitFor();
            if (role === "owner" && width === 390) {
              await capture("settings-schedule-390");
              await picker.click();
              const dialog=page.locator("#rdQuickSlots").getByRole("dialog", {name:"Подбор времени",exact:true});
              await dialog.waitFor();
              await dialog.getByRole("button", {name:"Закрыть подбор времени",exact:true}).click();
              await dialog.waitFor({state:"hidden"});
              assert.equal(await picker.evaluate(node=>document.activeElement===node),true);
            }
          } else if (subsection === "whatsapp") {
            const save=panel.getByRole("button", {name:"Сохранить шаблоны",exact:true});
            await save.waitFor();
            assert.equal(await panel.locator("#rdShareRaulTomorrow").isVisible(),role!=="master");
            if (role === "owner" && width === 390) {
              const booking = panel.getByRole("textbox",{name:"Текст сообщения",exact:true}).first();
              await checkFieldKeyboard(booking);
              await page.evaluate(() => {
                document.getElementById("appTitle").focus({preventScroll:true});
                document.getElementById("appScreen").scrollTop=0;
              });
              await booking.evaluate(node=>{node.scrollTop=0;});
              await capture("settings-whatsapp-390");
              const reviewLink=panel.locator('input[id^="wa-review-source-avito-"]');
              const status=panel.locator('.wa-settings-editor > [role="status"]');
              await reviewLink.fill("http://example.invalid/review");
              await save.click();
              assert.match(await status.innerText(),/должна начинаться с https:\/\//);
              await reviewLink.fill("https://example.invalid/review");
              await save.click();
              assert.match(await status.innerText(),/Сохранено/);
              await back.click();
              await entry.click();
              assert.equal(await reviewLink.inputValue(),"https://example.invalid/review");
              await booking.fill("Черновик для проверки {имя}");
              page.once("dialog", dialog=>dialog.dismiss());
              await back.click();
              assert.equal(await booking.inputValue(), "Черновик для проверки {имя}");
              assert.equal(await panel.isVisible(), true);
              page.once("dialog", dialog=>dialog.accept());
            }
          } else if (subsection === "notifications") {
            await panel.locator("#pushToggle").waitFor();
            assert.equal(await page.locator("#pushToggle").count(), 1);
            assert.equal(await page.locator("#pushPopover #recentNotificationList").count(), 1);
            await capture("settings-notifications-390");
          }
          await back.click();
          await entry.waitFor();
          assert.equal(await panels.count(), 0);
          assert.equal(await title.innerText(), "Настройки");
          assert.equal(await entry.evaluate(node=>document.activeElement===node), true,
            "Back returns focus to the entry row");
          assert.equal(await page.evaluate(() => window.fixtureDocument), stableDocument);
        }
        assert.deepEqual(f.writes, [], "viewing settings sends no data writes");
      } finally { await f.close(); }
    }
  }
  for (const role of ["manager","master"]) {
    const f=await fixture(browser,root,390,role,{hiddenModules:["orders"]});
    try {
      await f.page.goto(origin);
      if(role==="master")await f.page.locator('#mwMasterNav [data-mw-page="settings"]').click();
      else await go(f.page,"settings");
      const settings=f.page.locator(role==="master"?"#mwMasterSettings":"#rdSettings");
      await settings.locator('[data-settings-page="whatsapp"]').waitFor();
      assert.deepEqual(await settings.locator("[data-settings-page]:visible").evaluateAll(nodes=>
        nodes.map(node=>node.dataset.settingsPage).sort()),["account","whatsapp"]);
    } finally { await f.close(); }
  }
}

async function modalFocus(browser) {
  await cashbookFocus(browser);
  for (const [role, width] of [["owner", 390], ["manager", 375], ["master", 320]])
    await orderFocus(browser, role, width);
}

async function retiredConsultationLayout(browser){
  for(const role of ["owner","manager"]){
    for(const width of [320,390,1280]){
      const consultationRows=[{id:"fixture-consult-0",name:"Сохранённое обращение",phone:"79990000001",status:"new",updated_at:stamp,radiators:8,loops:4,material:"Алюминиевые",history:[{at:stamp,event:"Карточка обновлена",consultation:true,consultationQuestion:"review"}]}];
      const f=await fixture(browser,root,width,role,{touch:width<700,consultationRows});
      try{
        const {page}=f;
        await page.goto(origin+"/?view=leads");
        await page.locator("#ordersArea").waitFor();
        assert.equal(await page.locator('#rdMobileNav [data-page="leads"],#rdSideNav [data-page="leads"]').count(),0);
        assert.equal(await page.evaluate(()=>window.__rdOpenConsultation()),false);
        assert.equal(await page.evaluate(()=>window.__rdLeadsEnter("consultation")),false);
        assert.equal(await page.evaluate(()=>window.__rdNavigate("leads")),false);
        if(width<700)await go(page,"clients");else await page.locator('#rdSideNav [data-page="clients"]').click();
        await page.locator('#rdClientTabs [data-client-tab="leads"]').click();
        await page.getByText("Сохранённое обращение",{exact:true}).waitFor();
        await page.getByRole("button",{name:/^Открыть лид: Сохранённое обращение/}).click();
        await page.locator("#rdLeadsMount").getByPlaceholder("Имя клиента").waitFor();
        assert.equal(await page.locator(".la-dialog-compact,.la-consultation-home,.la-consult-link").count(),0);
        assert.deepEqual(f.writes,[],"existing consultations stay as lead records without writes");
      }finally{await f.close();}
    }
  }
}
async function salesAndGrowthStatus(browser) {
  for (const width of [320, 390, 1280]) {
    const f = await fixture(browser, root, width, "owner", { touch: width < 700 });
    const { page } = f;
    try {
      await page.goto(origin + "/?view=leads");
      await page.locator("#ordersArea").waitFor();
      assert.equal(await page.locator("#rdLeads").isVisible(),false);
      await page.evaluate(()=>window.fixtureLeadMount=document.getElementById("rdLeadsMount"));
      if(width<700)await go(page,"clients");
      else await page.locator('#rdSideNav [data-page="clients"]').click();
      await assertClientTotals(page,18,2);
      await assertClientControls(page);
      await page.locator('#rdClientTabs [data-client-tab="leads"]').click();
      await page.getByText(leads[0].name, {exact:true}).waitFor();
      assert.equal(await page.locator("#rdClients #rdLeadsMount").count(),1);
      assert.equal(await page.evaluate(()=>window.fixtureLeadMount===document.getElementById("rdLeadsMount")),true);
      assert.equal(await page.locator("#rdClientContent").isVisible(),false);
      await page.getByRole("button", {name:"Фильтры",exact:true}).click();
      await page.getByRole("combobox",{name:"Статус лида",exact:true}).selectOption("hot");
      await page.getByText("В этой категории пока нет записей.").waitFor();
      await assertClientTotals(page,18,2);
      assert.equal(await page.getByRole("button",{name:"Начать консультацию",exact:true}).count(),0);
      assert.equal(await page.locator("#rdLeads").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);

      if (width < 700) await go(page, "growth");
      else await page.locator('#rdSideNav [data-page="growth"]').click();
      const taskInput = page.getByRole("checkbox", {name:task.title,exact:true});
      await taskInput.waitFor();
      const status = page.getByLabel("Статус задач");
      await status.selectOption("complete");
      await page.getByText("Нет задач по выбранному фильтру").waitFor();
      await status.selectOption("open");
      await taskInput.click();
      await page.getByText("Нет задач по выбранному фильтру").waitFor();
      await status.selectOption("complete");
      assert.equal(await taskInput.isChecked(), true);
      assert.equal(await page.locator("#gwMain").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      assert.deepEqual(f.writes.map(write => write.endpoint), ["rabota_growth_plan"]);
      if (width === 390) {
        await page.getByRole("button", {name:"Добавить в план",exact:true}).click();
        const editor = page.locator(".gw-editor");
        const label = "Тестовая новая задача";
        await editor.getByLabel("Название", {exact:true}).fill(label);
        await assertUiTheme(page, "owner", "plan");
        const submit = editor.getByRole("button", {name:"Сохранить",exact:true});
        f.state.loseResponse.add(growthCreateRpc);
        await submit.click();
        await editor.locator(".gw-notice:not(:empty)").waitFor();
        await editor.locator("fieldset:not([disabled])").waitFor();
        assert.equal(f.state.tasks.filter(item => item.title === label).length, 1);
        await submit.click();
        await page.getByRole("checkbox", {name:label,exact:true}).waitFor();
        assert.equal(await editor.count(), 0);
        const retry = f.writes.filter(write => write.endpoint === growthCreateRpc).map(write => write.payload);
        assert.equal(retry.length, 2);
        assert.deepEqual(retry[0], retry[1]);
        assert.equal(f.state.tasks.filter(item => item.title === label).length, 1);
      }
    } finally { await f.close(); }
  }
}

async function assignableStaff(browser) {
  for (const role of ["owner","manager"]) {
    const f=await fixture(browser,root,390,role);
    const {page}=f;
    try {
      const ownerRoster=role==="owner"?deferred():null;
      if(ownerRoster)f.state.gates.set("staff",ownerRoster);
      f.state.assignableMasters=["Новый мастер"];
      await page.goto(origin+"/?view=orders");
      await page.locator("#newOrderBtn").waitFor();
      await page.waitForFunction(()=>window.__rdQuickSlotsSnapshot().masters.includes("Новый мастер"));
      const assignmentRead=deferred();
      if(ownerRoster){
        // A slower startup team read must not clear the confirmed assignment list.
        f.state.gates.set("rabota_assignable_masters",assignmentRead);
        ownerRoster.release();
        await page.evaluate(()=>window.__rdLoadTeam());
      }
      assert.deepEqual(await page.evaluate(()=>window.__rdQuickSlotsSnapshot().masters),["Новый мастер"]);
      assert.deepEqual(await page.locator("#masterNames option").evaluateAll(options=>options.map(option=>option.value)),
        ["Новый мастер"],"History must not supply assignable names");
      f.state.assignableMasters=[];
      assignmentRead.release();
      f.state.gates.delete("rabota_assignable_masters");
      await page.evaluate(()=>window.__rdQuickSlotsRead());
      assert.deepEqual(await page.evaluate(()=>window.__rdQuickSlotsSnapshot().masters),[]);
      assert.equal(await page.locator("#masterNames option").count(),0);
    } finally {await f.close();}
  }
}

// Pause the actual repeat read. No timer or mocked connection speed determines when the cached value must be visible.
async function assertPayrollReopen({page,state,report,endpoint,leave,open,previous,updated,payouts,owner=false}){
  const balance=report.locator(".fp-balance-value");
  const manager=report.locator(".fp-owner-employee").filter({hasText:"Тестовый менеджер"});
  const pay=manager.locator(".fp-balance-payout");
  const matches=request=>request.method()==="POST"&&new URL(request.url()).pathname.endsWith("/"+endpoint);
  await balance.filter({hasText:previous}).waitFor();
  if(owner)assert.equal(await pay.isEnabled(),true);
  payouts.push({id:"10000000-0000-4000-8000-000000000034",method:"cash",
    amount:100,note:"Тестовая выплата",occurred_at:stamp});
  for(const deny of [false,true]){
    await leave();
    assert.equal(await balance.isVisible(),false);
    const gate=deferred();
    state.gates.set(endpoint,gate);
    state.denyPayroll=deny;
    let request;
    try{
      [request]=await Promise.all([page.waitForRequest(matches,{timeout:5000}),open()]);
      assert.equal(await balance.isVisible(),true,report+" must show the cached balance during the new read");
      assert.match(await balance.innerText(),deny?updated:previous);
      assert.equal(await report.locator(".fp-balance-payout:enabled").count(),0);
      if(owner){
        assert.match(await manager.locator(".fp-owner-due strong").innerText(),deny?updated:previous);
        assert.equal(await pay.isDisabled(),true);
      }
    }finally{
      gate.release();
    }
    assert.equal((await request.response()).status(),deny?403:200);
    state.gates.delete(endpoint);
    if(!deny){
      await balance.filter({hasText:updated}).waitFor();
      if(owner)assert.equal(await pay.isEnabled(),true);
    }
  }
  if(owner){
    await report.getByText(/Не все расчёты доступны/).waitFor();
    assert.doesNotMatch(await manager.innerText(),/₽/);
    assert.equal(await pay.isDisabled(),true);
    await report.locator(".fp-owner-employee").filter({hasText:"Рауль"}).locator(".fp-owner-due").getByText("0,00 ₽",{exact:true}).waitFor();
    assert.equal(await report.locator(".fp-owner-history .fp-ledger-row").count(),0);
  }else{
    await report.getByText("Нет доступа к зарплате.",{exact:true}).waitFor();
    assert.equal(await report.locator(".fp-balance-value,.fp-ledger-row,.fp-person-summary,.fp-guarantee").count(),0);
  }
}

async function payrollReopen(browser){
  for(const role of ["manager","owner"]){
    const owner=role==="owner";
    const f=await fixture(browser,root,390,role,{ownerPayroll:owner});
    const {page,state}=f;
    const finance=key=>page.locator('#financePanel [data-finance-section="'+key+'"]').click();
    try{
      const initial=deferred();
      const firstRead=owner&&page.waitForRequest("**/rpc/rabota_manager_payroll_v1");
      if(owner)state.gates.set("rabota_manager_payroll_v1",initial);
      try{
        await page.goto(origin+(owner?"/?view=finance&section=payroll":"/?view=salary"));
        if(owner){
          await firstRead;
          await page.waitForFunction(()=>window.__rdFinanceStatus?.().ready);
          await page.evaluate(()=>window.__rdOwnerPayrollUpdated());
          const total=page.locator("#rdSalaryReport .fp-owner-total .fp-balance-value");
          assert.doesNotMatch(await total.allTextContents().then(text=>text.join("")),/₽/,"Do not flash an incomplete first balance");
        }
      }finally{
        initial.release();
        state.gates.delete("rabota_manager_payroll_v1");
      }
      await assertPayrollReopen({page,state,owner,report:page.locator(owner?"#rdSalaryReport":"#rdManagerSalary"),
        endpoint:"rabota_manager_payroll_v1",previous:/^250(?:,00)?\s*₽$/,updated:/^150(?:,00)?\s*₽$/,
        leave:()=>owner?finance("finance"):go(page,"orders"),open:()=>owner?finance("payroll"):go(page,"salary"),
        payouts:state.managerPayouts
      });
      assert.deepEqual(f.writes,[]);
    }finally{await f.close();}
  }
}

async function ownerPayrollOverview(browser){
  for(const width of [320,390,1100]){
    const f=await fixture(browser,root,width,"owner",{touch:width<700,ownerPayroll:true});
    const {page}=f;
    try{
      await page.goto(origin+"/?view=finance&section=payroll");
      const salary=page.locator("#rdSalaryReport");
      await salary.getByText("Зарплата сотрудников",{exact:true}).waitFor();
      const manager=salary.locator(".fp-owner-employee").filter({hasText:"Тестовый менеджер"});
      const master=salary.locator(".fp-owner-employee").filter({hasText:"Рауль"});
      await manager.locator(".fp-owner-due").getByText("250,00 ₽",{exact:true}).waitFor();
      await master.locator(".fp-owner-due").getByText("0,00 ₽",{exact:true}).waitFor();
      assert.equal(await master.getByRole("button",{name:"Выплатить",exact:true}).isEnabled(),false);
      assert.equal(await salary.locator(".fp-payday-note").count(),0);
      assert.equal(await salary.locator(".fp-owner-total .fp-balance-value").innerText().then(x=>x.replace(/\s/g," ")),"250,00 ₽");
      assert.equal(await salary.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      await manager.getByRole("button",{name:"Выплатить",exact:true}).click();
      const modal=page.locator(".fp-modal");
      await modal.getByText("Выплата — Тестовый менеджер",{exact:true}).waitFor();
      const input=modal.getByRole("textbox",{name:"Сумма выплаты в рублях"});
      assert.equal(await input.inputValue(),"250,00");
      if (width === 390) await checkFieldKeyboard(input);
      await input.fill("100");
      await modal.getByRole("button",{name:"Подтвердить выплату",exact:true}).click();
      await modal.getByText("Выплата проведена",{exact:true}).waitFor();
      await modal.getByRole("button",{name:"Закрыть",exact:true}).click();
      await manager.locator(".fp-owner-due").getByText("150,00 ₽",{exact:true}).waitFor();
      await salary.locator(".fp-owner-history .fp-ledger-row").filter({hasText:"Тестовый менеджер"}).waitFor();
      assert.equal(f.writes.filter(row=>row.endpoint==="rabota_manager_payroll_payout_v1").length,1);
      const employees=salary.getByRole("combobox",{name:"Сотрудник",exact:true});
      await employees.selectOption(fixturePayrollManager.user_id);
      assert.equal(await salary.locator(".fp-owner-employee").count(),1);
      await salary.getByRole("combobox",{name:"Расчётный период",exact:true}).selectOption("all");
      await manager.locator(".fp-owner-due").getByText("150,00 ₽",{exact:true}).waitFor();
      f.state.fail.add("rabota_manager_payroll_v1");
      await salary.getByRole("button",{name:"Обновить",exact:true}).click();
      await salary.getByText("Не все расчёты доступны. Неизвестные суммы не включены в итог.",{exact:true}).waitFor();
      assert.equal(await manager.getByRole("button",{name:"Выплатить",exact:true}).isEnabled(),false);
      await salary.getByRole("button",{name:"Обновить",exact:true}).click();
      await manager.locator(".fp-owner-due").getByText("150,00 ₽",{exact:true}).waitFor();
      await manager.getByRole("button",{name:"Подробнее",exact:true}).click();
      await salary.getByText("Ожидаемая зарплата",{exact:true}).waitFor();
      await salary.getByRole("button",{name:"‹ Все сотрудники",exact:true}).click();
      await salary.getByText("Зарплата сотрудников",{exact:true}).waitFor();
      await manager.locator(".fp-owner-due").getByText("150,00 ₽",{exact:true}).waitFor();
      await manager.getByRole("button",{name:"Выплатить",exact:true}).click();
      await modal.getByRole("button",{name:"Подтвердить выплату",exact:true}).click();
      await modal.getByText("Выплата проведена",{exact:true}).waitFor();
      await modal.getByRole("button",{name:"Закрыть",exact:true}).click();
      await manager.locator(".fp-owner-due").getByText("0,00 ₽",{exact:true}).waitFor();
      assert.equal(await manager.getByRole("button",{name:"Выплатить",exact:true}).isEnabled(),false);
      assert.equal(f.writes.filter(row=>row.endpoint==="rabota_manager_payroll_payout_v1").length,2);
    }finally{await f.close();}
  }
}
module.exports = { fixture, go, dockTabs, assertHeaderLayout, assertDock, assertDockCentered, moduleSwipes, managerSalarySwipe, assertContinuousSwipe, swipeOn, modalFocus, clientFilters, newClientLead, clientsAndStaff, settingsHubLayout, salesAndGrowthStatus, assignableStaff, ownerPayrollOverview, payrollReopen, assertPayrollReopen };
if (require.main === module) (async () => {
  const browser = await (browserName === "webkit" ? webkit : chromium).launch({
    executablePath: process.env.TEST_BROWSER_PATH || undefined,
    args: browserName === "chromium" ? ["--no-sandbox"] : [],
  });
  try {
    const baseline = process.env.BASELINE_ROOT && path.resolve(process.env.BASELINE_ROOT);
    if (baseline) {
      const results = [];
      const standaloneModules = !readFileSync(path.join(baseline, "index.html"), "utf8").includes('id="exMain"');
      for (const width of widths) results.push(await ownerBenchmark(browser, baseline, width, standaloneModules));
      console.log(browserName, "baseline", JSON.stringify(summarize(results)));
    }
    const results = [];
    for (const width of widths) {
      results.push(await ownerBenchmark(browser, root, width));
      if (process.env.BENCHMARK_ONLY === "1") continue;
      for (const role of roles) {
        await roleLayout(browser, width, role);
        console.log("PASS", browserName, width, role);
      }
    }
    console.log(browserName, "candidate", JSON.stringify(summarize(results)));
    if (process.env.BENCHMARK_ONLY === "1") return;
    await moduleSwipes(browser);
    await managerSalarySwipe(browser);
    for (const role of roles) await safeAreaLayout(browser, 320, role);
    for (const role of ["owner", "master"])
      await safeAreaLayout(browser, 844, role, 390, {top:21, right:44, bottom:21, left:44});
    await desktopScrollLayout(browser);
    console.log("PASS", browserName, "safe areas, standalone portrait and landscape, the shared header, expenses and scrolling");
    await clientFilters(browser);
    await newClientLead(browser);
    await clientsAndStaff(browser);
    await assignableStaff(browser);
    await ownerPayrollOverview(browser);
    await payrollReopen(browser);
    console.log("PASS", browserName, "new client lead, client search, history, staff by role and owner payroll overview");
    await settingsHubLayout(browser);
    console.log("PASS", browserName, "settings hub, role visibility and subpage navigation across mobile and desktop widths");
    await dataFlow(browser);
    await growthRecovery(browser);
    await salesAndGrowthStatus(browser);
    console.log("PASS", browserName, "sales filters, retired consultation and MOBA task completion at mobile and desktop widths");
    await retiredConsultationLayout(browser);
    await modalFocus(browser);
    console.log("PASS", browserName, "cashbook and order dialog keyboard focus");
    await legacyLinks(browser);
    console.log("PASS", browserName, "progressive rendering, connection retry, writes, freshness, history and legacy links");
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
