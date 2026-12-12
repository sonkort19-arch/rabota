/* Mobile navigation viewport anchoring browser regression.
 * Uses synthetic data and blocks all real writes. Run with Playwright Chromium or WebKit.
 */
"use strict";
const {chromium,webkit,devices}=require("playwright");
const {mockAccountingSnapshot}=require("./fixtures/legacy-payroll.cjs");
const {setVisualViewport,assertKeyboardField}=require("./fixtures/mobile-keyboard.cjs");
const {assertHeaderLayout}=require("./module-navigation-browser.cjs");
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
 const context=await browser.newContext(device||{});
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
  if(u.pathname.endsWith("/rabota_ai_chats"))value=[];
  if(u.pathname.endsWith("/rabota_ai_messages"))value=[];
  return route.fulfill({contentType:"application/json",body:JSON.stringify(value)});
 });
 await mockAccountingSnapshot(context);
 await page.goto("https://crm.test/");
 await page.locator("#appScreen").waitFor({state:"visible"});
 const mobileOrders=page.locator('.rd-mobilebar [data-page="orders"]');
 if(await mobileOrders.isVisible())await mobileOrders.click();
 else await page.locator('.rd-shell [data-page="orders"]').click();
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
 const direct=page.locator('#rdMobileNav [data-page="'+section+'"]');
 if(await direct.count())await direct.click();
 else{
  await page.locator("#rdMobileMoreBtn").click();
  await page.locator('#rdMobileMoreSheet [data-page="'+section+'"]').click();
 }
}

async function assertDocked(page,label){
 const state=await page.locator("#rdMobileNav").evaluate(nav=>{
  const rect=nav.getBoundingClientRect();
  return {
   parent:nav.parentElement?.tagName,
   position:getComputedStyle(nav).position,
   visible:!!(rect.width&&rect.height)&&getComputedStyle(nav).display!=="none",
   bottom:rect.bottom,
   viewport:window.innerHeight,
   scrollY:document.getElementById("appScreen").scrollTop,
   scrollHeight:document.getElementById("appScreen").scrollHeight,
   height:rect.height
  };
 });
 assert.equal(state.parent,"BODY",label+": dock is direct child of body");
 assert.equal(state.position,"fixed",label+": fixed position");
 assert.equal(state.visible,true,label+": dock remains visible");
 assert.ok(Math.abs(state.bottom-state.viewport)<=3,label+": dock touches bottom; "+JSON.stringify(state));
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
  return aligned(content.bottom,dock.top)&&aligned(dock.bottom,offsetTop+height)&&
   aligned(dock.bottom-dockButton.bottom,safeBottom);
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
 assert.equal(await page.locator("#rdMobileNav").evaluate(nav=>getComputedStyle(nav).paddingBottom),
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
async function runOne(browser,label,device){
 const {page,context,writes,errors}=await setup(browser,device);
 try{
  await assertDocked(page,label+" initial");
  const header=await assertHeaderLayout(page,"orders");
  const tabs=page.locator("#rdMobileNav .rd-nav-btn");
  assert.equal(await tabs.count(),4,label+": four navigation actions");
  assert.deepEqual(await tabs.evaluateAll(items=>items.map(item=>item.dataset.page||(item.id==="rdMobileMoreBtn"?"more":"unknown"))),
    ["home","orders","finance","more"],label+": unified owner destinations");
  const tabGeometry=await tabs.evaluateAll(items=>items.map(i=>{const r=i.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width};}));
  assert.ok(tabGeometry.every(r=>Math.abs(r.top-tabGeometry[0].top)<1&&Math.abs(r.bottom-tabGeometry[0].bottom)<1),label+": four buttons share one row");
  assert.ok(tabGeometry.every((r,i)=>r.width>=44&&(i===0||r.left>=tabGeometry[i-1].right)),label+": tabs are separate, tappable, non-overlapping");
  const scroller=page.locator("#appScreen");
  const metrics=await scroller.evaluate(node=>({scrollHeight:node.scrollHeight,viewport:node.clientHeight}));
  assert.ok(metrics.scrollHeight>metrics.viewport+700,label+": has long scrollable orders list");
  for(const fraction of [0,.15,.5,1,.25,1,0]){
   await scroller.evaluate((node,v)=>node.scrollTo({top:(node.scrollHeight-node.clientHeight)*v,behavior:"instant"}),fraction);
   await page.waitForTimeout(70);
   await assertDocked(page,label+" scroll "+fraction);
   if(fraction===.5)await assertHeaderLayout(page,"orders",header);
  }
  for(const section of ["calendar","orders","clients","orders","home","orders"]){
   await goSection(page,section);
   await assertDocked(page,label+" switch "+section);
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
  await page.locator("#rdMobileMoreBtn").click();
  assert.equal(await page.locator("#rdMobileMoreSheet").isVisible(),true,label+": more menu opens");
  await assertDocked(page,label+" menu");
  const menuState=await page.evaluate(()=>{const sheet=document.getElementById("rdMobileMoreSheet"),nav=document.getElementById("rdMobileNav");const box=sheet.getBoundingClientRect(),dock=nav.getBoundingClientRect();return {parent:sheet.parentElement.tagName,bottom:box.bottom,navTop:dock.top,scroll:sheet.scrollHeight,client:sheet.clientHeight,active:[...nav.querySelectorAll('[aria-current="page"]')].length,available:[...sheet.querySelectorAll("[data-page]")].map(b=>b.dataset.page)};});
  assert.equal(menuState.parent,"BODY",label+": secondary sheet is outside scrolling screen");
  assert.ok(menuState.bottom<=menuState.navTop-1,label+": menu never overlaps dock");
  assert.equal(menuState.active,1,label+": exactly one primary selection");
  assert.deepEqual(menuState.available,["clients","reports","growth","settings","ai"],label+": secondary modules retain their defined order");
  await page.locator("#rdMobileMoreSheet .rd-more-close").click();
  assert.equal(await page.locator("#rdMobileMoreBtn").getAttribute("aria-expanded"),"false",label+": more menu closes");
  await assertDocked(page,label+" menu closes");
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
  assert.equal(await page.locator('#rdMobileNav [data-page="leads"],#rdSideNav [data-page="leads"],#rdMobileMoreSheet [data-page="leads"]').count(),0,label+": consultation absent from navigation");
  await goSection(page,"clients");
  await page.locator('#rdClientTabs [data-client-tab="leads"]').click();
  assert.equal(await page.locator("#rdClients #rdLeads #rdLeadSearch").isVisible(),true,label+": leads retain their own search inside Clients");
  await assertDocked(page,label+" leads within Clients");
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
  // The owner modules use the existing dock and menu in the same document.
  await page.evaluate(()=>{window.fixtureMobileNavigation=document.getElementById("rdMobileNav")});
  await goSection(page,"expenses");
  await page.locator("#exMain").waitFor();
  await assertHeaderLayout(page,"expenses",header);
  await assertDocked(page,label+" expenses dock");
  await goSection(page,"growth");
  await page.locator("#gwMain").waitFor();
  await assertHeaderLayout(page,"growth",header);
  await assertDocked(page,label+" development dock");
  await page.locator("#rdMobileMoreBtn").click();
  assert.ok(await page.locator("#rdMobileMoreSheet").isVisible(),label+": development menu opens");
  await page.locator("#rdMobileMoreVeil").click({position:{x:10,y:10}});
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
