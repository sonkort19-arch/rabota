"use strict";
// Entire page with intercepted HTTP. Before a successful check no submitted balance is displayed.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const root=path.resolve(__dirname,".."),origin="https://crm.test";
const engine=process.env.TEST_BROWSER||"chromium";
const actor="10000000-0000-4000-8000-000000000001";
async function run(browser){
  const context=await browser.newContext({viewport:{width:360,height:800},serviceWorkers:"block",isMobile:true,hasTouch:true});
  const writes=[],errors=[],now=new Date().toISOString();
  const base={verified:true,version:"start-v1",started_at:null,salary_due:60050,wallet_balance:3500000,
    wallet_pending:3500000,wallet_issues:0,staff:[],categories:[],rows:[]};
  let saved=false,revoked=false;
  await context.route("**/*",route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin){
      const file=path.resolve(root,url.pathname==="/"?"index.html":"."+url.pathname);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(!url.hostname.endsWith(".supabase.co"))return route.abort();
    const json=value=>route.fulfill({json:value});
    switch(url.pathname.split("/").at(-1)){
      case "user":return json({id:actor,email:"qa@example.invalid"});
      case "rabota_members":return json([{user_id:actor,active:true,access_api:1,role:"owner",blocked_at:null,archived_at:null}]);
      case "rabota_wallet_v1":return json({count:1});
      case "rabota_access_v1":return json({user_id:actor,role:"owner",revision:1,rights:{},payments_api:1});
      case "rabota_payment_action_v1":{
        const data=req.postDataJSON();
        writes.push(data);
        if(data.p_action==="start"){saved=true;return route.abort("connectionreset");}
        return json({ok:saved,id:writes[0].p_request_id});
      }
      case "rabota_payments_v1":
        if(revoked)return route.fulfill({status:403,json:{code:"42501",message:"Denied"}});
        return json(!saved?base:{...base,started_at:now,initial_card:5000000,initial_cash:340000,
          card:4999950,cash:345000,rows:[
            {id:"1",kind:"withdraw",at_time:now,card:-50,cash:0,status:"active",data:{actor_name:"Тест",note:"Копейки"}},
            {id:"2",kind:"deposit",at_time:now,card:0,cash:5000,status:"active",data:{}},
            {id:"3",kind:"receipt",at_time:now,card:0,cash:0,status:"active",data:{receiver:"master",customer_amount:1100000,cash_effect:false}}
          ]});
      default:return json([]);
    }
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7500);
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
    access_token:"fixture-access",refresh_token:"fixture-refresh",expires_at:4102444800})));
  try{
    await page.goto(origin+"/?view=payments");
    const box=page.locator("#rdPayments"),sheet=page.locator("dialog.py-sheet");
    await box.locator("input[name=cash]").fill("3400");
    await box.locator("input[name=card]").fill("50000");
    await box.locator(".py-primary").click();
    assert.equal(writes.length,0);
    await sheet.locator(".py-primary").click();
    await box.locator(".py-all").waitFor();
    assert.deepEqual(writes.map(r=>r.p_action),["start","check"]);
    assert.equal(writes[1].p_request_id,writes[0].p_request_id);
    assert.deepEqual(writes[0].p_data,{cash:340000,card:5000000,version:"start-v1"});
    const clean=async locator=>(await locator.textContent()).replace(/\s/g,"");
    assert.equal(await clean(box.locator(".py-all strong")),"53449,50₽");
    assert.equal(await clean(box.locator(".py-obligation:last-child strong")),"52849₽");
    assert.equal(await box.locator(".py-tab").count(),4);
    assert.equal(await page.locator('[data-page="wallet"]:visible').count(),0);
    await page.evaluate(()=>window.__rdWallet.refresh());
    const badge=page.locator('#rdMobileNav [data-page="finance"] .rd-reminder-badge');
    await badge.waitFor();
    assert.equal(await badge.innerText(),"1");
    for(const width of [320,360,375,390,393,430,1140]){
      await page.setViewportSize({width,height:820});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      assert.ok(await box.evaluate(el=>el.clientWidth>=280&&el.scrollWidth<=el.clientWidth+1),String(width));
      if(width<=430){
        // The dock clips overflow to allow horizontal swiping. Include the white ring.
        assert.ok(await badge.evaluate(node=>{
          const b=node.getBoundingClientRect(),tab=node.closest("button").getBoundingClientRect();
          return b.width>0&&b.height>0&&b.top>=tab.top+1.5&&b.bottom<=tab.bottom-1.5&&
            b.left>=tab.left+1.5&&b.right<=tab.right-1.5;
        }),"Payment counter must fit inside the mobile tab at "+width);
      }
    }
    await box.locator(".py-card").click();
    assert.equal(await box.locator(".py-row:visible").count(),1);
    await box.locator(".py-row:visible").click();
    assert.match(await sheet.innerText(),/Копейки/);
    await sheet.locator(".py-close").click();
    await box.locator(".py-all").click();
    assert.equal(await box.locator(".py-row:visible").count(),2);
    await box.locator(".py-outside summary").click();
    assert.equal(await box.locator(".py-row:visible").count(),3);
    await box.locator(".py-more").click();
    assert.equal(await sheet.locator(".py-menu-item").count(),4);
    await sheet.locator(".py-close").click();
    await box.locator('[data-payment-tab="staff"]').click();
    await page.waitForURL(/section=staff/);
    await page.goBack();
    await box.locator(".py-all").waitFor();
    assert.equal(await page.locator("#financePanel:visible").count(),0);
    revoked=true;
    await page.evaluate(()=>window.__rdPayments.refresh());
    await box.locator(".py-status .py-secondary").waitFor();
    assert.equal(await box.locator(".py-row,.py-hero").count(),0);
    await page.evaluate(()=>window.__rdPayments.reset());
    assert.equal(await box.textContent(),"");
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);console.log("PASS payments",engine);}finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
