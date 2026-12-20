"use strict";
const assert=require("node:assert/strict");
const {existsSync}=require("node:fs");
const path=require("node:path");
const {chromium,webkit,devices}=require("playwright");
const {setVisualViewport}=require("./fixtures/mobile-keyboard.cjs");
const {assertUiTheme}=require("./fixtures/ui-theme.cjs");

const root=path.resolve(__dirname,"..");
const origin="https://crm.test";
const authKey="rabota-auth-session-v1";
const stamp=Number(new Date("2026-11-20T10:00:00Z"));
const row=(id,role,content,offset)=>({id,role,content,created_at:new Date(stamp+offset).toISOString()});
function deferred(){
 let resolve;
 const promise=new Promise(done=>{resolve=done});
 return {promise,resolve};
}
async function fixture(browser,width,role="owner",profile=null){
 const context=await browser.newContext({
  ...devices["iPhone 13"],viewport:{width,height:760},screen:{width,height:760},serviceWorkers:"block"
 });
 const gates=new Map(), reads=[],writes=[],sentToAI=[],unexpected=[],errors=[];
 const chats=[{id:"chat-a",title:"Чат A"},{id:"chat-b",title:"Чат B"}];
 const messages={
  "chat-a":[row("a1","user","Старый чат A",1)],
  "chat-b":[row("b1","user","Начало чата B",1),row("b2","assistant","Ответ в чате B",2)]
 };
 const state={next:3,holdAI:null,proposal:null,orderReadOverrides:null};
 const orderWrites=[];
 await context.addInitScript(key=>{
  if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({
   access_token:"synthetic-chat-owner",refresh_token:"synthetic",expires_at:4102444800
  }));
 },authKey);
 await context.route("**/*",async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method();
  const table=url.pathname.split("/").pop();
  if(url.origin===origin){
   if(url.pathname==="/api/ai-chat"&&method==="POST"){
    if(profile)assert.equal(request.headers()["x-rabota-access"],"employee");
    sentToAI.push(request.postDataJSON());
    await state.holdAI?.promise;
    return route.fulfill({json:{reply:"Синтетический ответ ИИ",proposal:state.proposal}});
   }
   if(url.pathname==="/fixture"&&method==="GET")return route.fulfill({contentType:"text/html",body:"<!doctype html>"});
   const file=path.resolve(root,"."+url.pathname);
   if(method==="GET"&&file.startsWith(root+path.sep)&&existsSync(file))return route.fulfill({path:file});
   return route.fulfill({status:404,body:""});
  }
  if(!url.hostname.endsWith(".supabase.co"))return route.abort();
  assert.equal(request.headers().authorization,"Bearer synthetic-chat-owner");
  if(table==="user")return route.fulfill({json:{id:"fixture-owner"}});
  if(table==="rabota_members")return route.fulfill({json:[{role,active:true,access_api:profile?1:undefined}]});
  if(profile&&table==="rabota_access_v1")return route.fulfill({json:{user_id:"fixture-owner",role,...profile}});
  if(role!=="owner"&&!profile){
   unexpected.push("Denied role requested "+table);
   return route.abort();
  }
  if(table==="rabota_ai_prepare_order_v3"&&method==="POST"){
   const params=request.postDataJSON();
   orderWrites.push({table,params});
   return route.fulfill({json:{draft_id:"travel-preview",action:params.p_action,name:params.p_client_name,
     date:params.p_date,time:params.p_time,master:params.p_master,phone:params.p_phone,
     price:params.p_price,travel_amount:params.p_travel_amount}});
  }
  if(table==="rabota_ai_confirm_order_v2"&&method==="POST"){
   orderWrites.push({table,params:request.postDataJSON()});
   return route.fulfill({json:{ok:true,order_id:"confirmed-travel-order"}});
  }
  if(table==="rabota_orders"&&method==="GET"&&url.searchParams.get("id")==="eq.confirmed-travel-order"){
   assert.ok(url.searchParams.get("select").split(",").includes("travel_amount"));
   const p=state.proposal;
   return route.fulfill({json:[{id:"confirmed-travel-order",name:p.client_name,master:p.master,
     appointment_date:p.date,appointment_time:p.time+":00",price:p.price,travel_amount:p.travel_amount,
     ...state.orderReadOverrides}]});
  }
  if(table==="rabota_ai_chats"){
   if(method==="GET")return route.fulfill({json:chats});
   if(method==="PATCH"){
    const id=url.searchParams.get("id").slice(3);
    return route.fulfill({json:[chats.find(chat=>chat.id===id)]});
   }
  }
  if(table==="rabota_ai_messages"){
   if(method==="GET"){
    const id=url.searchParams.get("chat_id").slice(3);
    reads.push({id,sort:url.searchParams.get("order")});
    await gates.get(id)?.promise;
    return route.fulfill({json:[...messages[id]].reverse()});
   }
   if(method==="POST"){
    const posted=request.postDataJSON();
    writes.push(posted);
    const saved=row("msg-"+state.next,posted.role,posted.content,state.next++);
    messages[posted.chat_id].push(saved);
    return route.fulfill({json:[saved]});
   }
  }
  unexpected.push(method+" "+table);
  return route.abort();
 });
 const page=await context.newPage();
 page.on("pageerror",error=>errors.push(error.message));
 page.setDefaultTimeout(10000);
 await page.goto(origin+"/ai.html");
 async function close(){
  for(const gate of gates.values())gate.resolve();
  state.holdAI?.resolve();
  await context.close();
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(errors,[]);
 }
 return {context,page,gates,reads,writes,sentToAI,state,orderWrites,close};
}
async function openChat(page,title){
 await page.locator("#menu").click();
 await page.locator("#history").getByRole("button",{name:title,exact:true}).click();
}
async function owner(browser,width){
 const f=await fixture(browser,width);
 const {page,gates,writes,reads,sentToAI,state}=f;
 try{
  await page.locator("#layout").waitFor();
  await assertUiTheme(page,"owner","chat");
  const slow=deferred();
  gates.set("chat-a",slow);
  await openChat(page,"Чат A");
  await page.getByText("Загружаем сообщения…").waitFor();
  assert.equal(await page.locator("#send").isDisabled(),true);
  await openChat(page,"Чат B");
  await page.getByText("Начало чата B").waitFor();
  slow.resolve();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("#conversationTitle").textContent(),"Чат B");
  assert.doesNotMatch(await page.locator("#messageList").textContent(),/Старый чат A/);

  await page.locator("#input").fill("Проверка контекста");
  await setVisualViewport(page,{offsetTop:26,height:340,scale:1});
  assert.ok(await page.locator("#input").evaluate(input=>{
   const rect=input.getBoundingClientRect();
   return document.activeElement===input && rect.top>=26 && rect.bottom<=366;
  }),"chat composer remains above the keyboard");
  await setVisualViewport(page,null);
  await page.locator("#send").click();
  await page.getByText("Синтетический ответ ИИ",{exact:true}).waitFor();
  assert.equal(sentToAI.length,1);
  assert.deepEqual(sentToAI[0].messages.map(message=>message.content),
   ["Начало чата B","Ответ в чате B","Проверка контекста"]);
  assert.ok(reads.every(read=>read.sort==="created_at.desc,id.desc"));
  assert.equal(reads.filter(read=>read.id==="chat-b").length,2,"one open and one refresh for sending");
  assert.deepEqual(writes.map(write=>[write.chat_id,write.role]),[["chat-b","user"],["chat-b","assistant"]]);

  // Another tab changes the signed-in account while an AI response is pending.
  const otherPage=await f.context.newPage();
  await otherPage.goto(origin+"/fixture");
  state.holdAI=deferred();
  const inFlight=page.waitForRequest(request=>new URL(request.url()).pathname==="/api/ai-chat"&&request.method()==="POST");
  await page.locator("#input").fill("Запрос до смены сеанса");
  await page.locator("#send").click();
  await page.getByText("Запрос до смены сеанса",{exact:true}).waitFor();
  await inFlight;
  await otherPage.evaluate(key=>localStorage.removeItem(key),authKey);
  await page.locator("#gate").getByText(/Сеанс изменился/).waitFor();
  state.holdAI.resolve();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("#layout").isHidden(),true);
  assert.equal(await page.locator("#messageList").textContent(),"");
  assert.equal(writes.filter(write=>write.role==="assistant").length,1,"old response cannot write to a cleared session");
  // The fixture closes both tabs with their context. Closing just the second
  // page here can wait indefinitely in WebKit after the intercepted response.
 }finally{await f.close();}
}
async function delegated(browser){
 const profile={revision:1,rights:{"ai.enabled":true,"ai.chat":true}};
 const f=await fixture(browser,390,"manager",profile);
 const {page}=f;
 try{
  await page.locator("#layout").waitFor();
  assert.equal(await page.locator(".quick-question").count(),1);
  await openChat(page,"Чат A");
  await page.getByText("Старый чат A").waitFor();
  await page.locator("#input").fill("Тест сотрудника");
  await page.locator("#send").click();
  await page.getByText("Синтетический ответ ИИ",{exact:true}).waitFor();
  profile.revision++;
  profile.rights["ai.enabled"]=false;
  await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
  await page.locator("#gate").getByText(/Сеанс изменился/).waitFor();
  assert.equal(await page.locator("#layout").isHidden(),true);
  assert.doesNotMatch(await page.locator("#layout").textContent(),/Чат A|Старый чат|Тест сотрудника/);
  assert.equal(f.sentToAI.length,1);
 }finally{await f.close();}
}
async function denied(browser,width,role){
 const f=await fixture(browser,width,role);
 try{
  await f.page.locator("#gate").getByText("ИИ-чат доступен только владельцу приложения.").waitFor();
  assert.equal(await f.page.locator("#layout").isHidden(),true);
  assert.deepEqual(f.writes,[]);
 }finally{await f.close();}
}
async function travelPreview(browser,width,orderReadOverrides){
 const f=await fixture(browser,width);
 const {page,state,orderWrites}=f;
 try{
  state.proposal={action:"create",client_name:"Тестовая запись",master:"Рауль",phone:"79000000000",
   date:"2026-12-18",time:"17:30",price:10000,travel_amount:1000};
  state.orderReadOverrides=orderReadOverrides;
  await page.locator("#layout").waitFor();
  await openChat(page,"Чат A");
  await page.getByText("Старый чат A").waitFor();
  await page.locator("#input").fill("Новый заказ, промывка 10000 ₽, дорога 1000 ₽");
  await page.locator("#send").click();
  await page.locator("#proposalCard").waitFor();
  await assertUiTheme(page,"owner","proposal");
  const lines=await page.locator("#proposalDetails").textContent();
  assert.match(lines,/Стоимость промывки — 10\s000 ₽\nДорога — 1\s000 ₽\nИтого клиенту — 11\s000 ₽/);
  assert.equal(orderWrites.length,1);
  assert.equal(orderWrites[0].params.p_price,10000);
  assert.equal(orderWrites[0].params.p_travel_amount,1000);
  await page.locator("#confirmOrder").click();
  if(orderReadOverrides){
   await page.getByText(/Заказ сохранён в базе, но его повторная проверка/).waitFor();
   assert.equal(await page.locator("#proposalCard").isHidden(),true);
   assert.equal(await page.getByText(/Заявка создана: Тестовая запись/).count(),0);
  }else await page.getByText(/Заявка создана: Тестовая запись/).waitFor();
  assert.equal(orderWrites.length,2);
  assert.equal(orderWrites[1].params.p_draft_id,"travel-preview");
 }finally{await f.close();}
}
async function interruptedConnection(browser){
 const f=await fixture(browser,390);
 const {context,page,state,writes,sentToAI}=f;
 try{
  await page.locator("#layout").waitFor();
  await openChat(page,"Чат B");
  await page.getByText("Начало чата B").waitFor();
  await page.locator("#input").fill("Сообщение при потере сети");
  await context.setOffline(true);
  await page.waitForFunction(()=>!navigator.onLine);
  await page.locator("#send").click();
  await page.getByText("Нет подключения к интернету. Сообщение не отправлено.").waitFor();
  assert.equal(await page.locator("#input").inputValue(),"Сообщение при потере сети");
  assert.deepEqual(writes,[]);
  assert.deepEqual(sentToAI,[]);
  await context.setOffline(false);
  await page.waitForFunction(()=>navigator.onLine);

  await page.evaluate(()=>{
   const setTimer=window.setTimeout.bind(window);
   window.setTimeout=(callback,delay,...args)=>setTimer(callback,delay===80000?300:delay,...args);
  });
  state.holdAI=deferred();
  await page.locator("#send").click();
  await page.getByText("ИИ не ответил вовремя. Повторите запрос.").waitFor();
  assert.equal(await page.locator("#input").isEnabled(),true);
  assert.equal(sentToAI.length,1);
  assert.deepEqual(writes.map(row=>row.role),["user"]);
 }finally{await f.close();}
}

async function versionedSettings(browser){
 const page=await browser.newPage({viewport:{width:375,height:760}});
 try{
  await page.setContent('<section id="aiSettings" aria-label="Настройки ИИ"></section>');
  await page.addScriptTag({path:path.join(root,"modules/ai-settings.js")});
  await page.evaluate(()=>{
   const state={revision:0,instructions:"",allow_create:true,allow_move:true,history:[]};
   window.fixtureSettingsState=state;
   const settings=window.__rdAISettingsSection({
    getScope:()=>1,
    async request(endpoint,method,payload){
     if(method==="GET"&&endpoint==="rpc/rabota_ai_settings_snapshot?p_include_history=true")
      return structuredClone(state);
     if(method!=="POST"||endpoint!=="rpc/rabota_ai_save_settings")throw new Error("Unexpected request");
     if(payload.p_expected_revision!==state.revision)
      throw Object.assign(new Error("Настройки ИИ уже изменились. Обновите раздел"),{status:409});
     Object.assign(state,{revision:state.revision+1,instructions:payload.p_instructions,
      allow_create:payload.p_allow_create,allow_move:payload.p_allow_move});
     const {history,...changed}=state;
     history.unshift({...changed,changed_at:"2026-12-04T00:00:00Z"});
     return structuredClone(state);
    }
   });
   settings.mount(document.getElementById("aiSettings"));
   settings.enter();
  });
  const instructions=page.getByLabel("Дополнительные инструкции");
  const create=page.getByLabel("Предлагать создание заказа");
  const save=page.getByRole("button",{name:"Сохранить",exact:true});
  await page.getByText("Настройки загружены. Версия 0.").waitFor();
  assert.equal(await save.isDisabled(),true);
  await instructions.fill("Короткие ответы");
  await create.uncheck();
  await save.click();
  await page.getByText("Настройки сохранены. Версия 1.").waitFor();
  assert.equal(await create.isChecked(),false);
  await page.getByText(/История версий/).click();
  await page.getByRole("button",{name:"Исходные настройки"}).click();
  assert.equal(await instructions.inputValue(),"");
  assert.equal(await create.isChecked(),true);
  await save.click();
  await page.getByText("Настройки сохранены. Версия 2.").waitFor();
  await instructions.fill("Устаревший черновик");
  await page.evaluate(()=>window.fixtureSettingsState.revision++);
  await save.click();
  await page.getByText(/Настройки ИИ уже изменились/).waitFor();
  assert.equal(await save.isDisabled(),true);
  assert.equal(await instructions.inputValue(),"Устаревший черновик");
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Обновить",exact:true}).click();
  await page.getByText("Настройки загружены. Версия 3.").waitFor();
  assert.equal(await instructions.inputValue(),"");
 }finally{await page.close();}
}

(async()=>{
 const name=process.env.TEST_BROWSER||"chromium";
 const engine=name==="webkit"?webkit:chromium;
 const browser=await engine.launch({
  executablePath:process.env.TEST_BROWSER_PATH||undefined,
  args:name==="chromium"?["--no-sandbox"]:[]
 });
 try{
  await versionedSettings(browser);
  await delegated(browser);
  await interruptedConnection(browser);
  await travelPreview(browser,390,{master:"Другой мастер"});
  for(const width of [320,375,390,430]){
   await owner(browser,width);
   for(const role of ["manager","master"])await denied(browser,width,role);
   await travelPreview(browser,width);
   console.log("PASS",name,width,"AI chat transitions, responses, access roles and travel confirmation");
  }
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
