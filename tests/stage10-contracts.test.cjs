"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");

const root=path.resolve(__dirname,"..");
const read=name=>fs.readFileSync(path.join(root,name),"utf8");
const html=read("index.html");
const beforeInline=html.lastIndexOf("<script>\n");
const scriptTags=[...html.matchAll(/<script\s+src="(\/[^"]+\.js(?:\?[^"]*)?)"[^>]*>/g)];
const scriptName=tag=>tag[1].split("?")[0].slice(1);
const scripts=scriptTags.map(scriptName);
const modules=[
 "staff-invite.js","order-notes.js","order-sync.js","order-model.js","modules/prospect-orders.js","modules/business-settings.js","booking-timeline.js","calendar-load.js","calendar-model.js",
 "finance-model.js","master-ui.js","app-services.js","modules/reminders.js","modules/prospect-navigation.js","modules/wallet.js","modules/prospects.js","order-reschedule.js","order-master-actions.js","modules/access.js","modules/staff.js"
];
test("all extracted modules load before the main application",()=>{
  assert.ok(beforeInline>0);
  for(const name of modules){
    assert.ok(scripts.includes(name),name);
    assert.ok(html.indexOf('src="/'+name)<beforeInline,name);
    assert.ok(fs.existsSync(path.join(root,name)),name);
  }
  const blocking=scriptTags.filter(tag=>tag.index<beforeInline&&!/\s(?:async|defer)\b/.test(tag[0]));
  assert.deepEqual(blocking.slice(0,modules.length).map(scriptName),modules);
});
test("all external JavaScript and stylesheets exist in the current branch",()=>{
  const css=[...html.matchAll(/<link\s+rel="stylesheet"\s+href="(\/[^"]+\.css(?:\?[^"]*)?)"/g)]
    .map(m=>m[1].split("?")[0].slice(1));
  assert.ok(css.length>=20);
  for(const name of [...scripts,...css])assert.ok(fs.existsSync(path.join(root,name)),name);
});
test("standalone AI page and server endpoint still exist",()=>{
  assert.ok(fs.existsSync(path.join(root,"ai.html")));
  assert.ok(fs.existsSync(path.join(root,"api","ai-chat.js")));
  assert.match(read("ai.html"),/rabota_ai_prepare_order_v2/);
  assert.match(read("ai.html"),/rabota_ai_confirm_order_v2/);
  assert.match(read("api/ai-chat.js"),/\/v1\/responses/);
});
test("the AI entry point has an acyclic local module dependency graph",()=>{
  const visited=new Set();
  function visit(file,importers){
    assert.ok(!importers.includes(file),[...importers,file].join(" -> "));
    if(visited.has(file))return;
    visited.add(file);
    const imports=read(file).matchAll(/\brequire\(["'](\.[^"']+)["']\)/g);
    for(const [,target] of imports){
      const resolved=path.posix.normalize(path.posix.join(path.posix.dirname(file),target));
      visit(resolved,[...importers,file]);
    }
  }
  visit("api/ai-chat.js",[]);
  for(const file of ["server/ai-supabase.js","server/ai-snapshot.js","finance-model.js"])
    assert.ok(visited.has(file),file);
});
test("the client, team and dashboard factories receive their state from the shell",()=>{
  for(const name of ["clients","staff","dashboard"]){
    const file="modules/"+name+".js";
    const source=read(file);
    assert.equal(scripts.filter(item=>item===file).length,1,file);
    assert.doesNotMatch(source,/\b(?:localStorage|sessionStorage|fetch\s*\()/,file);
    assert.doesNotMatch(source,/\bwindow\.__rd/,file);
  }
});
test("one order form, calendar and master summary remain wired",()=>{
  assert.equal((html.match(/id="orderForm"/g)||[]).length,1);
  assert.equal((html.match(/id="masterTodaySummary"/g)||[]).length,1);
  assert.equal((html.match(/id="calendarDate"/g)||[]).length,1);
  assert.equal((html.match(/id="formStatus"/g)||[]).length,1);
  assert.match(html,/window\.__rdOrderSync/);
  assert.match(html,/calendarModule\.renderCalendar\(\)/);
  assert.match(html,/function renderMasterSchedule\(rows,options\)\{return masterUI\.renderMasterSchedule\(rows,options\);\}/);
});
test("payment, refund and master actions use current server-side RPCs",()=>{
  const orders=read("order-model.js"),expenses=read("expenses.js");
  assert.match(orders,/dbRequest\("rpc\/rabota_record_order_payment","POST"/);
  assert.match(orders,/dbRequest\("rpc\/rabota_payroll_refund_v3","POST"/);
  assert.match(html,/dbRequest\("rpc\/rabota_master_action","POST"/);
  assert.match(html,/dbRequest\("rpc\/rabota_payroll_payout_v3","POST"/);
  assert.match(html,/dbRequest\("rpc\/rabota_cashbook_record_v1","POST"/);
  assert.match(expenses,/dbRequest\("rpc\/rabota_finance_void","POST"/);
  assert.doesNotMatch([html,orders,read("money-workspace.js")].join("\n"),
    /rpc\/rabota_(?:cash_distribute|cash_submit(?:_amount)?|cash_confirm(?:_amount)?|salary_payout_v2)/);
  const finance=read("finance-model.js");
  assert.match(finance,/dbRequest\("rpc\/rabota_payroll_snapshot_v3","GET"/);
  assert.doesNotMatch(finance,/fetch\(/);
});
test("public client never embeds secret role keys or dangerous runtime code",()=>{
  const frontend=[html,...modules.map(read),read("ai.html")].join("\n");
  assert.doesNotMatch(frontend,/SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEY|sk_(?:test|live)_[a-zA-Z0-9]+/);
  assert.doesNotMatch(frontend,/\beval\s*\(/);
});
test("service worker does not cache order JSON or payment data",()=>{
  const listeners=new Map();
  const origin="https://crm.example.test";
  vm.runInNewContext(read("sw.js"),{URL,self:{location:{origin},addEventListener:(name,handler)=>listeners.set(name,handler)}});
  assert.ok(listeners.has("push"));
  for(const [url,method,mode,destination,authorized] of [
    [origin+"/api/ai-chat","GET","same-origin","",false],
    [origin+"/api/ai-chat","POST","same-origin","",false],
    ["https://db.example.test/rest/v1/rabota_orders","GET","cors","",true],
    ["https://db.example.test/rest/v1/rpc/rabota_record_order_payment","POST","cors","",true],
    [origin+"/private.js","GET","same-origin","script",true]
  ]){
    listeners.get("fetch")({request:{url,method,mode,destination,headers:new Set(authorized?["authorization"]:[])},
      respondWith:()=>assert.fail("Worker intercepted "+url),waitUntil:()=>assert.fail("Worker cached "+url)});
  }
});
test("archived lead preview cannot write, AI still requires a separate confirmation",()=>{
  assert.doesNotMatch(html,/lead-ai-bridge|lead-assistant|__rdLeadOpenOrder/);
  assert.match(read("ai.html"),/rabota_ai_confirm_order_v2/);
});
test("main application JavaScript and extracted modules parse",()=>{
  const inline=html.split("<script>\n").at(-1).split("</script>")[0];
  assert.doesNotThrow(()=>new Function(inline));
  for(const name of modules)assert.doesNotThrow(()=>new Function(read(name)),name);
});
test("no SQL migration silently became part of the browser runtime",()=>{
  for(const file of scripts)assert.ok(!file.startsWith("sql/"),file);
  assert.ok(html.includes("rabota_orders"));
});
