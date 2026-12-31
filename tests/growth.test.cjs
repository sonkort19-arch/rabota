"use strict";
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "../growth.js"), "utf8");
const revision = "2027-01-03T08:00:00Z";
const owner = "synthetic-owner";

class Element {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.events = {};
    this.classList = { toggle() {} };
    this.value = "";
  }
  get firstChild() { return this.children[0]; }
  get textContent() { return (this.text || "") + this.children.map(node => node.textContent).join(" "); }
  set textContent(value) { this.text = value; this.children = []; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.text = ""; this.children = children; }
  before(node) { this.insertedBefore = node; }
  addEventListener(event, callback) { this.events[event] = callback; }
  setAttribute(key, value) { this.attributes[key] = value; }
}

const date = "2027-01-03";
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [date + "T17:00:00Z"])); }
  static now() { return new Clock().getTime(); }
}
const record = (id, kind, title, start_on, end_on = start_on, fields = {}) => ({
  id, kind, title, start_on, end_on, owner_id: owner, updated_at: revision,
  sort_order: 0, completed: false, ...fields
});

function fixture(initial) {
  let items = initial;
  const reads = [];
  const writes = [];
  const ids = ["gwTarget", "gwYearMeta", "gwLoadStatus", "gwRetry", "gwLoad", "gwContent", "gwNotice"];
  const nodes = Object.fromEntries(ids.map(id => ["#" + id, new Element()]));
  const tabs = Object.fromEntries(["day", "week", "month", "year"].map(period => {
    const tab = new Element();
    tab.dataset.period = period;
    return [period, tab];
  }));
  const root = {
    querySelector: selector => nodes[selector],
    querySelectorAll: selector => selector === "[data-period]" ? Object.values(tabs) : []
  };
  const dbRequest = async (path, method, body) => {
    const params = new URL(path, "https://supabase.test/").searchParams;
    assert.equal(params.get("owner_id"), "eq." + owner);
    if (method === "GET") {
      reads.push(params);
      const minId = params.get("id")?.slice(3) || "";
      return items.filter(item => item.id > minId).sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, Number(params.get("limit"))).map(item => ({ ...item }));
    }
    writes.push({params, body});
    const item = items.find(row => "eq." + row.id === params.get("id"));
    if (!item || "eq." + item.updated_at !== params.get("updated_at")) return [];
    Object.assign(item, body);
    return [{ ...item }];
  };
  const window = {};
  runInNewContext(source, { window, document: { createElement: () => new Element() }, Date: Clock });
  const model = window.__rdCreateGrowth({ root, dbRequest, scrollToTop() {} });
  const content = nodes["#gwContent"];
  const filter = content.insertedBefore.children[0].children[0].children[0];
  const descendants = node => [node, ...node.children.flatMap(descendants)];
  return {
    model, content, reads, writes, nodes,
    setItems(rows) { items = rows; },
    selectTab(period) { tabs[period].events.click(); },
    status(value) { filter.value = value; filter.events.change(); },
    checkbox: label => descendants(content).find(node => node.attributes["aria-label"] === label)
  };
}

test("a swipe only borrows a loaded plan belonging to the active owner", async () => {
  const {model,reads} = fixture([]);
  assert.equal(model.canPreview(owner),false);
  await model.open(owner);
  assert.equal(model.canPreview(owner),true);
  assert.equal(model.canPreview("different-owner"),false);
  model.reset();
  assert.equal(model.canPreview(owner),false);
  assert.equal(reads.length,1);
});

test("MOBA distinguishes unfinished, finished and overdue work across periods", async () => {
  const f = fixture([
    record("1", "day", "Открытая задача", date),
    record("2", "day", "Завершённая задача", date, date, {completed:true}),
    record("3", "week", "Давняя задача", "2026-01-05", "2026-01-11"),
    record("4", "week", "Текущая неделя", "2026-12-28", date)
  ]);
  await f.model.open(owner);
  assert.match(f.content.textContent, /Открытая задача/);
  f.status("complete");
  assert.match(f.content.textContent, /Завершённая задача/);
  assert.doesNotMatch(f.content.textContent, /Открытая задача/);
  f.status("overdue");
  assert.match(f.content.textContent, /Давняя задача/);
  assert.doesNotMatch(f.content.textContent, /Текущая неделя|Завершённая задача/);
  f.status("all");
  f.selectTab("week");
  assert.match(f.content.textContent, /Текущая неделя/);
  assert.equal(f.writes.length, 0);
});

test("MOBA displays stored goals for any plan year and reads every page", async () => {
  const history = Array.from({ length: 500 }, (_, index) =>
    record(String(index).padStart(3, "0"), "day", "Историческая задача", "2019-01-01", "2019-01-01", {completed:true}));
  const f = fixture([
    ...history,
    record("y", "year", "Годовой ориентир", "2028-01-01", "2028-12-31", {target_rub:123000}),
    record("m1", "month", "Первый этап", "2028-01-01", "2028-01-31", {completed:true}),
    record("m2", "month", "Второй этап", "2028-02-01", "2028-02-29")
  ]);
  await f.model.open(owner);
  f.selectTab("year");
  assert.equal(f.reads.length, 2);
  assert.equal(f.reads[1].get("id"), "gt.499");
  assert.match(f.content.textContent, /План на 2028 год/);
  assert.match(f.content.textContent, /Годовой ориентир.*Первый этап.*Второй этап/);
  assert.match(f.nodes["#gwYearMeta"].textContent, /Выполнено 1 из 2/);
  const meter = f.nodes["#gwYearMeta"].children[1];
  assert.equal(meter.value, 1);
  assert.equal(meter.max, 2);
});

test("MOBA reconciles a completion conflict without repeating a write", async () => {
  const initial = record("1", "day", "Задача с параллельной правкой", date);
  const f = fixture([initial]);
  await f.model.open(owner);
  f.setItems([{ ...initial, updated_at:"2027-01-03T09:00:00Z", details:"Новое описание" }]);
  const input = f.checkbox(initial.title);
  input.checked = true;
  input.events.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].params.get("updated_at"), "eq." + revision);
  assert.equal(f.reads.length, 2);
  assert.equal(f.checkbox(initial.title).checked, false);
  assert.equal(f.checkbox(initial.title).disabled, false);
  assert.match(f.content.textContent, /Новое описание/);
  assert.match(f.nodes["#gwNotice"].textContent, /Состояние задачи обновлено/);
});
