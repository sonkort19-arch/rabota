/* Keep an open report in sync with the Moscow calendar, assignments and access.
 * The CRM fixture intercepts every request. No real accounts or services. */
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, webkit } = require("playwright");
const { fixture } = require("./module-navigation-browser.cjs");

const root = path.resolve(__dirname, "..");
const sunday = Date.parse("2026-12-13T20:59:30Z"); // 23:59:30 in Moscow.
const reportUrl = /\/rest\/v1\/rpc\/rabota_order_sources_v1(?:\?|$)/;

async function check(browser, role) {
  const hiddenModules = [], shownModules = role === "manager" ? ["reports"] : [];
  const { page, close, writes } = await fixture(browser, root, 390, role, { hiddenModules, shownModules });
  const order = {
    id: "fixture-sync", name: "Тестовый заказ", status: "Записан", price: 1000,
    assigned_user_id: "fixture-master", master: "Рауль", created_by: "fixture-manager",
    appointment_date: "2026-12-13", appointment_time: "14:30:00", client_source: "avito",
    created_at: "2026-12-13T10:00:00Z", updated_at: "2026-12-13T15:00:00Z"
  };
  const orders = [order];
  let reportReads = 0, payrollErrors = 0, hold = false, release;
  const gate = new Promise(resolve => { release = resolve; });
  const panel = page.locator(".of-report:visible");
  const count = panel.locator('[data-metric="count"] dd');
  // Run the same poll used by the 30s interval, without the separate foreground refresh.
  async function poll(minutes) {
    await page.clock.setFixedTime(new Date(sunday + minutes * 60000));
    await page.evaluate(async () => {
      await backgroundSync;
      syncInBackground({ immediate: true });
      await backgroundSync;
    });
  }
  try {
    await page.clock.setFixedTime(new Date(sunday));
    await page.route(/\/rest\/v1\/rabota_orders(?:\?|$)/, route => {
      assert.equal(route.request().method(), "GET");
      const select = new URL(route.request().url()).searchParams.get("select");
      return route.fulfill({ json: select === "id,updated_at"
        ? orders.map(({ id, updated_at }) => ({ id, updated_at })) : orders });
    });
    await page.route(reportUrl, async route => {
      assert.equal(route.request().method(), "GET");
      reportReads++;
      const rows = orders.map(({ id, client_source, created_at, status, cancelled_at = null }) =>
        ({ id, client_source, created_at, status, cancelled_at, paid_at: null, amount: null }));
      if (hold) await gate;
      return route.fulfill({ json: { user_id: "fixture-" + role, role, orders: rows } });
    });
    await page.goto("https://crm.test/?view=reports");
    await page.locator("#appScreen").waitFor();
    if (role === "master") await page.locator('#mwMasterNav [data-mw-page="reports"]').click();
    await page.getByRole("button", { name: /^Откуда узнали/ }).click();
    assert.equal(await count.textContent(), "1");
    const revision = await page.evaluate(() => window.__rdOrdersRevision);
    await poll(1);
    assert.equal(await page.evaluate(() => window.__rdOrdersRevision), revision);
    assert.equal(await count.textContent(), "0", "the previous week's order is no longer in scope");
    assert.equal(await panel.locator(".of-caption").innerText(), "14–20 декабря 2026");
    assert.equal(reportReads, 1, "the calendar change needs no new source data");

    if (role === "master") {
      await panel.locator(".of-period").click();
      await panel.locator('[data-period="all"]').click();
      await panel.locator('.of-row[data-source="avito"]').click();
      await panel.locator('.of-order[data-id="fixture-sync"]').waitFor();
      await page.route(/\/rest\/v1\/rpc\/rabota_payroll_snapshot_v3(?:\?|$)/, route => {
        payrollErrors++;
        return route.fulfill({ status: 503, json: { message: "Synthetic maintenance" } });
      });
      await poll(2);
      assert.equal(await page.evaluate(() => window.__rdFinanceStatus().stale), true);
      orders.length = 0; // Reassigned to a different master.
      await poll(3);
      assert.equal(payrollErrors, 2, "the same financial error occurred on both reads");
      await panel.getByText("Нет заказов за выбранный период.").waitFor();
      assert.equal(await panel.locator(".of-order").count(), 0);
      assert.doesNotMatch(await panel.innerText(), /Тестовый заказ/);
      assert.equal(await panel.locator('[data-period="all"]').getAttribute("aria-pressed"), "true");
      orders.push(order);
    } else {
      // The order was created last week but cancelled this week.
      order.status = "Отменён";
      order.cancelled_at = order.updated_at = "2026-12-13T21:01:00Z";
      await poll(2);
      await panel.locator(".of-cancel strong").filter({ hasText: /^1$/ }).waitFor();
      assert.equal(await count.textContent(), "0");
    }

    // Revoking access must also dismiss any open date selector.
    await panel.locator(".of-period").click();
    await panel.locator('[data-period="custom"]').click();
    await panel.locator(".of-calendar[open]").waitFor();

    // Let a valid response arrive only after access has been removed.
    hold = true;
    order.updated_at = "2026-12-13T21:03:00Z";
    const pending = page.waitForRequest(reportUrl);
    await poll(4);
    await pending;
    if (role === "owner") {
      await page.evaluate(() => {
        const key = "rabota-auth-session-v1";
        localStorage.removeItem(key);
        window.dispatchEvent(new StorageEvent("storage", { key }));
      });
      await page.locator("#loginScreen").waitFor();
    } else {
      if (role === "manager") shownModules.length = 0;
      else hiddenModules.push("orders");
      await poll(5);
    }
    assert.equal(await panel.count(), 0);
    assert.equal(await page.locator(".of-calendar[open]").count(), 0);
    const late = page.waitForResponse(reportUrl);
    release();
    await (await late).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(".of-row,.of-order,.of-summary,.of-review").count(), 0);
    const reads = reportReads;
    await assert.rejects(() => page.evaluate(() => window.__rdReadOrderSources()), /Нет доступа/);
    assert.equal(reportReads, reads, "no new report request after revocation");
    assert.deepEqual(writes, []);
    console.log("PASS", role, "Moscow week, order updates and late response after access removal");
  } finally {
    release();
    await close();
  }
}

async function main() {
  const engine = process.env.TEST_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch({ executablePath: process.env.TEST_BROWSER_PATH || undefined });
  try {
    for (const role of ["owner", "manager", "master"]) await check(browser, role);
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
