"use strict";

// Real shell and rAF, synthetic touch samples. The fixture blocks service workers
// and handles all HTTP locally. --benchmark compares two builds in alternating order.
// BASELINE_ROOT=/path/to/original BENCH_RUNS=3 node tests/interactive-swipe-browser.cjs --benchmark
// The optional waves-off switch is for comparisons with older builds.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, webkit } = require("playwright");
const { fixture } = require("./module-navigation-browser.cjs");
const engine = process.env.TEST_BROWSER || "chromium";
const root = path.resolve(__dirname, process.argv.includes("--built") ? "../dist" : "..");
const today = new Intl.DateTimeFormat("sv-SE", { timeZone:"Europe/Moscow" }).format(new Date());
const orders = Array.from({length:5500}, (_, i) => ({
  id:"test-" + i, name:"Тестовый клиент " + i, phone:String(79000000000+i),
  master:"Рауль", assigned_user_id:"fixture-master", status:i < 8 ? "Записан" : "Выполнен",
  address:"Тестовая улица, " + i, price:1000, appointment_time:"12:00:00",
  appointment_date:new Date(Date.parse(today) - Math.floor(i/8)*864e5).toISOString().slice(0,10),
  created_at:today+"T08:00:00Z", updated_at:today+"T08:00:00Z"
}));

async function workspace(browser, source, check) {
  const f = await fixture(browser, source, 390, "manager", {
    hiddenModules:["home"], height:844, device:engine === "webkit" ? "iPhone 13" : "Pixel 7"
  });
  const { page } = f;
  page.on("pageerror", e => console.error(e.stack));
  try {
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.route("**/rabota_orders?*", route => {
      const req = route.request(), params = new URL(req.url()).searchParams;
      assert.equal(req.method(),"GET");
      const start = Number(params.get("offset")), batch = orders.slice(start, start+Number(params.get("limit")));
      const count = req.headers().prefer === "count=exact";
      return route.fulfill({status:count ? 206 : 200, json:batch, headers:{
        "Content-Range":start+"-"+(start+batch.length-1)+"/"+(count ? orders.length : "*"),
        "Access-Control-Expose-Headers":"Content-Range"
      }});
    });
    await page.goto("https://crm.test/?view=clients");
    await page.waitForFunction(() => document.querySelectorAll("#rdClientsList .rd-client").length === 60);
    assert.equal(await page.locator("#rdClientCount").textContent(), "("+orders.length+")");
    await page.evaluate(() => window.__rdNavigate("orders"));
    await page.locator("#orders .rd-list-toggle").first().waitFor();
    assert.equal(await page.evaluate(() => getOrders().length), orders.length);
    await page.evaluate(installInput);
    await check(f);
    assert.deepEqual(f.writes, []);
  } finally { await f.close(); }
}

function installInput() {
  const screen = document.getElementById("appScreen");
  const frame = () => new Promise(requestAnimationFrame);
  const preview = () => screen.querySelector("[data-rd-swipe-preview]");
  let time = 0;
  function send(type, x, elapsed, y=350) {
    const finger = {identifier:1, target:screen, clientX:x, clientY:y};
    const end = type === "touchend" || type === "touchcancel";
    const event = Object.assign(new Event(type, {bubbles:true, cancelable:true}),
      {touches:end ? [] : [finger], changedTouches:x == null ? [] : [finger]});
    Object.defineProperty(event, "timeStamp", {value:time += elapsed});
    return screen.dispatchEvent(event);
  }
  async function settled(expected) {
    const start = performance.now();
    do {
      await frame();
      if (performance.now() - start > 4000) throw Error("swipe did not settle to " + expected);
    } while (preview());
    const route = new URL(location.href).searchParams.get("view");
    if (window.__rdCurrentPage !== expected || route !== expected)
      throw Error("expected "+expected+", got "+window.__rdCurrentPage+" / "+route);
  }
  window.swipeTest = {
    screen, frame, preview, settled, send,
    start:x => send("touchstart",x,500),
    move:(x,dt=20) => send("touchmove",x,dt),
    end:(x,dt=10) => send("touchend",x,dt),
    offset:() => 390 - preview()?.getBoundingClientRect().left,
    title:() => document.getElementById("appTitle").textContent.trim()
  };
}

// Read the frame before the release, synchronously on release, and on the next
// display tick. The second sample can be in touchmove or changedTouches only.
async function releaseSample(kind) {
  const {start,move,end,frame,settled,offset,screen,title} = window.swipeTest;
  const initial = location.href;
  start(300);
  move(245);
  await frame();
  const first = offset();
  if (kind !== "endOnly") move(75,35);
  end(kind === "missingEnd" ? null : 75,20);
  const atRelease = offset(), pending = location.href === initial;
  await frame();
  // A busy CI machine can skip to the last frame. The release itself
  // must already have mounted both views at the exact finger coordinate.
  const next = window.swipeTest.preview() ? offset() : 390, heading = title();
  const result = {kind, width:screen.clientWidth, first, atRelease, pending, next, heading};
  await settled("clients");
  start(70);
  move(105);
  end(124);
  result.immediate = window.__rdCurrentPage;
  result.animated = !!window.swipeTest.preview();
  await settled("orders");
  return result;
}

// Deterministic timeline check only. This does not measure a device's Hz.
async function sampleTimeline(hz) {
  const {start,move,end,frame,offset} = window.swipeTest;
  start(300);
  move(90,180);
  await frame();
  const nativeFrame = window.requestAnimationFrame;
  const samples = [];
  let tick;
  try {
    window.requestAnimationFrame = cb => { tick = cb; return 0; };
    end(90,120);
    for (let index=0; index<=hz*.15; index++) {
      tick(1000 + index*1000/hz);
      samples.push(offset());
    }
  } finally {
    window.requestAnimationFrame = nativeFrame;
    window.__rdCancelModuleSwipe();
  }
  return samples;
}

// A fast drag can deliver a final small delta in touchend. The last painted
// frame is already on screen. Do not spend the entire next frame on 0–4 px
// and then accelerate again. Use an artificial clock to isolate the handoff.
function flickHandoff({hz,tail}) {
  const {start,move,end,offset} = window.swipeTest;
  const nativeFrame = window.requestAnimationFrame;
  let tick;
  const interval = 1000/hz;
  try {
    window.requestAnimationFrame = cb => { tick = cb; return 0; };
    start(300);
    move(201,65);
    tick(1000);
    move(201-1380/hz,interval);
    tick(1000+interval);
    const before = offset();
    end(201-1380/hz-tail,interval/2);
    const atRelease = offset();
    const steps = [];
    for (let i=2, x=before;i<=6;i++) {
      tick(1000+i*interval);
      const current = offset();
      steps.push(current-x);
      x = current;
    }
    return {before,atRelease,steps};
  } finally {
    window.requestAnimationFrame = nativeFrame;
    window.__rdCancelModuleSwipe();
  }
}

async function visualContinuity(browser) {
  const f = await fixture(browser, root, 390, "owner", {height:844,standalone:true});
  const {page} = f;
  try {
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.goto("https://crm.test/?view=home");
    await page.locator("#rdHome .rd-panel").first().waitFor();
    await page.evaluate(installInput);
    await page.evaluate(() => window.__rdNavigate("orders"));
    await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
    await page.locator("#orders .owner-day-heading").first().waitFor();
    const result = await page.evaluate(async () => {
      const {screen,frame,settled,preview,start,move,end,send} = window.swipeTest;
      document.documentElement.dataset.rdSky = "night";
      const glass = () => Number(getComputedStyle(document.getElementById("rdScreenHeader"),"::before").opacity);
      const appearance = port => {
        const heading = port.querySelector(".owner-day-heading");
        const css = getComputedStyle(heading);
        return [css.backgroundColor,css.paddingLeft,getComputedStyle(heading.querySelector(".owner-day-count")).color,
          port.scrollTop,port.querySelector(".rd-list-row").getBoundingClientRect().top];
      };
      screen.scrollTop = screen.scrollHeight;
      await frame(); await frame();
      const live = appearance(screen), opacity = [glass()];
      start(80); move(275,180);
      await frame();
      opacity.push(glass());
      send("touchcancel",275,50);
      await settled("orders");
      opacity.push(glass());
      start(80); move(275,180); end(310);
      await settled("home");
      opacity.push(glass());
      start(300); move(105,180);
      await frame();
      opacity.push(glass());
      const during = appearance(preview());
      end(80);
      await settled("orders");
      opacity.push(glass());
      return {live,during,after:appearance(screen),opacity};
    });
    assert.ok(result.live[3]>32,JSON.stringify(result));
    assert.notEqual(result.live[0],"rgba(0, 0, 0, 0)");
    assert.deepEqual(result.during,result.live,"day headings and bottom scroll position during return");
    assert.deepEqual(result.after,result.live);
    assert.deepEqual(result.opacity,[1,.5,1,0,.5,1],"glass follows drag, cancel and commit");

    await page.evaluate(() => window.__rdNavigate("growth"));
    await page.locator("#gwContent .gw-task").first().waitFor();
    const borrowed = await page.evaluate(async () => {
      const {frame,settled,preview,start,move,end,send} = window.swipeTest;
      const visible = [];
      for (const [direction,selector,next] of [
        [1,"#rdReports .rd-report-item","reports"], [-1,"#gwContent .gw-task","growth"],
        [-1,"#rdSettings .settings-row",null]
      ]) {
        const x = direction>0 ? 80 : 300, drag = x+direction*195;
        start(x); move(drag,180);
        await frame();
        visible.push(!!preview()?.querySelector(selector)?.getClientRects().length);
        if (next) end(drag);
        else send("touchcancel",drag,50);
        await settled(next || "growth");
      }
      return visible;
    });
    assert.deepEqual(borrowed,[true,true,true],"local menus and the loaded plan replace placeholders");
    assert.deepEqual(f.writes,[]);
  } finally { await f.close(); }
}

async function regression({page, state, requests}) {
  for (const hz of [60,120]) for (const tail of [0,4]) {
    const {before,atRelease,steps} = await page.evaluate(flickHandoff,{hz,tail});
    assert.ok(Math.abs(atRelease-before-tail)<.1);
    assert.ok(steps[0]>1000/hz && steps[0]<2000/hz,JSON.stringify({hz,tail,steps}));
    assert.ok(steps.every((v,i)=>v>0 && (!i||v<steps[i-1]+.5)),JSON.stringify(steps));
  }
  const sixty = await page.evaluate(sampleTimeline,60);
  const fast = await page.evaluate(sampleTimeline,120);
  assert.equal(sixty[0],210);
  assert.ok(fast.every((v,i)=>v < 390 && (!i || v > fast[i-1])));
  for (const [i,v] of sixty.entries()) assert.ok(Math.abs(v-fast[i*2]) < .01);

  for (const kind of ["move", "endOnly", "missingEnd"]) {
    const sample = await page.evaluate(releaseSample, kind);
    assert.equal(sample.width,390);
    assert.equal(sample.first,55);
    assert.equal(sample.atRelease,225,JSON.stringify(sample));
    assert.ok(sample.pending && sample.next >= 225,JSON.stringify(sample));
    assert.equal(sample.heading,"Клиенты");
    assert.equal(sample.immediate,"clients","no synchronous navigation before the first frame");
    assert.ok(sample.animated, "a short flick still animates");
  }
  const motion = await page.evaluate(async () => {
    const {start,move,end,frame,settled,offset,screen,title,send} = window.swipeTest;
    const url = location.href, historyLength = history.length;
    const positions = [];
    start(300);
    for (const x of [270,240,210,180,180,180]) {
      move(x,140);
      await frame();
      positions.push(offset());
    }
    end(180,240);
    await settled("orders");
    start(300);
    move(95,180);
    await frame();
    const half = title();
    const nav = document.getElementById("rdMobileNav");
    const center = selector => {
      const rect = nav.querySelector(selector).getBoundingClientRect();
      return rect.left + rect.width/2;
    };
    const from = center('[data-page="orders"]'), to = center('[data-page="clients"]');
    const pillError = center(".rd-swipe-pill") - (from + (to-from)*205/390);
    const selected = nav.querySelector('[aria-current="page"]').dataset.page;
    send("touchcancel",95,50);
    await settled("orders");
    const back = title();
    const cleaned = !nav.querySelector(".rd-swipe-pill") && !nav.hasAttribute("data-rd-tracking");

    start(300);
    move(135,130);
    await frame();
    end(128);
    // Catch the in-flight animation before even the first tick.
    const moving = offset();
    start(45);
    const caught = offset();
    move(75);
    await frame();
    const resumed = offset();
    move(45+moving-10,80);
    end(45+moving-10);
    await settled("orders");
    const unchanged = location.href === url && history.length === historyLength;
    screen.scrollTop = 90;
    await frame();
    start(285);
    move(80,400);
    end(60,150);
    await settled("clients");

    // Reverse through zero while dragging, switching the incoming neighbor.
    start(190);
    move(35);
    await frame();
    const left = window.swipeTest.preview().dataset.rdSwipePreview;
    move(355);
    await frame();
    const right = window.swipeTest.preview().dataset.rdSwipePreview;
    end(360);
    await settled("orders");
    return {positions,half,back,pillError,selected,cleaned,moving,caught,resumed,unchanged,left,right,restored:screen.scrollTop};
  });
  assert.deepEqual(motion.positions,[30,60,90,120,120,120]);
  assert.deepEqual([motion.half,motion.back],["Клиенты","Заказы"]);
  assert.ok(Math.abs(motion.pillError) < 2, JSON.stringify(motion));
  assert.equal(motion.selected,"orders","aria-current stays on the confirmed page");
  assert.ok(motion.cleaned);
  assert.ok(motion.moving >= 172 && motion.moving < 390,JSON.stringify(motion));
  assert.equal(motion.caught,motion.moving);
  assert.ok(Math.abs(motion.resumed-motion.caught+30)<1,JSON.stringify(motion));
  assert.ok(motion.unchanged);
  assert.deepEqual([motion.left,motion.right,motion.restored],["prospects","orders",90]);

  // Keep the response pending until after the return gesture has finished.
  const gate = Promise.withResolvers();
  state.gates.set("rabota_prospect_read", {promise:gate.promise, release:gate.resolve});
  const pending = page.waitForRequest(req => {
    const url = new URL(req.url());
    if (!url.pathname.endsWith("/rpc/rabota_prospect_read")) return false;
    const query = req.method() === "GET" ? JSON.parse(url.searchParams.get("p_query")) : req.postDataJSON().p_query;
    return query.action === "list";
  });
  await page.evaluate(async () => {
    const {start,move,end,settled} = window.swipeTest;
    for (const view of ["clients","prospects"]) {
      start(300); move(150); end(70);
      await settled(view);
    }
  });
  await pending;
  assert.ok(requests.includes("rabota_prospect_read"));
  await page.evaluate(async () => {
    const {start,move,end,settled} = window.swipeTest;
    start(70); move(240); end(310);
    await settled("clients");
  });
  gate.resolve();

  const vertical = await page.evaluate(async () => {
    const {start,move,end,settled,send,preview,screen,frame} = window.swipeTest;
    for (let i=0; i<20; i++) {
      const x = i%2 ? 300 : 80, dx = i%2 ? -1 : 1;
      start(x); move(x+dx*30,14); end(x+dx*52,12);
      await settled(i%2 ? "clients" : "orders");
    }
    start(180);
    const allowed = send("touchmove",181,30,260);
    // Constructed events don't trigger the browser's default scroll action.
    screen.scrollTop += 90;
    send("touchend",181,5,260);
    await frame(); await frame();
    return {allowed, scroll:screen.scrollTop, preview:!!preview()};
  });
  assert.deepEqual(vertical,{allowed:true,scroll:90,preview:false});
  await page.locator("#rdMobileNav[data-rd-compact]").waitFor();

  // Reach cards beyond the first screen before leaving. A different height
  // estimate on the preview and live list would move the visible row.
  const deep = await page.evaluate(async () => {
    const {screen,frame,settled,preview,start,move,end} = window.swipeTest;
    for (let i=0; i<12; i++) {
      screen.scrollTop += 205;
      await frame();
    }
    await frame();
    const card = [250,300,350].map(y => document.elementFromPoint(130,y)?.closest(".rd-client")).find(Boolean);
    if (!card) throw Error("missing client deep in the list");
    const position = node => [node.scrollTop,card.getBoundingClientRect().top];
    const before = position(screen);
    start(60); move(270,150); end(290);
    await settled("orders");
    start(320); move(80,160);
    await frame(); await frame();
    const drag = position(preview());
    end(65);
    await settled("clients");
    await frame(); await frame();
    return {before,drag,after:position(screen)};
  });
  assert.ok(deep.before[0] > 2000, JSON.stringify(deep));
  for (const point of [deep.drag,deep.after])
    assert.ok(point.every((v,i)=>Math.abs(v-deep.before[i])<=1), JSON.stringify(deep));
}

// Both versions take the same path over 5 rendered drag frames. Measuring an
// all-in-one-event flick instead would skip the entire transition on old builds.
async function series(count) {
  const {start,move,end,frame,settled} = window.swipeTest;
  const times = [await frame()];
  let running = true;
  function tick(time) {
    if (!running) return;
    times.push(time);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  for (let i=0; i<count; i++) {
    const x = i%2 ? 80 : 300, sign = i%2 ? 1 : -1;
    start(x);
    for (let j=1; j<=15; j++) {
      move(x + j*sign*15,6);
      if (j%3 === 0) await frame();
    }
    end(x + sign*225,12);
    await settled(i%2 ? "orders" : "clients");
  }
  await frame();
  running = false;
  return times.slice(1).map((t,i) => t-times[i]);
}

async function benchmark({page}, version, run) {
  const effects = process.env.SWIPE_EFFECTS || "normal";
  assert.ok(["normal","off","waves-off","dock-off"].includes(effects));
  if (effects === "off" || effects === "waves-off") {
    await page.evaluate(() => {
      window.__rdSwipeWaves = window.__rdModuleWaves = undefined;
      document.querySelectorAll("#rdWorkspaceBackdrop animate").forEach(node => node.remove());
    });
  }
  if (effects === "off" || effects === "dock-off") {
    await page.addStyleTag({content:`body.rd #rdMobileNav {
      background:var(--rd-paper, white) !important;
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important;
      box-shadow:none !important;
    }`});
  }
  // Both engines report browser animation intervals. Only Chromium exposes
  // the extra main-thread and memory counters through CDP.
  const cdp = engine === "chromium" ? await page.context().newCDPSession(page) : null;
  await cdp?.send("Performance.enable");
  // Exercise the paginated list, not just the eight appointments for today.
  await page.evaluate(() => window.__rdOrdersWorkspace.selectMode("all"));
  assert.equal(await page.locator("#orders .rd-list-toggle").count(),40);
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name,m.value]));
  await page.evaluate(series,2);
  await cdp?.send("HeapProfiler.collectGarbage");
  const before = cdp && await metrics();
  const frames = await page.evaluate(series,20);
  const after = cdp && await metrics();
  await cdp?.send("HeapProfiler.collectGarbage");
  const collected = cdp && await metrics();
  const delta = name => after[name]-before[name];
  const round = number => Math.round(number*100)/100;
  const reported = frames.sort((a,b)=>a-b);
  const p = value => round(reported[Math.ceil(reported.length*value)-1]);
  // Count missing 60 Hz rAF intervals, not physically presented GPU frames.
  const missed60 = frames.reduce((sum,ms) => sum + Math.max(0,Math.round(ms*60/1000)-1),0);
  const report = {version,run,engine,effects,browser:page.context().browser().version(),orders:orders.length,swipes:20,frames:frames.length,
    p50ms:p(.5),p95ms:p(.95),maxMs:p(1),missed60};
  if (cdp) Object.assign(report, {
    wallMs:round(delta("Timestamp")*1000),mainMs:round(delta("TaskDuration")*1000),
    busyPercent:round(delta("TaskDuration")*100/delta("Timestamp")),layouts:delta("LayoutCount"),
    heapMiB:[before,after,collected].map(m=>round(m.JSHeapUsedSize/(1024**2))),
    listeners:[before,collected].map(m=>m.JSEventListeners), nodes:[before,collected].map(m=>m.Nodes)});
  console.log(JSON.stringify(report));
}

(async () => {
  const browser = await ({chromium,webkit})[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try {
    if (!process.argv.includes("--benchmark")) {
      await visualContinuity(browser);
      await workspace(browser, root, regression);
      console.log("PASS",engine,"interactive release, cancellation, reversal, interruption, slow network, scroll restoration, 20 flicks and vertical scroll",orders.length);
      return;
    }
    const sources = [["after",root]];
    if (process.env.BASELINE_ROOT) sources.unshift(["before",path.resolve(process.env.BASELINE_ROOT)]);
    for (let run=1; run<=Number(process.env.BENCH_RUNS || 1); run++) {
      for (const [label,source] of sources)
        await workspace(browser,source,f=>benchmark(f,label,run));
      sources.reverse();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
