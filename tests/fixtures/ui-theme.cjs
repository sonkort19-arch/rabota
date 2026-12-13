"use strict";
const assert = require("node:assert/strict");

// Inspect the rendered controls in the existing navigation fixture, after each
// module's own styles and responsive overrides have taken effect.
async function assertUiTheme(page, role, view) {
  const master = role === "master";
  const samples = {
    home: [["#rdHome .rd-home-control-copy strong", 15, 750], ["#rdHome .rd-home-control-copy span", 12]],
    orders: [["#listTitle", 16, 750], [master ? "#orders .master-schedule-name" : "#orders .rd-list-name", 15, 750]],
    clients: [["#rdClientsList .rd-client > strong", 15, 750], ["#rdClientToolbar .rd-client-new", 14]],
    expenses: [["#exHistoryTitle", 16, 750], [".ex-filter", 14], [".ex-summary-top", 12]],
    growth: [["#gwLoadStatus", 14], [".gw-hero-caption", 12]],
    settings: [[".settings-group-title", 16, 750], [".settings-row-copy strong", 15, 750], [".settings-row-description", 12]],
    reports: master
      ? [["#mwMasterReports .mw-entry-copy strong", 15, 750], ["#mwMasterReports .mw-entry-copy small", 12]]
      : [[".rd-report-section-title", 16, 750], [".rd-report-item-label", 15, 750]],
    // The navigation fixture deliberately holds the master's payroll request.
    payments: [["#mwMasterPayments .mw-finance-status", 12]],
    salary: master
      ? [["#mwMasterSalary .fp-data-status", 12]]
      : [["#rdManagerSalary .fp-history-title h3", 16, 750], ["#rdManagerSalary .fp-balance-scope", 12]],
  };
  if (!master) samples.orders.push(["#newOrderBtn", 14]);
  const tabs = {
    orders: "#owViewSwitch", clients: "#rdClientTabs", growth: ".gw-tabs",
    finance: ".rf-navigation", expenses: ".rf-navigation", profit: ".pr-tabs",
    salary: master ? null : "#rdManagerSalary .fp-subtabs",
  }[view];
  if (tabs) await page.locator(tabs + ":visible").first().waitFor();

  const errors = await page.evaluate(({ samples, tabs }) => {
    const errors = [];
    const visible = selector => [...document.querySelectorAll(selector)].find(el => el.getClientRects().length);
    const family = getComputedStyle(document.body).fontFamily;
    function check(el, selector, size, weight) {
      if (!el) return errors.push(selector + " missing");
      const style = getComputedStyle(el);
      if (Math.abs(parseFloat(style.fontSize) - size) > 0.05 || (weight && Number(style.fontWeight) !== weight))
        errors.push(selector + " has " + style.fontSize + "/" + style.fontWeight + ", expected " + size + "px/" + (weight || "any"));
      if (style.fontFamily !== family) errors.push(selector + " uses " + style.fontFamily);
    }
    for (const [selector, size, weight] of samples) check(visible(selector), selector, size, weight);
    if (tabs) {
      const strip = visible(tabs);
      const buttons = [...strip.querySelectorAll(":scope > button")];
      const active = buttons.filter(el => el.matches('[aria-selected="true"],[aria-pressed="true"],[aria-current="page"]'));
      const gradient = el => {
        const layer = getComputedStyle(el, "::before");
        return layer.content !== "none" && layer.backgroundImage.includes("linear-gradient");
      };
      if (buttons.length < 2 || active.length !== 1 || !gradient(strip) || !gradient(active[0]) ||
          buttons.some(button => button !== active[0] && gradient(button)))
        errors.push(tabs + " needs a visible track and one highlighted selection");
      const size = Math.max(12, Math.min(14, innerWidth * 0.035));
      for (const button of buttons) {
        check(button, tabs + " button", size, 750);
        if (button.getBoundingClientRect().height < 44) errors.push(tabs + " touch target below 44px");
      }
    }
    return errors;
  }, { samples: samples[view] || [], tabs });
  assert.deepEqual(errors, [], role + " " + view + " at " + page.viewportSize().width + "px");
}

module.exports = { assertUiTheme };
