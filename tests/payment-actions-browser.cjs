"use strict";
/* Synthetic owner session and in-memory RPC responses. No network. */
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.join(__dirname,"..");
const html=fs.readFileSync(path.join(root,"index.html"),"utf8");
const sheets=[...html.matchAll(/<link rel="stylesheet" href="\/([^"?]+)(?:\?[^"]*)?">/g)].map(m=>m[1]);
const css=html.match(/<style>([\s\S]*?)<\/style>/)[1]+
  [...new Set([...sheets,"payment-actions.css"])].map(p=>fs.readFileSync(path.join(root,p),"utf8")).join("\n");
async function run(browser){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,offline:true});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(7500);
  page.on("pageerror",error=>errors.push(error.name));
  await page.setContent('<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><body class="rd"><button id="open">Новая операция</button></body></html>');
  await page.addStyleTag({content:css});
  for(const file of ["modules/payment-history.js","modules/payment-actions.js"])await page.addScriptTag({path:path.join(root,file)});
  await page.evaluate(()=>{
    window.__rdClientWhatsApp={CLIENT_SOURCES:[{label:"Авито",value:"avito"},{label:"Сайт",value:"website"}]};
    window.writes=[];
    window.api={
      snapshot:{cash:8000000,card:15000000,free:18500000,started_at:"2020-12-19T21:00:00Z",
        staff:[{id:"emp",name:"Учебный менеджер",due:3000000,active:true},{id:"review",name:"Требует сверки",due:3500000,active:true,review:true}],
        categories:["Бензин","Расходники","Инструменты","Реклама","Аренда","Ремонт автомобиля","Прочие расходы"].map((name,i)=>({name,id:"c"+i,advertising:i===3}))},
      orders:[{id:"test-order",name:"Учебный заказ",referenceCode:"№00042",date:"2030-01-03"}],
      raulExpense:()=>{window.legacy=true;},
      async action(kind,data){
        writes.push({kind,data});
        if(window.fail){
          const error=Object.assign(new Error(fail.message),{uncertain:fail.uncertain,code:fail.code});
          window.fail=null;throw error;
        }
        if(window.hold)await new Promise(resolve=>{window.release=resolve;});
        return {ok:true,id:data.id||"record-id"};
      }
    };
  });
  const dialog=page.locator("dialog.pa-sheet");
  const field=name=>dialog.locator('[name="'+name+'"]:visible').first();
  const tap=title=>dialog.getByRole("button",{name:title,exact:true}).click();
  const radio=value=>dialog.locator('input[type="radio"][value="'+value+'"]').check();
  const save=()=>dialog.locator(".pa-primary").click();
  const close=()=>tap("Закрыть");
  const last=()=>page.evaluate(()=>writes.at(-1));
  const open=async(kind,row=null)=>{
    await page.evaluate(({kind,row})=>{
      const trigger=document.getElementById("open");trigger.focus();
      window.__rdPaymentActions.open(kind,api,row,trigger);
    },{kind,row});
    await dialog.waitFor();
  };
  const fits=async()=>{
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().right<=innerWidth+1));
    assert.ok(await dialog.locator(".pa-primary").evaluate(b=>b.getBoundingClientRect().height>=44));
  };
  try{
    for(const width of [320,360,390,430,1280]){
      await page.setViewportSize({width,height:width===320?568:844});
      await open("expense");await fits();
      await radio("c3");await field("amount").fill("30 000,13");
      await field("source").selectOption("avito");await field("months").selectOption("3");
      await radio("mixed");await field("cash").fill("10 000,04");
      assert.match(await dialog.locator("output").textContent(),/20\s000,09/);
      await fits();await close();
      assert.equal(await page.evaluate(()=>document.activeElement.id),"open");
      await open("transfer");await fits();await close();
    }
    await page.setViewportSize({width:390,height:844});
    await open("expense");await radio("c0");await field("amount").fill("3000");
    await radio("card");await save();
    assert.equal((await last()).data.card,300000);
    assert.equal((await last()).data.category_id,"c0");
    await open("expense");await tap("＋ Новая");await field("name").fill("Тест");
    await save();await radio("record-id");
    await tap("Переименовать");await field("name").fill("Комплектующие");await save();
    assert.deepEqual((await last()).data,{id:"record-id",name:"Комплектующие",expected_name:"Тест"});
    await field("amount").fill("100,33");await radio("cash");
    await dialog.getByText("Связать с заказом",{exact:true}).click();
    await field("lookup").fill("42");await dialog.locator(".pa-result").click();
    await save();assert.equal((await last()).data.order_id,"test-order");
    await open("expense");await tap("Связать с кассой Рауля");assert.ok(await page.evaluate(()=>window.legacy));
    await open("expense");await field("amount").fill("2500,17");await tap("Связать с кассой Рауля");
    await tap("Назад");assert.match(await field("amount").inputValue(),/2\s500,17/);
    await field("amount").fill("30000");assert.equal(await field("amount").inputValue(),"30000");await close();
    await open("withdraw");await field("amount").fill("200000");await radio("card");await save();
    assert.match(await dialog.locator(".pa-error").textContent(),/На карте недостаточно/);
    await radio("mixed");
    await field("cash").fill("50000");await save();
    assert.match(await dialog.locator(".pa-error").textContent(),/15\s000/);
    await tap("Отменить");assert.equal((await last()).kind,"expense");
    await save();await tap("Всё равно изъять");assert.equal((await last()).data.confirm,true);
    assert.equal((await last()).data.expected_free,18500000);
    await open("withdraw",{id:"withdrawal",kind:"withdraw",input:(await last()).data});
    assert.equal(await field("amount").inputValue(),"200000");
    await field("amount").fill("120000");await field("reason").fill("Уточнение");await save();
    assert.equal((await last()).data.replace_id,"withdrawal");
    await open("adjust");await field("cash").fill("78000");await field("note").fill("Сверка");await save();
    assert.equal((await last()).data.cash,7800000);assert.equal((await last()).data.expected_cash,8000000);
    await open("void",{id:"correction",kind:"adjust",input:(await last()).data});
    await field("reason").fill("Уточнение");await save();assert.equal((await last()).kind,"void");
    await open("void",{id:"personal",kind:"deposit",data:{input:{cash:7000000,card:12000000}}});
    await field("reason").fill("Дубль");
    await page.evaluate(()=>{window.fail={message:"На зарплаты не хватит 5000,00 ₽"};});
    await save();await tap("Всё равно продолжить");
    assert.deepEqual((await last()).data,{id:"personal",reason:"Дубль",confirm:true,expected_free:18500000});
    await open("payout",{member_id:"emp"});await dialog.locator(".pa-staff .pa-link").click();
    assert.equal(await field("amount").inputValue(),"30000");
    assert.equal(await dialog.locator('option[value="review"]').count(),0);
    await radio("mixed");await field("cash").fill("20000");await save();
    assert.equal((await last()).data.card,1000000);
    await open("transfer");await radio("card");await field("amount").fill("12,55");await save();
    assert.equal((await last()).data.card,-1255);
    await open("adjust");await field("cash").fill("500");await field("note").fill("Уточнение");
    await page.evaluate(()=>{window.fail={code:"PT409",message:"Остатки изменились"};});
    await save();assert.ok(await field("cash").isDisabled());
    const conflictCount=await page.evaluate(()=>writes.length);
    await tap("К платежам");assert.equal(await page.evaluate(()=>writes.length),conflictCount);
    await page.evaluate(()=>{api.snapshot.staff[0].due=0;});
    await open("payout");assert.equal(await dialog.locator('[name="amount"]').count(),0);
    await tap("Понятно");assert.equal(await page.evaluate(()=>writes.length),conflictCount);
    await open("deposit");await radio("cash");await field("amount").fill("25");
    await page.evaluate(()=>{window.fail={uncertain:true};});
    await save();const original=await last();
    assert.ok(await field("amount").isDisabled());
    await tap("Проверить и повторить");assert.deepEqual(await last(),original);
    await open("expense");await radio("c0");await field("amount").fill("1");await radio("cash");
    await page.evaluate(()=>{window.hold=true;});
    const before=await page.evaluate(()=>writes.length);
    await save();
    await page.evaluate(()=>document.querySelector("dialog.pa-sheet .pa-primary").click());
    assert.equal(await page.evaluate(()=>writes.length),before+1);
    await page.evaluate(()=>{window.__rdPaymentActions.close();window.release();});
    assert.equal(await dialog.count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS",engine,"cash, card, mixed, categories, links, shortfall, void, retry and session change");
  }finally{await context.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);}finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
