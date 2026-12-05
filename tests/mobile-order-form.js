/* Read-only regression checks for the iPhone order sheet.
   Run: node tests/mobile-order-form.js
   No credentials, browsers, network or Supabase requests. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "mobile-order-form.css"), "utf8");
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(match => match[1])
  .find(source => source.includes('form.addEventListener("invalid"'));
assert(script, "inline app script must exist");
assert.doesNotThrow(() => new Function(script), "inline script must parse");
assert(/<link rel="stylesheet" href="\/mobile-order-form\.css(?:\?[^"]*)?">/.test(html), "order form CSS must be linked");
assert.equal((html.match(/class="order-submit-bar"/g) || []).length, 1, "one order save bar");
assert.equal((html.match(/id="formStatus"/g) || []).length, 1, "one status live region");
assert(html.includes('form.addEventListener("invalid"'), "required field feedback");
assert(/if\(orderSaving(?:\|\|[^)]*)?\)return;/.test(script), "no concurrent submissions");
assert(script.includes('saveBtn.textContent="Сохраняем…"'), "immediate busy feedback");
assert(script.includes('saveBtn.textContent="Сохранить заказ"'), "label reset after save");
assert(script.includes('(pointer: coarse)'), "no automatic keyboard on touchscreen");
assert(css.includes("overflow-x: hidden"), "sheet must not scroll horizontally");
assert(css.includes("overflow-y: auto"), "sheet must still scroll vertically");
assert(css.includes("touch-action: pan-x pan-y pinch-zoom"), "vertical gestures and the nested horizontal strip remain available");
assert(css.includes("grid-template-columns: repeat(2, minmax(0, 1fr))"), "narrow grid min-width fix");
assert(/#orderForm \.order-submit-bar\s*\{[^}]*flex:\s*0 0 auto/s.test(css), "save panel stays outside scrolling form body");
console.log("Mobile order form regression checks: PASS");
