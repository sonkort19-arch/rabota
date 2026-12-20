"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const {randomUUID}=require("node:crypto");

function fixture(){
  const nodes=[],live=new Set(),requests=[],events={},icons=new Set();
  const element=()=>({
    dataset:{},classList:{toggle(){}},style:{
      setProperty(_,value){this.value=value;},removeProperty(){this.value=null;}
    },hasAttribute(){return Boolean(this.dataset.portraitOrder);},
    remove(){icons.delete(this);},append(img){icons.add(img);},
    before(){},setAttribute(){},querySelector(){return [...icons][0];}
  });
  const window={addEventListener(key,fn){events[key]=fn;}};
  const document={createElement:element,getElementById:element,querySelectorAll:()=>nodes,
    addEventListener:window.addEventListener,hidden:false};
  const timers=new Set();
  const controls={window,document,Blob,atob,Uint8Array,
    URL:{createObjectURL(){const url="blob:"+randomUUID();live.add(url);return url;},
      revokeObjectURL(url){live.delete(url);}},
    setTimeout(fn,delay){if(delay===0)timers.add(fn);return fn;},
    clearTimeout(fn){timers.delete(fn);},
    setInterval(fn){events.interval=fn;},clearInterval(){}};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,"../modules/portraits.js"),"utf8"),controls);
  const api=window.__rdPortraits,actor=randomUUID();
  const start=()=>api.start({user_id:actor,role:"manager",portrait_api:1,rights:{"orders.full":true}},
    (url,method,payload)=>new Promise(resolve=>requests.push({payload,resolve})));
  start();
  return {api,start,live,requests,events,
    show(id){const node=element();nodes.splice(0,nodes.length,node);api.card(node,id);return node.style;},
    run(){for(const fn of [...timers]){timers.delete(fn);fn();}},
    async reply(index,orders,photos={}){
      requests[index].resolve({orders,photos});await new Promise(resolve=>setImmediate(resolve));
    }};
}
const photo={banner:"/9j/2Q=="};

test("A large calendar fetches nearest dates in one batch and keeps a recently visited distant day",async()=>{
  const f=fixture(),day=Date.UTC(2032,4,10);
  const orders=Array.from({length:400},(_,i)=>({id:randomUUID(),date:new Date(day+i*86400000).toISOString().slice(0,10)}));
  const first=orders[0].id,far=orders[380].id,token=randomUUID();
  f.api.syncOrders(orders.slice().reverse(),orders[0].date);
  const node=f.show(first);f.run();
  const ids=f.requests[0].payload.p_orders;
  assert.equal(ids.length,150);
  assert.ok(ids.includes(orders[1].id)&&!ids.includes(far));
  await f.reply(0,{[first]:token},{[token]:photo});
  const old=node.value;
  assert.match(old,/blob:/);
  f.show(far);f.run();
  const next=f.requests[1].payload;
  assert.ok(next.p_orders.includes(far)&&next.p_orders.length<=150);
  assert.ok(next.p_known.includes(token));
  await f.reply(1,{[far]:token});
  assert.equal(f.show(first).value,old);
  f.run();
  assert.equal(f.requests.length,2);
  f.api.reset();
  assert.equal(f.live.size,0);
});

test("An offscreen banner is revalidated and a removed order cannot come back with a late reply",async()=>{
  const f=fixture(),one=randomUUID(),two=randomUUID(),token=randomUUID(),next=randomUUID();
  const date="2032-05-10",orders=[{id:one,date},{id:two,date}];
  f.api.syncOrders(orders,date);f.show(one);f.run();
  await f.reply(0,{[two]:token},{[token]:photo});
  f.events.interval();f.run();
  assert.ok(f.requests[1].payload.p_orders.includes(two));
  await f.reply(1,{});
  assert.equal(f.live.size,0);
  assert.ok(!f.show(two).value);
  f.events.interval();f.run();
  f.api.syncOrders([orders[0]],date);
  await f.reply(2,{[two]:next},{[next]:photo});
  assert.equal(f.live.size,0);
  assert.ok(!f.show(two).value);
  f.run();
  assert.equal(f.requests.length,3);
});

test("Photo replies after a permission reset or pagehide cannot populate a new session",async()=>{
  const f=fixture(),id=randomUUID(),token=randomUUID(),date="2032-05-10";
  f.api.syncOrders([{id,date}],date);f.show(id);f.run();
  f.api.reset();f.start();
  f.api.syncOrders([{id,date}],date);const active=f.show(id);f.run();
  await f.reply(0,{[id]:token},{[token]:photo});
  assert.equal(f.live.size,0);
  f.events.pagehide();
  await f.reply(1,{[id]:token},{[token]:photo});
  assert.ok(!active.value);
  assert.equal(f.live.size,0);
});
