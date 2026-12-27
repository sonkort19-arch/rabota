"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {readFileSync}=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");

function fixture(){
  const nodes=[],batches=[],timers=new Set(),live=new Set();
  const element=()=>({isConnected:true,dataset:{},style:{setProperty(){},removeProperty(){}},classList:{toggle(){}},
    setAttribute(){},before(){},querySelector(){},closest(){return this.hidden?this:null;}});
  const document={addEventListener(){},createElement:element,getElementById:element,querySelectorAll:()=>nodes};
  let interval;
  const hidden=new Map();
  const window={addEventListener(){},MutationObserver:class{
    constructor(callback){this.callback=callback;}
    observe(target){hidden.set(target,this.callback);}
    disconnect(){hidden.clear();}
  }};
  const context=vm.createContext({window,document,Blob,atob,Uint8Array,
    URL:{createObjectURL(){const url="blob:"+randomUUID();live.add(url);return url;},
      revokeObjectURL(url){live.delete(url);}},
    setTimeout(fn,delay){if(!delay)timers.add(fn);return fn;},
    clearTimeout(fn){timers.delete(fn);},
    setInterval(fn){interval=fn;}
  });
  vm.runInContext(readFileSync(path.resolve(__dirname,"../modules/portraits.js"),"utf8"),context);
  const api=window.__rdPortraits;
  api.start({user_id:randomUUID(),portrait_api:1,rights:{"orders.full":true}},async(path,method,payload)=>{
    batches.push(Array.from(payload.p_orders));
    const photos={},orders={};
    for(const id of payload.p_orders){
      orders[id]=id;
      photos[id]={banner:"/9j/2Q=="};
    }
    return {photos,orders};
  });
  return {api,window,batches,context,live,
    tick:()=>interval(),
    reveal(node){
      node.hidden=false;
      hidden.get(node)([{target:node}]);
    },
    async flush(){
      for(const fn of [...timers]){timers.delete(fn);fn();}
      await new Promise(resolve=>setImmediate(resolve));
    },
    show(id){
      const node=element();nodes.push(node);api.card(node,id);return node;
    }
  };
}

test("Portrait sync skips the hidden archive and bounds repeated selection to nearby days",async()=>{
  const f=fixture();
  const orders=Array.from({length:10000},(_,i)=>({id:randomUUID(),
    date:new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10)}));
  f.api.syncOrders(orders,orders[0].date);
  await f.flush();
  assert.deepEqual(f.batches,[[]],"no cards on screen, load just the avatar");
  vm.runInContext('Array.prototype.sort=()=>{throw Error("unexpected sort on calendar jump")}',f.context);
  const current=f.show(orders[5000].id);
  const other=f.show(orders[4999].id);
  other.hidden=true;
  await f.flush();
  const first=f.batches[1];
  assert.equal(first.length,150);
  assert.equal(f.live.size,7,"decoded speculative banners are bounded even with 150 distinct tokens");
  f.reveal(other);await f.flush();
  assert.equal(f.batches.length,2,"no standalone request for evicted neighbor thumbnails");
  for(const order of orders.slice(4926,5075))assert.ok(first.includes(order.id));
  f.tick();await f.flush();
  assert.deepEqual(f.batches[2],first);
  current.hidden=other.hidden=true;
  f.window.__rdCanPreload=()=>false;
  f.show(orders[0].id);await f.flush();
  assert.deepEqual(f.batches[3],[orders[0].id],"constrained mode skips hidden, recent and speculative cards");
  f.reveal(current);await f.flush();
  assert.deepEqual(f.batches[4],[orders[5000].id],"reused nodes reload when their screen is shown");
});
