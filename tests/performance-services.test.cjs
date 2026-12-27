"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createSharedServices}=require("../app-services.js");
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(){
  const state={session:{access_token:"private-token"},scope:1,requests:[],now:0,module:"orders"};
  state.api=createSharedServices({
    url:"https://crm.test",key:"test",getScope:()=>state.scope,getSession:()=>state.session,
    now:()=>state.now,getModule:()=>state.module,ensureSession:async()=>{},
    fetch:(url,options)=>new Promise((resolve,reject)=>{
      state.requests.push({url,options,resolve(value=[{name:"private-name"}],status=200){
        resolve(new Response(JSON.stringify(value),{status,headers:{"content-range":"0-1/2","content-length":"123"}}));
      },reject});
      options.signal?.addEventListener("abort",()=>reject(options.signal.reason),{once:true});
    })
  });
  state.read=(path="orders?name=private-name",options={})=>state.api.dbRequest(path,"GET",undefined,{coalesce:true,...options});
  return state;
}
test("opt-in reads share a transport, return independent JSON values, and retain every count callback",async()=>{
  const f=fixture(),counts=[];
  const one=f.read("orders",{onCount:value=>counts.push(value)});
  const two=f.read("orders",{onCount:value=>counts.push(value)});
  const uncounted=f.read("orders");
  await tick();
  assert.equal(f.requests.length,2);
  assert.equal(f.requests[0].options.headers.Prefer,"count=exact");
  f.requests.forEach(req=>req.resolve());
  const [a,b]=await Promise.all([one,two,uncounted]);
  assert.deepEqual(counts,[2,2]);
  assert.deepEqual(a,b);
  a[0].name="modified";
  assert.equal(b[0].name,"private-name");
  const next=f.read("orders");
  await tick();
  assert.equal(f.requests.length,3);
  f.requests[2].resolve();
  await next;
});
test("cancelling one observer does not cancel others, the last observer aborts and allows a retry",async()=>{
  const f=fixture(),a=new AbortController(),b=new AbortController();
  const first=assert.rejects(f.read("a",{signal:a.signal}),{name:"AbortError"});
  const second=assert.rejects(f.read("a",{signal:b.signal}),{name:"AbortError"});
  await tick();a.abort();await first;
  assert.equal(f.requests[0].options.signal.aborted,false);
  b.abort();await second;
  assert.equal(f.requests[0].options.signal.aborted,true);
  const retry=f.read("a");
  await tick();f.requests[1].resolve();
  await retry;
});
test("a deadline only cancels its own subscription",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const f=fixture();
  const failure=assert.rejects(f.read("a"),{code:"REQUEST_TIMEOUT"});
  const observer=f.read("a",{signal:new AbortController().signal});
  await tick();
  t.mock.timers.tick(12000);
  await failure;
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].options.signal.aborted,false);
  f.requests[0].resolve();
  await observer;
});
test("fresh reads, permissions and session generations cannot join a stale response",async()=>{
  const f=fixture();
  const one=assert.rejects(f.read("orders"),/Сеанс изменился/);
  await tick();
  f.scope++;
  const current=f.read("orders");
  const fresh=f.read("orders",{fresh:true});
  await tick();
  f.session={access_token:"rotated"};
  const rotated=f.read("orders");
  await tick();
  assert.equal(f.requests.length,4);
  f.requests.forEach((request,i)=>request.resolve([i]));
  await one;
  assert.deepEqual(await Promise.all([current,fresh,rotated]),[[1],[2],[3]]);
});
test("a command never waits for a slot, shares a promise or leaves stale reads joinable",async()=>{
  const f=fixture();
  const write=()=>f.api.dbRequest("rpc/test","POST",{kind:"cash"},{coalesce:true,priority:"background"});
  const one=f.read("a"),w1=write(),w2=write(),two=f.read("a");
  await tick();
  assert.equal(f.requests.length,4);
  for(const entry of f.requests.slice(1,3)){
    assert.equal(entry.options.signal,undefined);
    assert.equal(entry.options.priority,undefined);
    entry.resolve();
  }
  await Promise.all([w1,w2]);
  const three=f.read("a");
  await tick();
  assert.equal(f.requests.length,5);
  f.requests.forEach(entry=>entry.resolve());
  await Promise.all([one,two,three]);
});
test("busy background queue permits user promotion and account reset rejects queued and active readers",async()=>{
  const f=fixture();
  const pending=["a","b","c","d"].map(name=>f.read(name,{priority:"background"}));
  await tick();
  assert.equal(f.requests.length,2);
  const promoted=f.read("d"),separate=f.read("e");
  await tick();
  assert.deepEqual(f.requests.map(({options})=>options.priority),["low","low",undefined,undefined]);
  assert.match(f.requests[2].url,/\/d$/);
  const all=[...pending,promoted,separate].map(job=>assert.rejects(job,{name:"AbortError"}));
  f.scope++;f.api.resetReads();
  await Promise.all(all);
  assert.equal(f.requests.length,4);
  assert.ok(f.requests.every(entry=>entry.options.signal.aborted));
});
test("metrics are opt-in, bounded and omit identifiers, values, secrets and paths",async()=>{
  const f=fixture(),d=f.api.diagnostics;
  d.start("private-name","read")();
  assert.deepEqual(d.snapshot().metrics,{});
  d.enable(true);
  for(let i=0;i<240;i++){const end=d.start("clients","open");f.now+=i;end();end();}
  const one=f.read(),two=f.read();await tick();
  f.now+=12;f.requests[0].resolve();
  await Promise.all([one,two]);
  f.module="private-name";
  const failed=assert.rejects(f.read(),/private-error/);
  await tick();f.requests[1].resolve({message:"private-error"},503);
  await failed;
  const snapshot=d.snapshot();
  assert.equal(snapshot.metrics["clients.open"].calls,240);
  assert.equal(snapshot.metrics["clients.open"].windowSize,128);
  assert.equal(snapshot.metrics["clients.open"].p95Ms,233);
  assert.equal(snapshot.metrics["orders.read"].knownBytes,123);
  assert.equal(snapshot.metrics["orders.read"].p50Ms,12);
  assert.equal(snapshot.metrics["orders.shared"].calls,1);
  assert.equal(snapshot.metrics["other.read"].errors,1);
  assert.doesNotMatch(JSON.stringify(snapshot),/private|orders\?|crm\.test/);
  const late=d.start("orders","render");
  d.clear();late();assert.deepEqual(d.snapshot().metrics,{});
});
test("optional work pauses on activity, sustained slow responses or errors and recovers after five fast reads",async()=>{
  const f=fixture();
  async function response(ms,status=200){
    const allowed=f.api.canPreload();
    const read=f.read();
    assert.equal(f.api.canPreload(),false);
    assert.equal(f.api.canPreload({piggyback:true}),allowed);
    await tick();f.now+=ms;
    f.requests.at(-1).resolve([],status);
    if(status===200)await read;
    else await assert.rejects(read);
  }
  assert.equal(f.api.canPreload(),true);
  await response(980);await response(810);
  assert.equal(f.api.canPreload(),true);
  await response(900);
  assert.equal(f.api.canPreload(),false);
  for(let i=0;i<4;i++)await response(100);
  assert.equal(f.api.canPreload(),false);
  await response(100);
  assert.equal(f.api.canPreload(),true);
  await response(50,503);
  assert.equal(f.api.canPreload(),false);
  f.api.resetReads();
  assert.equal(f.api.canPreload(),true);
});
test("an externally changed snapshot separates identical requests while existing readers finish",async()=>{
  const f=fixture(),before=f.read("reminders");
  f.api.invalidateReads();
  const after=f.read("reminders");
  await tick();
  assert.equal(f.requests.length,2);
  f.requests[1].resolve([2]);
  f.requests[0].resolve([1]);
  assert.deepEqual(await Promise.all([before,after]),[[1],[2]]);
});
