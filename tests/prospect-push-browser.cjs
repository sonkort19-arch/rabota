"use strict";
// No service worker or network subscription. Exercise the real session,
// routing, card and switch with a local PushManager and the CRM fixture.
const assert=require("node:assert/strict");
const path=require("node:path");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.resolve(__dirname,"..",process.argv.includes("--built")?"dist":".");
const prospect="11111111-1234-1234-1234-123456789012";
const endpoint="https://web.push.apple.com/synthetic";
async function run(browser,role,allowed){
  const f=await fixture(browser,root,360,role,{height:800,standalone:true,
    shownModules:role==="master"&&allowed?["prospects"]:[],
    hiddenModules:role==="manager"&&!allowed?["prospects"]:[]});
  const {page}=f;
  page.setDefaultTimeout(30000);
  let active=false,details=0;
  const actions=[];
  await page.addInitScript(endpoint=>{
    let sub=null;
    const reg={pushManager:{
      getSubscription:async()=>sub,
      subscribe:async()=>sub={endpoint,toJSON:()=>({endpoint})}
    }};
    Object.defineProperty(navigator,"serviceWorker",{value:{
      getRegistration:async()=>reg,register:async()=>reg,ready:Promise.resolve(reg)
    }});
    Object.defineProperty(window,"Notification",{value:{
      permission:"granted",requestPermission:async()=>"granted"
    }});
    Object.defineProperty(window,"PushManager",{value:function(){}});
  },endpoint);
  await page.route("**/rpc/rabota_prospect_read*",route=>{
    const req=route.request();
    assert.equal(req.headers().authorization,"Bearer fixture-access");
    const q=req.method()==="POST"?req.postDataJSON().p_query:JSON.parse(new URL(req.url()).searchParams.get("p_query"));
    const item={id:prospect,inquiry_id:"fixture",next_date:"2026-12-19",status:"active",source:"vk",phone:"79001234567",
      mode:"call",name:"Тест",created_at:"2026-12-18T10:00:00Z",created_by:"fixture-"+role,due:true};
    if(q.action==="detail"){
      assert.equal(q.id,prospect);
      details++;
      return route.fulfill({json:{item,history:[{action:"create",created_at:item.created_at,actor_name:"Тест"}]}});
    }
    return route.fulfill({json:{count:1,items:[item],staff:[],pending:null,more:false}});
  });
  await page.route("**/rpc/rabota_prospect_push_device",route=>{
    const req=route.request();
    assert.equal(req.headers().authorization,"Bearer fixture-access");
    assert.equal(req.method(),"POST");
    const {p_action:action,p_device:device}=req.postDataJSON();
    assert.equal(device.endpoint,endpoint);
    actions.push(action);
    if(action!=="status")active=action==="enable";
    return route.fulfill({json:active});
  });
  try{
    await page.goto("https://crm.test/#prospect="+prospect);
    await page.locator("#appScreen").waitFor();
    if(allowed){
      await page.locator("dialog.pc-sheet .pc-log").waitFor();
      assert.equal(details,1);
      assert.equal(new URL(page.url()).hash,"");
      await page.locator("dialog.pc-sheet .pc-close").click();
      const toggle=page.locator(".prospect-push-button");
      await toggle.click();
      await page.locator('.prospect-push-button[aria-pressed="true"]').waitFor();
      await toggle.click();
      await page.locator('.prospect-push-button[aria-pressed="false"]').waitFor();
      assert.deepEqual(actions,["enable","disable"]);
    }else{
      await page.locator(role==="master"?"#mwMasterNav":"#rdMobileNav").waitFor();
      assert.equal(details,0);
      assert.deepEqual(actions,[]);
      assert.equal(await page.locator("#rdProspects").isVisible(),false);
    }
    assert.deepEqual(f.writes,[]);
  }finally{await f.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const [role,allowed] of [["owner",true],["manager",true],["master",true],["manager",false],["master",false]]){
      await run(browser,role,allowed);
      console.log("PASS",engine,role,allowed?"deep link and explicit push toggle":"blocked push route");
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
