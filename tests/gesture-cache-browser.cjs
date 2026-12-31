"use strict";

// The standard isolated fixture intercepts all HTTP and blocks service workers.
const assert=require("node:assert/strict");
const path=require("node:path");
const {chromium,webkit}=require("playwright");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
// Chromium's input pipeline also exercises hit testing, default scrolling,
// implicit clicks and the interaction with the folding dock.
async function nativeInput(browser){
 const f=await fixture(browser,path.resolve(__dirname,".."),390,"manager",{device:"Pixel 7",height:844,hiddenModules:["home"]});
 const {page}=f;
 try{
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.goto("https://crm.test/?view=orders");
  await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
  const target=page.locator("#orders .rd-list-toggle").nth(1);
  await target.waitFor();
  const box=await target.boundingBox(), y=Math.round(box.y+box.height/2);
  const cdp=await page.context().newCDPSession(page);
  const touch=(type,x,y)=>cdp.send("Input.dispatchTouchEvent",{type:"touch"+type,touchPoints:type==="End"?[]:[{x,y}]});
  await touch("Start",308,y);
  for(let x=283;x>=83;x-=25)await touch("Move",x,y);
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const inspect=await page.evaluate(()=>{
   const box=sel=>document.querySelector(sel)?.getBoundingClientRect()?.x;
   return [box('[data-rd-swipe-preview]'),box('.rd-swipe-pill'),box('#rdMobileNav [data-page="orders"]'),box('#rdMobileNav [data-page="clients"]'),document.querySelector('#appTitle').innerText,location.search];
  });
  await touch("End");
  await page.waitForFunction(()=>window.__rdCurrentPage==="clients",{},{timeout:5000});
  assert.equal(inspect[0],165);
  assert.equal(inspect[4],"Клиенты");
  assert.equal(inspect[5],"?view=orders");
  assert.ok(Math.abs(inspect[1]-inspect[2]-(inspect[3]-inspect[2])*225/390)<1.5);
  await touch("Start",170,540);
  for(let y=515;y>=220;y-=25)await touch("Move",170,y);
  await touch("End");
  await page.waitForFunction(()=>document.querySelector("#appScreen").scrollTop>80&&document.querySelector('#rdMobileNav[data-rd-circle]'),null,{timeout:5000});
  assert.equal(await page.evaluate(()=>window.__rdCurrentPage),"clients");
  assert.deepEqual(f.writes,[]);
  console.log("PASS",engine,"browser-dispatched touch, dock tracking and native vertical scrolling");
 }finally{await f.close();}
}

(async()=>{
 const browser=await ({chromium,webkit})[engine].launch({executablePath:process.env.TEST_BROWSER_PATH||undefined});
 try{
  if(engine==="chromium")await nativeInput(browser);
  const f=await fixture(browser,path.resolve(__dirname,".."),390,"manager",{hiddenModules:["home"]});
  const {page}=f;
  try{
   await page.emulateMedia({reducedMotion:"no-preference"});
   // Control idle work explicitly so the first gesture always hits a cold
   // directory, even on machines that finish preparation before page.goto.
   await page.addInitScript(()=>{
    const jobs=[];
    window.requestIdleCallback=job=>jobs.push(job);
    window.flushPreparation=()=>{
     while(jobs.length)jobs.shift()({timeRemaining:()=>5});
    };
   });
   await page.goto("https://crm.test/?view=orders");
   await page.locator("#orders .rd-list-toggle").first().waitFor();
   const result=await page.evaluate(async()=>{
    const app=document.getElementById("appScreen");
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const input=(type,x,timeStamp)=>{
     const finger={identifier:1,target:app,clientX:x,clientY:350};
     const e=Object.assign(new Event(type,{bubbles:true,cancelable:true}),
       {touches:type==="touchcancel"?[]:[finger],changedTouches:[finger]});
     Object.defineProperty(e,"timeStamp",{value:timeStamp});
     app.dispatchEvent(e);
    };
    // The incoming panel is positioned before insertion. Once mounted, each
    // style write moves it. Count the records even if a browser batches them.
    const selector='[data-rd-swipe-preview="clients"]';
    let paints=0;
    const count=records=>{
     for(const record of records)if(record.target.matches(selector))paints++;
    };
    const observer=new MutationObserver(count);
    observer.observe(app,{subtree:true,attributeFilter:["style"]});
    input("touchstart",280,10);
    for(let i=1;i<=12;i++)input("touchmove",280-i*10,10+i);
    count(observer.takeRecords());
    const beforeFrame=paints;
    await frame();
    count(observer.takeRecords());
    observer.disconnect();
    const panel=app.querySelector(selector);
    const drag={cold:!!panel.querySelector(".rd-swipe-loading"),list:document.querySelectorAll(".rd-client").length,
      paints,beforeFrame,offset:app.getBoundingClientRect().right-panel.getBoundingClientRect().left};
    input("touchcancel",160,50);
    return drag;
   });
   await page.locator("[data-rd-swipe-preview]").waitFor({state:"detached"});
   assert.equal(result.beforeFrame,0);
   assert.equal(result.paints,1);
   assert.ok(Math.abs(result.offset-120)<.1,"the first frame uses the last of twelve 10px moves");
   assert.equal(result.cold,true);
   assert.equal(result.list,0,"cancelled cold preview did not build directory rows");
   assert.equal(await page.evaluate(()=>window.__rdCurrentPage),"orders");
   const prepared=await page.evaluate(()=>{
    const nav=document.getElementById("rdMobileNav"),title=document.getElementById("appTitle");
    const before=[location.href,title.textContent,history.length];
    window.flushPreparation();
    const row=nav.rdSwipePreview("clients")?.node.querySelector(".rd-client");
    const unchanged=JSON.stringify(before)===JSON.stringify([location.href,title.textContent,history.length]);
    const dormant=!document.querySelector("#rdHome .rd-panel,#rdProspects .pc-card");
    window.__rdNavigate("clients");
    return {unchanged,dormant,reused:!!row&&row===document.querySelector(".rd-client")};
   });
   assert.deepEqual(prepared,{unchanged:true,dormant:true,reused:true});
   await page.locator(".rd-client").first().waitFor();
   const reuse=await page.evaluate(()=>{
    const list=document.getElementById("rdClientsList");
    const row=name=>[...list.children].find(el=>el.querySelector("strong").textContent===name);
    const first=getOrders()[0],other=getOrders()[1],stable=row(first.name),changed=row(other.name);
    const history=stable.querySelector(".rd-client-open");
    history.focus({preventScroll:true});
    cloudOrders=getOrders().map(order=>order.id===other.id?{...order,address:"Другой дом"}:
      order.id===first.id?{...order,status:"В работе"}:order);
    window.__rdOrdersRevision++;
    window.__rdRefresh();
    const check={stable:row(first.name)===stable,changed:row(other.name)!==changed,focus:document.activeElement===history};
    history.click();
    check.fresh=document.getElementById("rdClientHistory").textContent.includes("В работе");
    return check;
   });
   assert.deepEqual(reuse,{stable:true,changed:true,focus:true,fresh:true});
   const revoked=await page.evaluate(()=>{
    window.__rdNavigate("orders");
    hiddenEmployeeModules.push("clients");
    window.__rdAccess({visibilityChanged:true});
    window.flushPreparation();
    return !document.getElementById("rdMobileNav").rdSwipePreview("clients")&&
      !document.querySelector(".rd-client,#rdClientHistory > *");
   });
   assert.equal(revoked,true,"access revocation clears hidden views and pending idle work");
   assert.deepEqual(f.writes,[]);
   console.log("PASS",engine,"one paint per frame, cold preview, idle reuse, current history and access revocation");
  }finally{await f.close();}
  const owner=await fixture(browser,path.resolve(__dirname,".."),390,"owner");
  try{
   const {page}=owner;
   await page.emulateMedia({reducedMotion:"no-preference"});
   await page.goto("https://crm.test/?view=orders");
   await page.waitForFunction(()=>!!document.getElementById("rdMobileNav")?.rdSwipePreview("home"));
   const state=await page.evaluate(()=>{
    const nav=document.getElementById("rdMobileNav");
    const dashboard=nav.rdSwipePreview("home").node;
    const first=dashboard.querySelector(".rd-home-metric");
    const adjacentOnly=!!first&&!document.querySelector("#rdClientsList .rd-client");
    window.__rdNavigate("home");
    const reused=dashboard.querySelector(".rd-home-metric")===first;
    window.__rdNavigate("orders");
    const revision=window.__rdOrdersRevision;
    cloudOrders=[];
    const stale=!nav.rdSwipePreview("home");
    window.__rdNavigate("home");
    const current=dashboard.querySelector(".rd-home-metric strong").textContent==="0";
    const oldList=!window.__rdOrdersWorkspace.preview();
    return {adjacentOnly,reused,stale,current,oldList,sameRevision:revision===window.__rdOrdersRevision};
   });
   assert.deepEqual(state,{adjacentOnly:true,reused:true,stale:true,current:true,oldList:true,sameRevision:true});
   assert.deepEqual(owner.writes,[]);
   console.log("PASS",engine,"dashboard idle preparation and invalidation on source replacement");
  }finally{await owner.close();}
  const master=await fixture(browser,path.resolve(__dirname,".."),390,"master",{shownModules:["home","clients"]});
  try{
   await master.page.goto("https://crm.test/?view=orders");
   await master.page.locator("#orders :is(.rd-list-toggle,.master-schedule-toggle)").first().waitFor();
   const state=await master.page.evaluate(()=>{
    const nav=document.getElementById("mwMasterNav");
    const cold=!nav.rdSwipePreview("clients")&&!nav.rdSwipePreview("home")&&
      !document.querySelector("#rdClients,#rdHome");
    window.__rdMasterNavigate("home");
    window.__rdMasterNavigate("clients");
    window.__rdMasterNavigate("orders");
    const warm=nav.rdSwipePreview("clients")?.node.id==="rdClients"&&nav.rdSwipePreview("home")?.node.id==="rdHome";
    cloudOrders=getOrders().slice();
    const changed=!nav.rdSwipePreview("clients")&&!nav.rdSwipePreview("home");
    window.__rdMasterNavigate("home");
    window.__rdMasterNavigate("orders");
    window.__rdOrdersRevision++;
    const stale=!nav.rdSwipePreview("clients")&&!nav.rdSwipePreview("home");
    resetAccountData();
    const reset=!nav.rdSwipePreview("clients")&&!nav.rdSwipePreview("home")&&
      !document.querySelector("#rdHome > *,#rdClientsList > *");
    return {cold,warm,changed,stale,reset};
   });
   assert.deepEqual(state,{cold:true,warm:true,changed:true,stale:true,reset:true});
   assert.deepEqual(master.writes,[]);
   console.log("PASS",engine,"master previews only reuse current, already rendered sections");
  }finally{await master.close();}
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
