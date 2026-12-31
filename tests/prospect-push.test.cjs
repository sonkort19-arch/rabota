"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const vm=require("node:vm");
const fs=require("node:fs");
const path=require("node:path");
const card="11111111-1234-1234-1234-123456789012";
const job="22222222-1234-1234-1234-123456789012";
const revision="33333333-1234-1234-1234-123456789012";
const endpoint="https://web.push.apple.com/synthetic";

async function worker({allowed=true,status=201,provider=endpoint}={}){
  const {createPushHandler}=await import("../supabase/functions/rabota-push/handler.mjs");
  const calls=[],results=[],notices=[];
  let claimed=false;
  const handler=createPushHandler({
    databaseUrl:"https://fixture.invalid",
    serviceRoleKey:"synthetic",
    requestFetch:async(url,options)=>{
      assert.equal(options.headers.Authorization,"Bearer synthetic");
      assert.equal(options.method,"POST");
      if(url.endsWith("/rpc/rabota_internal_push_secrets"))
        return Response.json({webhook_secret:"hook",private_key:"synthetic-only"});
      assert.equal(url,"https://fixture.invalid/rest/v1/rpc/rabota_prospect_delivery");
      const data=JSON.parse(options.body);
      calls.push(data.p_action);
      assert.equal(data.p_job,job);
      if(data.p_action==="claim"){
        if(claimed)return Response.json(null);
        claimed=true;
        return Response.json({prospect_id:card,devices:[{
          revision,endpoint:provider,subscription:{endpoint:provider}
        }]});
      }
      if(data.p_action==="finish")results.push({result:data.p_result,sent:data.p_sent});
      else assert.equal(data.p_device,revision);
      return Response.json(allowed);
    },
    send:async(subscription,notice,key)=>{
      assert.equal(subscription.endpoint,endpoint);
      assert.equal(key,"synthetic-only");
      notices.push(notice);
      if(status instanceof Error)throw status;
      return status;
    }
  });
  const run=(hook="hook",id=job)=>handler(new Request("https://edge.invalid/",{
    method:"POST",headers:{"x-rabota-hook":hook},body:JSON.stringify({action:"prospect",job_id:id})
  }));
  return {run,calls,results,notices};
}
test("a separately authenticated webhook claims one schedule without client details",async()=>{
  const f=await worker();
  assert.equal((await f.run("wrong")).status,401);
  assert.equal((await f.run("hook","!")).status,400);
  assert.equal(f.calls.length,0);
  await Promise.all([f.run(),f.run()]);
  assert.deepEqual(f.results,[{result:"sent",sent:1}]);
  assert.deepEqual(f.notices,[{title:"Работа",body:"Пора связаться с клиентом. Откройте карточку в CRM.",
    tag:"rabota-prospect-"+card,url:"/#prospect="+card}]);
  assert.equal(f.calls.filter(v=>v==="verify").length,1);
});
test("prospect reminder rechecks current assignment and provider before delivery",async()=>{
  for(const options of [{allowed:false},{provider:"https://unrelated.invalid/request"}]){
    const f=await worker(options);
    assert.equal((await (await f.run()).json()).delivered,false);
    assert.equal(f.notices.length,0);
  }
  const expired=await worker({status:410});
  await expired.run();
  assert.deepEqual(expired.calls,["claim","verify","expire","finish"]);
  assert.deepEqual(expired.results,[{result:"expired_subscription",sent:0}]);
  const timeout=await worker({status:Error("synthetic transport timeout")});
  await timeout.run();
  await timeout.run();
  assert.equal(timeout.notices.length,1);
  assert.deepEqual(timeout.results,[{result:"delivery_uncertain",sent:0}]);
});

function page(){
  const source=fs.readFileSync(path.join(__dirname,"../modules/prospect-push.js"),"utf8");
  const opened=[],writes=[],events={};
  let active=false,access=true;
  const screen={hidden:true};
  const location={hash:"#prospect="+card,pathname:"/",search:""};
  const window={location,isSecureContext:true,Notification:{permission:"granted"},PushManager:{},
    history:{replaceState(){location.hash="";}},addEventListener:(key,handler)=>{events[key]=handler;},
    __rdCanShowModule:key=>key==="prospects"&&access,
    __rdOpenProspect:id=>opened.push(id),
    __rdPushDevice:{getSubscription:async()=>({endpoint}),
      subscribeDevice:async check=>check()?{toJSON:()=>({endpoint})}:null}};
  const make=(_,className,text)=>({className,textContent:text,events:{},children:[],
    addEventListener(name,fn){this.events[name]=fn;},append(...nodes){this.children.push(...nodes);},
    replaceChildren(...nodes){this.children=nodes;},contains(node){return this.children.includes(node);},
    setAttribute(name,value){this[name]=value;},classList:{toggle(){}}});
  const container=make("div");
  const context={window,make,Notification:window.Notification,currentRole:null,currentUser:null,
    navigator:{serviceWorker:{}},friendlyError:e=>e.message,
    sharedServices:{withRequestDeadline:work=>work(new AbortController().signal)},
    dbRequest:async(route,method,data)=>{
      assert.equal(route,"rpc/rabota_prospect_push_device");
      assert.equal(method,"POST");
      assert.equal(data.p_device.endpoint,endpoint);
      writes.push(data.p_action);
      if(data.p_action!=="status")active=data.p_action==="enable";
      return active;
    },
    document:{getElementById:()=>screen,querySelector:()=>null,addEventListener(){}}};
  vm.runInNewContext(source,context);
  return {api:window.__rdProspectPush,events,opened,writes,location,container,
    signIn(allowed=true){screen.hidden=false;context.currentRole="manager";context.currentUser={id:"synthetic"};access=allowed;}};
}
test("push route waits for login, consumes the fragment once and respects revocation",()=>{
  for(const allowed of [true,false]){
    const p=page();
    p.api.resume();assert.deepEqual(p.opened,[]);
    p.signIn(allowed);
    p.api.resume();p.api.resume();
    assert.equal(p.location.hash,"");
    assert.deepEqual(p.opened,allowed?[card]:[]);
    p.location.hash="#prospect=invalid";
    p.events.hashchange();
    assert.deepEqual(p.opened,allowed?[card]:[]);
  }
});
test("prospect phone toggle is explicit, deduplicated and scoped to the current account",async()=>{
  const p=page();
  p.signIn();
  p.api.render(p.container,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(p.container.children[0].disabled,true);
  assert.deepEqual(p.writes,[]);
  p.api.render(p.container);
  p.api.render(p.container);
  const wait=()=>new Promise(resolve=>setImmediate(resolve));
  await wait();
  assert.deepEqual(p.writes,["status"]);
  const button=p.container.children[0];
  assert.equal(button["aria-pressed"],"false");
  button.events.click();button.events.click();await wait();
  assert.equal(button["aria-pressed"],"true");
  button.events.click();await wait();
  assert.equal(button["aria-pressed"],"false");
  p.api.reset();
  button.events.click();await wait();
  assert.deepEqual(p.writes,["status","enable","disable"]);
  assert.equal(p.container.children.length,0);
});
