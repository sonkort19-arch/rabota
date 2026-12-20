"use strict";
const path=require("node:path");
const assert=require("node:assert/strict");
const {chromium,webkit}=require("playwright");
const root=path.resolve(__dirname,"..");
const fixture={
  user_id:"owner",role:"owner",as_of:"2026-12-20T14:00:00Z",
  clients:[],orders:[],manager:[],
  expenses:[{kind:"expense",amount:300000,category:"Реклама",months:3,source:"avito",at_time:"2026-12-06"},
    {kind:"expense",amount:75000,category:"Материалы",at_time:"2026-12-09",order_id:"a"},
    {kind:"withdraw",amount:600000,at_time:"2026-12-10"}]
};
for(const [id,source,revenue,master,number] of [
  ["a","avito",1100000,750000,101],["b","vk",1500000,950000,102],["c","avito",2100000,1250000,103],
  ["d","recommendation",1000000,650000,104],["e","2gis",1700000,1000000,105]
]){
  const at="2026-12-"+String(number-90);
  fixture.clients.push({id,source,created_at:at});
  fixture.orders.push({id,order_number:number,client:id,created_at:at,paid_at:at,status:"Выполнен",verified:true,
    revenue,original_master:master,original_helper:0,original_manager:25000,original_profit:revenue-master-25000});
  fixture.manager.push({order_id:id,amount:25000,at_time:at});
}
for(let month=7;month<12;month++){
  const day="2026-"+String(month).padStart(2,"0")+"-12",id="prior"+month;
  const prior={...fixture.orders[0],id,client:id,created_at:day,paid_at:day,
    revenue:month*200000,original_profit:month*200000-750000,original_manager:0};
  fixture.clients.push({id,source:"telegram",created_at:day});
  fixture.orders.push(prior);
}
async function check(browser,width){
  const page=await browser.newPage({viewport:{width,height:820},locale:"ru-RU",timezoneId:"America/Los_Angeles"});
  page.setDefaultTimeout(4500);
  await page.route("**/*",route=>route.abort());
  const errors=[];
  page.on("pageerror",error=>errors.push(String(error)));
  await page.setContent('<!DOCTYPE html><html lang="ru"><body class="rd" style="background:#eff1fe;margin:16px">'+
    '<section id="rdPayments"><nav class="py-tabs"><button class="py-tab">Касса</button>'+
    '<button class="py-tab" aria-current="page">Мой заработок</button>'+
    '<button class="py-tab">Сотрудники</button><button class="py-tab">Касса Рауля</button></nav>'+
    '<div class="py-content" id="host"></div></section></body></html>');
  for(const name of ["ui-theme","payments","payment-income"])await page.addStyleTag({path:path.join(root,name+".css")});
  for(const name of ["app-services","order-model","whatsapp-client","profit-report","order-field-report-model","modules/payment-income"])
    await page.addScriptTag({path:path.join(root,name+".js")});
  await page.evaluate(async rows=>{
    window.report=rows;
    window.testApi={actorId:"owner",orders:rows.orders.map(o=>({id:o.id,name:"Клиент "+o.order_number})),
      openOrder:id=>window.opened=id,request:async(url,method)=>{
        if(url!=="rpc/rabota_payment_income_v1"||method!=="GET")throw Error("Unexpected operation");
        return rows;
      }};
    await window.__rdPaymentIncome.render(document.getElementById("host"),window.testApi);
  },fixture);
  const checkWidth=async()=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"Overflow at "+width);
    assert.doesNotMatch(await page.innerText("#host"),/%/);
  };
  assert.deepEqual(errors,[]);
  assert.equal((await page.innerText(".pinc-hero strong")).replace(/\s/g,""),"25000₽");
  assert.equal(await page.locator(".pinc-month").count(),6);
  await checkWidth();
  const screenshot=async suffix=>{
    if(width===390&&process.env.RABOTA_INCOME_ARTIFACTS)
      await page.screenshot({path:path.join(process.env.RABOTA_INCOME_ARTIFACTS,"income-"+suffix+".png"),fullPage:true});
  };
  await screenshot("overview");
  await page.getByText("Реклама",{exact:true}).click();
  await page.getByText(/месяц 1 из 3/).waitFor();
  await checkWidth();
  await page.getByText("Реклама",{exact:true}).click();
  await page.getByText("Оплаты клиентов",{exact:true}).click();
  await page.locator(".pinc-order").first().click();
  assert.ok(await page.evaluate(()=>!!window.opened));
  await page.getByText("Оплаты клиентов",{exact:true}).click();
  await page.getByLabel("Показатель графика").selectOption("costs");
  await page.locator(".pinc-month").nth(4).click();
  assert.match(await page.innerText(".pinc-toggle"),/Ноябрь 2026/);
  await page.getByLabel("Следующий период").click();
  await page.getByRole("button",{name:"Откуда узнали"}).click();
  await page.getByLabel("Сравнить источники").selectOption("profit");
  assert.equal(await page.locator(".pinc-source").count(),4);
  await page.locator(".pinc-source").first().click();
  await page.getByText("Цена обращения").waitFor();
  await checkWidth();
  await screenshot("sources");
  await page.getByText("Оплачено",{exact:true}).first().click();
  await page.getByText("Клиент 103",{exact:false}).first().waitFor();
  await page.getByText("Оплачено",{exact:true}).first().click();
  await page.getByText("Все заказы источника").click();
  await page.locator("details[open] > .pinc-inner > details > summary").filter({hasText:"Клиент 103"}).click();
  await page.getByText("Открыть заказ").first().click();
  assert.equal(await page.evaluate(()=>window.opened),"c");
  await page.locator(".pinc-toggle").click();
  await checkWidth();
  await page.locator("input").first().fill("2026-12-14");
  await page.getByRole("button",{name:"Показать даты"}).click();
  assert.equal(await page.locator(".pinc-source").count(),2);
  await checkWidth();
  await page.evaluate(async()=>{
    window.report.clients[0].source="<img src=x onerror=alert(1)>";
    window.report.orders[0].verified=false;
    window.report.orders[1].paid=true;
    window.report.orders[1].paid_at=null;
    const module=window.__rdPaymentIncome;module.reset();
    await module.render(document.getElementById("host"),window.testApi);
  });
  assert.match(await page.innerText("#host"),/Заказы на сверке/);
  assert.match(await page.innerText("#host"),/Нет подтверждения/);
  await page.getByRole("button",{name:"Откуда узнали"}).click();
  assert.equal(await page.locator("#host img").count(),0);
  assert.match(await page.innerText("#host"),/<img src=/);
  await checkWidth();
  await page.evaluate(async()=>{
    const host=document.getElementById("host"),module=window.__rdPaymentIncome;
    let resume;
    const pending=module.render(host,{...window.testApi,request:()=>new Promise(resolve=>{resume=resolve;})});
    module.reset();host.textContent="Другая вкладка";
    resume(window.report);await pending;
  });
  assert.equal(await page.innerText("#host"),"Другая вкладка");
  await page.evaluate(async()=>{
    await window.__rdPaymentIncome.render(document.getElementById("host"),{...window.testApi,actorId:"other"});
  });
  assert.doesNotMatch(await page.innerText("#host"),/Авито|Чистая прибыль|Клиент|₽/);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("Income browser passed "+width);
}
(async()=>{
  const engine=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH||
    (engine===chromium?process.env.CHROMIUM_PATH:undefined)});
  try{for(const width of [320,360,390,430,1024])await check(browser,width);}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
