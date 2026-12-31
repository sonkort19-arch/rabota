/* Mobile navigation viewport anchoring browser regression.
 * Uses synthetic data and blocks all real writes. Run with Playwright Chromium or WebKit.
 */
"use strict";
const {chromium,webkit,devices}=require("playwright");
const {mockAccountingSnapshot}=require("./fixtures/legacy-payroll.cjs");
const {setVisualViewport,assertKeyboardField}=require("./fixtures/mobile-keyboard.cjs");
const {assertDock,assertHeaderLayout}=require("./module-navigation-browser.cjs");
const {readFileSync,existsSync}=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date());
const orders=Array.from({length:86},(_,i)=>({
 id:"fake-"+i,name:"Тестовый клиент "+i,address:"Тестовая улица "+i,
 phone:"79990000000",master:"Рауль",assigned_user_id:"master",
 radiator_type:"Алюминиевые",radiators:5,floor_loops:0,
 appointment_date:today,appointment_time:"10:00:00",
 status:i%3===0?"Выполнен":"Записан",price:10000,
 paid:i%3===0,created_at:today+"T07:00:00Z",completed_at:today+"T08:00:00Z"
}));
const members=[
 {user_id:"owner",role:"owner",active:true,email:"owner@test.invalid"},
 {user_id:"master",role:"master",active:true,master_name:"Рауль",email:"master@test.invalid"}
];
async function setup(browser,device){
 const context=await browser.newContext({...device,serviceWorkers:"block"});
 const page=await context.newPage(),writes=[],errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 await context.addInitScript(()=>{
  localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
   access_token:"synthetic",refresh_token:"synthetic",expires_at:4102444800
  }));
 });
 await context.route("**/*",async route=>{
  const req=route.request(),u=new URL(req.url());
  if(u.hostname==="crm.test"){
   const local=path.resolve(root,"."+ (u.pathname==="/" ? "/index.html" : u.pathname));
   if(!local.startsWith(root+path.sep)||!existsSync(local))
    return route.fulfill({status:404,body:"missing"});
   const type=local.endsWith(".css")?"text/css":local.endsWith(".js")?"text/javascript":local.endsWith(".html")?"text/html":"application/json";
   return route.fulfill({contentType:type,body:readFileSync(local)});
  }
  if(req.method()!=="GET"){writes.push(req.url());return route.abort();}
  let value=[];
  if(u.pathname==="/auth/v1/user")value={id:"owner",email:"owner@test.invalid"};
  if(u.pathname.endsWith("/rabota_members"))value=u.searchParams.has("user_id")?[members[0]]:u.searchParams.get("role")==="eq.master"?[members[1]]:members;
  if(u.pathname.endsWith("/rabota_orders"))value=orders;
  if(u.pathname.endsWith("/rabota_finance_operations"))value=[];
  return route.fulfill({contentType:"application/json",body:JSON.stringify(value)});
 });
 await mockAccountingSnapshot(context);
 await page.goto("https://crm.test/");
 await page.locator("#appScreen").waitFor({state:"visible"});
 await page.locator('#rdMobileNav > [data-page="orders"]').click();
 await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
 await page.locator("#owFilterToggle").waitFor({state:"visible"});
 return {page,context,writes,errors};
}

async function goSection(page,section){
 if(section==="expenses"){
  await goSection(page,"finance");
  await page.locator('#financePanel [data-finance-section="expenses"]').click();
  return;
 }
 if(section==="calendar"){
  await page.locator('#rdMobileNav [data-page="orders"]').click();
  await page.locator('#owViewSwitch [data-ow-mode="calendar"]').click();
  return;
 }
 await page.locator('#rdMobileNav > [data-page="'+section+'"]').click();
}

async function assertDocked(page,label){
 const state=await page.locator("#rdMobileNav").evaluate(nav=>{
  const rect=nav.getBoundingClientRect();
  return {
   parent:nav.parentElement?.tagName,
   position:getComputedStyle(nav).position,
   visible:!!(rect.width&&rect.height)&&getComputedStyle(nav).display!=="none",
   bottom:rect.bottom,
   safeBottom:parseFloat(getComputedStyle(document.body).getPropertyValue("--rd-safe-bottom"))||0,
   viewport:window.innerHeight,
   scrollY:document.getElementById("appScreen").scrollTop,
   scrollHeight:document.getElementById("appScreen").scrollHeight,
   height:rect.height
  };
 });
 assert.equal(state.parent,"BODY",label+": dock is direct child of body");
 assert.equal(state.position,"fixed",label+": fixed position");
 assert.equal(state.visible,true,label+": dock remains visible");
 assert.ok(Math.abs(state.bottom+Math.max(12,state.safeBottom)-state.viewport)<=1,label+": capsule clears the bottom edge; "+JSON.stringify(state));
}
async function assertVisualViewport(page,searchOpen){
 const layoutHeight=await page.evaluate(()=>document.documentElement.clientHeight);
 const keyboard={offsetTop:28,height:layoutHeight-260,scale:1};
 const safeTop=47,safeBottom=34;
 await page.evaluate(({safeTop,safeBottom})=>{
  document.body.style.setProperty("--rd-safe-top",safeTop+"px");
  document.body.style.setProperty("--rd-safe-bottom",safeBottom+"px");
 },{safeTop,safeBottom});
 // The iOS keyboard can resize the visual viewport without resizing the layout viewport.
 await setVisualViewport(page,keyboard);
 await page.waitForFunction(({offsetTop,height,safeTop,safeBottom,searchOpen})=>{
  const header=document.getElementById("rdScreenHeader").getBoundingClientRect();
  const profile=document.getElementById("rdProfileTrigger").getBoundingClientRect();
  const content=document.getElementById("appScreen").getBoundingClientRect();
  const dock=document.getElementById("rdMobileNav").getBoundingClientRect();
  const dockButton=document.querySelector("#rdMobileNav .rd-nav-btn").getBoundingClientRect();
  const add=document.getElementById("newOrderBtn").getBoundingClientRect();
  const aligned=(a,b)=>Math.abs(a-b)<2;
  if(!aligned(header.top,offsetTop)||!aligned(content.top,header.bottom)||
   profile.top<header.top+safeTop||add.bottom>=content.bottom)return false;
  if(searchOpen)return dock.height===0&&aligned(content.bottom,offsetTop+height);
  return aligned(content.bottom,offsetTop+height)&&aligned(dock.bottom+safeBottom,content.bottom)&&
   dockButton.bottom<=dock.bottom;
 },{...keyboard,safeTop,safeBottom,searchOpen},{timeout:3000});
 assert.equal(await page.evaluate(()=>document.documentElement.clientHeight),layoutHeight);

 await setVisualViewport(page,{...keyboard,scale:2});
 await page.waitForFunction(()=>document.getElementById("rdScreenHeader").getBoundingClientRect().top===0);
 await assertDocked(page,"pinch zoom leaves the app in its normal layout");
 await setVisualViewport(page,keyboard);
 await page.waitForFunction(()=>document.getElementById("rdScreenHeader").getBoundingClientRect().top>0);
 if(searchOpen){
  const search=page.locator("#owSearchInput");
  await assertKeyboardField(search);
  await search.blur();
  await setVisualViewport(page,{...keyboard,offsetTop:10});
  assert.equal(await page.locator("#rdMobileNav").isVisible(),false,"no flicker between fields");
  await search.focus();
  await setVisualViewport(page,{...keyboard,offsetTop:0});
  await assertKeyboardField(search);
 }
 await setVisualViewport(page,null);
 await page.waitForFunction(()=>document.getElementById("rdScreenHeader").getBoundingClientRect().top===0);
 await assertDocked(page,"visual viewport restored after dismissing keyboard");
 assert.equal(await page.locator("#rdMobileNav").evaluate(nav=>getComputedStyle(nav).bottom),
  safeBottom+"px","home indicator clearance returns even if the input is still focused");
 if(searchOpen)assert.equal(await page.evaluate(()=>document.activeElement.id),"owSearchInput");
 await page.evaluate(()=>{
  document.body.style.removeProperty("--rd-safe-top");
  document.body.style.removeProperty("--rd-safe-bottom");
 });
}
async function assertOrderPages(page,label,expected){
 const rows=page.locator("#orders .rd-list-row:visible");
 const next=page.getByRole("navigation",{name:"Страницы заказов"}).getByRole("button",{name:"Далее",exact:true});
 const seen=[];
 for(let offset=0;offset<expected.length;offset+=40){
  const ids=await rows.evaluateAll(cards=>cards.map(card=>card.dataset.rdOrderId));
  assert.equal(ids.length,Math.min(40,expected.length-offset),label+": page contains the expected number of orders");
  seen.push(...ids);
  if(offset+40<expected.length)await next.click();
 }
 assert.equal(await next.isDisabled(),true,label+": navigation ends on the last page");
 assert.deepEqual(seen.sort(),expected.map(order=>order.id).sort(),label+": every expected order appears exactly once");
}
async function assertDockMotion(page,scroller,scrollHeight,hasTouch){
 const dock=page.locator("#rdMobileNav");
 const frost=()=>page.locator("#rdScreenHeader").evaluate(header=>{
  const layer=getComputedStyle(header,"::before");
  return {opacity:Number(layer.opacity),events:layer.pointerEvents};
 });
 const compact=()=>dock.evaluate(nav=>nav.hasAttribute("data-rd-compact"));
 const opened=()=>page.waitForSelector("#rdMobileNav:not([data-rd-motion])",{timeout:3000});
 const move=(delta,options={})=>scroller.evaluate(async (node,{delta,touch,delay,restore,align})=>{
  const send=(type,y)=>{
   const point={identifier:1,clientX:180,clientY:y};
   node.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),
    {touches:type==="touchend"?[]:[point],changedTouches:[point]}));
  };
  if(align){
   const nav=document.getElementById("rdMobileNav");
   nav.scrollTo({left:nav.scrollWidth,behavior:"smooth"});
  }
  if(touch){
   send("touchstart",420);
   send("touchmove",420-delta);
  }else node.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:delta}));
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  // WebKit can deliver scrolling after several paints. Wait for the actual
  // event and the dock's sample before sending the next change of direction.
  const scrolled=new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(new Error("Missing scroll event for "+delta+"px")),3000);
   node.addEventListener("scroll",()=>{clearTimeout(timeout);resolve()},{once:true});
  });
  if(restore)window.__rdViewportScroll.restore(node.scrollTop+delta);
  else node.scrollTop+=delta;
  if(touch)send("touchend",420-delta);
  await scrolled;
  await new Promise(resolve=>requestAnimationFrame(resolve));
 },{delta,...options});
 const folded=()=>page.waitForFunction(()=>{
  const nav=document.querySelector("#rdMobileNav[data-rd-compact]");
  return nav&&Math.abs(nav.getBoundingClientRect().width-50)<.1;
 },null,{timeout:3000});
 const initial=await dock.boundingBox();
 assert.ok(initial.width>200);
 await page.evaluate(()=>window.__rdViewportScroll.restore(0));
 for(const [dy,opacity] of [[12,.375],[12,.75],[15,1]]){
  await move(dy);
  assert.deepEqual(await frost(),{opacity,events:"none"},"glass follows the first 32px without blocking taps");
 }
 assert.equal(await compact(),false,"39px of slow scrolling keeps all modules visible");
 await move(1);
 await folded();
 const checkCircle=async()=>{
  const info=await dock.evaluate(nav=>{
   const box=nav.getBoundingClientRect(),item=nav.querySelector('[aria-current="page"]');
   const glyph=item.querySelector("svg").getBoundingClientRect();
   return {x:box.x,y:box.y,height:box.height,module:item.dataset.page,
    iconCenter:glyph.left+glyph.width/2,width:glyph.width,
    blocked:nav.contains(document.elementFromPoint(innerWidth/2,box.y+25))};
  });
  assert.equal(info.module,"orders");
  assert.equal(info.blocked,false,"the former dock area belongs to the page");
  assert.ok(Math.abs(info.x-16)<1&&Math.abs(info.y-initial.y)<1&&Math.abs(info.height-50)<.01,JSON.stringify(info));
  assert.ok(Math.abs(info.iconCenter-41)<1&&Math.abs(info.width-23)<.01,JSON.stringify(info));
 };
 await checkCircle();
 await dock.click();
 await opened();
 assert.deepEqual(await dock.boundingBox(),initial);
 assert.deepEqual(await scroller.evaluate(n=>[n.scrollTop,n.scrollHeight]),[40,scrollHeight]);
 assert.equal(await dock.locator('[aria-current="page"]').getAttribute("data-page"),"orders");
 await move(150);
 await move(-19);
 assert.equal(await compact(),true);
 await move(-1);
 assert.equal(await compact(),false,"20px up reverses an unfinished collapse");
 await move(45);
 await folded();
 await move(-25);
 await opened();
 if(hasTouch){
  await move(36,{touch:true});
  await move(6,{touch:true});
  assert.equal(await compact(),false,"separate finger gestures have independent thresholds");
  await move(100,{restore:true});
  assert.equal(await compact(),false,"restoration cancels pending wheel input before collapse");
  await move(45,{delay:420});
  await folded();
  await move(-100,{restore:true});
  assert.equal(await compact(),true,"restoration away from the top cannot expand the dock");
  await move(-25);
  await opened();
  await move(36);
  await page.waitForTimeout(480);
  await move(6);
  assert.equal(await compact(),false,"wheel distance expires between separate bursts");

  // The selected module can be outside the strip after a manual pan.
  const selectionVisible=()=>dock.evaluate(nav=>{
   const bar=nav.getBoundingClientRect();
   const icon=nav.querySelector('[aria-current="page"] svg').getBoundingClientRect();
   return icon.left>=bar.left&&icon.right<=bar.right;
  });
  await dock.evaluate(nav=>nav.scrollTo({left:nav.scrollWidth,behavior:"instant"}));
  assert.equal(await selectionVisible(),false,"selection starts beyond the edge");
  await move(100,{touch:true});
  await folded();
  await checkCircle();
  await dock.tap();
  await opened();
  assert.equal(await selectionVisible(),true,"opening reveals the current module");
  assert.equal(await dock.locator('[aria-current="page"]').getAttribute("data-page"),"orders");
 }
 await page.evaluate(()=>window.__rdViewportScroll.restore(400));
 await move(1);
 assert.equal(await compact(),false,"restoration during momentum does not count as a gesture");
 // A horizontal smooth scroll may still be settling when the page moves.
 await move(100,{touch:true,align:true});
 await folded();
 await checkCircle();
 const size=page.viewportSize();
 await page.setViewportSize({...size,height:size.height-60});
 assert.equal(await compact(),true,"address bar resize preserves the compact dock");
 await page.setViewportSize(size);
 await page.evaluate(()=>window.__rdViewportScroll.restore(0));
 await opened();
 await page.waitForFunction(()=>getComputedStyle(document.getElementById("rdScreenHeader"),"::before").opacity==="0");
}

async function runOne(browser,label,device){
 const {page,context,writes,errors}=await setup(browser,device);
 try{
  await assertDock(page,"owner","orders");
  const header=await assertHeaderLayout(page,"orders");
  const scroller=page.locator("#appScreen");
  const metrics=await scroller.evaluate(node=>({scrollHeight:node.scrollHeight,viewport:node.clientHeight}));
  assert.ok(metrics.scrollHeight>metrics.viewport+700,label+": has long scrollable orders list");
  if(device.viewport.width===390)await assertDockMotion(page,scroller,metrics.scrollHeight,device.hasTouch);
  for(const fraction of [0,.15,.5,1,.25,1,0]){
   await scroller.evaluate((node,v)=>node.scrollTo({top:(node.scrollHeight-node.clientHeight)*v,behavior:"instant"}),fraction);
   await page.waitForTimeout(70);
   await assertDocked(page,label+" scroll "+fraction);
   if(fraction===.5)await assertHeaderLayout(page,"orders",header);
  }
  for(const section of ["calendar","orders","clients","orders","home","orders"]){
   await goSection(page,section);
   await assertDock(page,"owner",section==="calendar"?"orders":section);
  }
  await goSection(page,"home");
  await assertHeaderLayout(page,"home",header);
  assert.equal(await page.locator("#syncStatus").isVisible(),false,label+": routine sync label does not waste space");
  await page.locator("#rdProfileTrigger").click();
  await page.locator("#rdProfileMenu").waitFor();
  await page.locator("#rdProfileTrigger").click();
  await page.locator('#rdMobileNav [data-page="orders"]').click();
  assert.equal(await page.locator("#owSearchToggle").isVisible(),true,label+": orders still have search");
  await goSection(page,"settings");
  await assertDock(page,"owner","settings");
  await page.locator('#rdSettings [data-settings-page="whatsapp"]').click();
  assert.equal(await page.locator("#rdShareRaulTomorrow").isVisible(),true,label+": existing WhatsApp schedule tool remains accessible");
  assert.equal(await page.locator("#rdRaulWhatsAppSettings").isVisible(),true,label+": existing recipient settings remain accessible");
  await page.locator('#rdMobileNav [data-page="orders"]').click();
  const initial=await page.evaluate(()=>window.innerHeight);
  const size=page.viewportSize();
  if(size){
   await page.setViewportSize({width:size.width,height:Math.max(400,size.height-130)});
   await assertDocked(page,label+" shorter viewport");
   await assertHeaderLayout(page,"orders",header);
   await page.setViewportSize(size);
   await assertDocked(page,label+" restored viewport");
   await assertHeaderLayout(page,"orders",header);
  }
  await assertVisualViewport(page,false);
  await page.locator("#owSearchToggle").click();
  await page.locator("#owSearchInput").focus();
  await assertDocked(page,label+" search focused");
  await assertVisualViewport(page,true);
  await page.locator("#owFilterToggle").click();
  await page.locator("#owSearchInput").focus();
  await assertVisualViewport(page,true);
  assert.equal(await page.locator("#owFilters").isVisible(),true,"another keyboard cycle preserves the filters");
  await page.locator("#owSearchInput").blur();
  await page.locator("#owSearchClose").click();

  for(const section of ["home","calendar","clients","finance","reports","settings"]){
    await goSection(page,section);
    await assertHeaderLayout(page,section,header);
    assert.equal(await page.locator("#syncStatus").isVisible(),false,label+": "+section+" does not display routine sync status");
    if(section==="calendar")assert.equal(await page.locator("#calendarPanel").isVisible(),true,label+": calendar remains accessible within Orders");
    await assertDocked(page,label+" "+section+" with shared header");
  }
  assert.equal(await page.locator('#rdMobileNav [data-page="leads"],#rdSideNav [data-page="leads"]').count(),0,label+": consultation absent from navigation");
  await goSection(page,"clients");
  assert.equal(await page.locator("#rdClients #rdClientSearch").isVisible(),true,label+": directory keeps client search");
  assert.equal(await page.locator("#rdClientTabs,#rdLeadSearch").count(),0);
  await assertDocked(page,label+" clients");
  await page.locator('#rdMobileNav [data-page="orders"]').click();
  await page.locator("#owSearchToggle").click();
  assert.equal(await page.locator("#owSearchInput").isVisible(),true,label+": orders search remains");
  await page.locator("#owSearchClose").click();
  await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
  assert.ok(await page.locator("#orders .owner-day-heading").count()>0,label+": orders grouped by appointment day");
  await page.locator("#owFilterToggle").click();
  assert.equal(await page.locator("#owFilterStatus option").count(),6,label+": all statuses and unpaid filter remain available");
  await page.locator("#owFilterStatus").selectOption("Записан");
  await page.locator("#owFilterApply").click();
  const filtered=page.locator("#orders .rd-list-row:visible");
  assert.deepEqual(await filtered.evaluateAll(rows=>[...new Set(rows.map(row=>row.dataset.status))]),["Записан"],label+": filtered cards have the requested status");
  await assertOrderPages(page,label+" status filter",orders.filter(order=>order.status==="Записан"));
  await page.locator("#owFilterSummary button").click();
  await assertOrderPages(page,label+" clearing filters",orders);
  assert.ok(await page.locator("#orders .rd-list-row").count()>0,label+": actual owner order rows are preserved");


  await page.evaluate(()=>document.getElementById("appScreen").hidden=true);
  await page.waitForFunction(()=>document.getElementById("rdMobileNav").hidden);
  assert.equal(await page.locator("#rdMobileNav").isVisible(),false,label+": nav hidden when app screen hidden");
  await page.evaluate(()=>document.getElementById("appScreen").hidden=false);
  await page.waitForFunction(()=>!document.getElementById("rdMobileNav").hidden);
  await assertDocked(page,label+" restored app");
  // The owner modules use the same dock in the same document.
  await page.evaluate(()=>{window.fixtureMobileNavigation=document.getElementById("rdMobileNav")});
  await goSection(page,"expenses");
  await page.locator("#exMain").waitFor();
  await assertHeaderLayout(page,"expenses",header);
  await assertDocked(page,label+" expenses dock");
  await goSection(page,"growth");
  await page.locator("#gwMain").waitFor();
  await assertHeaderLayout(page,"growth",header);
  await assertDock(page,"owner","growth");
  await page.locator('#rdMobileNav [data-page="orders"]').click();
  assert.ok(await page.evaluate(()=>window.fixtureMobileNavigation===document.getElementById("rdMobileNav")),
    label+": the original dock stays mounted");
  await assertDocked(page,label+" after visiting expenses and development");
  assert.deepEqual(writes,[],label+": no database writes");
  assert.deepEqual(errors,[],label+": no page errors");
  console.log("PASS",label,"initial viewport",initial);
 }finally{await context.close();}
}
(async()=>{
 const kind=process.env.TEST_BROWSER||"chromium";
 const browserType=kind==="webkit"?webkit:chromium;
 const browser=await browserType.launch({
  executablePath:process.env.TEST_BROWSER_PATH||undefined,
  args:kind==="chromium"?["--no-sandbox"]:[]
 });
 try{
  for(const width of [320,375,390,430,768]){
   await runOne(browser,kind+" viewport "+width,{viewport:{width,height:820}});
  }
  await runOne(browser,kind+" iPhone 13 emulation",devices["iPhone 13"]);
  await runOne(browser,kind+" Pixel 7 emulation",devices["Pixel 7"]);
 }finally{await browser.close();}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
