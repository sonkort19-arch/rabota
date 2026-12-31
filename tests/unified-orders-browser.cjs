/* Unified orders workspace browser regression.
 * The real app is served from this checkout. Every request is intercepted:
 * synthetic responses only, with no network fallback.
 * Run with NODE_PATH pointing to Playwright, and optionally CHROMIUM_PATH.
 */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, webkit, devices } = require("playwright");
const {assertKeyboardField, checkFieldKeyboard}=require("./fixtures/mobile-keyboard.cjs");
const {mockAccountingSnapshot}=require("./fixtures/legacy-payroll.cjs");
const {dockTabs}=require("./module-navigation-browser.cjs");
const {defaults:businessDefaults}=require("../modules/business-settings.js");

const ROOT = path.resolve(__dirname, "..");
const CAPTURE_DIR = process.env.RABOTA_SCREENSHOT_DIR || "/tmp/rabota-unified-qa";
// UTC is still November, but the user's business date in Moscow is December 1.
const FIXED_TIME = new Date("2026-11-30T21:30:00Z");
const TODAY = "2026-12-01";
const TOMORROW = "2026-12-02";
const EMPTY_DAY = "2026-12-03";
const CANCELLED_DAY = "2026-12-04";
const COMPLETED_DAY = "2026-12-05";
const CARD_SELECTOR = "#orders .master-schedule-card:visible, #orders .rd-list-row:visible";

const MEMBERS = [
  { user_id: "fixture-owner", role: "owner", active: true, full_name: "Тестовый владелец", email: "owner@example.invalid" },
  { user_id: "fixture-manager", role: "manager", active: true, full_name: "Тестовый менеджер", email: "manager@example.invalid" },
  { user_id: "fixture-raul", role: "master", active: true, master_name: "Рауль", email: "raul@example.invalid" },
  { user_id: "fixture-other", role: "master", active: true, master_name: "Другой мастер", email: "other@example.invalid" },
];

function order(id, name, date, time, status = "Записан", extra = {}) {
  return {
    id: "fixture-" + id, name, appointment_date: date, appointment_time: time,
    status, master: "Рауль", assigned_user_id: "fixture-raul",
    phone: "+79990000001", address: "Тестовая улица, 1",
    radiator_type: "Алюминиевые", radiators: 4, floor_loops: 1,
    price: 11000, paid: status === "Выполнен", client_source: "recommendation",
    order_number: 10100 + id, created_at: "2026-11-20T08:00:00Z",
    updated_at: "2026-11-20T08:00:00.123456+00:00",
    completed_at: status === "Выполнен" ? date + "T08:00:00Z" : null,
    ...extra,
  };
}

const ORDERS = [
  order(1, "Клиент Сегодня", TODAY, "10:00:00", "Записан", { created_by: "fixture-owner" }),
  order(2, "Работа Сегодня", TODAY, "15:00:00", "В работе"),
  order(3, "Готовый Сегодня", TODAY, "08:00:00", "Выполнен"),
  order(4, "Отмена Сегодня", TODAY, "13:00:00", "Отменён", { created_by: "fixture-manager" }),
  order(5, "Клиент Завтра", TOMORROW, "12:00:00"),
  order(6, "Архив Завершён", "2026-11-21", "11:00:00", "Выполнен", { paid: false }),
  order(7, "Архив Отмена", "2026-11-11", "14:00:00", "Отменён"),
  order(8, "Только Отмена", CANCELLED_DAY, "10:00:00", "Отменён"),
  order(9, "Только Выполнен", COMPLETED_DAY, "09:00:00", "Выполнен"),
  order(10, "Чужой Мастер", TODAY, "10:30:00", "Записан", {
    master: "Другой мастер", assigned_user_id: "fixture-other",
  }),
  order(11, "Чужой Архив", "2026-11-21", "16:00:00", "Выполнен", {
    master: "Другой мастер", assigned_user_id: "fixture-other",
  }),
];

async function session(browser, role, width, writeFixture = null) {
  const context = await browser.newContext({
    ...(writeFixture?.device||{}),
    viewport: { width, height: 844 }, isMobile: width < 790, hasTouch: width < 790,
    timezoneId: "Europe/Moscow", locale: "ru-RU", serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.setDefaultNavigationTimeout(10000);
  await page.clock.setFixedTime(FIXED_TIME);
  const member = MEMBERS.find(candidate => candidate.role === role);
  const writes = [], unexpected = [], errors = [], missing = [];
  page.on("pageerror", error => errors.push(error.stack || error.message));
  await context.addInitScript(() => {
    localStorage.setItem("rabota-auth-session-v1", JSON.stringify({
      access_token: "synthetic-fixture-token", refresh_token: "synthetic-fixture-refresh",
      expires_at: 4102444800,
    }));
  });
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if(url.pathname==="/rest/v1/rpc/rabota_prospect_read"){
      const {action}=request.method()==="GET"?JSON.parse(url.searchParams.get("p_query")):request.postDataJSON().p_query;
      assert.ok(["count","lookup"].includes(action));
      return route.fulfill({json:action==="count"?{count:0}:{item:null}});
    }
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + url.pathname);
      if (writeFixture?.expireAuth && url.pathname === "/auth/v1/token")
        return route.fulfill({ status: 401, json: { message: "Synthetic expired session" } });
      if (writeFixture?.payrollV3 && url.pathname === "/rest/v1/rpc/rabota_record_order_payment") {
        const fields=request.postDataJSON(),saved=writeFixture.saved;
        assert.equal(fields.p_order_id,saved.id);
        assert.equal(fields.p_amount,saved.price);
        assert.equal(saved.paid,false,"order save must not write an unverified payment");
        assert.equal(saved.payment_amount,undefined);
        Object.assign(saved,{paid:true,payment_amount:fields.p_amount,payment_method:fields.p_method,
          payment_received_by:"company",paid_by:member.user_id,paid_at:FIXED_TIME.toISOString()});
        return route.fulfill({json:{ok:true,amount:fields.p_amount,method:fields.p_method,receiver:"company"}});
      }
      if (writeFixture?.payrollV3 && url.pathname === "/rest/v1/rpc/rabota_payroll_refund_v3") {
        const fields=request.postDataJSON(),saved=writeFixture.saved;
        assert.equal(role,"owner");
        assert.equal(fields.p_order_id,saved.id);
        assert.equal(fields.p_amount,saved.payment_amount);
        assert.equal(fields.p_note,"Согласованный полный возврат");
        assert.match(fields.p_request_id,/^[0-9a-f-]{36}$/i);
        saved.status="Отменён";
        saved.updated_at=new Date(FIXED_TIME.getTime()+1000).toISOString();
        writeFixture.refund={order_id:saved.id,amount:fields.p_amount,refunded_at:saved.updated_at};
        return route.fulfill({json:{...writeFixture.refund,replayed:false}});
      }
      if (writeFixture && url.pathname === "/rest/v1/rabota_orders" && request.method() === "POST") {
        if(!writeFixture.independentCreates)assert.equal(writeFixture.saved,undefined,"the form sent a duplicate write");
        const fields = request.postDataJSON();
        assert.match(fields.id,/^[0-9a-f-]{36}$/i,"the browser supplies a stable creation ID");
        const created = { ...order(12, fields.name, fields.appointment_date, fields.appointment_time), ...fields,
          created_by:member.user_id };
        writeFixture.saved??=created;
        if(writeFixture.independentCreates){
          assert.ok(writeFixture.independentCreates.every(row=>row.id!==created.id),"duplicate creation identifier");
          writeFixture.independentCreates.push(created);
        }
        if(writeFixture.loseCreateResponse)return route.abort("connectionreset");
        return route.fulfill({ json: [created] });
      }
      if(writeFixture?.edited&&url.pathname==="/rest/v1/rabota_orders"&&request.method()==="PATCH"){
        assert.equal(url.searchParams.get("id"),"eq."+writeFixture.edited.id);
        const seen=url.searchParams.get("updated_at");
        const changes=request.postDataJSON();
        writeFixture.edits.push({seen,changes});
        if(seen!=="eq."+writeFixture.edited.updated_at)return route.fulfill({json:[]});
        Object.assign(writeFixture.edited,changes,{updated_at:"2026-12-02T08:00:00."+String(writeFixture.edits.length).padStart(6,"0")+"+00:00"});
        return route.fulfill({json:[writeFixture.edited]});
      }
      return route.abort();
    }
    if (url.origin === "https://crm.test") {
      if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
      const filename = path.resolve(ROOT, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
      if (!filename.startsWith(ROOT + path.sep) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        missing.push(url.pathname);
        return route.fulfill({ status: 404, body: "Missing fixture asset" });
      }
      return route.fulfill({ path: filename });
    }
    if((writeFixture?.loseCreateResponse||writeFixture?.mockWhatsApp)&&url.origin==="https://wa.me"&&url.pathname==="/79990000087")
      return route.fulfill({status:204}); // Intercept the normal WhatsApp draft navigation locally.
    const endpoint = url.pathname.split("/").pop();
    if (url.pathname === "/auth/v1/user")
      return route.fulfill({ json: { id: member.user_id, email: member.email } });
    if (url.pathname.startsWith("/rest/v1/")) {
      if (url.pathname === "/rest/v1/rpc/rabota_reminders") return route.fulfill({ json: {total:0, pending:[]} });
      if (endpoint === "rabota_helper_ready_v1") return route.fulfill({ json: false }); // This fixture has no helper migration.
      if (endpoint === "rabota_assignable_masters") {
        assert.ok(["owner", "manager"].includes(role));
        return route.fulfill({ json: MEMBERS.filter(member => member.role === "master" && member.active)
          .map(({ master_name }) => ({ master_name })) });
      }
      if (endpoint === "rabota_staff_list") {
        assert.equal(role, "owner");
        return route.fulfill({ json: MEMBERS.filter(member => member.role !== "owner")
          .map(member => ({ ...member, kind: "member", status: member.active ? "active" : "pending" })) });
      }
      if(endpoint==="rabota_business_settings_v1")return route.fulfill({json:Object.fromEntries(
        Object.entries(businessDefaults).map(([section,settings])=>[section,{revision:1,settings}]))});
      if (endpoint === "rabota_payroll_snapshot_v3" && writeFixture?.payrollV3) {
        const saved=writeFixture.saved;
        const accrual=saved?.paid&&saved.status==="Выполнен"&&saved.assigned_user_id==="fixture-raul";
        const orders=accrual?[{order_id:saved.id,paid_amount:saved.payment_amount,earned_amount:11500,
          company_share:8500,earned_at:saved.paid_at,rule_version:3}]:[];
        const earned=accrual?11500:0;
        const receipts=saved?.paid?[{order_id:saved.id,amount:saved.payment_amount,
          master_id:saved.assigned_user_id??null,payment_method:saved.payment_method,paid_at:saved.paid_at,occurred_at:saved.paid_at}]:[];
        const refunds=writeFixture.refund?[writeFixture.refund]:[];
        return route.fulfill({json:{version:3,state:"active",master_id:"fixture-raul",activated_at:"2026-11-24T09:00:00Z",
          earned,paid:0,due:earned,orders,payouts:[],accounting_version:1,accounting_receipts:receipts,accounting_payouts:[],
          accounting_refunds:refunds,refunds:saved?.assigned_user_id==="fixture-raul"?refunds:[]}});
      }
      if (endpoint === "rabota_members") {
        let members = MEMBERS;
        if (url.searchParams.has("user_id")) {
          const requested = url.searchParams.get("user_id").replace(/^eq\./, "");
          members = MEMBERS.filter(candidate => candidate.user_id === requested);
        } else if (url.searchParams.get("role") === "eq.master") {
          members = MEMBERS.filter(candidate => candidate.role === "master");
        }
        return route.fulfill({ json: members });
      }
      // Deliberately include another master's rows to test the UI's role scope too.
      if (endpoint === "rabota_orders") {
        if(writeFixture?.saved && writeFixture.offline)
          return route.fulfill({ status: 503, json: { message: "Test network unavailable" } });
        const fixtureRows=writeFixture?.rows||ORDERS;
        const created=writeFixture?.independentCreates||(writeFixture?.saved?[writeFixture.saved]:[]);
        let rows=[...created,...fixtureRows];
        if(writeFixture?.edited)rows=rows.map(row=>row.id===writeFixture.edited.id?writeFixture.edited:row);
        if(url.searchParams.has("id"))rows=rows.filter(row=>url.searchParams.get("id")==="eq."+row.id);
        return route.fulfill({ json:rows });
      }
      if (["rabota_finance_operations", "rabota_cash_collections", "rabota_cash_deposits", "rabota_cashbook_entries",
        "rabota_order_notifications", "rabota_push_subscriptions", "rabota_leads", "rabota_module_visibility"].includes(endpoint))
        return route.fulfill({ json: [] });
    }
    unexpected.push(request.method() + " " + url.origin + url.pathname);
    return route.abort();
  });
  if(!writeFixture?.payrollV3)await mockAccountingSnapshot(context,{role});
  await page.goto("https://crm.test/");
  await page.locator("#appScreen.rd-unified-orders").waitFor({ state: "visible", timeout: 25000 });
  await page.locator("#owViewSwitch").waitFor({ state: "visible" });
  await page.waitForFunction(()=>{
    const logo=document.querySelector("#rdProfileTrigger .rd-profile-photo");
    return logo&&!logo.hidden&&logo.complete&&logo.naturalWidth===104&&logo.getAttribute("src")==="/icons/mobatek-profile-20261206.webp";
  });
  await page.locator(CARD_SELECTOR).filter({ hasText: "Клиент Сегодня" }).first().waitFor();
  return {
    page, context, role, width, writes, unexpected, errors, missing,
    async close() {
      await context.close();
      if (!writeFixture) assert.deepEqual(writes, [], role + ": no write requests");
      assert.deepEqual(unexpected, [], role + ": no unhandled external requests");
      assert.deepEqual(missing, [], role + ": all app assets exist in checkout");
      assert.deepEqual(errors, [], role + ": no JavaScript errors");
    },
  };
}

const cards = page => page.locator(CARD_SELECTOR);
const selectedDay = page => page.locator("#weekDays .day.active").getAttribute("data-date");
async function namesInclude(page, names) {
  for (const name of names) await cards(page).filter({ hasText: name }).first().waitFor({ state: "visible" });
}
async function chooseMode(page, mode) {
  await page.locator('#owViewSwitch [data-ow-mode="' + mode + '"]').click();
  assert.equal(await page.locator('#owViewSwitch [data-ow-mode="' + mode + '"]').getAttribute("aria-selected"), "true");
}
async function chooseDay(page, date) {
  await page.locator('#weekDays .day[data-date="' + date + '"]').click();
  assert.equal(await selectedDay(page), date);
}
async function capture(page, name) {
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(CAPTURE_DIR, name + ".png") });
}
async function resetFilters(page) {
  await page.locator("#owFilterToggle").click();
  await page.locator("#owFilterReset").click();
  await page.locator("#owFilterApply").click();
}

// Both date strips use one palette. Test real computed styles, not just CSS class names.
async function assertWorkloadPalette(page,selector,prefix,selected,context){
  const palette={free:"rgb(36, 179, 107)",light:"rgb(196, 181, 253)",full:"rgb(221, 77, 77)",completed:"rgb(214, 220, 229)"};
  const result=await page.locator(selector).evaluateAll((buttons,{prefix,selected,levels})=>{
    const read=button=>({
      level:levels.find(level=>button.classList.contains(prefix+level)),
      fill:getComputedStyle(button).backgroundColor,
      ink:getComputedStyle(button).color,
      weekday:getComputedStyle(button.firstElementChild).color,
      border:getComputedStyle(button).borderTopColor,
      dot:getComputedStyle(button,"::after").display,
    });
    const samples=levels.map(level=>buttons.find(button=>button.classList.contains(prefix+level))).filter(Boolean).map(read);
    const active=buttons.find(button=>button.classList.contains(selected));
    return {samples,active:active?read(active):null,
      orange:buttons.some(button=>getComputedStyle(button).backgroundColor==="rgb(238, 138, 43)")};
  },{prefix,selected,levels:Object.keys(palette)});
  assert.equal(result.orange,false,context+": no orange load state");
  for(const level of ["free","light","completed"]){
    assert.ok(result.samples.some(sample=>sample.level===level),context+": workload fixture "+level);
  }
  for(const sample of [...result.samples,result.active].filter(Boolean)){
    assert.equal(sample.fill,palette[sample.level],context+": full date background "+sample.level);
    assert.equal(sample.ink,sample.weekday,context+": weekday uses the same readable ink");
    if(prefix==="workload-")assert.equal(sample.dot,"none",context+": obsolete dot is hidden");
  }
  assert.ok(result.active?.level,context+": selected date retains its workload state");
  if(prefix==="workload-")assert.equal(result.active.border,"rgb(41, 78, 214)",context+": selected date retains blue border");
}

async function checkTimeLayout(page, context) {
  const times = page.locator("#orders .rd-list-when > small:visible, #orders .master-schedule-time:visible");
  const problems = await times.evaluateAll(nodes => {
    const failures = [];
    for (const time of nodes) {
      const name = time.closest("button").querySelector(".rd-list-name, .master-schedule-name");
      const range = document.createRange();
      range.selectNodeContents(time);
      const original = time.style.letterSpacing;
      // Exercise wider digits even on CI machines without the iPhone system font.
      for (const spacing of [original, "2px"]) {
        time.style.letterSpacing = spacing;
        const rects = Array.from(range.getClientRects());
        const cell = time.getBoundingClientRect();
        if (rects.length !== 1 || rects[0].right > cell.right + 1 ||
            rects[0].right >= name.getBoundingClientRect().left || time.scrollWidth > time.clientWidth + 1)
          failures.push([time.textContent, spacing, rects.length, cell.width]);
      }
      time.style.letterSpacing = original;
    }
    return nodes.length ? failures : ["no visible appointment times"];
  });
  assert.deepEqual(problems, [], context + ": the whole time fits on one line before the customer name");
}

async function checkLocalSky(browser) {
  const s = await session(browser, "owner", 390);
  try {
    const { page } = s;
    const scene = page.locator("#rdWorkspaceBackdrop .rd-winter");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await chooseDay(page, EMPTY_DAY);
    // The device is in Moscow. Changing its clock must leave the selected booking date alone.
    for (const [time, sky, layer] of [
      ["06:00", "morning", "rd-dawn"], ["10:00", "day", "rd-daylight"],
      ["17:00", "evening", "rd-dusk"], ["22:00", "night", "rd-moonlight"]
    ]) {
      await page.clock.setFixedTime(new Date(TODAY + "T" + time + ":00+03:00"));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      assert.equal(await page.locator("html").getAttribute("data-rd-sky"), sky);
      assert.equal(await scene.locator("." + layer).evaluate(el => getComputedStyle(el).opacity), "1");
      assert.equal(await scene.evaluate(el => el.getAnimations({subtree:true}).length), 0);
      assert.equal(await selectedDay(page), EMPTY_DAY);
    }
  } finally {
    await s.close();
  }
}

async function checkGeometry(s) {
  const { page, role, width } = s;
  assert.equal(await selectedDay(page), TODAY, role + ": Moscow date, not UTC date");
  assert.equal(await page.locator('#owViewSwitch [data-ow-mode="calendar"]').getAttribute("aria-selected"), "true");
  const tools = await page.locator("#ordersArea #owTools .ow-toolbar").evaluate(row => {
    const buttons = [...row.querySelectorAll("button")].filter(button => button.getClientRects().length);
    return buttons.map(button => {
      const box = button.getBoundingClientRect();
      return { left: box.left, right: box.right, width: box.width, height: box.height, center: box.y + box.height / 2 };
    });
  });
  assert.equal(tools.length, 4, role + ": calendar, all orders, search and filters share one row");
  assert.ok(tools.every((tool, index) => tool.width >= 44 && tool.height >= 44 &&
    Math.abs(tool.center - tools[0].center) < 2 && tool.left >= 0 &&
    tool.right <= width && (index === 0 || tool.left >= tools[index - 1].right)),
  role + ": toolbar controls fit as separate touch targets: " + JSON.stringify(tools));
  const geometry = await page.locator("#weekDays").evaluate(strip => {
    const box = strip.getBoundingClientRect();
    const visible = [...strip.querySelectorAll(".day")].filter(day => {
      const rect = day.getBoundingClientRect(), center = rect.x + rect.width / 2;
      return center >= box.left && center < box.right && rect.height > 0;
    });
    return {
      dates: visible.map(day => day.dataset.date),
      minDayWidth: Math.min(...visible.map(day => day.getBoundingClientRect().width)),
      minDayHeight: Math.min(...visible.map(day => day.getBoundingClientRect().height)),
      maxDayHeight: Math.max(...visible.map(day => day.getBoundingClientRect().height)),
      overflow: document.documentElement.scrollWidth - innerWidth,
      workspaceOverflow: document.getElementById("appScreen").scrollWidth - document.getElementById("appScreen").clientWidth,
    };
  });
  assert.equal(geometry.dates.length, 7, role + ": exactly seven visible day centers: " + JSON.stringify(geometry));
  assert.equal(new Set(geometry.dates).size, 7, role + ": no duplicate dates");
  assert.ok(geometry.minDayWidth >= 30, role + ": dates remain tappable");
  assert.ok(geometry.minDayHeight>=44&&geometry.maxDayHeight<=54,role+": compact date height: "+JSON.stringify(geometry));
  assert.ok(geometry.overflow <= 2, role + ": no horizontal document overflow");
  assert.ok(geometry.workspaceOverflow <= 2, role + ": no horizontal workspace overflow");
  const touch=await page.evaluate(()=>matchMedia("(pointer:coarse) and (hover:none)").matches);
  assert.equal(await page.locator("#prevWeek").isVisible(),!touch,role+": previous week arrow is desktop-only");
  assert.equal(await page.locator("#nextWeek").isVisible(),!touch,role+": next week arrow is desktop-only");
  assert.equal(await page.locator("#calendarDate").isVisible(),true,role+": native date picker remains available");
  assert.equal(await page.locator("#goToday").isVisible(),true,role+": Today remains available");
  // The actual Orders screen uses one native strip for every role. Browse to
  // January without selecting anything, tap a date, then return to today.
  const strip=page.locator("#weekDays");
  await strip.evaluate(node=>{
    const first=node.firstElementChild,target=node.querySelector('[data-date="2027-01-01"]');
    if(!target||node.scrollWidth<=node.clientWidth)throw Error("native date strip is not scrollable");
    node.scrollLeft=target.offsetLeft-first.offsetLeft;
  });
  await page.waitForFunction(()=>document.getElementById("masterCalendarDateText").textContent==="Январь 2027");
  assert.equal(await selectedDay(page), TODAY, role+": scrolling does not select a date");
  await chooseDay(page,"2027-01-02");
  await page.locator("#goToday").click();
  await page.waitForFunction(today=>{
    const strip=document.getElementById("weekDays"),active=strip.querySelector(".day.active");
    if(active?.dataset.date!==today)return false;
    const r=active.getBoundingClientRect(),box=strip.getBoundingClientRect();
    return r.left>=box.left-1&&r.right<=box.right+1;
  },TODAY);
  const cancelledDay = page.locator('#weekDays .day[data-date="' + CANCELLED_DAY + '"]');
  assert.doesNotMatch(await cancelledDay.getAttribute("class"), /\bhas-orders\b/, "cancelled orders do not occupy a day");
  assert.match(await cancelledDay.getAttribute("class"), /\bworkload-free\b/, "cancelled-only day stays free");
  assert.match(await page.locator('#weekDays .day[data-date="' + COMPLETED_DAY + '"]').getAttribute("class"),
    /\bworkload-completed\b/, "completed-only date has the completed visual state");
  await assertWorkloadPalette(page,"#weekDays .day","workload-","active",role+" orders");
  if (width <= 790) {
    const nav = page.locator(role === "master" ? "#mwMasterNav" : "#rdMobileNav");
    const actions = await nav.locator(":scope > button:visible").evaluateAll(buttons =>
      buttons.map(button => button.dataset.mwPage || button.dataset.page));
    assert.deepEqual(actions, dockTabs[role], role + ": correct role-specific actions; manager gains no financial rights");
    const boxes=await nav.locator("button:visible").evaluateAll(buttons=>buttons.map(b=>{const r=b.getBoundingClientRect();return {top:r.top,bottom:r.bottom,width:r.width}}));
    assert.ok(boxes.every(b=>Math.abs(b.top-boxes[0].top)<1&&Math.abs(b.bottom-boxes[0].bottom)<1&&b.width>=44),role+": mobile navigation fits in one tappable row");
    const position = await nav.evaluate(element => {
      const box = element.getBoundingClientRect();
      return { bottom: box.bottom, viewport: innerHeight, position: getComputedStyle(element).position };
    });
    assert.equal(position.position, "fixed", role + ": bottom navigation stays fixed");
    assert.ok(Math.abs(position.bottom + 12 - position.viewport) <= 1, role + ": navigation floats above viewport bottom");
    const add=page.locator("#newOrderBtn");
    assert.equal(await add.evaluate(node=>node.closest(".list-head")!==null),true,role+": order action belongs to the list header");
    await add.scrollIntoViewIfNeeded();
    const navBox = await nav.boundingBox(), addBox = await add.boundingBox();
    assert.ok(addBox && navBox && addBox.y + addBox.height <= navBox.y + 2,
      role + ": add button stays above the bottom navigation");
  }
  await checkTimeLayout(page, role + " day " + width);
  await capture(page, role + "-day-" + width);
}

async function checkFilters(s) {
  const { page, role } = s;
  await chooseMode(page, "all");
  const original = await cards(page).count();
  assert.equal(await page.locator("#owStatuses, .ow-statuses").count(), 0, "all-orders status shortcuts are removed for every role");
  const toggle = page.locator("#ordersArea #owTools #owFilterToggle");
  await toggle.click();
  assert.equal(await page.locator("#ordersArea #owTools #owFilters").isVisible(), true);
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator("#owFilterMaster").isVisible(), role !== "master");
  await page.locator("#owFilterStatus").selectOption("Выполнен");
  assert.equal(await cards(page).count(), original, "draft filter does not change results");
  await page.locator("#owFilterCancel").click();
  assert.equal(await cards(page).count(), original, "cancel leaves applied filter unchanged");
  await page.locator("#owFilterToggle").click();
  assert.equal(await page.locator("#owFilterStatus").inputValue(), "", "cancel discarded draft status");
  await page.locator("#owFilterStatus").selectOption("Выполнен");
  await page.locator("#owFilterApply").click();
  await namesInclude(page, ["Готовый Сегодня", "Архив Завершён", "Только Выполнен"]);
  assert.equal(await cards(page).count(), role === "master" ? 3 : 4);
  const statuses = await cards(page).evaluateAll(rows => rows.map(row => row.dataset.status));
  assert.ok(statuses.every(status => status === "Выполнен"), "applied status filter is accurate");
  assert.equal(await page.locator("#owFilterSummary").isVisible(), true, "applied status is shown in the filter summary");
  assert.match(await page.locator("#owFilterSummary").innerText(), /Выполнен/);
  // Completed cards must use neutral styling rather than a green completion fill.
  const completedStyle = await cards(page).first().evaluate(card => {
    const badge = card.querySelector(".status-badge, .rd-list-state") || card;
    return { background: getComputedStyle(badge).backgroundColor, card: getComputedStyle(card).backgroundColor };
  });
  const components = completedStyle.background.match(/[\d.]+/g)?.map(Number) || [];
  if (components.length >= 3 && (components.length < 4 || components[3] > 0))
    assert.ok(Math.max(...components.slice(0, 3)) - Math.min(...components.slice(0, 3)) <= 40,
      "completed status uses neutral tones: " + JSON.stringify(completedStyle));
  await page.locator("#owFilterToggle").click();
  await page.locator("#owFilterReset").click();
  await page.locator("#owFilterCancel").click();
  assert.equal(await cards(page).count(), role === "master" ? 3 : 4, "cancelled reset does not apply");
  await resetFilters(page);
  assert.equal(await cards(page).count(), original, "Reset/Apply restores all results");
  for (const status of ["В работе", "Отменён"]) {
    await page.locator("#owFilterToggle").click();
    await page.locator("#owFilterStatus").selectOption(status);
    await page.locator("#owFilterApply").click();
    const filteredStatuses = await cards(page).evaluateAll(rows => rows.map(row => row.dataset.status));
    assert.ok(filteredStatuses.length > 0 && filteredStatuses.every(value => value === status), "status filter remains available: " + status);
    await page.locator("#owFilterSummary button").click();
    assert.equal(await cards(page).count(), original, "summary reset restores all results");
  }

  await page.locator("#owFilterToggle").click();
  await page.locator("#owFilterDate").fill(TOMORROW);
  await page.locator("#owFilterApply").click();
  await namesInclude(page, ["Клиент Завтра"]);
  assert.equal(await cards(page).count(), 1, "all-orders date filter limits the results");
  await resetFilters(page);
  if (role !== "master") {
    await page.locator("#owFilterToggle").click();
    await page.locator("#owFilterMaster").selectOption("Другой мастер");
    await page.locator("#owFilterApply").click();
    await namesInclude(page, ["Чужой Мастер", "Чужой Архив"]);
    assert.equal(await cards(page).count(), 2, "owner/manager master filter is applied");
    await resetFilters(page);
  }
}

async function checkInteraction(s) {
  const { page, role } = s;
  const nav = page.locator(role === "master" ? "#mwMasterNav" : "#rdMobileNav");
  const attribute = role === "master" ? "data-mw-page" : "data-page";
  await namesInclude(page, ["Клиент Сегодня", "Работа Сегодня", "Готовый Сегодня"]);
  assert.equal(await page.locator("#owCalendarActions, #owFindSlots, #owWorkload").count(), 0, "removed calendar controls are not mounted for any role");
  assert.equal(await page.locator("#masterTodaySummary").isVisible(), false, "nearest-order banner is hidden");
  assert.equal(await cards(page).filter({ hasText: "Чужой Мастер" }).count(), role === "master" ? 0 : 1);
  const cancelled = page.locator(".ow-cancelled-toggle");
  assert.equal(await cancelled.getAttribute("aria-expanded"), "false");
  await cancelled.click();
  await namesInclude(page, ["Отмена Сегодня"]);
  await cards(page).filter({ hasText: "Отмена Сегодня" }).locator("button").first().click();
  const existingDialog = page.locator(role === "master" ? ".master-order-sheet" : ".rd-order-dialog");
  await existingDialog.waitFor({ state: "visible" });
  assert.match(await existingDialog.innerText(), /Отмена Сегодня/);
  if (role === "owner") {
    const creator=existingDialog.locator(".rd-order-creator");
    await creator.filter({hasText:"Тестовый менеджер"}).waitFor({state:"visible"});
    assert.match(await creator.innerText(),/Создал заказ/);
  } else assert.equal(await existingDialog.locator(".rd-order-creator").count(),0,"creator lookup remains owner-only");
  await existingDialog.getByRole("button", { name: "Закрыть заказ", exact: true }).click();
  await cancelled.click();
  assert.equal(await page.locator(".ow-cancelled-body").isVisible(), false);

  await chooseDay(page, TOMORROW);
  await namesInclude(page, ["Клиент Завтра"]);
  assert.equal(await cards(page).count(), 1);
  if (role === "owner") {
    await cards(page).filter({hasText:"Клиент Завтра"}).locator("button").first().click();
    await existingDialog.locator(".rd-order-creator").filter({hasText:"Не указан"}).waitFor({state:"visible"});
    await existingDialog.getByRole("button",{name:"Закрыть заказ",exact:true}).click();
  }
  await chooseMode(page, "all");
  await namesInclude(page, ["Клиент Сегодня", "Клиент Завтра", "Архив Завершён", "Архив Отмена"]);
  await checkTimeLayout(page, role + " all orders");
  await capture(page, role + "-all-390");
  await chooseMode(page, "calendar");
  assert.equal(await selectedDay(page), TOMORROW, "day survives mode switch");

  await page.locator("#ordersArea #owTools #owSearchToggle").click();
  assert.equal(await page.locator("#ordersArea #owTools #owSearch").isVisible(), true);
  assert.equal(await page.getByRole("searchbox", { name: "Поиск по всем заказам" }).isVisible(), true);
  assert.equal(await page.locator("#listTitle").innerText(), "Все заказы");
  // Android can resize the layout viewport itself with the keyboard open.
  const viewport = page.viewportSize();
  await page.locator("#owSearchInput").fill("Клиент Сегодня");
  await namesInclude(page, ["Клиент Сегодня"]);
  assert.equal(await page.locator("#listTitle").innerText(), "Результаты поиска");
  await page.setViewportSize({ width: viewport.width, height: 360 });
  try {
    await page.waitForFunction(() => window.innerHeight === 360);
    await nav.waitFor({state: "hidden"});
    await assertKeyboardField(page.locator("#owSearchInput"));
    const result = await cards(page).first().boundingBox();
    assert.ok(result && result.y + result.height <= 360,
      role + ": the first short search result including its price fits above the keyboard");
  } finally {
    await page.setViewportSize(viewport);
  }
  await nav.waitFor({state: "visible"});
  assert.equal(await page.evaluate(() => document.activeElement.id), "owSearchInput");
  await page.locator("#owSearchInput").fill("");
  assert.equal(await page.locator("#listTitle").innerText(), "Все заказы");
  await namesInclude(page, ["Клиент Сегодня", "Архив Завершён"]);
  await page.locator("#owSearchInput").fill("Архив");
  await namesInclude(page, ["Архив Завершён", "Архив Отмена"]);
  await checkTimeLayout(page, role + " search results");
  assert.equal(await cards(page).count(), role === "master" ? 2 : 3,
    "search spans dates and completed/cancelled statuses while retaining role scope");
  await nav.locator('button[' + attribute + '="orders"]').click();
  assert.equal(await page.locator("#owSearch").isVisible(), true, "reselecting Orders keeps the active global search");
  assert.equal(await page.locator("#owSearchInput").inputValue(), "Архив");
  await namesInclude(page, ["Архив Завершён", "Архив Отмена"]);
  assert.equal(await cards(page).count(), role === "master" ? 2 : 3,
    "reselecting Orders does not narrow the search back to the selected date");
  await page.locator("#owSearchInput").fill("Чужой");
  if (role === "master") {
    assert.equal(await cards(page).count(), 0, "master cannot search other masters' jobs");
  } else {
    await namesInclude(page, ["Чужой Мастер", "Чужой Архив"]);
    assert.equal(await cards(page).count(), 2);
  }
  await page.locator("#owSearchClose").click();
  assert.equal(await page.locator("#owSearch").isVisible(), false);
  assert.equal(await selectedDay(page), TOMORROW, "search close restores selected day");
  await namesInclude(page, ["Клиент Завтра"]);

  const destination = role === "master" ? "payments" : role === "owner" ? "finance" : "clients";
  await nav.locator('button[' + attribute + '="' + destination + '"]').click();
  await nav.locator('button[' + attribute + '="orders"]').click();
  await page.locator("#owViewSwitch").waitFor({ state: "visible" });
  assert.equal(await selectedDay(page), TOMORROW, "day survives leaving and returning to orders");

  await page.locator("#newOrderBtn").click();
  await page.locator("#orderOverlay").waitFor({ state: "visible" });
  assert.equal(await page.locator("#orderDate").inputValue(), TOMORROW, "create form uses the selected date");
  const bookingStrip=page.locator("#oaWeekStrip");
  if(role!=="master")await page.locator("#master").fill("Рауль");
  const sharedOverlay=page.locator("#orderOverlay");
  assert.equal(await sharedOverlay.evaluate(node=>node.classList.contains("master-quick")),false,"one owner-style form for all roles");
  assert.equal(await sharedOverlay.locator("[data-mq-step]").count(),0,"retired stepper layout is removed");
  assert.equal(await sharedOverlay.locator("#orderMasterField").isVisible(),true,"master field uses the same layout");
  const suggestions=sharedOverlay.locator("#oaSlotSuggestions .oa-slot strong");
  assert.ok(await suggestions.count()>0,"the general workload has suggested windows");
  assert.notDeepEqual(await suggestions.allTextContents(),["11:00","15:00","18:00"],
    "suggestions are calculated from actual gaps");
  assert.match(await sharedOverlay.locator("#orderAdvanced > summary").innerText(),/Дополнительные параметры/);
  await assertWorkloadPalette(page,"#oaWeekStrip .oa-week-day","oa-week-","is-selected",role+" booking");
  await bookingStrip.scrollIntoViewIfNeeded();
  const timeInput=page.locator("#orderTime");
  await timeInput.fill("15:00");
  await page.locator("#oaToggle").click();
  assert.equal(await page.locator("#oaCalendarBody").isVisible(),true,"full month picker still opens");
  const touch=await page.evaluate(()=>matchMedia("(pointer:coarse) and (hover:none)").matches);
  assert.equal(await page.locator("#oaPrevMonth").isVisible(),!touch,"previous month arrow is desktop-only");
  assert.equal(await page.locator("#oaNextMonth").isVisible(),!touch,"next month arrow is desktop-only");
  assert.equal(await page.locator("#oaToday").isVisible(),true,"form Today action remains available");
  await bookingStrip.evaluate(strip=>{
    const target=strip.querySelector('[data-date="2027-01-01"]');
    if(!target||strip.scrollWidth<=strip.clientWidth)throw Error("booking date strip is not scrollable");
    strip.scrollLeft=target.offsetLeft-strip.firstElementChild.offsetLeft;
  });
  await page.waitForFunction(()=>document.getElementById("oaWeekMonthLabel").textContent==="Январь 2027");
  assert.match(await page.locator("#oaMonthTitle").innerText(),/Январь\s+2027/i,"expanded grid follows the scrolled month");
  assert.equal(await page.locator('#oaMonthGrid [data-date="2027-01-02"]').count(),1,"January is selectable without arrows");
  assert.equal(await page.locator("#orderDate").inputValue(),TOMORROW,"browsing does not modify draft date");
  assert.equal(await timeInput.inputValue(),"15:00","browsing does not clear draft time");
  await bookingStrip.locator('[data-date="2027-01-02"]').click();
  assert.equal(await page.locator("#orderDate").inputValue(),"2027-01-02","tap selects a date in next month");
  assert.equal(await timeInput.inputValue(),"","changing date clears the old time");
  assert.equal(await bookingStrip.locator('[data-date="2027-01-02"]').getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator("#orderOverlay").isVisible(),true,"form stays open");
  if (role === "master") {
    assert.equal(await page.locator("#master").inputValue(), "Рауль");
    assert.equal(await page.locator("#master").evaluate(input => input.readOnly), true);
    assert.equal(await page.locator("#orderStatus").isDisabled(), true);
  }
  const clientName = page.locator("#clientName");
  await checkFieldKeyboard(clientName, async () => {
    await clientName.fill("Несохранённый тест");
    for (const id of ["price", "clientPhone"]) {
      // Focus transfer must reveal the field in the nested form without document scrolling.
      const next = page.locator("#" + id);
      await next.evaluate(node => node.focus({preventScroll: true}));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
      await assertKeyboardField(next);
    }
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  });
  assert.equal(await clientName.inputValue(), "Несохранённый тест");
  await page.locator("#closeOrderBtn").click();
  assert.equal(await page.locator("#orderOverlay").isVisible(), false);
  assert.deepEqual(s.writes, [], "creating and cancelling a draft writes nothing");

  await chooseDay(page, EMPTY_DAY);
  assert.equal(await cards(page).count(), 0, "empty day stays empty");
  assert.equal(await page.locator("#masterTodaySummary").isVisible(), false, "empty day does not bring back the nearest banner");
  const nearestDay = page.locator(".ow-empty-next");
  await nearestDay.waitFor({ state: "visible" });
  const scene = page.locator('#rdWorkspaceBackdrop[aria-hidden="true"] .rd-winter');
  assert.ok(await scene.isVisible(), role + ": winter scene behind the empty day");
  assert.equal(await scene.evaluate(el => getComputedStyle(el).pointerEvents), "none");
  const animations = () => scene.evaluate(el => [el, el.querySelector(".rd-cabin")]
    .flatMap(layer => ["::before","::after"].map(pseudo => getComputedStyle(layer,pseudo).animationName)));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  assert.ok((await animations()).includes("rd-snow"), "snow on the orders screen");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.ok((await animations()).every(name => name === "none"), "static scene with reduced motion");
  assert.ok(await scene.isVisible());
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await nearestDay.click();
  assert.equal(await selectedDay(page), TODAY, "empty-day shortcut navigates to the next booked day");
  await namesInclude(page, ["Клиент Сегодня"]);
  await cards(page).filter({ hasText: "Клиент Сегодня" }).locator("button").first().click();
  await existingDialog.waitFor({ state: "visible" });
  assert.match(await existingDialog.innerText(), /Клиент Сегодня/, "original order dialog remains accessible");
  if (role === "owner") {
    await existingDialog.locator(".rd-order-creator").filter({hasText:"Тестовый владелец"}).waitFor({state:"visible"});
  } else assert.equal(await existingDialog.locator(".rd-order-creator").count(),0);
  if (role === "master") assert.equal(await existingDialog.locator(".action.edit").count(), 0, "master gains no edit control");
  else assert.equal(await existingDialog.locator(".action.edit").count(), 1, "owner/manager original edit action is retained");
  await existingDialog.getByRole("button", { name: "Закрыть заказ", exact: true }).click();
  await checkFilters(s);
  await chooseMode(page, "calendar");
  await chooseDay(page, TODAY);
  await page.locator("#owFilterToggle").click();
  await capture(page, role + "-filters-390");
  await page.locator("#owFilterCancel").click();
  if (role === "owner") await checkOwnerDashboard(page);
  if (role === "owner" || role === "master") await checkWhatsAppSettings(s, nav, attribute);
}

async function checkWhatsAppSettings({ page, role }, nav, attribute) {
  await nav.locator('button[' + attribute + '="settings"]').tap();
  const settings = page.locator(role === "master" ? "#mwMasterSettings" : "#rdSettings");
  const entry = settings.locator('[data-settings-page="whatsapp"]');
  const header = page.locator("#rdScreenHeader");
  const heading = header.getByRole("heading", { name: "WhatsApp", exact:true });

  await entry.tap();
  assert.ok(await page.locator(".rd-winter").isVisible(), "winter scene in nested settings");
  const back = header.getByRole("button", { name: "Назад к настройкам", exact: true });
  assert.equal(await heading.evaluate(element => document.activeElement === element), true, "tap focuses the heading");
  assert.equal(await back.evaluate(element => getComputedStyle(element).outlineStyle), "none", "tap does not outline the back button");
  await capture(page, role + "-whatsapp-settings-390");
  await back.tap();
  await entry.waitFor();
  assert.equal(await settings.locator('[data-settings-panel="whatsapp"]').isVisible(), false);

  await entry.press("Enter");
  assert.equal(await back.evaluate(element => document.activeElement === element), true, "keyboard opens at the back button");
  assert.equal(await back.evaluate(element => getComputedStyle(element).outlineStyle), "solid", "keyboard focus remains visible");
  await back.press("Enter");
  await entry.waitFor();
  assert.equal(await entry.evaluate(element => document.activeElement === element), true, "closing restores focus to the entry");
}

async function checkOwnerDashboard(page) {
  const scene = page.locator("#rdWorkspaceBackdrop .rd-winter");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const snow = await scene.evaluateHandle(el => el.getAnimations({ subtree:true }).find(a => a.animationName === "rd-snow"));
  async function home() {
    await page.locator('#rdMobileNav [data-page="home"]').click();
    await page.locator("#rdHome").waitFor({ state: "visible" });
    assert.ok(await scene.isVisible(), "winter scene on Home");
  }
  await home();
  assert.ok(await scene.evaluate((el, animation) => el.getAnimations({ subtree:true }).includes(animation), snow),
    "switching from Orders to Home keeps the same running snowfall");
  await snow.dispose();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator("#rdHome").getByRole("button", { name: /^Заказы сегодня:/ }).click();
  await namesInclude(page, ["Клиент Сегодня", "Работа Сегодня", "Готовый Сегодня"]);
  assert.equal(await selectedDay(page), TODAY, "Home Today opens the unified day view");
  await home();
  assert.equal(await page.locator("#rdHome .rd-home-metrics button").count(),2);
  assert.equal(await page.locator("#rdHome .rd-home-upcoming, #rdHome .rd-home-slot-picker").count(),0);
  assert.equal(await page.locator("#rdHome").getByRole("button",{name:/^Ожидают оплаты:/}).count(),0);
  await page.locator("#rdHome").getByRole("button",{name:/^В работе:/}).click();
  await namesInclude(page,["Работа Сегодня"]);
  assert.equal(await cards(page).count(),1,"Home work metric opens the active status filter");
  await home();
  await page.locator("#rdHome").getByRole("button",{name:"Контроль заказов",exact:true}).click();
  await page.locator("#owFilterToggle").click();
  await page.locator("#owFilterStatus").selectOption("unpaid");
  await page.locator("#owFilterApply").click();
  await namesInclude(page,["Архив Завершён"]);
  assert.equal(await cards(page).count(),1,"Unpaid orders remain available in the order filter");
  await home();
  await page.locator("#rdHome").getByRole("button",{name:"Сотрудники",exact:true}).click();
  await page.locator("#teamPanel").waitFor();
  await home();
  await page.locator("#rdHome").getByRole("button",{name:"Финансы",exact:true}).click();
  await page.locator("#financePanel").waitFor();
}

async function checkSavedOrderAfterReconnect(browser) {
  const fixture = { offline: true };
  const s = await session(browser, "manager", 390, fixture);
  try {
    const { page, writes } = s;
    await chooseDay(page, EMPTY_DAY);
    await page.locator("#newOrderBtn").click();
    await page.locator("#clientName").fill("Тест подтверждённой записи");
    await page.locator("#clientPhone").fill("+79990000087");
    await page.locator("#clientSource").selectOption("unknown");
    await page.locator("#orderTime").fill("13:00");
    await page.locator('#orderForm button[type="submit"]').click();
    await page.locator("#orderOverlay").waitFor({ state: "hidden" });
    await page.locator("#syncStatus").filter({ hasText: "Заказ сохранён. Список пока не обновился." }).waitFor();
    assert.deepEqual(writes, ["POST /rest/v1/rabota_orders"]);
    fixture.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await namesInclude(page, ["Тест подтверждённой записи"]);
    assert.deepEqual(writes, ["POST /rest/v1/rabota_orders"], "reconnect reads without resubmitting the form");
  } finally {
    await s.close();
  }
}

async function checkOrderSources(browser,role,kind) {
  const sources=require("../whatsapp-client.js").CLIENT_SOURCES.filter(s=>s.value!=="unknown");
  const rows=[...sources,{value:"unknown"},{value:""},{value:"legacy"}].map(({value},i)=>
    order(i+1,i?"Источник "+i:"Клиент Сегодня",TODAY,String(8+i).padStart(2,"0")+":00:00",
      ["Записан","В работе","Выполнен","Отменён"][i%4],{client_source:value,address:i?"А".repeat(240):"ул. Лесная, 1"}));
  const fixture={rows,edited:{...rows[0]},edits:[],device:devices[kind==="webkit"?"iPhone 13":"Pixel 7"]};
  const s=await session(browser,role,fixture.device.viewport.width,fixture);
  const {page}=s;
  try {
    async function check(expected) {
      const actual=await cards(page).evaluateAll(async elements=>Promise.all(elements.map(async card=>{
        const address=card.querySelector(".rd-list-address,.master-schedule-address");
        const img=address.querySelector(".rd-source-icon");
        if(!img)return [card.dataset.rdOrderId||card.dataset.orderId,null];
        await img.decode();
        const rect=img.getBoundingClientRect(),box=address.getBoundingClientRect();
        const height=card.getBoundingClientRect().height;
        const valid=getComputedStyle(address,"::before").content==="none"&&getComputedStyle(img).pointerEvents==="none"&&
          rect.width===16&&rect.height===16&&rect.x>=box.x&&rect.right<=box.x+parseFloat(getComputedStyle(address).paddingLeft)&&
          address.scrollWidth<=address.clientWidth+1&&img.naturalWidth>0;
        address.classList.remove("rd-source-address");img.hidden=true;
        const unchanged=height===card.getBoundingClientRect().height;
        address.classList.add("rd-source-address");img.hidden=false;
        return [card.dataset.rdOrderId||card.dataset.orderId,valid&&unchanged?img.alt:"layout error"];
      })));
      assert.deepEqual(Object.fromEntries(actual),Object.fromEntries(expected.map(row=>{
        const label=sources.find(s=>s.value===row.client_source)?.label;
        return [row.id,label?"Источник: "+label:null];
      })));
    }
    await page.locator(".ow-cancelled-toggle").click();
    await check(rows);
    await chooseMode(page,"all");
    await check(rows);
    await page.locator('[data-tab="history"]').evaluate(button=>button.click());
    await check(rows.filter(row=>row.status==="Выполнен"));
    if(role==="manager"){
      await resetFilters(page);
      const card=cards(page).filter({hasText:rows[0].name});
      await card.locator("button").click();
      await page.locator(".rd-order-dialog .action.edit").click();
      await page.locator("#clientSource").selectOption("telegram");
      await page.locator('#orderForm button[type="submit"]').click();
      await page.locator("#orderOverlay").waitFor({state:"hidden"});
      assert.deepEqual(fixture.edits.map(e=>e.changes),[{client_source:"telegram"}]);
      await card.locator('img[alt="Источник: Telegram"]').waitFor();
    }else if(role==="owner"){
      await page.locator('#rdMobileNav [data-page="clients"]').click();
      await page.locator(".rd-client").filter({hasText:rows[0].name}).locator(".rd-client-open").click();
      await page.locator('#rdClientHistory .rd-history-row img[alt="Источник: Авито"]').waitFor();
    }
  }finally{await s.close();}
}

async function checkStaleOrderEdit(browser) {
  const original=ORDERS[4];
  const fixture={edited:{...original},edits:[]};
  const s=await session(browser,"manager",390,fixture);
  try {
    const {page}=s;
    async function edit() {
      await cards(page).filter({hasText:original.name}).locator("button").first().click();
      await page.locator(".rd-order-dialog .action.edit").click();
    }
    async function remote(fields,updated_at) {
      fixture.edited={...fixture.edited,...fields,updated_at};
      await page.evaluate(()=>window.dispatchEvent(new Event("online")));
      await page.waitForFunction(({id,version})=>getOrders().find(row=>row.id===id)?.updatedAt===version,
        {id:original.id,version:updated_at});
    }
    const save=page.locator('#orderForm button[type="submit"]');
    await chooseDay(page,TOMORROW);
    await edit();
    await page.locator("#price").fill("17000");
    const otherVersion="2026-12-01T08:00:00.456789+00:00";
    await remote({phone:"+79995554433"},otherVersion);
    await save.click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(fixture.edits,[{seen:"eq."+original.updated_at,changes:{price:17000}},
      {seen:"eq."+otherVersion,changes:{price:17000}}],"only the amount goes in either CAS");
    assert.equal(fixture.edited.phone,"+79995554433");
    assert.equal(fixture.edited.price,17000);

    await edit();
    const address = page.locator("#clientAddress");
    await checkFieldKeyboard(address, () => address.fill("Адрес из моего черновика"));
    const overlapVersion="2026-12-02T09:00:00.000001+00:00";
    await remote({address:"Адрес с другого устройства"},overlapVersion);
    await save.click();
    await page.locator("#formStatus").filter({hasText:"изменился на другом устройстве"}).waitFor();
    assert.equal(await page.locator("#clientAddress").inputValue(),"Адрес из моего черновика");
    assert.equal(fixture.edited.address,"Адрес с другого устройства");
    assert.equal(fixture.edits.length,3,"no retry while user reviews the conflict");
    await page.locator("#orderConflict summary").click();
    assert.match(await page.locator("#orderConflict ul").innerText(),/Адрес с другого устройства/);
    await page.getByRole("button",{name:"Сохранить мой вариант",exact:true}).click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(fixture.edits.at(-1),{seen:"eq."+overlapVersion,changes:{address:"Адрес из моего черновика"}});
    assert.equal(fixture.edited.address,"Адрес из моего черновика");
    assert.equal(fixture.edited.price,17000);
  }finally{await s.close();}
}

async function submitOrderForRetry(page,name,status) {
  await page.locator("#clientName").fill(name);
  await page.locator("#clientPhone").fill("+79990000087");
  await page.locator("#clientSource").selectOption("unknown");
  await page.locator("#master").fill("Рауль");
  await page.locator("#orderTime").fill("13:00");
  if(status==="Отменён"){
    const advanced=page.locator("#orderAdvanced");
    if(await advanced.getAttribute("open")===null)await advanced.locator("summary").click();
    await page.locator("#orderStatus").selectOption(status);
  }
  await page.locator('#orderForm button[type="submit"]').click();
}

async function checkLostCreateResponse(browser,status) {
  const fixture={offline:true,loseCreateResponse:true};
  const s=await session(browser,"manager",390,fixture);
  try {
    const {page,writes}=s;
    const name="Тест потерянного подтверждения";
    await chooseDay(page,EMPTY_DAY);
    await page.locator("#newOrderBtn").click();
    await submitOrderForRetry(page,name,status);
    await page.locator("#formStatus").filter({hasText:"Сохранение заказа не подтверждено"}).waitFor();
    const {id}=fixture.saved;
    await submitOrderForRetry(page,"Изменённый черновик",status);
    await page.locator("#formStatus").filter({hasText:"Проверьте предыдущую операцию"}).waitFor();
    fixture.offline=false;
    await page.reload();
    await page.locator("#owViewSwitch").waitFor();
    await chooseDay(page,EMPTY_DAY);
    if(status==="Отменён")await page.locator(".ow-cancelled-toggle").click();
    await namesInclude(page,[name]);
    await page.locator("#newOrderBtn").click();
    await submitOrderForRetry(page,name,status);
    await page.getByRole("button",{name:"Проверить предыдущую запись",exact:true}).click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.equal(fixture.saved.id,id);
    assert.equal(fixture.saved.status,status);
    assert.deepEqual(writes,["POST /rest/v1/rabota_orders"],"reopening recovers a committed order without a second POST");
  }finally{await s.close();}
}

async function checkCreateWithoutStorage(browser) {
  const fixture={};
  const s=await session(browser,"manager",390,fixture);
  try {
    const {page,writes}=s;
    const name="Отмена при переполненном хранилище";
    const simulateFullStorage=()=>{
      const setItem=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if(/^rabota-write-intent-v\d+\.order-create\./.test(String(key))&&sessionStorage.getItem("fixture-storage-ready")!=="yes")
          throw new DOMException("Synthetic quota exceeded","QuotaExceededError");
        return setItem.call(this,key,value);
      };
    };
    await page.addInitScript(simulateFullStorage);
    await page.evaluate(simulateFullStorage);
    const message=page.locator("#formStatus").filter({hasText:"Не удалось сохранить номер операции"});
    for(let i=0;i<2;i++){
      await chooseDay(page,EMPTY_DAY);
      await page.locator("#newOrderBtn").click();
      await submitOrderForRetry(page,name,"Отменён");
      await message.waitFor();
      assert.equal(await page.locator("#clientName").inputValue(),name,"blocked write leaves the draft intact");
      assert.deepEqual(writes,[],"full browser storage prevents submitting the order");
      if(i===0){
        await page.reload();
        await page.locator("#owViewSwitch").waitFor();
      }
    }
    await page.evaluate(()=>sessionStorage.setItem("fixture-storage-ready","yes"));
    await page.locator('#orderForm button[type="submit"]').click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(writes,["POST /rest/v1/rabota_orders"]);
    assert.equal(fixture.saved.status,"Отменён");
  }finally{await s.close();}
}

async function checkIndependentOrderTabs(browser) {
  const fixture={offline:true,loseCreateResponse:true,independentCreates:[]};
  const s=await session(browser,"manager",390,fixture);
  try {
    const {page,context,writes}=s;
    const name="Две самостоятельные записи";
    await chooseDay(page,EMPTY_DAY);
    await page.locator("#newOrderBtn").click();
    await submitOrderForRetry(page,name,"Отменён");
    await page.locator("#formStatus").filter({hasText:"Сохранение заказа не подтверждено"}).waitFor();
    fixture.offline=false;
    fixture.loseCreateResponse=false;
    const other=await context.newPage();
    await other.clock.setFixedTime(FIXED_TIME);
    await other.goto("https://crm.test/");
    await other.locator("#owViewSwitch").waitFor();
    await chooseDay(other,EMPTY_DAY);
    await other.locator("#newOrderBtn").click();
    await submitOrderForRetry(other,name,"Отменён");
    await other.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.equal(fixture.independentCreates.length,2,"the second tab has its own intent despite identical fields");
    assert.notEqual(fixture.independentCreates[0].id,fixture.independentCreates[1].id);
    await page.locator('#orderForm button[type="submit"]').click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(writes,["POST /rest/v1/rabota_orders","POST /rest/v1/rabota_orders"],
      "the first tab reconciles its own committed UUID without creating a third order");
  }finally{await s.close();}
}

async function checkSeparateOrderInSameTab(browser) {
  const fixture={offline:true,loseCreateResponse:true,independentCreates:[]};
  const s=await session(browser,"manager",390,fixture);
  try {
    const {page,writes}=s;
    const name="Отдельный заказ с такими же данными";
    const unconfirmed=page.locator("#formStatus").filter({hasText:"Сохранение заказа не подтверждено"});
    await chooseDay(page,EMPTY_DAY);
    await page.locator("#newOrderBtn").click();
    await submitOrderForRetry(page,name,"Отменён");
    await unconfirmed.waitFor();
    fixture.offline=false;
    await page.locator("#closeOrderBtn").click();
    await page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await page.waitForFunction(id=>getOrders().some(order=>order.id===id),fixture.independentCreates[0].id);
    await page.locator("#newOrderBtn").click();
    await submitOrderForRetry(page,name,"Отменён");
    const separate=page.getByRole("button",{name:"Создать отдельный заказ",exact:true});
    await separate.waitFor();
    assert.equal(writes.length,1,"matching data does not silently acknowledge the earlier order or create another");
    fixture.offline=true;
    await separate.click();
    await unconfirmed.waitFor();
    const [first,second]=fixture.independentCreates;
    assert.notEqual(first.id,second.id);
    fixture.offline=false;
    await page.locator('#orderForm button[type="submit"]').click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    const pending=await page.evaluate(()=>Object.keys(sessionStorage)
      .filter(key=>/^rabota-write-intent-v\d+\.order-create\./.test(key))
      .flatMap(key=>JSON.parse(sessionStorage.getItem(key))));
    assert.deepEqual(pending,[first.id],"same form resolves the exact new attempt and preserves the earlier one");
    assert.deepEqual(writes,["POST /rest/v1/rabota_orders","POST /rest/v1/rabota_orders"]);
  }finally{await s.close();}
}

async function checkOrderDraftHistory(browser) {
  const s=await session(browser,"owner",390);
  try {
    const {page,writes}=s;
    await page.locator('#rdMobileNav [data-page="finance"]').click();
    await page.locator('#financePanel [data-finance-section="expenses"]').click();
    await page.locator("#exMain").waitFor();
    await page.locator('#rdMobileNav [data-page="orders"]').click();
    await page.locator("#newOrderBtn").click();
    await page.locator("#clientName").fill("Черновик до кнопки Назад");
    await page.goBack();
    await page.locator("#exMain").waitFor();
    assert.equal(await page.locator("#orderOverlay").isVisible(),false);
    assert.deepEqual(writes,[]);
  }finally{await s.close();}
}

async function checkDialogsCloseOnExpiredSession(browser, role) {
  const s = await session(browser, role, 390, { expireAuth: true });
  try {
    const { page, writes } = s;
    if (role === "manager") {
      await page.locator("#owSearchToggle").click();
      await page.locator("#owSearchInput").fill("Тест конфиденциального поиска");
      await page.locator("#newOrderBtn").click();
      await page.locator("#clientName").fill("Тест конфиденциального черновика");
      await page.locator("#orderAdvanced > summary").click();
      await page.locator("#orderStatus").selectOption("Выполнен");
      await page.locator(".rd-pay-overlay").getByText("Тест конфиденциального черновика").waitFor();
    } else {
      await cards(page).filter({ hasText: "Клиент Сегодня" }).locator("button").first().click();
      await page.locator(role === "master" ? ".master-order-sheet" : ".rd-order-dialog").waitFor();
    }
    await page.evaluate(() => {
      session.expires_at = 0;
      window.dispatchEvent(new Event("online"));
    });
    await page.locator("#loginScreen").waitFor();
    assert.ok(await page.locator(".rd-winter").isVisible(), "winter scene on sign-in");
    assert.equal(await page.locator("#orderOverlay").isVisible(), false);
    assert.equal(await page.locator(".master-order-sheet, .rd-order-dialog, .rd-pay-overlay").count(), 0);
    assert.equal(await page.locator("#clientName").inputValue(), "");
    assert.equal(await page.locator("#owSearchInput").inputValue(), "");
    assert.deepEqual(writes, ["POST /auth/v1/token"], "no order/payment mutation on expiry");
  } finally {
    await s.close();
  }
}

async function checkActivatedPaymentAndRefund(browser) {
  const fixture={payrollV3:true};
  const s=await session(browser,"owner",390,fixture);
  try{
    const {page,writes}=s;
    await page.waitForFunction(()=>window.__rdPayrollSnapshot?.()?.accountingVersion===1);
    await chooseDay(page,EMPTY_DAY);
    await page.locator("#newOrderBtn").click();
    await page.locator("#clientName").fill("Тест оплаты и возврата");
    await page.locator("#clientPhone").fill("+79990000089");
    await page.locator("#clientSource").selectOption("unknown");
    await page.locator("#master").fill("Рауль");
    await page.locator("#orderTime").fill("13:00");
    await page.locator("#price").fill("20000");
    await page.locator("#orderAdvanced > summary").click();
    await page.locator("#orderStatus").selectOption("Выполнен");
    const payment=page.locator(".rd-pay-overlay");
    await payment.getByText("Полная стоимость заказа").waitFor();
    assert.equal(await payment.locator(".rd-pay-change").isVisible(),false);
    assert.equal(await payment.locator("#rdPayAmount").count(),0);
    await payment.getByRole("button",{name:/^Получено 20/}).click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(writes,["POST /rest/v1/rabota_orders","POST /rest/v1/rpc/rabota_record_order_payment"]);
    assert.equal(fixture.saved.payment_amount,20000);
    await cards(page).filter({hasText:"Тест оплаты и возврата"}).locator("button").first().click();
    const orderDialog=page.locator(".rd-order-dialog");
    await orderDialog.getByText("Оплачено · наличные").waitFor();
    assert.equal(await orderDialog.getByRole("button",{name:"Изменить",exact:true}).count(),0);
    assert.equal(await orderDialog.locator(".compact-select").isDisabled(),true);
    page.once("dialog",dialog=>dialog.accept("Согласованный полный возврат"));
    await orderDialog.getByRole("button",{name:"Учесть полный возврат",exact:true}).click();
    await page.waitForFunction(ref=>getOrders().some(order=>order.id===ref&&order.status==="Отменён"),fixture.saved.id);
    assert.deepEqual(writes,["POST /rest/v1/rabota_orders","POST /rest/v1/rpc/rabota_record_order_payment",
      "POST /rest/v1/rpc/rabota_payroll_refund_v3"]);
    assert.equal(fixture.saved.paid,true,"refund preserves the original receipt");
    assert.equal(fixture.saved.payment_amount,20000);
  }finally{await s.close();}
}

async function checkNonPayrollRefunds(browser){
  const cases=[
    {id:20,name:"Возврат заказа другого мастера",master:"Другой мастер",masterId:"fixture-other",amount:3456.78},
    {id:21,name:"Возврат заказа без мастера",master:"",masterId:null,amount:6000}
  ];
  for(const {id,name,master,masterId,amount} of cases){
    const paidAt=FIXED_TIME.toISOString();
    const saved=order(id,name,EMPTY_DAY,"12:00:00","Выполнен",{
      master,assigned_user_id:masterId,price:amount,payment_amount:amount,
      payment_method:"card",payment_received_by:"company",paid_at:paidAt,paid_by:"fixture-owner"
    });
    const fixture={payrollV3:true,saved};
    const s=await session(browser,"owner",390,fixture);
    try{
      const {page,writes}=s;
      await page.waitForFunction(()=>Array.isArray(window.__rdPayrollSnapshot?.()?.accounting?.refunds));
      await chooseDay(page,EMPTY_DAY);
      await cards(page).filter({hasText:name}).locator("button").first().click();
      const details=page.locator(".rd-order-dialog");
      const refund=details.getByRole("button",{name:"Учесть полный возврат",exact:true});
      page.once("dialog",dialog=>dialog.accept("Согласованный полный возврат"));
      await refund.click();
      await page.waitForFunction(orderId=>getOrders().some(order=>order.id===orderId&&order.status==="Отменён"),saved.id);
      await page.waitForFunction(orderId=>window.__rdPayrollSnapshot?.()?.accounting?.refunds?.some(row=>row.orderId===orderId),saved.id);
      const accounting=await page.evaluate(()=>{
        const value=window.__rdPayrollSnapshot();
        return {earnings:value.earned,payrollRefunds:value.refunds.length,receipts:value.accounting.receipts,refunds:value.accounting.refunds};
      });
      assert.equal(accounting.earnings,0);
      assert.equal(accounting.payrollRefunds,0);
      assert.deepEqual(accounting.receipts.map(row=>[row.orderId,row.amount]),[[saved.id,amount]]);
      assert.deepEqual(accounting.refunds.map(row=>[row.orderId,row.amount]),[[saved.id,amount]]);
      assert.deepEqual(writes,["POST /rest/v1/rpc/rabota_payroll_refund_v3"]);
      assert.equal(saved.paid,true);
      assert.equal(saved.payment_amount,amount);
    }finally{await s.close();}
  }
}

async function checkDraftAvailability(browser,kind){
  const fullDay="2026-12-06";
  const tariffDay="2026-12-07";
  const today={...ORDERS[0],appointment_time:"11:00:00",radiators:5,floor_loops:0};
  const next={...ORDERS[4],appointment_time:"11:00:00",radiators:5,floor_loops:0};
  const savedTariff=order(76,"Выезд с тарифом",tariffDay,"11:00:00","Записан",{travel_amount:2000});
  const rows=[today,next,ORDERS[7],ORDERS[8],
    order(77,"Длинный выезд",fullDay,"11:00:00","Записан",{radiators:15,floor_loops:2}),savedTariff];
  const device=devices[kind==="webkit"?"iPhone 13":"Pixel 7"];
  const s=await session(browser,"manager",device.viewport.width,{rows,device});
  try{
    const {page,writes}=s;
    await page.locator("#newOrderBtn").click();
    const strip=page.locator("#oaWeekStrip");
    const dateButton=(date,calendar=strip)=>calendar.locator(`[data-date="${date}"]`);
    const getLevels=(...dates)=>Promise.all(dates.map(async date=>
      (await dateButton(date).getAttribute("class")).match(/\boa-week-(free|light|full|completed)\b/)?.[1]));
    const slots=page.locator("#oaSlotSuggestions .oa-slot strong");
    const firstTime=()=>slots.first().textContent();
    const master=page.locator("#master");
    const address=page.locator("#clientAddress");
    const radiators=page.locator("#radiators");
    const floor=page.locator("#floorLoops");
    const travelAmount=page.locator("#orderTravelAmount");
    const travelTime=page.locator("#orderTravelTime");
    const time=page.locator("#orderTime");
    const timing=page.locator("#oaTimingSummary");
    const warning=page.locator("#oaTimeWarning");
    const stripGeometry=()=>strip.evaluate(node=>({width:node.firstElementChild.getBoundingClientRect().width,
      height:node.firstElementChild.getBoundingClientRect().height,scrollable:node.scrollWidth>node.clientWidth}));
    const before=await stripGeometry();
    const documentMarker=await page.evaluate(()=>{
      window.fixtureDraftDocument=crypto.randomUUID();
      return window.fixtureDraftDocument;
    });
    await master.fill("Рауль");
    await address.fill("Тестовая улица, 2");
    assert.deepEqual([await radiators.inputValue(),await floor.inputValue()],["0","0"],
      "the untouched quantities are actual zero values");
    const wash=page.locator("#price");
    await wash.fill("12000");
    await radiators.fill("2");
    for(const [fare,duration,arrival] of [[0,"40 мин","14:40"],[500,"1 ч","15:00"],
      [1000,"2 ч","16:00"],[2000,"3 ч","17:00"],[5000,"4 ч","18:00"]]){
      await travelAmount.fill(String(fare));
      assert.equal(await travelTime.textContent(),`Поездка · ${duration}`);
      assert.equal(await firstTime(),arrival,`exact arrival with the ${fare} ₽ tariff`);
      assert.equal(await wash.inputValue(),"12000","changing the road tariff keeps wash pricing");
    }
    const hintPosition=await travelTime.evaluate(hint=>{
      const field=document.getElementById("orderTravelAmount").getBoundingClientRect();
      const label=hint.getBoundingClientRect();
      return label.top>=field.bottom-1&&label.right>=field.left&&label.left<=field.right;
    });
    assert.equal(hintPosition,true,"the travel estimate appears directly below its amount field");
    await time.fill("18:00");
    assert.match(await timing.textContent(),/19:45/);
    assert.equal(await warning.isVisible(),false,"the longest tariff still allows an 18:00 arrival when work fits");
    await radiators.fill("3");
    assert.match(await timing.textContent(),/20:10/);
    assert.match(await warning.textContent(),/20:00/);
    await radiators.fill("1");
    await floor.fill("4");
    assert.match(await timing.textContent(),/20:00/);
    assert.equal(await warning.isVisible(),false,"arriving at 18:00 and finishing at 20:00 are both valid");
    await floor.fill("0");
    await radiators.fill("10");
    assert.deepEqual(await getLevels(TODAY,TOMORROW,EMPTY_DAY),["full","full","free"],
      "a draft tariff can exhaust two days without consuming travel time in an empty day");
    await travelAmount.fill("0");
    assert.deepEqual(await getLevels(TODAY,TOMORROW,EMPTY_DAY),["light","light","free"],
      "switching the draft tariff instantly reopens both days");
    await radiators.fill("0");
    await time.fill("");
    assert.deepEqual(await getLevels(TODAY,TOMORROW,EMPTY_DAY,CANCELLED_DAY,COMPLETED_DAY,fullDay),
      ["light","light","free","free","completed","full"],"general availability uses all dates and active orders only");
    await radiators.fill("17");
    assert.deepEqual(await getLevels(TODAY,TOMORROW,EMPTY_DAY),["full","full","free"],
      "typing only radiator quantity immediately repaints the selected and unselected dates");
    assert.equal(await floor.inputValue(),"0");
    await radiators.fill("0");
    await floor.fill("1");
    assert.equal(await firstTime(),"14:40","a floor-only order uses the default zero radiator count");
    await floor.fill("0");
    await radiators.fill("10");
    assert.equal(await firstTime(),"14:40");
    await floor.fill("2");
    assert.deepEqual(await getLevels(TODAY,TOMORROW,EMPTY_DAY),["full","full","free"],
      "two unselected-date colors and the selected date use the same request volume");
    await floor.fill("0");
    await travelAmount.fill("");
    await address.fill("село Гизель, 2");
    assert.equal(await travelTime.textContent(),"Поездка · 1 ч");
    assert.deepEqual(await getLevels(TODAY,TOMORROW),["full","full"],"out-of-town travel changes both dates");
    await page.locator("#oaToggle").click();
    const month=page.locator("#oaMonthGrid");
    await strip.evaluate(node=>{
      const december=node.querySelector('[data-date="2026-12-07"]');
      node.scrollLeft=december.offsetLeft-node.firstElementChild.offsetLeft;
    });
    await page.waitForFunction(()=>document.getElementById("oaWeekMonthLabel").textContent==="Декабрь 2026");
    assert.match(await dateButton(TOMORROW,month).getAttribute("class"),/\boa-full\b/);
    await address.fill("Тестовая улица, 2");
    assert.match(await dateButton(TOMORROW,month).getAttribute("class"),/\boa-light\b/);
    await master.fill("Другой мастер");
    assert.deepEqual(await getLevels(TODAY,TOMORROW),["free","free"],"master change recomputes both days");
    assert.equal(await firstTime(),"11:00");
    await master.fill("Рауль");
    assert.deepEqual(await stripGeometry(),before,"the date-cell geometry and horizontal scrolling are preserved");
    assert.equal(before.scrollable,true);
    await time.fill("14:10");
    assert.match(await warning.textContent(),/пересеч|дорог|занят/i);
    assert.equal(await firstTime(),"14:40");
    await slots.first().click();
    assert.equal(await time.inputValue(),"14:40");
    assert.match(await timing.textContent(),/5\s*ч\s*5\s*мин.*19:45/s);
    assert.equal(await warning.isVisible(),false);

    await dateButton(EMPTY_DAY).click();
    await slots.first().click();
    assert.match(await timing.textContent(),/16:05.*16:45/s,"work ends at 16:05 and city travel adds 40 minutes once");
    await radiators.fill("2");
    await time.fill("18:00");
    assert.match(await timing.textContent(),/19:45/);
    assert.equal(await warning.isVisible(),false);
    await radiators.fill("3");
    assert.match(await timing.textContent(),/20:10/);
    assert.match(await warning.textContent(),/20:00/);
    assert.equal(await firstTime(),"11:00");
    await radiators.fill("1");
    await floor.fill("4");
    assert.match(await timing.textContent(),/20:00/);
    assert.equal(await warning.isVisible(),false,"work may finish exactly at 20:00");
    await time.fill("18:01");
    assert.match(await warning.textContent(),/18:00/);
    await dateButton(COMPLETED_DAY).click();
    assert.deepEqual(await getLevels(COMPLETED_DAY),["completed"]);
    assert.equal(await firstTime(),"11:00","the grey day still offers a new appointment");
    await page.locator("#closeOrderBtn").click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});

    await cards(page).filter({hasText:today.name}).locator("button").first().click();
    await page.locator(".rd-order-dialog .action.edit").click();
    assert.deepEqual(await getLevels(TODAY,TOMORROW),["free","light"],"editing excludes only its original slot");
    assert.equal(await time.inputValue(),"11:00");
    assert.equal(await warning.isVisible(),false);
    await page.locator("#closeOrderBtn").click();
    await chooseDay(page,tariffDay);
    await cards(page).filter({hasText:savedTariff.name}).locator("button").first().click();
    await page.locator(".rd-order-dialog .action.edit").click();
    assert.equal(await travelAmount.inputValue(),"2000");
    assert.equal(await travelTime.textContent(),"Поездка · 3 ч");
    await travelAmount.fill("500");
    assert.equal(await travelTime.textContent(),"Поездка · 1 ч");
    await page.locator("#closeOrderBtn").click();
    await cards(page).filter({hasText:savedTariff.name}).locator("button").first().click();
    await page.locator(".rd-order-dialog .action.edit").click();
    assert.equal(await travelAmount.inputValue(),"2000","reopening keeps the stored tariff after discarding its edit");
    assert.equal(await travelTime.textContent(),"Поездка · 3 ч");
    assert.deepEqual(writes,[],"editing address, volume, master, travel tariff, and time performs no writes");
    assert.equal(await page.evaluate(()=>window.fixtureDraftDocument),documentMarker,"draft recalculation never reloads the document");
  }finally{await s.close();}
}

async function checkMidnightBooking(browser){
  const late=order(78,"Вечерний выезд",TODAY,"23:00:00","Записан",
    {radiators:10,floor_loops:0,paid:false});
  const fixture={rows:[ORDERS[0],late,ORDERS[4]],mockWhatsApp:true};
  const s=await session(browser,"master",390,fixture);
  try{
    const {page,writes}=s;
    await chooseDay(page,TOMORROW);
    await page.locator("#newOrderBtn").click();
    assert.equal(await page.locator("#orderDate").inputValue(),TOMORROW);
    const timeline=page.locator("#oaExistingBookings");
    assert.match(await timeline.innerText(),/1 декабря.*23:00–04:05.*Вечерний выезд/s);
    await page.locator("#clientName").fill("После полуночи");
    await page.locator("#clientPhone").fill("+79990000087");
    await page.locator("#clientSource").selectOption("unknown");
    await page.locator("#radiators").fill("2");
    await page.locator("#floorLoops").fill("0");
    await page.locator("#orderTime").fill("12:00");
    await page.locator('#orderForm button[type="submit"]').click();
    await page.locator("#formStatus").filter({hasText:"У этого мастера уже есть заказ на выбранное время"}).waitFor();
    assert.deepEqual(writes,[],"the exact duplicate remains blocked");
    await page.locator("#orderTime").fill("00:30");
    assert.match(await page.locator("#oaTimeWarning").textContent(),/пересеч|дорог|занят/i);
    await page.locator('#orderForm button[type="submit"]').click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.deepEqual(writes,["POST /rest/v1/rabota_orders"],"schedule estimates remain advisory");
    assert.equal(fixture.saved.appointment_time.slice(0,5),"00:30");
  }finally{await s.close();}
}

function archiveRows(count){
  return [ORDERS[0],...Array.from({length:count-1},(_,index)=>{
    const archivedAt=new Date(TODAY+"T00:00:00Z");
    archivedAt.setUTCDate(archivedAt.getUTCDate()-index-1);
    const status=index%41===0?"В работе":"Записан";
    return order(200+index,"Архивный клиент "+String(index+1).padStart(4,"0"),
      archivedAt.toISOString().slice(0,10),"13:00:00",status);
  })];
}

async function checkLargeOrderList(browser,kind){
  for(const role of ["owner","master"]){
    for(const count of [30,800]){
      const rows=archiveRows(count);
      const s=await session(browser,role,390,{rows});
      try{
        const {page,writes}=s;
        const pager=page.getByRole("navigation",{name:"Страницы заказов"});
        const sample=await page.evaluate(()=>{
          const start=performance.now();
          document.querySelector('#owViewSwitch [data-ow-mode="all"]').click();
          const list=document.getElementById("orders");
          return {ms:Math.round(performance.now()-start),nodes:list.querySelectorAll("*").length,
            cards:list.querySelectorAll(".master-schedule-card,.rd-list-row").length};
        });
        console.log("LIST",kind,role,count,JSON.stringify(sample));
        assert.equal(sample.cards,Math.min(count,40));
        assert.ok(sample.nodes<1600,"the list DOM stays within a single-page node budget");
        assert.match(await page.locator("#orderCount").innerText(),new RegExp("^"+count+" "));
        if(count===30){
          assert.equal(await pager.count(),0,"normal lists need no pagination");
          assert.match(await cards(page).last().innerText(),/Архивный клиент 0029/);
          continue;
        }
        assert.match(await pager.innerText(),/1 из 20/);
        const firstPage=await cards(page).evaluateAll(nodes=>nodes.map(row=>row.dataset.rdOrderId||row.dataset.orderId));
        if(role==="owner"){
          await cards(page).last().locator("button.rd-list-toggle").click();
          const dialog=page.locator(".rd-order-dialog");
          assert.equal(await dialog.locator(".rd-order-position").innerText(),"40/800");
          await dialog.getByRole("button",{name:"Следующий заказ"}).click();
          assert.equal(await dialog.locator(".rd-order-position").innerText(),"41/800");
          await dialog.getByRole("button",{name:"Закрыть заказ"}).click();
          assert.equal(await cards(page).first().locator("button").evaluate(node=>node===document.activeElement),true);
        }else await pager.getByRole("button",{name:"Далее"}).click();
        assert.match(await pager.innerText(),/2 из 20/);
        const secondPage=await cards(page).evaluateAll(nodes=>nodes.map(row=>row.dataset.rdOrderId||row.dataset.orderId));
        assert.equal(secondPage.length,40);
        assert.ok(secondPage.every(id=>!firstPage.includes(id)),"pages do not repeat orders");
        await chooseMode(page,"calendar");
        assert.equal(await cards(page).count(),1,"the focused calendar day still shows its appointments");
        await chooseMode(page,"all");
        assert.match(await pager.innerText(),/2 из 20/);
        const workspace=page.locator("#appScreen");
        await workspace.evaluate(node=>node.scrollTop=240);
        const nav=role==="owner"?"#rdMobileNav":"#mwMasterNav";
        const destination=role==="owner"?'[data-page="reports"]':'[data-mw-page="reports"]';
        const ordersButton=role==="owner"?'[data-page="orders"]':'[data-mw-page="orders"]';
        await page.locator(nav).locator(destination).click();
        await page.locator(nav).locator(ordersButton).click();
        assert.match(await pager.innerText(),/2 из 20/);
        await page.waitForFunction(()=>Math.abs(document.getElementById("appScreen").scrollTop-240)<=1);
        await page.locator("#owSearchToggle").click();
        await page.locator("#owSearchInput").fill(rows.at(-1).name);
        assert.equal(await cards(page).count(),1,"search includes records beyond the current page");
        assert.match(await cards(page).innerText(),/Архивный клиент 0799/);
        await page.locator("#owSearchClose").click();
        assert.match(await pager.innerText(),/2 из 20/);
        await page.locator("#owFilterToggle").click();
        await page.locator("#owFilterStatus").selectOption("В работе");
        await page.locator("#owFilterApply").click();
        assert.equal(await cards(page).count(),20,"filter includes matching records from every page");
        assert.equal(await pager.count(),0);
        assert.equal(await page.evaluate(id=>window.__rdOrdersWorkspace.show({orderId:id}),rows.at(-1).id),true);
        const details=page.locator(role==="owner"?".rd-order-dialog":".master-order-sheet");
        assert.match(await details.innerText(),/Архивный клиент 0799/);
        assert.match(await pager.innerText(),/20 из 20/);
        assert.deepEqual(writes,[]);
      }finally{await s.close();}
    }
  }
}

(async () => {
  const kind = process.env.TEST_BROWSER || "chromium";
  const browser = await (kind === "webkit" ? webkit : chromium).launch({
    executablePath: process.env.TEST_BROWSER_PATH || process.env.CHROMIUM_PATH || undefined,
    args: kind === "chromium" ? ["--no-sandbox"] : [],
  });
  try {
    await checkLocalSky(browser);
    console.log("PASS", kind, "local winter light preserves the chosen day with motion disabled");
    await checkDraftAvailability(browser,kind);
    console.log("PASS",kind,"mobile draft recalculates every date and offers exact booking times without writes");
    const roles = process.env.RABOTA_TEST_ROLES?.split(",") || ["owner", "manager", "master"];
    const widths = process.env.RABOTA_TEST_WIDTHS?.split(",").map(Number) || [320, 375, 390, 430, 1024];
    for (const role of roles) {
      await checkOrderSources(browser,role,kind);
      console.log("PASS",kind,role,"order sources, long addresses and history");
      for (const width of widths) {
        const s = await session(browser, role, width);
        try {
          await checkGeometry(s);
          if (width === 390) await checkInteraction(s);
        } catch (error) {
          await capture(s.page, role + "-" + width + "-failed").catch(() => {});
          throw error;
        } finally {
          await s.close();
        }
        console.log("PASS", kind, role, width, width === 390 ? "full workflow" : "responsive smoke");
      }
    }
    await checkSavedOrderAfterReconnect(browser);
    console.log("PASS", kind, "confirmed save, failed refresh and reconnect");
    await checkStaleOrderEdit(browser);
    console.log("PASS",kind,"disjoint order edits merge and the overlapping field requires a choice");
    for(const status of ["Записан","Отменён"])await checkLostCreateResponse(browser,status);
    console.log("PASS",kind,"lost active and cancelled create responses recover without a duplicate");
    await checkCreateWithoutStorage(browser);
    await checkIndependentOrderTabs(browser);
    await checkSeparateOrderInSameTab(browser);
    console.log("PASS",kind,"order writes require tab storage and fresh orders use separate intents after explicit choice");
    await checkOrderDraftHistory(browser);
    console.log("PASS",kind,"browser Back closes the open order draft without writing");
    await checkActivatedPaymentAndRefund(browser);
    console.log("PASS",kind,"active payroll full payment and audited refund");
    await checkNonPayrollRefunds(browser);
    console.log("PASS",kind,"verified full refunds for other masters and unassigned orders");
    await checkMidnightBooking(browser);
    console.log("PASS",kind,"master scheduling warns across midnight without overriding the exact-slot guard");
    await checkLargeOrderList(browser,kind);
    console.log("PASS",kind,"bounded order rendering at 30 and 800 rows");
    for (const role of roles) {
      await checkDialogsCloseOnExpiredSession(browser, role);
      console.log("PASS", kind, role, "private dialogs close on expired session");
    }
    console.log("Passed unified orders: Moscow startup, roles, dates, history, search, filters, original dialogs and draft cancellation");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
