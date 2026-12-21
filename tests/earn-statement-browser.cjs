"use strict";
// Server-shaped fixtures. No production origin, storage, notifications or writes.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const engine=process.env.TEST_BROWSER||"chromium";
const app=path.resolve(__dirname,"..");
const html=fs.readFileSync(path.join(app,"index.html"),"utf8");
const sheets=[...html.matchAll(/<link rel="stylesheet" href="\/([^"?]+)(?:\?[^"]*)?">/g)].map(m=>m[1]);
const css=html.match(/<style>([\s\S]*?)<\/style>/)[1]+sheets.map(p=>fs.readFileSync(path.join(app,p),"utf8")).join("\n");

async function run(browser){
  const page=await browser.newPage({viewport:{width:360,height:800},serviceWorkers:"block",isMobile:true,hasTouch:true});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message.slice(0,120)));
  await page.route("**/*",route=>{errors.push(route.request().resourceType());return route.abort();});
  await page.setContent('<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><body class="rd"><main id="appScreen"><section id="rdPayments" class="rd-view"><div class="py-content" id="staff"></div></section><section id="rdManagerSalary" class="rd-view fp-master-payroll"></section><section class="rd-view" id="wallet"></section></main></body></html>');
  await page.addStyleTag({content:css});
  for(const name of ["earn-statement","payment-staff","wallet"])
    await page.addScriptTag({path:path.join(app,"modules",name+".js")});
  await page.evaluate(()=>{
    const today="2028-03-01";
    const manager={id:"mgr",name:"Тестовый менеджер",role:"manager",active:true,configured:true,today,
      due:28387,earned:48387,paid:20000,holder:false,
      months:[{month:"2028-03",daily:true,guarantee:48387,commissions:25000,topup:23387}],
      history:[{kind:"order",day:today,amount:25000,order_id:"a",order_number:151},
        {kind:"minimum",day:today,amount:23387},{kind:"payout",day:today,amount:20000,cash:20000,card:0}]};
    const holder={id:"tech",name:"Тестовый мастер",role:"master",active:true,holder:true,today,
      due:0,earned:816222,paid:816222,history:[]};
    const first={day:today,status:"paid",order_id:"a",order_number:151,name:"Клиент <img>",service_type:"flush",service:1210200};
    const jobs={
      mgr:[{...first,work:25000,earned:25000,tariff:"До 15000 ₽"},
        {day:today,status:"unpaid",order_id:"b",order_number:152,name:"Тест без отметки",service_type:"diagnostic",work:25000,earned:25000},
        {day:"2028-03-04",status:"upcoming",order_id:"c",order_number:153,name:"Будущая запись",work:70000,earned:70000},
        {day:"2028-03-05",status:"upcoming",order_id:"d",order_number:154,name:"Уточнить цену"},
        {day:"2028-02-29",status:"paid",work:35000,earned:35000}],
      tech:[{...first,work:605100,bonus:150000,rate:50,travel:61122,earned:816222,held:816222},
        {day:today,status:"review",order_id:"e",order_number:155,name:"Проверка расчёта"},
        {day:"2028-03-04",status:"upcoming",order_id:"c",order_number:153,name:"Будущая запись",work:582501,
          rate:50,bonus:150000,travel:70422,earned:802923},
        {day:"2026-12-17",status:"paid",order_id:"f",order_number:150,name:"Ранний визит",work:360040,bonus:150000,earned:510040,closed:true}]
    };
    window.__rdRights={earningsEnabled:()=>true};
    window.__rdPortraits={card(node,id){node.dataset.bound=id;node.classList.add("has-order-portrait");}};
    window.__rdCreateWriteIntents=()=>({});
    window.__rdCan=key=>key==="orders.full";
    window.__rdProfitReportModel={moscowDay:()=>today};
    window.calls=[];window.opened=[];window.mode="";
    const openOrder=id=>window.opened.push(id);
    window.__rdOrdersWorkspace={show:({orderId})=>openOrder(orderId)};
    const request=async (name,method,body)=>{
      if(method!=="POST")throw Error("Unexpected request");
      if(name==="rpc/rabota_wallet_v1")return {count:0,master:true,balance:455100};
      if(name==="rpc/rabota_payment_staff_v1")return body.p_member==="tech"?holder:manager;
      if(name!=="rpc/rabota_earn_statement_v1")throw Error("Unexpected statement endpoint");
      calls.push(body);
      if(mode==="denied")throw {code:"42501"};
      const {p_member:id,p_from:from,p_to:to}=body;
      const orders=jobs[id].filter(o=>(!from||o.day>=from)&&(!to||o.day<=to));
      const sum=(field,forecast=false)=>orders.filter(o=>(["unpaid","upcoming"].includes(o.status))===forecast)
        .reduce((acc,o)=>acc+(o[field]||0),0);
      const data={member_id:id,role:id==="tech"?"master":"manager",today,orders,
        from:from||"2026-12-01",to:to||"2028-03-05",earned:sum("earned"),work:sum("work"),bonus:sum("bonus"),
        held:sum("held"),travel:sum("travel"),expected:sum("earned",true),expected_work:sum("work",true)};
      if(mode==="other")return {...data,member_id:"wrong"};
      if(mode==="pending")return new Promise(resolve=>{window.finish=()=>resolve(data);});
      return data;
    };
    const staff=window.__rdPaymentStaff;
    const wallet=window.__rdCreateWallet({
      root:document.querySelector("#wallet"),request,canRead:()=>true,actor:()=>"tech",
      isOwner:()=>false,isMaster:()=>true,can:key=>["balance","accruals"].includes(key),
      withDeadline:run=>run(new AbortController().signal)
    });
    const ownerAPI={actorId:"owner",snapshot:{started_at:today,staff:[manager,holder],wallet_balance:455100},
      request,openOrder,wallet:()=>{}};
    window.render=async who=>{
      wallet.reset();staff.reset();
      if(who==="tech")return wallet.show(true);
      if(who==="mgr")return staff.renderSelf(document.querySelector("#rdManagerSalary"),{actorId:"mgr",request,openOrder});
      return staff.render(document.querySelector("#staff"),{...ownerAPI,employeeId:who.slice(6)});
    };
  });

  const content=async(where=".pys-staff")=>(await page.locator(where).first().innerText()).replace(/\s+/g," ");
  const screen=async who=>{
    await page.evaluate(w=>window.render(w),who);
    if(who==="tech")await page.getByText("Мой заработок",{exact:true}).click();
    await page.locator(".pys-hero").waitFor();
  };
  const last=()=>page.evaluate(()=>calls.at(-1));
  const select=value=>page.locator(".pys-month").selectOption(value);
  async function fit(){
    for(const width of [360,375,390,430,1120]){
      await page.setViewportSize({width,height:800});
      const bad=await page.locator(".pys-staff").evaluate(e=>
        [e,...e.querySelectorAll("button,summary,select,input")].filter(n=>n.getClientRects().length&&
          (n.scrollWidth>n.clientWidth+1||(n.matches("button,summary,select")&&n.offsetHeight<44)))
          .map(n=>n.className));
      assert.deepEqual(bad,[],"Overflow or small target at "+width+"px: "+bad);
    }
    await page.setViewportSize({width:360,height:800});
  }
  await screen("mgr");
  assert.deepEqual(await last(),{p_member:"mgr",p_from:"2028-03-01",p_to:"2028-03-31"});
  const mgrCard=await content(".pys-card");
  assert.match(mgrCard,/Бонусы за заказы\s*250 ₽/);
  assert.match(mgrCard,/Доплата до гарантии\s*233,87 ₽/);
  assert.match(mgrCard,/Ожидаемые бонусы\s*950 ₽/);
  assert.match(await content(".pys-hero"),/283,87 ₽/);
  assert.doesNotMatch(await content(),/Доплата на помощника|Оставил из оплат|К передаче|Выплатить/);
  assert.equal(await page.locator(".pys-job img").count(),0);
  assert.equal(await page.locator('.pys-photo[data-bound="a"]').count(),1);
  assert.match(await content(".pys-list"),/Оплата не отмечена/);
  await page.locator(".pys-job summary").first().click();
  await page.locator(".pys-breakdown").waitFor();
  assert.match(await content(".pys-breakdown"),/Стоимость услуги\s*12 102 ₽.*До 15000 ₽.*Бонус за заказ\s*250 ₽/);
  await fit();
  await page.getByText("Открыть заказ",{exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>opened),["a"]);
  await page.getByText("Предстоящие",{exact:true}).click();
  assert.match(await content(".pys-list"),/Будущая запись/);
  assert.doesNotMatch(await content(".pys-list"),/Клиент/);
  await page.locator(".pys-job summary").last().click();
  await page.getByText("Стоимость уточняется.",{exact:true}).waitFor();
  await page.getByText("Выполненные",{exact:true}).click();
  for(const [key,p_from,p_to] of [["today","2028-03-01","2028-03-01"],["week","2028-02-28","2028-03-05"],
      ["all",null,null],["previous","2028-02-01","2028-02-29"]]){
    await select(key);
    assert.deepEqual(await last(),{p_member:"mgr",p_from,p_to});
    assert.match(await content(".pys-hero"),/283,87 ₽/);
  }
  assert.equal(await page.locator(".pys-job .pys-photo").count(),0);
  await page.locator(".pys-job summary").click();
  await page.locator(".pys-breakdown").waitFor();
  assert.doesNotMatch(await content(".pys-job"),/Клиент|№|Открыть заказ|Промывка|Диагностика/);
  await select("range");
  await fit();
  const range=page.locator(".pys-dates input");
  await range.first().evaluate(input=>{input.value="2028-04-04";input.dispatchEvent(new Event("change"));});
  assert.match(await content(),/Проверьте начало/);
  assert.equal(await page.locator(".pys-job").count(),0);
  await range.first().evaluate(input=>{input.value="2028-02-29";input.dispatchEvent(new Event("change"));});
  assert.deepEqual(await last(),{p_member:"mgr",p_from:"2028-02-29",p_to:"2028-03-31"});
  await screen("owner-mgr");
  assert.equal(await content(".pys-card"),mgrCard);
  await screen("owner-tech");
  const techCard=await content(".pys-card");
  assert.match(await content(".pys-hero"),/6 051 ₽/);
  assert.match(techCard,/Доплата на помощника\s*1 500 ₽.*Дорога\s*611,22 ₽.*Всего начислено\s*8 162,22 ₽/);
  assert.match(techCard,/К передаче сейчас\s*4 551 ₽.*Ожидается за работу\s*5 825,01 ₽/);
  assert.match(await content(".pys-list"),/На сверке/);
  assert.equal(await page.locator(".pys-pay").count(),0);
  await screen("tech");
  assert.equal(await content(".pys-card"),techCard);
  await page.locator(".pys-job summary").first().click();
  await page.locator(".pys-breakdown").waitFor();
  assert.match(await content(".pys-breakdown"),/За работу · 50%\s*6 051 ₽/);
  assert.doesNotMatch(await content(),/Бонус за заказ|Тестовый менеджер|Доплата до гарантии|Выплатить/);
  await fit();
  await select("all");
  await page.getByText("Ранний визит",{exact:true}).click();
  await page.getByText("Учтено до открытия кассы",{exact:true}).waitFor();
  await page.getByText("Открыть заказ",{exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>opened),["a","f"]);
  await page.evaluate(()=>{window.mode="other";window.render("mgr");});
  await page.getByText("Повторить",{exact:true}).waitFor();
  assert.doesNotMatch(await content(),/Клиент|283,87|Личный заработок/);
  await page.evaluate(()=>{window.mode="";});
  await page.getByText("Повторить",{exact:true}).click();
  await page.locator(".pys-hero").waitFor();
  await page.evaluate(()=>{window.mode="pending";});
  await select("all");
  await page.evaluate(()=>{window.mode="";window.render("tech");window.finish();});
  assert.equal(await page.locator(".pys-job").count(),0);
  await screen("mgr");
  await page.evaluate(()=>{window.mode="denied";});
  await select("all");
  await page.locator(".pys-staff").waitFor({state:"detached"});
  assert.equal(await page.locator(".pys-job").count(),0);
  assert.deepEqual(errors,[]);
  console.log("PASS",engine,"order earnings, wallet, manager, owner parity, periods, privacy, permissions, 360–1120px");
}

(async()=>{
  const browser=await require("playwright")[engine].launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);}finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
