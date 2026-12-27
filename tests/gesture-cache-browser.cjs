"use strict";

// The standard isolated fixture intercepts all HTTP and blocks service workers.
const assert=require("node:assert/strict");
const path=require("node:path");
const {chromium,webkit}=require("playwright");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
(async()=>{
 const browser=await ({chromium,webkit})[engine].launch({executablePath:process.env.TEST_BROWSER_PATH||undefined});
 try{
  const f=await fixture(browser,path.resolve(__dirname,".."),390,"manager",{hiddenModules:["home"]});
  const {page}=f;
  try{
   await page.emulateMedia({reducedMotion:"no-preference"});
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
    const seek=[],waves=window.__rdSwipeWaves;
    window.__rdSwipeWaves=()=>{
     const curve=waves();
     return {seek(value){seek.push(value);curve?.seek(value);},finish(){curve?.finish();}};
    };
    const preview=()=>document.querySelector('[data-rd-swipe-preview="clients"]');
    input("touchstart",280,10);
    for(let i=1;i<=12;i++)input("touchmove",280-i*10,10+i);
    const beforeFrame=seek.length;
    await frame();
    const drag={cold:!!preview()?.querySelector(".rd-swipe-loading"),list:document.querySelectorAll(".rd-client").length,
      paints:seek.length,beforeFrame,fraction:seek[0],expected:120/app.getBoundingClientRect().width};
    input("touchcancel",160,50);
    return drag;
   });
   await page.locator("[data-rd-swipe-preview]").waitFor({state:"detached"});
   assert.equal(result.beforeFrame,0);
   assert.equal(result.paints,1);
   assert.ok(Math.abs(result.fraction-result.expected)<.001);
   assert.equal(result.cold,true);
   assert.equal(result.list,0,"cancelled cold preview did not build directory rows");
   assert.equal(await page.evaluate(()=>window.__rdCurrentPage),"orders");

   await page.evaluate(()=>window.__rdNavigate("clients"));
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
   assert.deepEqual(f.writes,[]);
   console.log("PASS",engine,"one paint per frame, cold preview, stable rows and current history");
  }finally{await f.close();}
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
    window.__rdOrdersRevision++;
    const stale=!nav.rdSwipePreview("clients")&&!nav.rdSwipePreview("home");
    return {cold,warm,stale};
   });
   assert.deepEqual(state,{cold:true,warm:true,stale:true});
   assert.deepEqual(master.writes,[]);
   console.log("PASS",engine,"master previews only reuse current, already rendered sections");
  }finally{await master.close();}
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
