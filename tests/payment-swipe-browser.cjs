"use strict";
// Entire shell, synthetic payments and fully intercepted HTTP, including slow
// responses and an access revocation while a preview is mounted.
const assert=require("node:assert/strict");
const path=require("node:path");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const actor={user_id:"fixture-owner",role:"owner",active:true,access_api:1};
const stamp=new Date().toISOString();
const snapshot={verified:true,version:"fixture",started_at:stamp,initial_cash:10000,initial_card:500000,
  cash:10000,card:503000,salary_due:0,wallet_balance:2500,wallet_pending:0,wallet_issues:0,
  staff:[{id:"employee",role:"master",holder:true,name:"Тестовый мастер",due:0,active:true}],categories:[],
  rows:Array.from({length:30},(_,i)=>({id:"row-"+i,kind:"deposit",cash:0,card:100,
    at_time:stamp,status:"active",data:{}}))};

async function run(browser){
  const f=await fixture(browser,path.resolve(__dirname,process.argv.includes("--built")?"../dist":".."),390,"owner",{standalone:true,height:844});
  const {page}=f;
  let hold=null,denied=false,release;
  let walletReads=0,releasePreview,walletDenied=false;
  const firstPreview=new Promise(resolve=>{releasePreview=resolve;});
  const block=()=>{hold=new Promise(resolve=>{release=resolve;});};
  const unblock=()=>{hold=null;release?.();};
  const ready=selector=>page.locator(selector).first().waitFor();
  const tab=key=>page.locator('#rdPayments [data-payment-tab="'+key+'"]');
  const settled=()=>page.locator("[data-rd-swipe-preview]").waitFor({state:"detached"});
  await page.route("**/rabota_members?*",route=>route.fulfill({json:[actor]}));
  await page.route("**/rpc/rabota_access_v1?*",route=>route.fulfill({json:{...actor,revision:1,rights:{},payments_api:1,earnings_api:1}}));
  await page.route("**/rpc/rabota_payment_staff_v1",route=>route.fulfill({json:{
    ...snapshot.staff[0],earned:0,paid:0,history:[],today:stamp.slice(0,10)}}));
  await page.route("**/rpc/rabota_earn_statement_v1",route=>route.fulfill({json:{
    role:"master",member_id:"employee",orders:[],work:0,earned:0,held:0}}));
  await page.route("**/rpc/rabota_payments_v1",async route=>{
    assert.equal(route.request().method(),"GET");
    await hold;
    if(denied)return route.fulfill({status:403,json:{code:"42501",message:"Denied"}});
    return route.fulfill({json:snapshot});
  });
  await page.route("**/rpc/rabota_wallet_v1",async route=>{
    if(route.request().postDataJSON().p_count)return route.fulfill({json:{count:0}});
    const read=++walletReads;
    if(read===1)await firstPreview;
    else await hold;
    if(walletDenied)return route.fulfill({status:403,json:{code:"42501",message:"Denied"}});
    return route.fulfill({json:{count:0,master:false,balance:2500+read*100}});
  });
  await page.route("**/rpc/rabota_earn_links_v1",route=>{
    assert.deepEqual(route.request().postDataJSON(),{});
    return route.fulfill({json:{orders:[]}});
  });
  await page.route("**/rpc/rabota_payment_income_v1",route=>route.fulfill({json:{
    ...actor,as_of:stamp,clients:[],orders:[],expenses:[],manager:[]}}));
  const drag=async(selector,to,left=true,cancel=false)=>{
    const original=page.url();
    const middle=await page.evaluate(async({selector,left,cancel})=>{
      const target=document.querySelector(selector);
      const screen=document.getElementById("appScreen");
      const source=target.closest(".py-content,#rdWallet,#rdClients");
      const x=left?300:90,dx=left?-180:180;
      const send=(type,offset)=>{
        const touch={identifier:3,clientX:x+offset,clientY:360,target};
        target.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),
          {touches:/end|cancel/.test(type)?[]:[touch],changedTouches:[touch]}));
      };
      send("touchstart",0);send("touchmove",dx);
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const panel=screen.querySelector("[data-rd-swipe-preview]");
      if(panel?.dataset.rdSwipePreview==="wallet"&&!panel.querySelector("#rdWallet[inert] .wl-main"))
        throw Error("The incoming wallet must already have a read-only balance card");
      const rect=panel?.getBoundingClientRect(),area=screen.getBoundingClientRect();
      const frost=Number(getComputedStyle(document.getElementById("rdScreenHeader"),"::before").opacity);
      const expected=(Math.min(1,screen.scrollTop/32)*210+Math.min(1,panel.scrollTop/32)*180)/390;
      if(Math.abs(expected-frost)>.001)throw Error("Header opacity "+frost+" vs "+expected);
      const state={to:panel?.dataset.rdSwipePreview,url:location.href,
        top:panel.scrollTop,
        aligned:!!rect&&Math.abs(rect.x-area.x-(left?210:-210))<1&&Math.abs(rect.y-area.y)<1,
        outgoing:parseFloat(source.style.translate),incoming:parseFloat(panel?.style.translate),
        inert:panel?.inert};
      send(cancel?"touchcancel":"touchend",dx);
      return state;
    },{selector,left,cancel});
    const {top,...state}=middle;
    assert.deepEqual(state,{to,url:original,aligned:true,outgoing:left?-180:180,incoming:left?210:-210,inert:true});
    await settled();
    if(cancel)assert.equal(page.url(),original);
    return top;
  };
  try{
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.goto("https://crm.test/?view=payments");
    await ready(".py-content:not([inert]) .py-all");
    await require("./fixtures/payment-indicator.cjs")(page);
    await page.locator(".py-card").click();
    await drag(".py-all","income",true,true);
    assert.equal(await tab("cash").getAttribute("aria-current"),"page");
    const cashBottom=await page.locator("#appScreen").evaluate(screen=>{
      screen.scrollTop=screen.scrollHeight;
      return screen.scrollTop;
    });
    assert.ok(cashBottom>280);
    await drag(".py-row","income");
    await ready(".py-content:not([inert]) .pinc-toggle");
    await page.getByLabel("Предыдущий период").click();
    const month=await page.locator(".pinc-toggle").innerText();
    assert.equal(walletReads,0);
    const preparing=page.waitForRequest(req=>req.url().endsWith("/rpc/rabota_wallet_v1")&&!req.postDataJSON().p_count);
    await drag(".pinc","staff");
    await preparing;
    await ready(".py-content:not([inert]) .pys-row");
    await page.locator(".pys-row").click();
    await page.locator(".pys-month").selectOption("previous");
    await page.locator(".pys-month").blur();
    await ready(".pys-hero");
    block();
    await drag(".pys-hero","wallet");
    const amount=()=>page.locator("#rdWallet .wl-amount").first().innerText();
    assert.match(await amount(),/25,00/);
    assert.equal(walletReads,1);
    releasePreview();
    await ready("#rdWallet[inert] .wl-refresh");
    assert.match(await amount(),/26,00/);
    await page.locator("#rdWallet .wl-add").evaluate(button=>button.click());
    assert.equal(await page.locator("dialog[open]").count(),0);
    unblock();
    await ready("#rdWallet:not([inert]) .wl-screen");
    assert.match(await amount(),/27,00/);
    await drag(".wl-screen","clients");
    assert.equal(await page.evaluate(()=>window.__rdCurrentPage),"clients");
    await drag("#rdClients","finance",false);
    assert.equal(await tab("wallet").getAttribute("aria-current"),"page");
    await ready("#rdWallet:not([inert]) .wl-screen");
    assert.equal(await page.locator("#appScreen > #rdWallet").count(),1);
    // Both the payment snapshot and the employee statement must be checked
    // again. Keep the complete previous report visible but inert until then.
    let releaseStatement;
    const pendingStatement=new Promise(resolve=>{releaseStatement=resolve;});
    await page.route("**/rpc/rabota_earn_statement_v1",async route=>{
      await pendingStatement;await route.fallback();
    },{times:1});
    block();
    try{
      await drag(".wl-screen","staff",false);
      assert.equal(await page.locator(".py-content[inert] .pys-hero").count(),1);
      const read=page.waitForRequest("**/rpc/rabota_earn_statement_v1");
      unblock();
      await read;
      assert.equal(await page.locator(".pys-staff[inert] .pys-hero").count(),1);
      assert.equal(await page.locator(".pys-month").inputValue(),"previous");
    }finally{releaseStatement();}
    await ready(".py-content:not([inert]) .pys-staff:not([inert]) .pys-hero");
    // A completed background read should already be drawn before touchstart.
    await page.waitForFunction(()=>document.querySelector("#rdWallet[hidden][inert] .wl-amount")?.textContent.includes("29,00"));
    await drag(".pys-hero","wallet",true,true);
    assert.equal(walletReads,4);
    assert.equal(await page.locator(".pys-month").inputValue(),"previous");
    // Losing just the wallet permission must clear a borrowed screen before
    // touchend, even if the rest of the payment workspace is still allowed.
    block();
    walletDenied=true;
    await page.evaluate(async()=>{
      void window.__rdWallet.prepare();
      const target=document.querySelector(".pys-hero");
      for(const [type,x] of [["touchstart",300],["touchmove",150]])
        target.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),
          {touches:[{identifier:5,clientX:x,clientY:300}]}));
      await new Promise(requestAnimationFrame);
    });
    await ready('[data-rd-swipe-preview="wallet"] .wl-amount');
    unblock();
    await settled();
    assert.equal(await page.locator("#rdWallet > *").count(),0);
    assert.equal(await tab("staff").getAttribute("aria-current"),"page");
    await drag(".pys-hero","income",false);
    await ready(".py-content:not([inert]) .pinc-toggle");
    assert.equal(await page.locator(".pinc-toggle").innerText(),month);
    // Re-enter via the dock while snapshot verification is suspended.
    await page.evaluate(()=>window.__rdNavigate("orders"));
    block();
    await page.evaluate(()=>window.__rdNavigate("finance"));
    assert.equal(await tab("income").getAttribute("aria-current"),"page");
    assert.equal(await page.locator(".pinc-toggle").innerText(),month);
    assert.equal(await page.locator(".py-content[inert] .pinc").count(),1);
    assert.equal(await page.locator(".py-status").innerText(),"");
    unblock();
    await ready(".py-content:not([inert]) .pinc-toggle");
    block();
    assert.equal(await drag(".pinc","cash",false),cashBottom);
    await ready(".py-content[inert] .py-card[aria-pressed=true]");
    assert.equal(await page.evaluate(()=>document.getElementById("appScreen").scrollTop),cashBottom);
    assert.equal(await page.locator(".py-status").innerText(),"");
    assert.equal(await page.locator(".py-expense").evaluate(node=>!!node.closest("[inert]")),true);
    unblock();
    await ready(".py-content:not([inert]) .py-expense");
    // On permission loss, even a borrowed page must be purged synchronously.
    denied=true;
    await page.evaluate(async()=>{
      const target=document.querySelector(".py-row");
      for(const [type,x] of [["touchstart",300],["touchmove",150]])
        target.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),
          {touches:[{identifier:5,clientX:x,clientY:300}]}));
      await new Promise(resolve=>requestAnimationFrame(resolve));
      if(!document.querySelector("[data-rd-swipe-preview]"))throw Error("Missing preview");
      window.__rdPayments.refresh();
    });
    await ready(".py-status .py-secondary");
    await settled();
    assert.equal(await page.locator("#rdPayments .py-row,#rdPayments .pinc,#rdWallet .wl-screen").count(),0);
    await page.evaluate(()=>window.__rdPayments.reset());
    assert.equal(await page.evaluate(()=>window.__rdPayments.lastTab()),null);
    assert.deepEqual(f.writes,[]);
  }finally{releasePreview();unblock();await f.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH||undefined});
  try{await run(browser);console.log("PASS",engine,"payment swipes, nested boundaries, state, stale controls and revocation");}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
