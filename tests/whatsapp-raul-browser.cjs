/* Synthetic browser regression for manual WhatsApp order sharing.
 * Uses synthetic data and blocks all real writes. Run in Chromium or WebKit.
 */
"use strict";
const {chromium,webkit,devices}=require("playwright");
const {mockAccountingSnapshot}=require("./fixtures/legacy-payroll.cjs");
const {readFileSync,existsSync}=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const today=new Date().toISOString().slice(0,10);
const orders=Array.from({length:9},(_,i)=>({
 id:"fake-"+i,name:"Тестовый клиент "+i,address:"Тестовая улица "+i,
 phone:"79990000000",master:"Рауль",assigned_user_id:"master",
 radiator_type:"Алюминиевые",radiators:5,floor_loops:0,
 appointment_date:today,appointment_time:"10:00:00",
 status:i%3===0?"Выполнен":"Записан",price:10000,
 details:null,paid:i%3===0,created_at:today+"T07:00:00Z",completed_at:today+"T08:00:00Z"
}));
const members=[
 {user_id:"owner",role:"owner",active:true,email:"owner@test.invalid"},
 {user_id:"master",role:"master",active:true,master_name:"Рауль",email:"master@test.invalid"}
];
async function setup(browser,device){
 const context=await browser.newContext({...device,serviceWorkers:"block"});
 const page=await context.newPage(),writes=[],errors=[];
 const server={orders:orders.map(row=>({...row})),reads:[]};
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
  if(u.pathname.endsWith("/rabota_orders")){
   const day=u.searchParams.get("appointment_date"),id=u.searchParams.get("id");
   if(day||id){
    server.reads.push(day||id);
    if(server.hold)await server.hold;
    if(server.deny)return route.fulfill({status:403,json:{message:"Access denied"}});
    value=server.orders.filter(row=>day?"eq."+row.appointment_date===day:"eq."+row.id===id);
    const total=value.length;
    if(server.truncate)value=value.slice(0,1);
    const range=value.length?"0-"+(value.length-1):"*";
    const headers={"Access-Control-Expose-Headers":"Content-Range"};
    if(req.headers().prefer==="count=exact")headers["Content-Range"]=range+"/"+total;
    return route.fulfill({json:value,headers});
   }
   value=server.orders;
  }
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
 await page.locator("#owViewSwitch").waitFor({state:"visible"});
 // Sharing tools moved into Settings when calendar and orders were unified.
 await page.locator('#rdMobileNav [data-page="settings"]').click();
 await page.locator('#rdSettings [data-settings-page="whatsapp"]').click();
 await page.locator("#rdShareRaulTomorrow").waitFor({state:"visible"});
 return {page,context,writes,errors,server};
}

const tomorrow=(()=>{const t=new Date(Date.now()+86400000);const p=new Intl.DateTimeFormat("en-US",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(t);return ["year","month","day"].map(k=>p.find(x=>x.type===k).value).join("-")})();
orders.forEach((o,i)=>{o.appointment_date="2026-01-01";o.master="Рауль";o.status="Записан";o.paid=false;o.name="Тестовый клиент "+i;});
orders[0].appointment_date=tomorrow;
orders[0].appointment_time="15:00:00";
orders[1].appointment_date=tomorrow;
orders[1].appointment_time="10:00:00";
orders[2].appointment_date=tomorrow;orders[2].master="Олег";
orders[3].appointment_date=tomorrow;orders[3].status="Отменён";
orders[4].appointment_date=tomorrow;orders[4].status="Выполнен";
async function check(browser,label,device){
 const {page,context,writes,errors,server}=await setup(browser,device);
 try{
  await page.evaluate(()=>{
   window.__whatsappUrls=[];
   window.open=url=>{window.__whatsappUrls.push(url);return {opener:null};};
  });
  const prompts=[],alerts=[];
  page.on("dialog",dialog=>{
   if(dialog.type()==="prompt"){
    prompts.push(dialog.message());
    dialog.accept("+7 918 123 45 67");
   }else if(dialog.type()==="confirm" && dialog.message().includes("Получатель: Рауль")){
     dialog.accept();
   }else {alerts.push(dialog.message());dialog.dismiss();}
  });
  const tomorrowButton=page.locator("#rdShareRaulTomorrow");
  const numberButton=page.locator("#rdRaulWhatsAppSettings");
  assert.equal(await tomorrowButton.isVisible(),true,label+": schedule button visible");
  assert.equal(await numberButton.isVisible(),true,label+": recipient button visible");
  await tomorrowButton.click();
  await page.waitForFunction(()=>window.__whatsappUrls?.length===1);
  assert.equal(prompts.length,1,label+": asks Raul number once");
  const first=await page.evaluate(()=>window.__whatsappUrls[0]||"");
  assert.ok(first.startsWith("https://wa.me/79181234567?text="),label+": opens Raul's saved WhatsApp number");
  const text1=decodeURIComponent(new URL(first).searchParams.get("text")||"");
  assert.match(text1,/Заказов: 2/,label+": only two upcoming Raul jobs");
  assert.ok(text1.indexOf("Тестовый клиент 1")<text1.indexOf("Тестовый клиент 0"),label+": ordered by time");
  assert.doesNotMatch(text1,/Тестовый клиент [234]/,label+": excludes other master, cancelled and completed");
  await tomorrowButton.click();
  await page.waitForFunction(()=>window.__whatsappUrls?.length===2);
  assert.equal(prompts.length,1,label+": second share reuses saved number");
  assert.deepEqual(server.reads,["eq."+tomorrow,"eq."+tomorrow]);
  server.truncate=true;
  assert.equal(await page.evaluate(()=>window.__rdShareTomorrowRaul()),false,"reject a partial result");
  server.truncate=false;
  server.deny=true;
  assert.equal(await page.evaluate(()=>window.__rdShareTomorrowRaul()),false,"reject denied access");
  server.deny=false;
  let release;
  server.hold=new Promise(resolve=>{release=resolve;});
  const pendingRequest=page.waitForRequest(request=>new URL(request.url()).searchParams.has("appointment_date"));
  const pendingShare=page.evaluate(()=>window.__rdShareTomorrowRaul());
  await pendingRequest;
  await page.evaluate(()=>{currentRole="manager";});
  release();
  assert.equal(await pendingShare,false,"ignore a response issued under another role");
  await page.evaluate(()=>{currentRole="owner";});
  server.hold=null;
  const changedDay=await page.evaluate(async()=>{
   const wa=window.__rdWhatsApp,original=wa.tomorrowMoscow;
   let reads=0;
   wa.tomorrowMoscow=()=>reads++?"2099-12-31":original();
   try{return await window.__rdShareTomorrowRaul();}
   finally{wa.tomorrowMoscow=original;}
  });
  assert.equal(changedDay,false,"refuse to forward the previous Moscow day");
  assert.match(alerts.at(-1),/новый день/);
  assert.equal(await page.evaluate(()=>window.__whatsappUrls.length),2);
  // Orders screen card actions remain owner/manager-only.
  await page.locator('#rdMobileNav [data-page="orders"]').click();
  await page.locator('#owViewSwitch [data-ow-mode="all"]').click();
  const row=page.locator("#orders > .rd-list-row").filter({hasText:"Тестовый клиент 0"}).first();
  await row.click();
  const shareOne=page.locator(".rd-order-content .rd-share-raul-wa");
  await shareOne.click();
  await page.waitForFunction(()=>window.__whatsappUrls?.length===3);
  const last=await page.evaluate(()=>window.__whatsappUrls.at(-1)||"");
  const jobText=new URL(last).searchParams.get("text")||"";
  assert.match(jobText.split("\n")[0],/^Дата и время: \d{2}\.\d{2}\.\d{4} · 15:00 МСК$/,
    label+": date/time must be the first line");
  assert.equal(jobText.split("\n")[1],"Новый заказ",label+": normal booked order title");
  assert.doesNotMatch(jobText,/Статус:|Заказ №|Контуры тёплого пола:|не указаны/,label+": no service fields");
  assert.match(jobText,/Тестовая улица 0/,label+": individual draft includes address");
  const moved="2099-12-01";
  Object.assign(server.orders[0],{appointment_date:moved,appointment_time:"14:00:00",address:"Другой адрес"});
  Object.assign(server.orders[8],{appointment_date:moved,appointment_time:"14:00:00"});
  await shareOne.click();
  await page.waitForFunction(()=>window.__whatsappUrls.length===4);
  assert.deepEqual(server.reads.slice(-3),["eq."+tomorrow,"eq.fake-0","eq."+moved]);
  const movedText=await page.evaluate(()=>new URL(window.__whatsappUrls.at(-1)).searchParams.get("text"));
  assert.match(movedText,/01\.12\.2099 · 14:00 МСК\nНа согласование/,"new day collision checked");
  assert.match(movedText,/Другой адрес/);
  server.orders[0].master="Олег";
  await shareOne.click();
  await page.waitForFunction(()=>!document.querySelector(".rd-order-content .rd-share-raul-wa").disabled);
  assert.match(alerts.at(-1),/не отмечен за Раулем/);
  assert.equal(await page.evaluate(()=>window.__whatsappUrls.length),4);
  // Test unsafe scheduling: no link without explicit owner confirmation.
  await page.evaluate(()=>{
   window.__confirmDialogCalls=[];
   window.__rdWhatsAppSaved=window.confirm;
   window.confirm=msg=>{window.__confirmDialogCalls.push(msg);return false;};
   window.__unsafeTestOrder={
     id:"unassigned-test",master:"Рауль",assignedUserId:null,
     name:"Проверка",date:"2026-11-12",time:"18:00",phone:"79181110000",
     address:"Тест",radiators:4,price:10000,status:"Записан",
     details:"ВНИМАНИЕ: система запрещает третью запись."
   };
  });
  const countBefore=await page.evaluate(()=>window.__whatsappUrls.length);
  // Legacy unclassified comments must be blocked before any assignment prompt.
  const legacyBlocked=await page.evaluate(()=>
   window.__rdWhatsApp.shareOne(window.__unsafeTestOrder,[window.__unsafeTestOrder])
  );
  assert.equal(legacyBlocked,false,label+": legacy notes cannot be forwarded");
  assert.equal(await page.evaluate(()=>window.__whatsappUrls.length),countBefore,
    label+": legacy notes never open WhatsApp");
  assert.match(alerts.join("\n"),/старый комментарий/,label+": legacy note warning");

  // After removing legacy notes, the separate missing-assignment guard must prompt.
  await page.evaluate(()=>{window.__unsafeTestOrder.details="";});
  const refused=await page.evaluate(()=>
   window.__rdWhatsApp.shareOne(window.__unsafeTestOrder,[window.__unsafeTestOrder])
  );
  assert.equal(refused,false,label+": owner can cancel unassigned booking");
  assert.equal(await page.evaluate(()=>window.__whatsappUrls.length),countBefore,
    label+": no WhatsApp draft without confirmation");
  assert.match((await page.evaluate(()=>window.__confirmDialogCalls.join("\n"))),/Нет привязки мастера в базе/,
    label+": missing assignment is explained");
  await page.evaluate(()=>{window.confirm=()=>true;});
  const accepted=await page.evaluate(()=>
   window.__rdWhatsApp.shareOne(window.__unsafeTestOrder,[window.__unsafeTestOrder])
  );
  assert.equal(accepted,true,label+": explicit approval opens preliminary draft");
  const preliminary=await page.evaluate(()=>new URL(window.__whatsappUrls.at(-1)).searchParams.get("text"));
  assert.equal(preliminary.split("\n")[1],"На согласование",label+": unassigned remains preliminary");
  // Three bookings on the same day don't automatically require agreement.
  await page.evaluate(()=>{
    const date="2026-11-11";
    window.__testLevan=[
      {id:"levan",master:"Рауль",assignedUserId:"raul-id",name:"Леван",date,time:"10:00",status:"Записан",radiators:4,price:10000},
      {id:"bella",master:"Рауль",assignedUserId:"raul-id",name:"Белла",date,time:"13:00",status:"Записан",radiators:6,price:11000},
      {id:"ruslan",master:"Рауль",assignedUserId:"raul-id",name:"Руслан",date,time:"18:00",status:"Записан",radiators:4,price:10000}
    ];
    window.__ownerWarnings=[];
    window.confirm=message=>{window.__ownerWarnings.push(message);return true;};
    window.__rdWhatsApp.shareOne(window.__testLevan[0],window.__testLevan);
  });
  const scheduledDraft=await page.evaluate(()=>new URL(window.__whatsappUrls.at(-1)).searchParams.get("text"));
  assert.equal(scheduledDraft.split("\n")[0],"Дата и время: 11.11.2026 · 10:00 МСК",label+": Levan date/time first");
  assert.equal(scheduledDraft.split("\n")[1],"Новый заказ",label+": Levan not marked preliminary");
  assert.match((await page.evaluate(()=>window.__ownerWarnings.join("\n"))),/13:00/,
    label+": nearby booking warning is shown to owner before sharing");

  assert.doesNotMatch(preliminary,/ВНИМАНИЕ|система запрещает|№unassigned|Статус:/,
    label+": no internal warnings forwarded");

  assert.equal(await page.evaluate(()=>localStorage.getItem("rd-raul-whatsapp-phone-v1")),"79181234567");
  assert.deepEqual(writes,[],label+": no orders modified");
  assert.deepEqual(errors,[],label+": no page errors");
  console.log("PASS",label,"drafts opened",await page.evaluate(()=>window.__whatsappUrls.length));
 }finally{await context.close();}
}
(async()=>{
 const apple=process.env.TEST_BROWSER==="webkit";
 const browser=await (apple?webkit:chromium).launch({
  executablePath:process.env.TEST_BROWSER_PATH||(apple?undefined:process.env.CHROMIUM_PATH||"/usr/bin/chromium"),
  args:apple?[]:["--no-sandbox"]
 });
 try{
  for(const width of [375,390,768])
   await check(browser,"viewport-"+width,{viewport:{width,height:820}});
  await check(browser,"iPhone 13",devices["iPhone 13"]);
 }finally{await browser.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
