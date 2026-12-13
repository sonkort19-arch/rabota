"use strict";

// No live accounts or network. Serve the checked-out shell and mock its authenticated REST calls.
const assert=require("node:assert/strict");
const {existsSync}=require("node:fs");
const path=require("node:path");
const {chromium,webkit,devices}=require("playwright");
const {defaults}=require("../modules/business-settings.js");
const root=path.resolve(__dirname,"..");
const origin="https://crm.test";
const date="2026-12-03T08:00:00Z";
const ownerId="fixture-owner-settings";
const browserType=process.env.TEST_BROWSER==="webkit"?webkit:chromium;

async function scenario(browser){
  const context=await browser.newContext({...devices["iPhone 13"],serviceWorkers:"block"});
  const errors=[],requests=[];
  const versions=Object.fromEntries(Object.entries(defaults).map(([section,settings])=>[
    section,[{revision:1,settings,changed_at:date,changed_by:null,restored_from:null}]
  ]));
  versions.payroll=[{revision:1,settings:{ratePercent:50,bonus:1500},changed_at:date}];
  versions.payments[0].settings={methods:["card"]};
  const latest=section=>versions[section].at(-1);
  const receipts=new Map();
  let loseResponse=true;
  let releaseSettingsRead;
  const settingsRead=new Promise(resolve=>{releaseSettingsRead=resolve;});
  const stamp=new Date().toISOString();
  await context.route("**/*",route=>{
    const url=new URL(route.request().url()),request=route.request();
    if(url.origin===origin){
      const file=path.resolve(root,url.pathname==="/"? "index.html":"."+url.pathname);
      if(!file.startsWith(root+path.sep)||!existsSync(file))return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(!url.hostname.endsWith(".supabase.co"))return route.abort();
    assert.equal(request.headers().authorization,"Bearer fixture-access");
    const endpoint=url.pathname.split("/").pop();
    const json=value=>route.fulfill({json:value});
    switch(endpoint){
      case "user":return json({id:ownerId,email:"owner@example.invalid"});
      case "logout":return json({});
      case "rabota_members":return json([{user_id:ownerId,active:true,role:"owner"}]);
      case "rabota_payroll_snapshot_v3":return json({
        version:3,accounting_version:1,state:"active",activated_at:stamp,master_id:"fixture-master",
        earned:0,paid:0,due:0,orders:[],payouts:[],accounting_receipts:[],accounting_payouts:[]
      });
      case "rabota_business_settings_v1":
        assert.equal(url.searchParams.get("p_services"),"true");
        return settingsRead.then(()=>json(Object.fromEntries(Object.keys(versions).map(section=>[section,latest(section)]))));
      case "rabota_business_settings_history_v1": {
        const {p_section,p_before_revision}=request.postDataJSON();
        return json(versions[p_section].filter(row=>!p_before_revision||row.revision<p_before_revision).slice().reverse());
      }
      case "rabota_business_settings_save_v1": {
        const payload=request.postDataJSON();
        const {p_section,p_revision,p_settings,p_request_id,p_restore_revision}=payload;
        requests.push(payload);
        if(receipts.has(p_request_id)){
          assert.deepEqual(payload,receipts.get(p_request_id));
          return json(latest(p_section));
        }
        assert.equal(p_revision,latest(p_section).revision);
        receipts.set(p_request_id,payload);
        versions[p_section].push({
          revision:p_revision+1,settings:p_settings??versions[p_section].find(row=>row.revision===p_restore_revision).settings,
          changed_at:date,changed_by:ownerId,restored_from:p_restore_revision
        });
        if(loseResponse){
          loseResponse=false;
          return route.abort("connectionreset");
        }
        return json(latest(p_section));
      }
      default:
        assert.equal(request.method(),"GET","Business setting interactions must not write app records");
        return json([]);
    }
  });
  const page=await context.newPage();
  page.on("pageerror",error=>errors.push(error.message));
  page.setDefaultTimeout(20000);
  await page.addInitScript(()=>{
    if(!localStorage.getItem("rabota-auth-session-v1")){
      localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
        access_token:"fixture-access",refresh_token:"fixture-refresh",expires_at:4102444800
      }));
    }
  });
  page.on("dialog",dialog=>dialog.accept());
  try{
    await page.goto(origin+"/?view=settings");
    const pricing=page.locator('#rdSettings [data-settings-page="pricing"]');
    await pricing.click();
    const panel=page.locator('[data-settings-panel="pricing"]');
    await panel.getByText("Загружаем настройки…").waitFor();
    await page.getByRole("button",{name:"Назад к настройкам"}).click();
    await pricing.waitFor();
    releaseSettingsRead();
    await pricing.click();
    const price=panel.getByLabel("Промывка радиатора, ₽");
    await panel.getByText("Текущая версия 1.").waitFor();
    assert.equal(await price.inputValue(),"2000");
    await price.fill("2300");
    const save=panel.getByRole("button",{name:"Сохранить",exact:true});
    await save.click();
    await panel.getByText(/^Сохранение не подтверждено/).waitFor();
    await save.click();
    await panel.getByText("Действует версия 2.").waitFor();
    assert.equal(requests.length,2);
    assert.deepEqual(requests[0],requests[1]);
    assert.equal(versions.pricing.length,2,"A lost response must not create a second revision");
    await panel.getByText("История изменений",{exact:true}).click();
    await panel.getByText(/^Версия 1 ·/).click();
    await panel.getByRole("button",{name:"Восстановить версию 1"}).click();
    await panel.getByText("Действует версия 3.").waitFor();
    assert.equal(await price.inputValue(),"2000");
    assert.equal(latest("pricing").restored_from,1);
    await page.getByRole("button",{name:"Назад к настройкам"}).click();
    const diagnosticEntry=page.locator('#rdSettings [data-settings-page="diagnostic"]');
    await diagnosticEntry.click();
    const diagnostic=page.locator('[data-settings-panel="diagnostic"]');
    await diagnostic.getByText("Текущая версия 1.").waitFor();
    const diagnosticFields=[
      ["Стоимость диагностики, ₽","3000","0"],
      ["Продолжительность, мин","30","45"],
      ["Доля мастера, %","50","62.5"],
      ["Начисление менеджеру, ₽","250","300"]
    ];
    for(const [label,baseline,updated] of diagnosticFields){
      const input=diagnostic.getByLabel(label,{exact:true});
      assert.equal(await input.inputValue(),baseline);
      await input.fill(updated);
    }
    await diagnostic.getByRole("button",{name:"Сохранить",exact:true}).click();
    await diagnostic.getByText("Действует версия 2.").waitFor();
    const updatedPolicy={price:0,durationMinutes:45,ratePercent:62.5,managerFee:300};
    assert.deepEqual(latest("diagnostic").settings,updatedPolicy);
    assert.deepEqual(await page.evaluate(()=>window.__rdBusinessSettings.value("diagnostic")),updatedPolicy);
    const lastDiagnosticStart=()=>page.evaluate(()=>{
      const {analyzeDay,format}=window.__rdBookingTimeline;
      const draft={serviceType:"diagnostic"};
      const last=visit=>format(analyzeDay([],"2027-01-10",visit).windows.at(-1).end);
      return {newVisit:last(draft),booked:last({...draft,serviceMinutes:30})};
    });
    assert.deepEqual(await lastDiagnosticStart(),{newVisit:"19:15",booked:"19:30"});
    assert.equal(latest("payroll").revision,1);
    assert.equal(latest("schedule").revision,1);
    await page.getByRole("button",{name:"Назад к настройкам"}).click();
    await diagnosticEntry.click();
    await diagnostic.getByText("Текущая версия 2.").waitFor();
    for(const [label,,updated] of diagnosticFields)
      assert.equal(await diagnostic.getByLabel(label,{exact:true}).inputValue(),updated);
    await diagnostic.getByText("История изменений",{exact:true}).click();
    await diagnostic.getByText(/^Версия 1 ·/).click();
    await diagnostic.getByRole("button",{name:"Восстановить версию 1"}).click();
    await diagnostic.getByText("Действует версия 3.").waitFor();
    assert.deepEqual(latest("diagnostic").settings,defaults.diagnostic);
    assert.deepEqual(await lastDiagnosticStart(),{newVisit:"19:30",booked:"19:30"});
    await page.getByRole("button",{name:"Назад к настройкам"}).click();
    await page.locator('#rdSettings [data-settings-page="scheduleRules"]').click();
    const schedule=page.locator('[data-settings-panel="scheduleRules"]');
    await schedule.getByText("Текущая версия 1.").waitFor();
    const fields=[
      ["Начало рабочего дня","11:00","10:30"],
      ["Последнее время прибытия","18:00","17:30"],
      ["Крайнее время завершения работ","20:00","19:30"],
      ["Подъём и подключение оборудования, мин","25","28"],
      ["Промывка радиатора, мин","25","32"],
      ["Промывка контура, мин","10","11"],
      ["Сбор оборудования, мин","30","31"],
      ["Дорога по городу, мин","40","42"],
      ["Дорога за город, мин","60","59"],
      ["Общий календарь: радиаторов в тестовой заявке","1","3"]
    ];
    for(const [label,baseline,updated] of fields){
      const input=schedule.getByLabel(label,{exact:true});
      assert.equal(await input.inputValue(),baseline);
      await input.fill(updated);
    }
    const fare=schedule.getByLabel("Стоимость тарифа 2, ₽",{exact:true});
    const duration=schedule.getByLabel("Время поездки по тарифу 2, мин",{exact:true});
    assert.equal(await fare.inputValue(),"500");
    assert.equal(await duration.inputValue(),"60");
    await fare.fill("0");
    await schedule.getByRole("button",{name:"Сохранить",exact:true}).click();
    await schedule.getByText(/Суммы тарифов должны быть разными/).waitFor();
    assert.equal(latest("schedule").revision,1);
    await fare.fill("550.50");
    await duration.fill("65");
    await schedule.getByRole("button",{name:"Сохранить",exact:true}).click();
    await schedule.getByText("Действует версия 2.").waitFor();
    assert.equal(latest("schedule").settings.generalRadiators,3);
    assert.equal(latest("schedule").settings.bookingTravelMinutes,20);
    assert.equal(latest("schedule").settings.end,"19:30");
    assert.deepEqual(latest("schedule").settings.travelTariffs[1],{amount:550.5,minutes:65});
    const offer=await page.evaluate(()=>{
      const timeline=window.__rdBookingTimeline;
      const result=timeline.analyzeDay([],"2027-01-10");
      return {earliest:result.earliest,duration:result.duration,lastStart:result.windows.at(-1).end,
        travel:timeline.tripMinutes({travelAmount:550.5})};
    });
    assert.deepEqual(offer,{earliest:"10:30",duration:155,lastStart:1015,travel:65});
    await schedule.getByText("История изменений",{exact:true}).click();
    await schedule.getByText(/^Версия 1 ·/).click();
    await schedule.getByRole("button",{name:"Восстановить версию 1"}).click();
    await schedule.getByText("Действует версия 3.").waitFor();
    assert.equal(await fare.inputValue(),"500");
    assert.equal(await duration.inputValue(),"60");
    await page.getByRole("button",{name:"Назад к настройкам"}).click();
    await page.locator('#rdSettings [data-settings-page="account"]').click();
    await page.locator('[data-settings-panel="account"]').getByText("owner@example.invalid").waitFor();
    await page.getByRole("button",{name:"Назад к настройкам"}).click();
    await page.locator('#rdSettings [data-settings-page="whatsapp"]').click();
    const whatsapp=page.locator('[data-settings-panel="whatsapp"]');
    await whatsapp.getByLabel("Сообщение по заказу",{exact:true})
      .fill("Визит: {дата}, {время} · {состояние}\n{заказ}");
    await whatsapp.getByRole("button",{name:"Сохранить сообщения мастеру"}).click();
    await whatsapp.getByText("Шаблоны сохранены.",{exact:true}).waitFor();
    assert.match(await page.evaluate(()=>window.__rdWhatsApp.singleDraft({
      master:"Рауль",name:"Тестовый клиент",date:"2026-12-10",time:"13:00"
    })),/^Визит: 10\.12\.2026, 13:00 МСК · Новый заказ\nКлиент: Тестовый клиент/);

    const pending=page.evaluate(()=>window.__rdPaymentPrompt({name:"Синтетический клиент",price:4500},{complete:false}));
    const payment=page.getByRole("dialog",{name:"Получение оплаты"});
    await payment.waitFor();
    assert.equal(await payment.getByRole("radio").count(),1);
    assert.equal(await payment.getByRole("radio",{name:"Карта / перевод"}).isChecked(),true);
    await payment.getByRole("button",{name:"Отмена",exact:true}).click();
    assert.equal(await pending,null);
    assert.deepEqual(errors,[]);
  }finally{releaseSettingsRead();await context.close();}
}

(async()=>{
  const browser=await browserType.launch({
    ...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{}),
    ...(browserType===chromium?{args:["--no-sandbox"]}:{})
  });
  try{await scenario(browser);}
  finally{await browser.close();}
  console.log("PASS: business settings, lost response retry, restoration, account, WhatsApp drafts and payment form");
})().catch(error=>{console.error(error);process.exitCode=1;});
