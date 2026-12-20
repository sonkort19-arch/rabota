"use strict";

// Each employee has an independent browser context. Only the RPC fixture is shared.
const assert = require("node:assert/strict");
const path = require("node:path");
const {chromium, webkit} = require("playwright");
const {fixture, assertDock, assertHeaderLayout} = require("./module-navigation-browser.cjs");
const root = path.resolve(__dirname, "..");
const origin = "https://crm.test";
const first = {id:"20000000-0000-4000-8000-000000000001", name:"Анна & Олег", phone:"8 (900) 123-45-67",
  time:"11:05", version:"2026-12-13T08:00:00.123456+00:00"};
const second = {id:"20000000-0000-4000-8000-000000000002", name:"Александра " + "Иванова".repeat(7),
  phone:"+7 900 222-33-44", time:"17:30", version:"2026-12-13T08:30:00+00:00"};

async function employee(browser, role, width, db) {
  const f = await fixture(browser, root, width, role, {touch:width < 700});
  const {page} = f;
  const tab = page.locator('[data-page="reminders"]:visible,[data-mw-page="reminders"]:visible');
  const panel = page.locator("#rdReminders");
  const badge = tab.locator(".rd-reminder-badge");
  const rows = panel.locator(".rd-reminder-row");
  const context = page.context();
  const dialogs = [], drafts = [];
  page.on("dialog", dialog => { dialogs.push(dialog.type()); return dialog.dismiss(); });
  // Catch actual navigation, including the first request of a new window. Never contact WhatsApp.
  await context.route("https://wa.me/**", route => {
    drafts.push(new URL(route.request().url()));
    return route.fulfill({status:204});
  });
  await page.route("**/rpc/rabota_reminders", route => {
    assert.equal(route.request().method(), "GET");
    assert.equal(route.request().headers().authorization, "Bearer fixture-access");
    db.reads.add(role);
    return route.fulfill({json:db.snapshot});
  });
  await page.route("**/rpc/rabota_handle_reminder", async route => {
    const request = route.request();
    assert.equal(request.method(), "POST");
    assert.equal(request.headers().authorization, "Bearer fixture-access");
    const payload = request.postDataJSON();
    db.writes.push({role, payload});
    await db.hold?.promise;
    db.snapshot.pending = db.snapshot.pending.filter(row => row.id !== payload.p_order_id);
    if (db.loseResponse) {
      db.loseResponse = false;
      return route.abort("connectionreset");
    }
    return route.fulfill({json:true});
  });
  if (role === "helper") {
    await page.route("**/rpc/rabota_helper_access_v1", route => route.fulfill({
      json:{employee_id:"fixture-helper", hidden_modules:["salary"]},
    }));
  }
  async function checkNames(expected) {
    // WebKit adds line breaks between flex items, including an icon-only button.
    // Check the raw content first so a trailing character in the name cannot be hidden.
    assert.deepEqual(await rows.allTextContents(), expected);
    const displayed = await rows.allInnerTexts();
    assert.deepEqual(browser.browserType().name() === "webkit" ? displayed.map(text => text.trimEnd()) : displayed, expected);
  }
  async function open() {
    await page.goto(origin);
    await badge.filter({hasText:/^2$/}).waitFor();
    if (width < 700) {
      const dock = await assertDock(page, role, "orders");
      assert.equal(dock.buttons[role==="master"?4:5].key, "reminders");
      await tab.scrollIntoViewIfNeeded();
    }
    const [red, green, blue] = await badge.evaluate(n => getComputedStyle(n).backgroundColor.match(/\d+/g).map(Number));
    assert.ok(red > green && red > blue, "pending badge must be red");
    assert.ok(await badge.evaluate(node => {
      const {x,y,width,height} = node.getBoundingClientRect();
      return node.closest("button").contains(document.elementFromPoint(x + width/2, y + height/2));
    }), "rounded navigation edge must not clip the badge");
    await tab.click();
    await rows.nth(1).waitFor();
    await assertHeaderLayout(page, "reminders");
    if (width < 700) await assertDock(page, role, "reminders");
    await checkNames([first.name, second.name]);
    assert.match(await panel.locator(".rd-reminder-count").innerText(), /2/);
    assert.equal(await panel.locator("input,select,[role=tab],time").count(), 0);
    assert.equal(await panel.locator("button:visible,a:visible").count(), 2);
    assert.equal(await panel.evaluate(n => n.scrollWidth <= n.clientWidth + 1), true);
    for (const row of await rows.all()) {
      const wa = row.locator(".rd-reminder-wa");
      const box = await wa.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 1);
      assert.equal(await wa.locator("svg").isVisible(), true);
    }
  }
  async function click(order, number) {
    const [request, draft] = await Promise.all([
      page.waitForRequest("**/rpc/rabota_handle_reminder"),
      context.waitForEvent("request", {predicate:r => r.url().startsWith("https://wa.me/"), timeout:5000}),
      rows.filter({hasText:order.name}).locator(".rd-reminder-wa").click(),
    ]);
    assert.deepEqual(request.postDataJSON(), {p_order_id:order.id, p_version:order.version});
    const url = new URL(draft.url());
    assert.equal(url.pathname, "/" + number);
    const service = order.serviceType === "diagnostic" ? "диагностика" : "промывка";
    assert.equal(url.searchParams.get("text"), order.name + ", здравствуйте! Напоминаем, что завтра в " +
      order.time + " у вас запланирована " + service + " системы отопления. С уважением, МоБаТеК");
    assert.deepEqual(dialogs, []);
    assert.equal(await page.locator("dialog[open]:visible,[role=dialog]:visible").count(), 0);
    return request;
  }
  async function refresh() {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  }
  async function done() {
    await panel.getByText("Все напоминания обработаны", {exact:true}).waitFor();
    const mark = panel.locator(".rd-reminder-done svg");
    await mark.waitFor();
    const [red, green, blue] = await mark.evaluate(n => getComputedStyle(n).color.match(/\d+/g).map(Number));
    assert.ok(green > red && green > blue, "all done check must be green");
    assert.equal(await rows.count(), 0);
    assert.equal(await badge.isVisible(), false);
  }
  return {...f, panel, badge, rows, tab, open, click, refresh, done, drafts, checkNames};
}

async function run(browser) {
  const db = {snapshot:{total:2, pending:[first, second]}, reads:new Set(), writes:[]};
  const staff = await Promise.all([["owner",320], ["manager",390], ["master",430], ["owner",1280], ["helper",375]]
    .map(([role, width]) => employee(browser, role, width, db)));
  const [owner, manager, master, desktop, helper] = staff;
  try {
    await helper.page.goto(origin + "/?view=reminders");
    await helper.page.locator("#helperScreen .rd-helper-nav").waitFor();
    assert.equal(await helper.tab.count(), 0);
    assert.equal(await helper.panel.isVisible(), false);
    await Promise.all([owner.open(), manager.open(), master.open(), desktop.open()]);
    assert.deepEqual(db.reads, new Set(["owner","manager","master"]));

    // Keep the write blocked until the author sees the optimistic result.
    db.hold = Promise.withResolvers();
    const request = await master.click(first, "79001234567");
    await master.checkNames([second.name]);
    assert.equal(await master.badge.innerText(), "1");
    assert.equal(await owner.rows.count(), 2);
    db.hold.resolve();
    await request.response();
    await manager.refresh();
    // The owner page stays open without any action, including a manual refresh.
    for (const client of [manager, owner]) {
      await client.badge.filter({hasText:/^1$/}).waitFor({timeout:12000});
      await client.checkNames([second.name]);
      assert.match(await client.panel.locator(".rd-reminder-count").innerText(), /2/);
    }

    // Server reports a new time for the first order and removal of the second.
    const moved = {...first, serviceType:"diagnostic", time:"15:45", version:"2026-12-13T09:00:00+00:00"};
    db.snapshot = {total:1, pending:[moved]};
    await manager.refresh();
    await manager.rows.getByText(first.name, {exact:true}).waitFor();
    assert.equal(await manager.rows.count(), 1);
    await (await manager.click(moved, "79001234567")).response();
    await manager.done();
    await master.refresh();
    await master.done();

    db.snapshot = {total:0, pending:[]};
    await desktop.refresh();
    await desktop.panel.getByText("На завтра нет заказов", {exact:true}).waitFor();
    assert.equal(await desktop.panel.locator(".rd-reminder-done").count(), 0);
    assert.equal(await desktop.badge.isVisible(), false);
    db.snapshot = {total:1, pending:[second]};
    await desktop.refresh();
    await desktop.rows.getByText(second.name, {exact:true}).waitFor();
    assert.equal(await desktop.badge.innerText(), "1");
    // The database has committed, but the client never receives the first response.
    db.loseResponse = true;
    await Promise.all([
      desktop.page.waitForResponse("**/rpc/rabota_handle_reminder"),
      desktop.click(second, "79002223344"),
    ]);
    await desktop.done();
    assert.deepEqual(db.writes.map(w => w.role), ["master","manager","owner","owner"]);
    assert.deepEqual(db.writes[2], db.writes[3], "a retry preserves both the ID and the original revision");
    assert.deepEqual(staff.map(session => session.drafts.length), [0,1,1,1,0]);
    // A late response cannot restore names or the badge after a cross-tab sign-out.
    db.snapshot={total:1,pending:[first]};
    await manager.refresh();
    await manager.rows.getByText(first.name,{exact:true}).waitFor();
    const read=Promise.withResolvers(), release=Promise.withResolvers();
    await manager.page.route("**/rpc/rabota_reminders",async route=>{
      read.resolve();
      await release.promise;
      await route.fulfill({json:db.snapshot});
    });
    try {
      await manager.refresh();
      await read.promise;
      await manager.page.evaluate(()=>{
        localStorage.removeItem("rabota-auth-session-v1");
        window.dispatchEvent(new StorageEvent("storage",{key:"rabota-auth-session-v1"}));
      });
    } finally {release.resolve();}
    await manager.page.locator("#loginScreen").waitFor();
    assert.equal(await manager.rows.count(),0);
    assert.equal(await manager.page.locator(".rd-reminder-badge").count(),0);
    for (const session of staff) assert.deepEqual(session.writes, [], "no changes to unrelated tables");
  } finally {
    db.hold?.resolve();
    await Promise.all(staff.map(s => s.close()));
  }
}

(async () => {
  const engine = process.env.TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch({executablePath:process.env.TEST_BROWSER_PATH || undefined});
  try {
    await run(browser);
    console.log("PASS", engine.name(), "shared reminders, WhatsApp drafts, roles and layout at 320–1280 px");
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
