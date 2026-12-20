"use strict";
// Full local shell. The shared fixture blocks all unmatched external traffic,
// Web Push and Service Workers. All monetary values in the RPC fixture are cents.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.resolve(__dirname,"..",process.argv.includes("--built")?"dist":".");
const now="2026-12-22T11:25:01Z";
const captured=process.env.WALLET_SCREENSHOTS;
const sale={id:1,kind:"payment",delta:350000,saldo:350000,created_at:now,
  detail:{order_number:12345,service:1000000,travel:100000,discount:0,master:650000,
    total:1100000,cash:500000,card:600000,receiver:"master"}};
const pending={id:"test-transfer",direction:"to_company",amount:3500000,created_at:now,
  sender:"Тестовый мастер",mine:false,status:"pending"};
const last={...pending,id:"earlier",status:"confirmed",cash:2000000,card:1500000,
  receiver:"Тестовый сотрудник",decided_at:now};
const expense={id:"test-expense",mine:false,amount:200001,purpose:"Расходники для промывки",revision:1,
  author:"Тестовый мастер",payer:"master",created_at:now,status:"pending",receipt:true};
const masterRights=["balance","send","transfers","expenses","confirm_reverse","expense_add","correct"];

async function session(browser,role,access,width=390){
  const f=await fixture(browser,root,width,role,{height:844,standalone:width<700,touch:width<700});
  const {page}=f;
  page.setDefaultTimeout(12000);
  const control={writes:[],receipts:[],lost:false,failBefore:false,deny:false,revision:0,access,
    snapshot:{master:role==="master",count:0}};
  const user_id="fixture-"+role;
  const roles={role,user_id,active:true,access_api:1,full_name:"Тестовый сотрудник",
    master_name:role==="master"?"Тестовый мастер":null};
  await page.route("**/rabota_members?*",route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.get("user_id")==="eq."+user_id&&params.has("limit"))
      return route.fulfill({json:[roles]});
    return route.fallback();
  });
  await page.route("**/rpc/rabota_access_v1*",route=>{
    const rights={"wallet.enabled":control.access!==null,"orders.enabled":true,"orders.full":role!=="helper","home.enabled":true,
      "calendar.enabled":role!=="helper","settings.enabled":true,"prospects.enabled":!["master","helper"].includes(role),
      "clients.enabled":!["master","helper"].includes(role),"reminders.enabled":role!=="helper","salary.enabled":role!=="helper"};
    for(const key of control.access||[])rights["wallet."+key]=true;
    return route.fulfill({json:{user_id,role,revision:control.revision,rights,
      wallet_master:role==="master",wallet_master_id:"fixture-master"}});
  });
  const receipts=new Map();
  await page.route("**/rpc/rabota_wallet_*",route=>{
    const req=route.request(),endpoint=new URL(req.url()).pathname.split("/").pop();
    assert.equal(req.headers().authorization,"Bearer fixture-access");
    assert.equal(req.method(),"POST");
    const payload=req.postDataJSON();
    if(control.deny)return route.fulfill({status:403,json:{code:"42501",message:"Доступ отозван"}});
    if(endpoint==="rabota_wallet_v1")return route.fulfill({json:payload.p_count?
      {count:control.snapshot.count}:control.snapshot});
    if(endpoint==="rabota_wallet_request_v1"){
      control.receipts.push(payload.p_request_id);
      return route.fulfill({contentType:"application/json",body:JSON.stringify(receipts.get(payload.p_request_id)||null)});
    }
    if(endpoint==="rabota_wallet_receipt_v1"){
      assert.equal(payload.p_id,expense.id);
      return route.fulfill({json:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="});
    }
    if(endpoint==="rabota_wallet_audit_v1")
      return route.fulfill({json:[{seq:1,actor:"Тестовый сотрудник",action:"receive",previous:pending,current_record:last,created_at:now}]});
    if(endpoint==="rabota_wallet_resolve_v1"){
      assert.equal(role,"owner");
      assert.equal(payload.p_receiver,"master");
      assert.equal(payload.p_reason,"Подтверждение в чеке");
      const request_id=payload.p_request_id;
      receipts.set(request_id,{ok:true,request_id,receiver:"master"});
      control.snapshot.issues=[];
      return route.abort("connectionreset");
    }
    if(endpoint==="rabota_wallet_resolution_v1"){
      control.receipts.push(payload.p_request_id);
      return route.fulfill({json:receipts.get(payload.p_request_id)});
    }
    assert.equal(endpoint,"rabota_wallet_act_v1");
    assert.match(payload.p_request_id,/^[\da-f-]{36}$/);
    control.writes.push(payload);
    if(control.conflict){
      control.conflict=false;
      return route.fulfill({status:409,json:{code:"23505",message:"Конфликт операций"}});
    }
    if(control.failBefore){
      control.failBefore=false;
      return route.abort("connectionreset");
    }
    const result={id:"test-saved",status:payload.p_action==="expense"||payload.p_action==="send"?"pending":"confirmed"};
    receipts.set(payload.p_request_id,result);
    if(control.next){
      control.snapshot=control.next;
      control.next=null;
    }
    if(control.lost){control.lost=false;return route.abort("connectionreset");}
    return route.fulfill({json:result});
  });
  const nav=page.locator(role==="helper"?'#helperScreen [data-page="wallet"]':
    role==="master"?'#mwMasterNav [data-mw-page="wallet"]':
    width>=700?'#rdSideNav [data-page="wallet"]':'#rdMobileNav [data-page="wallet"]');
  const panel=page.locator("#rdWallet"),modal=page.locator("dialog.wl-sheet");
  const press=(label,target=panel)=>target.getByRole("button",{name:label,exact:true}).click();
  async function checkLayout(){
    assert.ok(await panel.evaluate(n=>n.scrollWidth<=n.clientWidth+1&&n.getBoundingClientRect().right<=innerWidth+1));
    assert.deepEqual(await panel.locator("button:visible").evaluateAll(nodes=>nodes.filter(node=>{
      const r=node.getBoundingClientRect();
      return r.width<44||r.height<44||r.left<0||r.right>innerWidth+1;
    }).map(n=>n.textContent)),[]);
  }
  async function open(snapshot,query=""){
    Object.assign(control.snapshot,snapshot);
    await page.goto("https://crm.test/"+query);
    if(!query)await nav.click();
    await panel.locator(".wl-screen").waitFor();
    await checkLayout();
  }
  async function capture(name){
    if(!captured||engine!=="chromium")return;
    await page.evaluate(()=>document.fonts.ready);
    fs.mkdirSync(captured,{recursive:true});
    await page.screenshot({path:path.join(captured,name+".png"),animations:"disabled",scale:"css"});
  }
  const refresh=async snapshot=>{
    Object.assign(control.snapshot,snapshot);
    await page.evaluate(()=>window.__rdWallet.refresh());
    await checkLayout();
  };
  return {...f,nav,panel,modal,control,press,open,refresh,checkLayout,capture};
}
async function owner(browser){
  const f=await session(browser,"owner",[]);
  const {page,panel,modal,press,control}=f;
  try{
    await f.open({count:1,balance:350000,revision:1,orders:1,share:350000,costs:0,unreviewed:1,
      last,entries:[sale],transfers:[last],expenses:[expense],analytics:{orders:1,share:350000}});
    await f.capture("wallet-owner");
    assert.equal(await f.nav.locator(".rd-reminder-badge").innerText(),"1");
    await press("Сверка баланса");
    await modal.locator("summary").first().click();
    await modal.getByText("Дорога",{exact:true}).waitFor();
    assert.match(await modal.innerText(),/Дорога/);
    await press("Закрыть",modal);
    await press("Журнал действий");
    await modal.locator("summary").first().click();
    assert.match(await modal.innerText(),/Тестовый сотрудник/);
    await press("Закрыть",modal);
    await f.refresh({issues:[{id:"synthetic-order",order_number:12345,amount:1100000,
      version:now,kind:"legacy_receiver",reason:"Не указан фактический получатель."}]});
    await press("Уточнить получателя");
    assert.equal(await modal.locator("select").inputValue(),"");
    await modal.locator("select").selectOption("master");
    await modal.locator("textarea").fill("Подтверждение в чеке");
    await press("Подтвердить получателя",modal);
    await panel.getByText("Уточнить получателя").waitFor({state:"detached"});
    assert.equal(control.receipts.length,1);
    await press("Открыть чек");
    await panel.locator(".wl-receipt").waitFor();
    await press("Подтвердить");
    assert.match((await modal.innerText()).replace(/\s/g,""),/Компания1000,01₽·Рауль1000,00₽/);
    control.next={...control.snapshot,count:0,expenses:[],unreviewed:0,balance:249999,revision:2};
    await press("Подтвердить",modal);
    await f.nav.locator(".rd-reminder-badge").waitFor({state:"detached"});
    assert.deepEqual(control.writes[0].p_data,{id:expense.id,amount:200001,revision:1,allocation:"half"});
    assert.equal(await f.nav.locator(".rd-reminder-badge").count(),0);
    await f.refresh({balance:-350000});
    await press("Передал Раулю");
    await modal.locator("select").selectOption("card");
    await press("Передал Раулю",modal);
    await modal.waitFor({state:"detached"});
    assert.deepEqual(control.writes.at(-1).p_data,{amount:350000,revision:2,cash:0});
    await page.locator('#rdMobileNav [data-page="finance"]').click();
    await page.locator('[data-finance-section="expenses"]').click();
    await page.locator("#newExpenseBtn").click();
    await page.locator("#exAmount").fill("2000,01");
    await page.locator("#exCategory").selectOption("Расходники");
    await page.getByLabel("Связать с кассой Рауля").check();
    await page.locator("#exDialog").getByLabel("Кто заплатил").selectOption("company");
    await page.locator("#exSave").click();
    await page.locator("#exDialog").waitFor({state:"hidden"});
    assert.deepEqual(control.writes.at(-1).p_data,{amount:200001,purpose:"[Расходники]",payer:"company",method:"cash",allocation:"half"});
    assert.equal(f.writes.filter(row=>row.endpoint==="rabota_record_expense_v1").length,0);
  }finally{await f.close();}
}
async function master(browser){
  const f=await session(browser,"master",masterRights,360);
  const {panel,modal,press,control}=f;
  try{
    await f.open({balance:350000,revision:1,unreviewed:0});
    await f.capture("wallet-master");
    assert.equal(await panel.getByText("Сверка баланса").count(),0);
    await press("Отдал деньги");
    await f.refresh({balance:700000,revision:2});
    assert.equal(await modal.count(),0);
    assert.equal(control.writes.length,0);
    await press("Добавить расход");
    assert.equal(await modal.locator("select").count(),0);
    await modal.getByLabel("Сумма, ₽").fill("2000,01");
    await modal.locator("textarea").fill(expense.purpose);
    const sample=await f.page.evaluate(()=>{
      const canvas=document.createElement("canvas");
      canvas.getContext("2d").fillText("TEST",10,10);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    await modal.locator('[type="file"]').setInputFiles({name:"test.png",mimeType:"image/png",
      buffer:Buffer.from(sample,"base64")});
    control.next={...control.snapshot,unreviewed:1,expenses:[{...expense,mine:true}]};
    await press("Отправить",modal);
    await panel.getByText(/после проверки расходов/).or(modal.locator(".wl-error:visible")).waitFor();
    assert.deepEqual(await modal.locator(".wl-error").allTextContents(),[]);
    assert.deepEqual(Object.keys(control.writes.at(-1).p_data).sort(),["amount","purpose","receipt"]);
    assert.match(control.writes.at(-1).p_data.receipt,/^data:image\/jpeg;base64,/);
    assert.equal(await panel.getByText("Отдал деньги").count(),0);
    await f.refresh({unreviewed:0,balance:3500000,revision:3});
    await press("Отдал деньги");
    control.next={...control.snapshot,pending:{...pending,mine:true},balance:3850000};
    await press("Отдал деньги",modal);
    await panel.getByText("Накопилось после передачи").waitFor();
    assert.match((await panel.innerText()).replace(/\s/g,""),/\+3500,00₽/);
    assert.deepEqual(control.writes.at(-1).p_data,{amount:3500000,revision:3});
    assert.equal(await panel.getByText("Получил").count(),0);
    await f.refresh({pending:null,balance:0});
    await panel.getByText("Расчёты закрыты").waitFor();
    await f.refresh({balance:-350000});
    await panel.getByText("Компания должна вам").waitFor();
    await f.refresh({pending:{...pending,direction:"to_master",amount:350000,cash:100000,card:250000},count:1});
    await press("Получил");
    assert.equal(await modal.locator("select").count(),0);
    control.next={...control.snapshot,pending:null,count:0,balance:0};
    await press("Получил",modal);
    await panel.getByText("Расчёты закрыты").waitFor();
    assert.deepEqual(control.writes.at(-1).p_data,{amount:350000,id:pending.id});
  }finally{await f.close();}
}
async function manager(browser){
  const f=await session(browser,"manager",["receive"],430);
  const {panel,modal,press,control}=f;
  try{
    await f.open({count:1,pending});
    assert.doesNotMatch(await panel.innerText(),/Отклонить|История|Сверка|Добавить|Прибыль|Накопилось/);
    await press("Получил");
    await modal.locator("select").selectOption("mixed");
    await modal.locator("input").fill("20000");
    assert.match((await modal.innerText()).replace(/\s/g,""),/Накарту15000,00₽/);
    await f.capture("wallet-delegate");
    control.next={...control.snapshot,pending:null,count:0};
    control.lost=true;
    await press("Получил",modal);
    await panel.getByText("Нет передач на подтверждение").waitFor();
    assert.equal(control.writes.length,1);
    assert.equal(control.writes[0].p_action,"receive");
    assert.deepEqual(control.writes[0].p_data,{id:pending.id,amount:3500000,cash:2000000});
    assert.deepEqual(control.receipts,[control.writes[0].p_request_id]);
    await f.refresh({pending,count:1});
    await press("Получил");
    control.conflict=true;
    await press("Получил",modal);
    await modal.locator(".wl-error:visible").waitFor();
    assert.deepEqual(control.receipts,[control.writes[0].p_request_id]);
    control.deny=true;
    await press("Получил",modal);
    await modal.waitFor({state:"detached"});
    assert.equal(await panel.innerText(),"");
    assert.equal(control.writes.length,2);
  }finally{await f.close();}
}
async function reconciliation(browser){
  const f=await session(browser,"manager",["receive","balance","reconcile"],1280);
  const {panel,modal,press,control}=f;
  try{
    const entry={...sale,detail:{...sale.detail}};
    delete entry.detail.master;
    await f.open({count:1,balance:350000,entries:[entry],orders:1,costs:0,share:350000,
      pending:{...pending,amount:350000,entries:[entry],opening:0,closing:350000}});
    await press("Сверка баланса");
    await modal.locator("summary").first().click();
    await modal.getByText("Дорога",{exact:true}).waitFor();
    assert.match((await modal.innerText()).replace(/\s/g,""),/3500,00₽/);
    assert.doesNotMatch(await modal.innerText(),/Работа Рауля|Начислено менеджеру/);
    await press("Закрыть",modal);
    assert.doesNotMatch(await panel.innerText(),/История|Прибыль/);
    await press("Получил");
    control.failBefore=true;
    await press("Получил",modal);
    await modal.getByText(/Не удалось подтвердить запись/).waitFor();
    control.next={...control.snapshot,pending:null,count:0,balance:0};
    await press("Проверить и повторить",modal);
    await modal.waitFor({state:"detached"});
    assert.equal(control.writes.length,2);
    assert.deepEqual(control.writes[0],control.writes[1]);
  }finally{await f.close();}
}
async function helper(browser){
  const f=await session(browser,"helper",["balance"],390);
  try{
    await f.open({balance:350000,count:0,revision:1});
    assert.match(await f.panel.innerText(),/К получению/);
    assert.doesNotMatch(await f.panel.innerText(),/Сверка|Добавить|История|Получил|Отдал/);
    assert.equal(f.control.writes.length,0);
    assert.equal(await f.nav.locator(".rd-reminder-badge").count(),0);
  }finally{await f.close();}
}
async function revoked(browser){
  const f=await session(browser,"manager",["receive"],390);
  try{
    await f.open({pending:{...pending,event_id:"incoming"},count:1},"?view=wallet&wallet_event=incoming");
    await f.page.waitForFunction(()=>!location.search.includes("wallet_event"));
    assert.equal(f.control.writes.length,0);
    await f.press("Получил");
    await f.page.waitForLoadState("networkidle");
    f.control.access=null;
    f.control.revision++;
    await f.page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await f.modal.waitFor({state:"detached"});
    await f.nav.waitFor({state:"hidden"});
    assert.equal(await f.panel.innerText(),"");
    assert.equal(f.control.writes.length,0);
    await f.page.goto("https://crm.test/?view=wallet&wallet_event=incoming");
    await f.page.locator("#rdMobileNav").waitFor();
    assert.equal(await f.panel.isVisible(),false);
  }finally{await f.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const run of [owner,master,manager,reconciliation,helper,revoked]){
      await run(browser);
      console.log(engine+" wallet "+run.name+" OK");
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
