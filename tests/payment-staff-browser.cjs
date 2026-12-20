"use strict";
/* Synthetic owner and manager, fully offline. */
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const engine=process.env.TEST_BROWSER||"chromium";
const app=path.resolve(__dirname,"..");
const html=fs.readFileSync(path.join(app,"index.html"),"utf8");
const sheets=[...html.matchAll(/<link rel="stylesheet" href="\/([^"?]+)(?:\?[^"]*)?">/g)].map(m=>m[1]);
const css=html.match(/<style>([\s\S]*?)<\/style>/)[1]+sheets.map(p=>fs.readFileSync(path.join(app,p),"utf8")).join("\n");

async function run(browser){
  const page=await browser.newPage({viewport:{width:360,height:740},offline:true,hasTouch:true,isMobile:true});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.name));
  page.on("request",r=>errors.push(r.resourceType()));
  await page.setContent('<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><body class="rd"><main id="appScreen"><section id="rdPayments" class="rd-view"><div class="py-content" id="staff"></div></section><section id="rdManagerSalary" class="rd-view fp-master-payroll"></section></main></body></html>');
  await page.addStyleTag({content:css});
  await page.addScriptTag({path:path.join(app,"modules","payment-staff.js")});
  await page.evaluate(()=>{
    const manager={id:"m",name:"Тестовый менеджер",role:"manager",earned:35000,paid:20001,due:14999,active:true};
    const holder={id:"r",name:"Тестовый мастер",role:"master",holder:true,earned:750000,paid:750000,due:0,active:true};
    const helper={id:"h",name:"Помощник <img>",role:"helper",earned:150000,paid:0,due:150000,active:false};
    window.changes=[];
    window.staffHost=document.querySelector("#staff");
    window.selfHost=document.querySelector("#rdManagerSalary");
    window.data={
      m:{...manager,configured:true,today:"2026-12-21",
        months:[{month:"2026-12",topup:1475000,closed:false,minimum:1500000},{month:"2026-11",topup:2500,closed:true,minimum:10000}],
        activity:[{month:"2026-12",booked:4,paid:1}],
        history:[{kind:"payout",day:"2026-12-21",amount:10001,cash:5000,card:5001},
          {kind:"order",day:"2026-12-20",amount:25000,order_id:"o",order_number:130},
          {kind:"payout",day:"2026-11-30",amount:10000,cash:10000,card:0},
          {kind:"minimum",day:"2026-11-30",amount:2500},
          {kind:"order",day:"2026-11-02",amount:7500}]},
      h:{...helper,today:"2026-12-21",history:[]},
      r:{...holder,today:"2026-12-21",history:[{kind:"held",day:"2026-12-01",amount:750000},
          {kind:"order",day:"2026-12-01",amount:650000,order_id:"o",order_number:130},
          {kind:"travel",day:"2026-12-01",amount:100000,order_id:"o",order_number:130}],
        statement:[{order_id:"o",order_number:130,paid_at:"2026-11-30T21:00:00Z",status:"held",
          work:500000,travel:100000,bonus:150000,earned:750000,held:750000,paid:0,due:0}]}
    };
    window.api={
      actorId:"owner",snapshot:{started_at:"2026-12-20",salary_due:164999,staff:[manager,holder,helper]},
      request:async(path,method,payload)=>{
        if(path!=="rpc/rabota_payment_staff_v1"||method!=="POST")throw Error("Unexpected RPC");
        return data[payload.p_member];
      },
      payout:(id,b)=>changes.push(["payout",id,b.isConnected]),
      wallet:()=>changes.push("wallet"),openOrder:id=>changes.push(["order",id])
    };
    window.personal={
      actorId:"m",openOrder:api.openOrder,
      request:async(path,method,payload)=>{if(payload.p_member!==null)throw Error("Unexpected member");return data.m;}
    };
    window.view=window.__rdPaymentStaff;
    view.render(staffHost,api);
  });
  const click=name=>page.getByRole("button",{name}).click();
  const content=async()=> (await page.locator(".pys-staff").innerText()).replace(/\s+/g," ");
  async function screenshot(name){
    if(process.env.PAYMENT_SCREEN_DIR)await page.locator(".pys-staff").screenshot({
      path:path.join(process.env.PAYMENT_SCREEN_DIR,name+".png")
    });
  }
  async function fit(){
    for(const width of [360,390,430,1120]){
      await page.setViewportSize({width,height:800});
      assert.ok(await page.locator(".pys-staff").evaluate(e=>e.scrollWidth<=e.clientWidth+1&&
        [...e.querySelectorAll("button,select")].filter(b=>b.getClientRects().length).every(b=>b.offsetHeight>=44)));
    }
    await page.setViewportSize({width:360,height:800});
  }
  assert.match(await content(),/1 649,99 ₽/);
  assert.equal(await page.locator(".pys-staff img").count(),0);
  await fit();
  await click(/Тестовый менеджер/);
  await click("Выплатить");
  await click("Все сотрудники");
  await click(/Тестовый мастер/);
  assert.equal(await page.locator(".pys-pay").count(),0);
  await click("Касса Рауля");
  await page.getByText("Как видит мастер").click();
  await page.locator(".pys-detail .pys-row").waitFor();
  assert.match(await content(),/Оставил из оплаты 7 500 ₽/);
  await fit();
  await screenshot("payment-holder-statement");
  await click("Все сотрудники");
  await click(/Помощник/);
  assert.equal(await page.locator(".pys-pay").count(),0);
  await page.evaluate(()=>{view.reset();return view.render(staffHost,{...api,employeeId:"m"});});
  assert.match(await content(),/Тестовый менеджер/);
  await page.evaluate(()=>view.renderSelf(selfHost,personal));
  await fit();
  await screenshot("payment-manager-earnings");
  assert.doesNotMatch(await content(),/Выплатить|Зарплаты сотрудников|Касса Рауля|Все сотрудники|Помощник/);
  assert.match(await content(),/149,99 ₽/);
  assert.match(await content(),/14 750 ₽/);
  assert.match(await content(),/Записано заказов 4 · Оплачено 1/);
  await click(/№00130/);
  await click("Выплаты");
  assert.match(await content(),/Наличные 50 ₽ · Карта 50,01 ₽/);
  await page.locator(".pys-month").selectOption("2026-11");
  await click("Начисления");
  assert.match(await content(),/уже включена/);
  await page.evaluate(()=>view.renderSelf(selfHost,{...personal,delegated:()=>changes.push("delegate")}));
  await click("Зарплаты сотрудников");
  assert.deepEqual(await page.evaluate(()=>changes),[["payout","m",true],"wallet",["order","o"],"delegate"]);
  await page.evaluate(()=>{
    view.reset();
    const history=Array.from({length:31},(_,i)=>({kind:"order",day:"2026-12-20",amount:25000,order_number:i+1}));
    return view.renderSelf(selfHost,{...personal,request:async()=>({...data.m,history})});
  });
  assert.equal(await page.locator(".pys-list .pys-row").count(),30);
  await click("Показать ещё");
  assert.equal(await page.locator(".pys-list .pys-row").count(),31);
  await page.evaluate(()=>{
    view.reset();
    return view.renderSelf(selfHost,{...personal,request:async()=>({...data.m,earned:965050,paid:461000,due:504050,
      today:"2027-04-22",months:[{month:"2027-04",fixed:965050,work_from:"2027-04-09",minimum:1500000,topup:534950}],
      history:[{kind:"fixed",amount:965050,work_from:"2027-04-09",day:"2027-04-19"},
        {kind:"opening",amount:461000,day:"2027-04-19"}]})});
  });
  assert.match(await content(),/5 040,50 ₽/);
  assert.match(await content(),/неполный месяц с 09.04/);
  assert.doesNotMatch(await content(),/Если закрыть месяц|Минимум/);
  await click("Выплаты");
  assert.match(await content(),/Учтено до запуска кассы/);
  assert.match(await content(),/4 610 ₽/);
  assert.doesNotMatch(await content(),/Наличные|Карта/);
  await fit();
  await page.evaluate(()=>view.renderSelf(selfHost,{...personal,request:async()=>{throw {status:403};}}));
  assert.equal(await content(),"Нет доступа к расчёту.");
  await page.evaluate(async()=>{
    let reply;
    const pending=view.renderSelf(selfHost,{...personal,request:()=>new Promise(resolve=>{reply=resolve;})});
    view.reset();reply(data.m);await pending;
  });
  assert.equal(await page.locator(".pys-staff").count(),0);
  assert.deepEqual(errors,[]);
  console.log("PASS",engine,"staff reserve, personal earnings, month, minimum, payout, links, delegation, access revocation");
}
(async()=>{
  const browser=await require("playwright")[engine].launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);}finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
