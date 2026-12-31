"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const source = readFileSync(require.resolve("../winter-clock.js"), "utf8");

function scene(time) {
  const window = new EventTarget();
  const document = new EventTarget();
  const changes = [];
  document.hidden = false;
  document.documentElement = { dataset: {
    get rdSky() { return changes.at(-1); },
    set rdSky(value) { changes.push(value); }
  }};
  const timers = new Map();
  let id = 0;
  const clock = { time, offset: 0 };
  runInNewContext(source, {
    document, window,
    Date: class extends Date {
      constructor() { super("2026-01-15T" + clock.time + "Z"); }
      getHours() { return (this.getUTCHours() + clock.offset + 24) % 24; }
    },
    setTimeout(run, delay) { timers.set(++id, {run, delay}); return id; },
    clearTimeout(key) { timers.delete(key); }
  });
  function pending() {
    assert.equal(timers.size, 1, "one active timeout");
    return timers.get(id);
  }
  return {
    changes, timers, clock, pending,
    tick(time) {
      clock.time = time;
      const {run} = pending();
      timers.delete(id);
      run();
    },
    send(name) { window.dispatchEvent(new Event(name)); },
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    }
  };
}

test("the scene changes at each local boundary, with no change at midnight", () => {
  for (const [hour, before, after] of [
    [6, "night", "morning"], [10, "morning", "day"],
    [17, "day", "evening"], [22, "evening", "night"], [0, "night", "night"]
  ]) {
    const hh = n => String(n).padStart(2, "0");
    const s = scene(hh((hour + 23) % 24) + ":59:59.999");
    assert.deepEqual(s.changes, [before]);
    assert.equal(s.pending().delay, 1);
    s.tick(hh(hour) + ":00:00");
    assert.equal(s.pending().delay, 60000);
    assert.deepEqual(s.changes, before === after ? [before] : [before, after]);
  }
});

test("the local clock is re-read after a timezone change or a delayed timer", () => {
  const s = scene("12:30:10.450");
  assert.equal(s.pending().delay, 49550);
  s.clock.offset = -5;
  s.tick("12:31:00");
  s.tick("03:49:45");
  assert.deepEqual(s.changes, ["day", "morning", "night"]);
  assert.equal(s.pending().delay, 15000);
});

test("background and page cache pause the timer and restore the current sky on return", () => {
  const s = scene("09:00:00");
  s.hide(true);
  assert.equal(s.timers.size, 0);
  s.clock.time = "15:00:00";
  s.hide(false);
  s.send("focus");
  s.send("pageshow");
  assert.equal(s.timers.size, 1);
  assert.deepEqual(s.changes, ["morning", "day"]);
  s.send("pagehide");
  assert.equal(s.timers.size, 0);
  s.clock.time = "20:00:00";
  s.send("pageshow");
  s.clock.time = "23:00:00";
  s.send("focus");
  assert.equal(s.timers.size, 1);
  assert.deepEqual(s.changes, ["morning", "day", "evening", "night"]);
});
