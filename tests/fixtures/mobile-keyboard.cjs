"use strict";
const assert = require("node:assert/strict");

// Model iOS, which can pan and shrink visualViewport without resizing the page.
async function setVisualViewport(page, geometry) {
  await page.evaluate(values => {
    const viewport = window.visualViewport;
    for (const key of ["offsetTop", "height", "scale"]) {
      if (values) Object.defineProperty(viewport, key, {value: values[key], configurable: true});
      else delete viewport[key];
    }
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, geometry);
}

async function assertKeyboardField(field) {
  const state = await field.evaluate(node => {
    const {offsetTop, height} = window.visualViewport;
    const rect = node.getBoundingClientRect();
    const app = document.getElementById("appScreen").getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      name: node.id || node.placeholder,
      dock: [...document.querySelectorAll("#mwMasterNav, #rdMobileNav")].some(nav => nav.getClientRects().length),
      gap: Math.round(offsetTop + height - app.bottom),
      focused: document.activeElement === node,
      visible: rect.top >= offsetTop - 1 && rect.bottom <= offsetTop + height + 1 &&
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === node,
      border: [style.borderTopStyle, style.borderTopColor],
      width: parseFloat(style.borderTopWidth),
      density: window.devicePixelRatio,
      rings: [style.outlineStyle, style.boxShadow],
    };
  });
  assert.equal(state.dock, false, state.name + ": keyboard hides navigation");
  assert.ok(Math.abs(state.gap) <= 1, state.name + ": no dock-sized gap below the workspace");
  assert.ok(state.focused && state.visible, state.name + ": focused field stays visible and tappable");
  // WebKit snaps 1 CSS px down to whole physical pixels (Pixel 7 DPR 2.625).
  const snapped = Math.floor(state.density) / state.density;
  assert.ok(state.width === 1 || Math.abs(state.width - snapped) < 0.001,
    state.name + ": expected a 1px border at DPR " + state.density + ", got " + state.width);
  assert.deepEqual(state.border, ["solid", "rgb(70, 86, 245)"], state.name + ": a single thin focus line");
  assert.deepEqual(state.rings, ["none", "none"], state.name + ": no second focus ring");
}

async function checkFieldKeyboard(field, edit) {
  const page = field.page();
  const dock = page.locator("#rdMobileNav:visible, #mwMasterNav:visible");
  await field.focus();
  assert.equal(await dock.count(), 1, "focus without a software keyboard keeps navigation");
  const height = Math.min(390, page.viewportSize().height - 160);
  await setVisualViewport(page, {offsetTop: 28, height, scale: 1});
  try {
    await assertKeyboardField(field);
    if (edit) await edit();
  } finally {
    await setVisualViewport(page, null);
  }
  assert.equal(await dock.count(), 1, "navigation returns when the viewport recovers");
}

module.exports = {setVisualViewport, assertKeyboardField, checkFieldKeyboard};
