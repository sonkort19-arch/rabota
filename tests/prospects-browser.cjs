"use strict";

// The app, navigation and form handlers run unmodified. Keep every request
// inside the existing browser fixture and intercept external app launches.
const assert=require("node:assert/strict");
const path=require("node:path");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.resolve(__dirname,"..",process.argv.includes("--built")?"dist":".");
const phone="79001234567";
const staff=[{id:"fixture-owner",name:"Татьяна"},{id:"fixture-manager",name:"Алексей"}];
const now="2026-12-30T21:15:00Z";
const today="2026-12-31",tomorrow="2027-01-01";
const first={id:"test-1",inquiry_id:"inquiry-1",version:1,phone,source:"avito",name:"Анна",
  status:"active",mode:"call",created_by:staff[1].id,employee_name:staff[1].name,
  created_at:now,last_contact:now,next_date:today,next_time:"10:30",attempts:2,
  comment:"Удобно после обеда",due:true,overdue:false};

async function run(browser){
  const f=await fixture(browser,root,390,"owner",{height:844,standalone:true});
  const {page}=f;
  page.setDefaultNavigationTimeout(30000);
  page.setDefaultTimeout(25000);
  const writes=[];
  let client={...first},pending=null,offline=false,conflict=false;
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(()=>{
    window.opened=[];
    document.addEventListener("click",event=>{
      const link=event.target.closest('a[href^="tel:"],a[href^="https://wa.me/"]');
      if(!link)return;
      event.preventDefault();
      window.opened.push(link.href);
    },true);
  });
  await page.route("**/rpc/rabota_prospect_read*",route=>{
    const req=route.request();
    assert.equal(req.headers().authorization,"Bearer fixture-access");
    const q=req.method()==="POST"?req.postDataJSON().p_query:JSON.parse(new URL(req.url()).searchParams.get("p_query"));
    const count=client?.due?1:0;
    if(q.action==="count")return route.fulfill({json:{count}});
    if(q.action==="lookup")return route.fulfill({json:{item:q.phone===client?.phone?client:null}});
    if(q.action==="detail")return route.fulfill({json:{item:client,history:[
      {action:"create",actor_name:staff[1].name,created_at:now,next_date:today,next_time:"10:30",source:"avito"},
    ]}});
    assert.equal(q.action,"list");
    const items=[client].filter(item=>item&&(!q.employee||q.employee===item.created_by)&&
      (q.tab==="all"||(item.status==="active"&&item.due===(q.tab==="due")))&&
      (!q.search||item.name?.includes(q.search)||item.phone.includes(q.search)));
    return route.fulfill({json:{staff,count,items,pending,more:false}});
  });
  await page.route("**/rpc/rabota_prospect_write",route=>{
    const {p_data:data}=route.request().postDataJSON();
    writes.push(data);
    assert.match(data.request_id,/^[0-9a-f-]{36}$/);
    if(offline)return route.abort("internetdisconnected");
    if(conflict)return route.fulfill({status:409,json:{code:"40001"}});
    if(data.action==="lock")client={...client,locked_by:staff[0].id,locked_name:staff[0].name};
    else if(data.action==="release")client={...client,locked_by:null};
    else if(data.action==="archive")client=null;
    else{
      const status=({decline:"declined",unreachable:"unreachable"})[data.action]||"active";
      client={...client,...data,locked_by:null,status,version:client.version+1,
        due:status==="active"&&data.mode!=="client"&&data.next_date===today,
        attempts:data.action==="repeat"?0:client.attempts+Number(["missed","unreachable"].includes(data.action))};
      if(data.action==="resume")pending=null;
    }
    return route.fulfill({json:{item:client}});
  });
  const workspace=page.locator("#rdProspects");
  const modal=page.locator("dialog.pc-sheet");
  const card=workspace.locator(".pc-card");
  const badge=page.locator('#rdMobileNav [data-page="prospects"] .rd-reminder-badge');
  const press=(name,target=modal)=>target.getByRole("button",{name,exact:true}).click();
  const open=()=>card.locator(".pc-open").click();
  const close=()=>press("Закрыть");
  const save=async(name="Сохранить")=>{
    await press(name);
    await modal.waitFor({state:"detached"});
    await page.waitForFunction(()=>!document.querySelector('.pc-results[aria-busy]'));
  };
  const returning=async(visibility=false)=>{
    const onePrompt=await page.evaluate(background=>{
      if(background){
        Object.defineProperty(document,"hidden",{value:true,configurable:true});
        document.dispatchEvent(new Event("visibilitychange"));
        delete document.hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      }else{
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      }
      const prompt=document.getElementById("pcTitle");
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      return document.getElementById("pcTitle")===prompt;
    },visibility);
    assert.ok(onePrompt,"focus and visibilitychange must not open a second dialog");
  };
  try{
    await page.goto("https://crm.test/");
    await page.locator('#rdMobileNav [data-page="prospects"]').click();
    await card.waitFor();
    assert.equal(await badge.innerText(),"1");
    assert.equal(await workspace.locator('.pc-tabs [aria-pressed="true"]').innerText(),"Перезвонить");
    assert.equal(await card.locator("img").getAttribute("alt"),"Источник: Авито");
    await workspace.locator(".pc-tools select").selectOption("mine");
    await workspace.getByText("Клиенты не найдены").waitFor();
    assert.equal(await badge.innerText(),"1");
    await workspace.locator(".pc-tools select").selectOption(staff[1].id);
    await card.waitFor();
    await workspace.locator(".pc-search input").fill("Нет");
    await workspace.getByText("Клиенты не найдены").waitFor();
    await workspace.locator(".pc-search input").fill("567");
    await card.waitFor();
    await workspace.locator(".pc-search input").fill("Анна");
    await card.waitFor();
    await workspace.locator(".pc-search input").fill("");
    await workspace.locator(".pc-tools select").selectOption("");
    await card.locator(".pc-call").tap();
    await modal.locator('a[href="tel:+79001234567"]').waitFor();
    assert.equal(await modal.getByText("Чем закончился разговор?").count(),0);
    await returning();
    await modal.getByText("Чем закончился разговор?").waitFor();
    await press("Закрыть без изменений");
    await card.locator(".pc-call:enabled").waitFor();
    await returning();
    assert.equal(await modal.count(),0);
    assert.deepEqual(writes.map(r=>r.action),["lock","release"]);
    assert.equal(writes[1].lock_id,writes[0].request_id);

    await open();
    await modal.getByText(/Клиент добавлен/).waitFor();
    await press("Результат звонка");
    await press("Перезвонить позже");
    await press("Через неделю");
    await modal.locator("textarea").fill("После обеда");
    await save();
    assert.equal(writes.at(-1).action,"reschedule");
    assert.equal(writes.at(-1).next_date,"2027-01-07");
    assert.equal(writes.at(-1).comment,"После обеда");
    await open();
    await press("Результат звонка");
    await press("Не дозвонился");
    assert.equal(await modal.locator('[name="next_date"]').inputValue(),tomorrow);
    await press("Попробовать ещё раз");
    await save();
    await workspace.locator('.pc-tabs button[value="upcoming"][aria-pressed="true"]').waitFor();
    assert.equal(writes.at(-1).action,"missed");
    assert.equal(writes.at(-1).next_time,null);
    await open();await press("Результат звонка");await press("Не дозвонился");
    await press("Завершить · Не удалось связаться");
    await save();
    assert.equal(writes.at(-1).action,"unreachable");
    assert.equal("next_date" in writes.at(-1),false);
    await open();await press("Новое обращение");
    await press("Сегодня");
    await save();
    assert.equal(writes.at(-1).action,"repeat");
    await open();await press("Результат звонка");await press("Отказался");
    await press("Сохранить");
    assert.equal(await modal.locator("select:invalid").count(),1);
    await modal.locator("select").selectOption("other");
    await press("Сохранить");
    assert.equal(await modal.locator("textarea:invalid").count(),1);
    await modal.locator("textarea").fill("Уехал");
    await save();
    assert.equal(writes.at(-1).reason,"other");
    assert.equal(writes.at(-1).comment,"Уехал");

    await workspace.locator(".pc-add").click();
    await press("Сохранить");
    assert.equal(await modal.locator("input:invalid,select:invalid").count(),3);
    await modal.locator("input[type=tel]").fill("8 (900) 123-45-67");
    await modal.getByText("Клиент уже существует").waitFor();
    await press("Открыть карточку");
    await modal.getByText("Отказался").waitFor();
    await close();
    await workspace.locator(".pc-add").click();
    await modal.locator("input[type=tel]").fill("900 222 33 44");
    await modal.locator("select").selectOption("yandex");
    await press("Клиент позвонит сам");
    await press("Через 3 дня");
    assert.equal(await modal.locator("[type=date]").inputValue(),"2027-01-03");
    await press("Через неделю");
    assert.equal(await modal.locator("[type=date]").inputValue(),"2027-01-07");
    await press("Завтра");
    offline=true;
    await press("Сохранить");
    await modal.getByText(/Нет подтверждения/).waitFor();
    offline=false;
    await save();
    assert.deepEqual(writes.at(-1),writes.at(-2),"a lost response reuses the intent");
    assert.deepEqual({...writes.at(-1),request_id:null},{action:"create",name:"",phone:"79002223344",source:"yandex",
      next_date:tomorrow,next_time:null,mode:"client",comment:"",request_id:null});
    await card.getByText("+7 900 222-33-44").waitFor();
    await card.getByText("Обещал позвонить сам").waitFor();
    await open();await press("Клиент связался сам");await press("Сегодня");
    await modal.locator("input[type=time]").fill("15:45");
    await save();
    assert.equal(writes.at(-1).action,"incoming");
    assert.equal(writes.at(-1).next_time,"15:45");
    await open();await press("Изменить");
    conflict=true;
    await modal.locator("input[name=name]").fill("Новая версия");
    await press("Сохранить");
    await modal.getByText(/Карточка изменилась/).waitFor();
    assert.equal(await modal.locator("input[name=name]").inputValue(),"Новая версия");
    conflict=false;
    await press("Обновить карточку");
    await modal.getByText(/Клиент добавлен/).waitFor();
    await close();

    client.locked_by=staff[1].id;client.locked_name=staff[1].name;
    await page.evaluate(()=>window.__rdProspects.refresh());
    await card.getByText("Алексей связывается с клиентом").waitFor();
    assert.equal(await card.locator("button:disabled").count(),2);
    client.locked_by=null;
    await page.evaluate(()=>window.__rdProspects.refresh());
    await card.locator(".pc-whatsapp").tap();
    await modal.locator('a[href^="https://wa.me/"]').waitFor();
    await returning();
    await press("Закрыть без изменений");
    assert.equal(writes.filter(w=>w.action==="whatsapp").length,0);
    await card.locator(".pc-whatsapp:enabled").tap();
    await modal.locator('a[href^="https://wa.me/"]').waitFor();
    await returning(true);
    await press("Ожидаем ответа");
    await press("Через неделю");
    await save("Сообщение отправлено · сохранить");
    assert.equal(writes.at(-1).action,"whatsapp");
    assert.equal(writes.at(-1).next_date,"2027-01-07");
    const links=await page.evaluate(()=>window.opened);
    assert.equal(links[0],"tel:+"+phone);
    assert.match(new URL(links[1]).searchParams.get("text"),/^Добрый день! Вы ранее/);
    client.status="cancelled";pending=client;
    await page.evaluate(()=>window.__rdProspects.refresh());
    await press("Вернуть в потенциальные клиенты");
    await press("Завтра");
    await save();
    assert.equal(writes.at(-1).action,"resume");
    await open();await press("Удалить в архив");
    await save("Удалить в архив");
    assert.equal(writes.at(-1).action,"archive");
    await card.waitFor({state:"detached"});
    assert.deepEqual(f.writes,[]);
  }finally{await f.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);console.log("PASS",engine,"prospect UI and isolated contact flows");}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
