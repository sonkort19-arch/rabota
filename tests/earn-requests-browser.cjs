"use strict";
/* Synthetic owner and employee only. The page never contacts external services. */
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const app=path.resolve(__dirname,".."),engine=process.env.TEST_BROWSER||"chromium";
const html=fs.readFileSync(path.join(app,"index.html"),"utf8");
const sheets=new Set([...html.matchAll(/<link rel="stylesheet" href="\/([^"?]+)(?:\?[^"]*)?">/g)].map(m=>m[1]));
sheets.add("payment-requests.css");
const css=html.match(/<style>([\s\S]*?)<\/style>/)[1]+[...sheets].map(p=>fs.readFileSync(path.join(app,p),"utf8")).join("\n");
async function notices(page){
  await page.goto("https://fixture.invalid/");
  const bell=html.match(/<section id="masterPushPanel"[\s\S]*?<\/section>/)[0];
  await page.setContent('<main id="appScreen">'+bell+'</main>');
  await page.evaluate(()=>{
    window.make=(tag,cls,text="")=>{
      const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;
    };
    window.currentRole="manager";window.currentUser={id:"employee"};
    window.__rdRights={earningsEnabled:()=>true,hasWorkInbox:()=>true};
    window.__rdCan=key=>["salary.enabled","settings.notifications"].includes(key)||currentRole==="owner";
    window.sharedServices={withRequestDeadline:task=>task(new AbortController().signal)};
    window.rows=[{id:"A",member_id:"employee",event:"earn_issued"}];
    window.dbRequest=async endpoint=>{
      if(endpoint!=="rpc/rabota_raul_inbox_v1")throw Error("Read only");
      return {user_id:currentUser.id,notices:structuredClone(rows)};
    };
    window.targets=[];
    window.__rdNavigate=(...args)=>{targets.push(args);return true;};
    window.__rdOrdersWorkspace={show:args=>targets.push(args)};
    history.replaceState(null,"","/?work_event=A");
  });
  await page.addScriptTag({path:path.join(app,"master-notifications.js")});
  await page.waitForFunction(()=>window.targets.length===1);
  assert.deepEqual(await page.evaluate(()=>[location.search,...targets]),["",["salary"]]);
  await page.locator("#pushBellBtn").click();
  await page.getByText("Подтвердите получение денег").waitFor();
  await page.evaluate(()=>{
    window.oldButton=document.querySelector(".push-work-actions button");
    window.__rdResetMasterNotices();
    window.currentRole="owner";window.currentUser={id:"owner"};
    window.rows=[{id:"B",member_id:"employee",event:"earn_payday",amount:12345},
      {id:"C",order_id:"order1",order_number:25,event:"earn_backdated",paid_at:"2031-02-11T22:04:00Z",recorded_by:"Тест"},
      {id:"D",order_id:"order2",order_number:26,event:"earn_unpaid"}];
    history.replaceState(null,"","/?work_event=D");
    window.__rdInitMasterPush();oldButton.click();
  });
  await page.locator("#pushBellBtn").click();
  await page.getByText("К выплате 123,45 ₽").waitFor();
  await page.getByText(/12\.02\.2031.*01:04/).waitFor();
  await page.getByText("Внёс оплату — Тест").waitFor();
  await page.getByRole("button",{name:"Открыть выплаты"}).click();
  assert.deepEqual(await page.evaluate(()=>targets),[["salary"],{orderId:"order2"},["payments",true,"employee","staff"]]);
  await page.evaluate(()=>{
    window.__rdResetMasterNotices();
    window.currentRole="manager";window.currentUser={id:"other"};
    window.rows=[];history.replaceState(null,"","/?work_event=B");window.__rdInitMasterPush();
  });
  await page.waitForFunction(()=>location.search==="");
  assert.equal(await page.evaluate(()=>targets.length),3);
  assert.equal(await page.locator(".push-notice").count(),0);
}
async function run(browser){
  const page=await browser.newPage({viewport:{width:360,height:765},hasTouch:true,isMobile:true});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.name));
  await page.route("**/*",route=>{
    if(route.request().url()!=="https://fixture.invalid/"){errors.push("Network");return route.abort();}
    return route.fulfill({contentType:"text/html",body:'<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><body class="rd"><main id="appScreen"><section id="rdPayments" class="rd-view"><div class="pys-staff"><button id="legacy">Прежняя выплата</button><div id="mount"></div></div></section><div class="settings-hub"><section id="leave" class="staff-card-body"></section></div></main></body></html>'});
  });
  await page.goto("https://fixture.invalid/");
  await page.addStyleTag({content:css});
  for(const file of ["app-services.js","modules/payment-history.js","modules/payment-requests.js"]){
    await page.addScriptTag({path:path.join(app,file)});
  }
  await page.evaluate(()=>{
    const view=window.__rdPaymentRequests,host=document.getElementById("mount");
    window.__rdRights={earningsEnabled:()=>true};
    const stamp="2031-02-11T03:04:00Z";
    const snapshot={member_id:"fixture",enabled:true,due:98531,requests:[]};
    const completed=new Set();
    function copy(){
      const result=JSON.parse(JSON.stringify(snapshot));
      if(window.personal)for(const req of result.requests){
        for(const p of req.payments){
          delete p.cash;delete p.card;
        }
      }
      return result;
    }
    const add=(a,status="requested")=>({id:"row",version:1,amount:a,remaining:a,status,created_at:stamp,payments:[]});
    window.actions=[];window.checks=[];window.leaves=[];
    async function request(url,method,payload){
      if(window.denied)throw Object.assign(Error(),{status:403});
      if(method!=="POST"||payload.p_member!=="fixture")throw Error("Invalid read");
      const {p_request_id:id,p_action:a,p_data:d}=payload;
      if(url==="rpc/rabota_earn_requests_v1"){
        if(id){
          window.checks.push(id);
          if(window.lost){window.lost=false;throw TypeError("Lost read");}
          return {...copy(),ok:completed.has(id)};
        }
        if(window.legacyOnly)return {enabled:false};
        return copy();
      }
      if(url!=="rpc/rabota_earn_action_v1"||!id)throw Error("Unexpected RPC");
      window.actions.push(payload);
      if(completed.has(id))return {...copy(),ok:true};
      if(window.changed)throw Object.assign(Error(),{status:409,code:"PT409"});
      if(a==="request")snapshot.requests.unshift(add(d.amount));
      if(a==="issue"&&!d.id)snapshot.requests.unshift(add(d.cash+d.card));
      const row=snapshot.requests[0],p=row.payments[0];
      if(d.id&&(row.version!==d.version||row.id!==d.id))throw Error("Missing version");
      if(a!=="request")row.version++;
      if(a==="issue"){
        const amount=d.cash+d.card;
        row.payments.unshift({id:"payment",amount,cash:d.cash,card:d.card,status:"issued",issued_at:stamp});
        snapshot.due-=amount;row.remaining-=amount;row.status="issued";
      }else if(a==="confirm"){
        p.actual=p.amount;p.status="confirmed";p.responded_at=stamp;row.status=row.remaining?"partial":"confirmed";
      }else if(a==="dispute"){
        p.status=row.status="disputed";p.comment=d.comment;p.actual=d.actual;p.responded_at=stamp;
      }else if(a==="adjust"){
        p.status="adjusted";p.adjusted_at=stamp;
        row.status="partial";row.remaining+=p.amount-p.actual;snapshot.due+=p.amount-p.actual;
      }else if(a==="reject"){row.status="rejected";row.reason=d.reason;}
      completed.add(id);
      if(window.lost)throw TypeError("Lost write");
      return {...copy(),ok:true};
    }
    window.show=personal=>{
      window.personal=personal;
      view.render(host,{self:personal,detail:{role:"manager",id:"fixture",active:true,due:snapshot.due},
        snapshot:{started_at:stamp,cash:300000,card:950000},actorId:personal?"fixture":"owner",
        legacyPayout:personal?null:document.getElementById("legacy"),request,refresh:async()=>{}});
    };
    window.setupVacation=()=>{
      let items=[];
      view.vacation(document.getElementById("leave"),{member:"fixture",actor:"owner",valid:()=>true,
        request:async(name,p)=>{
          if(name!=="rabota_vacation_v1"||p.p_member!=="fixture")throw Error("Unexpected member");
          if(p.p_action){
            window.leaves.push(p);
            if(window.missLeave){window.missLeave=false;throw TypeError("Lost vacation");}
            if(p.p_action==="add")items=[{id:"leave-1",from:p.p_from,to:p.p_to,paid:p.p_paid,can_cancel:true}];
            else items=[];
          }
          return {today:"2031-03-01",earliest:"2031-01-01",enabled:true,items};
        }});
    };
    window.show(true);
  });
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  const fill=(name,value)=>page.locator('[name="'+name+'"]').fill(value);
  const show=personal=>page.evaluate(p=>window.show(p),personal);
  const label=async regexp=>page.getByText(regexp).first().waitFor();
  async function fit(){
    for(const width of [360,375,430,1120]){
      await page.setViewportSize({width,height:800});
      assert.ok(await page.evaluate(()=>[...document.querySelectorAll(".pqr-wrap,.pqr-vacation")]
        .filter(x=>x.getClientRects().length).every(x=>x.scrollWidth<=x.clientWidth+1&&
        [...x.querySelectorAll("button,input,select")].filter(b=>b.getClientRects().length).every(b=>b.offsetHeight>=44))));
    }
    await page.setViewportSize({width:360,height:800});
  }
  await click("Запросить выплату");await fit();
  await fill("amount","985,32");await click("Отправить заявку");
  await label(/Укажите сумму/);
  assert.equal(await page.evaluate(()=>actions.length),0);
  await fill("amount","851,75");
  await page.evaluate(()=>{window.lost=true;const f=document.querySelector("form");f.requestSubmit();f.requestSubmit();});
  await click("Проверить запись");await label(/Заявка у владельца/);
  assert.deepEqual(await page.evaluate(()=>[actions.length,checks.length,checks.every(x=>x===actions[0].p_request_id)]),[1,2,true]);
  await show(false);await click("Выдать деньги");await fit();
  await fill("amount","315,21");await click("Выдал деньги");await label(/Деньги уже списаны/);
  assert.deepEqual(await page.evaluate(()=>actions.at(-1).p_data),{id:"row",version:1,cash:31521,card:0});
  await show(true);await click("Есть расхождение");await fit();
  await fill("amount","201,12");await fill("comment","Обнаружена ошибка <img/>");
  await click("Отправить на сверку");await label(/Владелец проверит/);
  await show(false);await label(/Исправить на/);
  assert.equal(await page.locator("#mount img").count(),0);
  await page.getByRole("button",{name:/Исправить на/}).click();await label(/Частично выплачено/);
  assert.deepEqual(await page.evaluate(()=>actions.at(-1).p_data),{id:"row",version:3});
  await click("Выдать деньги");await page.locator('select[name="method"]').selectOption("mixed");
  await fill("cash","200,13");await label(/На карту 450/);await click("Выдал деньги");
  await label(/Деньги уже списаны/);
  assert.deepEqual(await page.evaluate(()=>actions.at(-1).p_data),{id:"row",version:4,cash:20013,card:45050});
  await show(true);await click("Получила");await label(/Запросить выплату/);
  await page.getByText("История заявок").click();await label(/Получение подтверждено/);
  assert.equal((await page.locator("#mount").innerText()).includes("Наличные"),false);
  await click("Запросить выплату");await click("Отправить заявку");await label(/Заявка у владельца/);
  await show(false);await click("Отклонить");await fill("reason","Проверить дату");await click("Отклонить заявку");
  await label(/Выплатить/);await show(true);await label(/Запросить выплату/);
  await page.getByText("История заявок").click();await label(/Проверить дату/);
  await show(false);await click("Выплатить");await page.locator('select[name="method"]').selectOption("mixed");
  await fill("cash","33,01");await click("Выдал деньги");await label(/Деньги уже списаны/);
  assert.deepEqual(await page.evaluate(()=>actions.at(-1).p_data),{cash:3301,card:10055});
  await show(true);await click("Есть расхождение");await fill("amount","50");await fill("comment","Пересчёт");
  await click("Отправить на сверку");await label(/Владелец проверит/);
  await show(false);await page.getByRole("button",{name:/Исправить на/}).click();
  await fill("cash","40");await page.getByRole("button",{name:/Исправить на/}).click();
  await label(/можно только уменьшить/);
  await fill("cash","10");await page.getByRole("button",{name:/Исправить на/}).click();
  await label(/Частично выплачено/);
  assert.deepEqual(await page.evaluate(()=>actions.at(-1).p_data),{id:"row",version:3,cash:1000,card:4000});
  await click("Выдать деньги");await page.evaluate(()=>{window.denied=true;});await click("Выдал деньги");
  await label(/Доступ изменился/);assert.equal(await page.locator("#mount input").count(),0);
  await page.evaluate(()=>{window.denied=false;window.legacyOnly=true;show(false);});
  await page.locator("#legacy").waitFor();
  await page.evaluate(()=>{window.setupVacation();});
  await page.getByText("Отпуск",{exact:true}).click();await click("Добавить отпуск");await fit();
  await fill("from","2031-03-04");await fill("to","2031-03-12");
  await page.locator('select[name="paid"]').selectOption("unpaid");
  await page.evaluate(()=>{window.missLeave=true;});await click("Сохранить отпуск");
  await click("Повторить с теми же данными");await label(/04\.03\.2031/);
  assert.deepEqual(await page.evaluate(()=>[leaves.length,leaves[0].p_request_id===leaves[1].p_request_id,leaves[0].p_paid]),[2,true,false]);
  await click("Отменить отпуск");await click("Подтвердить");await label(/Добавить отпуск/);
  await click("Добавить отпуск");await click("Сохранить отпуск");await label(/01\.03\.2031/);
  assert.equal(await page.evaluate(()=>leaves.at(-1).p_paid),true);
  await notices(page);
  assert.deepEqual(errors,[]);
  console.log("PASS",engine,"manager requests, recovery, partial issuance, mixed dispute, confirmation, revocation, vacation and notices");
}
(async()=>{
  const browser=await require("playwright")[engine].launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);}finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
