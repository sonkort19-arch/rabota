"use strict";

// Exercise the real CRM shell against synthetic REST responses only.
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {existsSync}=require("node:fs");
const path=require("node:path");
const {chromium,webkit,devices}=require("playwright");
const root=path.resolve(__dirname,"..");
const origin="https://crm.test";
const ownerId="79070000-0000-4000-8000-000000000001";
const masterId="79070000-0000-4000-8000-000000000002";
const rejectedId="79070000-0000-4000-8000-000000000003";
const stamp=new Date().toISOString();
const expiration=new Date(Date.now()+60*60*1000).toISOString();
const digest=value=>createHash("sha256").update(value).digest("hex");

async function scenario(browser,device){
  const context=await browser.newContext({...device,serviceWorkers:"block"});
  const errors=[],inviteRequests=[],receipts=new Map(),updates=[];
  const master={kind:"member",id:masterId,user_id:masterId,role:"master",active:true,status:"active",
    full_name:"Иван Тестов",master_name:"Иван",email:"ivan@example.invalid",phone:"+79000000011",
    created_at:stamp,activated_at:stamp,revision:1,hidden_modules:[],shown_modules:[]};
  const request={...master,id:rejectedId,user_id:rejectedId,full_name:"",master_name:"",phone:"",email:"new@example.invalid",
    active:false,status:"pending",activated_at:null};
  const audit=[];
  const detail=()=>({member:master,stats:{assigned:3,completed:2,open:1},
    open_orders:[{id:"fixture-open-order",appointment_date:"2030-07-12",appointment_time:"15:00:00",status:"Запланирован"}],audit});
  let loseReceipt=true;
  await context.route("**/*",route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin){
      const file=path.resolve(root,url.pathname==="/"?"index.html":"."+url.pathname);
      if(!file.startsWith(root+path.sep)||!existsSync(file))return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(!url.hostname.endsWith(".supabase.co"))return route.abort();
    const json=value=>route.fulfill({json:value});
    const endpoint=url.pathname.split("/").at(-1);
    switch(endpoint){
      case "user":return json({id:ownerId,email:"owner@example.invalid"});
      case "rabota_members":return json([{user_id:ownerId,role:"owner",active:true}]);
      case "rabota_staff_list":
        assert.equal(req.method(),"GET");
        assert.equal(url.searchParams.get("p_limit"),"200");
        return json([...receipts.values()].map(item=>item.row).filter(row=>!row.replaced).concat([request,master]));
      case "rabota_staff_detail":
        if(url.searchParams.get("p_user_id")===rejectedId)
          return json({member:request,stats:{assigned:0,completed:0,open:0},open_orders:[],audit:[]});
        assert.equal(url.searchParams.get("p_user_id"),masterId);
        return json(detail());
      case "rabota_staff_invite": {
        const body=req.postDataJSON();
        inviteRequests.push(body);
        const earlier=receipts.get(body.p_request_id);
        if(earlier){assert.deepEqual(body,earlier.body);return json(earlier.row);}
        if(body.p_previous_invite_id)receipts.get(body.p_previous_invite_id).row.replaced=true;
        assert.match(body.p_token_hash,/^[0-9a-f]{64}$/);
        const row={kind:"invitation",id:body.p_request_id,role:body.p_role,status:"invited",expires_at:expiration,
          full_name:body.p_full_name,phone:body.p_phone,email:body.p_email,hidden_modules:body.p_hidden_modules,shown_modules:body.p_shown_modules};
        receipts.set(body.p_request_id,{row,body});
        if(loseReceipt){loseReceipt=false;return route.abort("connectionreset");}
        return json(row);
      }
      case "rabota_staff_revoke_invite":
        receipts.get(req.postDataJSON().p_invite_id).row.status="revoked";
        return json(true);
      case "rabota_staff_update": {
        const body=req.postDataJSON();
        assert.equal(body.p_user_id,masterId);
        assert.equal(body.p_revision,master.revision);
        updates.push(body);
        master.revision++;
        const changes={};
        let event=body.p_action;
        switch(body.p_action){
          case "profile":
            master.full_name=body.p_full_name;master.phone=body.p_phone;
            event="profile_changed";changes.fields=["full_name","phone"];break;
          case "permissions":
            master.hidden_modules=body.p_hidden_modules;master.shown_modules=body.p_shown_modules;
            event="permissions_changed";changes.hidden_modules=master.hidden_modules;break;
          case "role":
            changes.previous_role=master.role;master.role=body.p_role;changes.role=master.role;
            master.hidden_modules=[];event="role_changed";break;
          case "block":master.status="blocked";master.active=false;event="blocked";break;
          case "restore":master.status="active";master.active=true;event="restored";break;
          case "archive":master.status="archived";master.active=false;event="archived";break;
          default:assert.fail("Unexpected lifecycle action");
        }
        audit.unshift({action:event,changes,actor_name:"Владелец (тест)",actor_id:ownerId,created_at:stamp});
        return json(detail());
      }
      default:return json([]);
    }
  });
  const page=await context.newPage();
  page.on("pageerror",error=>errors.push(error.message));
  page.on("dialog",dialog=>void dialog.accept());
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{
    localStorage.setItem("rabota-auth-session-v1",JSON.stringify({access_token:"fixture-access",
      refresh_token:"fixture-refresh",expires_at:4102444800}));
    Object.defineProperty(navigator,"clipboard",{value:{async writeText(text){window.testCopiedText=text;}}});
    Object.defineProperty(navigator,"share",{value:undefined});
  });
  try{
    await page.goto(origin+"/?view=settings");
    await page.locator('#rdSettings [data-settings-page="staff"]').click();
    const panel=page.locator("#teamPanel"),card=panel.locator(".staff-card"),list=panel.locator("#teamMembers");
    const add=panel.getByRole("button",{name:"Добавить сотрудника",exact:true});
    const back=page.getByRole("button",{name:"Назад к сотрудникам",exact:true});
    const cardBack=page.getByRole("button",{name:"Назад к карточке сотрудника",exact:true});
    const openSection=async name=>{await card.getByRole("button",{name,exact:true}).click();await cardBack.waitFor();};
    const backToCard=async()=>{await cardBack.click();await card.getByRole("navigation",{name:"Разделы карточки сотрудника"}).waitFor();};
    await add.waitFor();
    async function checkLayout(){
      const layout=await panel.evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,
        inner:document.documentElement.clientWidth,app:document.getElementById("appScreen").scrollWidth}));
      assert.ok(layout.scroll-layout.width<=1,JSON.stringify(layout));
      assert.ok(layout.app<=layout.inner+1,JSON.stringify(layout));
    }
    await checkLayout();
    const viewport=page.viewportSize();
    if(viewport.width>320&&viewport.width<500){
      await page.setViewportSize({width:320,height:viewport.height});
      await checkLayout();
      await page.setViewportSize(viewport);
    }
    const filter=panel.getByRole("button",{name:"Фильтры",exact:true});
    const statusFilter=panel.getByRole("combobox",{name:"Статус",exact:true});
    assert.equal(await filter.getAttribute("aria-expanded"),"false");
    assert.equal(await statusFilter.isVisible(),false);
    assert.equal(await list.getByRole("button").count(),2);
    assert.equal(await list.getByRole("button",{name:/Иван Тестов/}).locator(".team-member-copy .muted").textContent(),"Мастер");
    const openFilters=async()=>{if(await filter.getAttribute("aria-expanded")==="false")await filter.click();};
    const chooseStatus=async value=>{await openFilters();await statusFilter.selectOption(value);};
    await chooseStatus("view:active");
    assert.equal(await list.getByRole("button").count(),1);
    await panel.getByRole("combobox",{name:"Должность",exact:true}).selectOption("manager");
    await list.getByText("Сотрудники не найдены.").waitFor();
    await panel.getByRole("combobox",{name:"Должность",exact:true}).selectOption("");
    const search=panel.getByRole("searchbox",{name:"Поиск",exact:true});
    await search.fill("Тестов");
    await list.getByRole("button",{name:/Иван Тестов/}).waitFor();
    await search.clear();
    await filter.click();
    assert.equal(await filter.getAttribute("aria-expanded"),"false");
    assert.equal(await statusFilter.isVisible(),false);
    assert.equal(await list.getByRole("button").count(),1);
    await chooseStatus("view:pending");
    await list.getByRole("button",{name:/new@example.invalid/}).click();
    await openSection("Управление аккаунтом");
    await card.getByRole("button",{name:"Подтвердить доступ",exact:true}).waitFor();
    await card.getByRole("button",{name:"Создать приглашение",exact:true}).click();
    const requestEmail=card.getByLabel("Электронная почта для подтверждения",{exact:true});
    assert.equal(await requestEmail.inputValue(),"new@example.invalid");
    assert.equal(await requestEmail.getAttribute("readonly"),"");
    await backToCard();
    await back.click();

    async function createInvite(role,name,email){
      await add.click();
      await card.getByLabel("Имя и фамилия",{exact:true}).fill(name);
      await card.getByLabel("Телефон",{exact:true}).fill("8 (900) 000-00-12");
      await card.getByLabel("Электронная почта для подтверждения",{exact:true}).fill(email);
      await card.getByLabel("Должность",{exact:true}).selectOption(role);
      await checkLayout();
      const checkbox=card.getByRole("checkbox",{name:role==="manager"?"Потенциальные клиенты":"Заказы и календарь",exact:true});
      await checkbox.uncheck();
      const save=card.getByRole("button",{name:"Создать приглашение",exact:true});
      await save.click();
      if(role==="manager"){
        await card.getByText(/Сервер не подтвердил создание/).waitFor();
        await save.click();
      }
      await card.getByText("Приглашение создано.",{exact:true}).waitFor();
      await card.getByRole("button",{name:"Скопировать ссылку",exact:true}).click();
      await card.getByText("Ссылка скопирована.",{exact:true}).waitFor();
      const link=await page.evaluate(()=>window.testCopiedText);
      const url=new URL(link);
      assert.equal(url.origin,origin);
      assert.equal(url.search,"");
      assert.match(url.hash,/^#staff-invite=[0-9a-f]{64}$/);
      const token=url.hash.split("=")[1];
      const posted=inviteRequests.at(-1);
      assert.equal(posted.p_token_hash,digest(digest(token)));
      assert.equal(posted.p_phone,"+79000000012");
      assert.ok(!JSON.stringify(posted).includes(token));
      assert.deepEqual(posted.p_hidden_modules,[role==="manager"?"prospects":"orders"]);
      await card.getByRole("button",{name:"Отправить через WhatsApp",exact:true}).click();
      const chat=card.getByRole("link",{name:"Открыть чат в WhatsApp",exact:true});
      assert.equal(await chat.getAttribute("href"),"https://wa.me/79000000012");
      assert.ok((await page.evaluate(()=>window.testCopiedText)).includes(link));
      return posted.p_request_id;
    }
    const managerInvite=await createInvite("manager","Анна Тестова","anna@example.invalid");
    assert.equal(receipts.size,1);
    assert.deepEqual(inviteRequests[0],inviteRequests[1]);
    await card.getByRole("button",{name:"Отозвать приглашение",exact:true}).click();
    await card.getByText("Приглашение отозвано.",{exact:true}).waitFor();
    assert.equal(await card.getByRole("button",{name:"Скопировать ссылку",exact:true}).count(),0);
    await card.getByRole("button",{name:"Создать новое приглашение",exact:true}).click();
    assert.equal(await card.getByLabel("Электронная почта для подтверждения",{exact:true}).inputValue(),"anna@example.invalid");
    await card.getByRole("button",{name:"Создать приглашение",exact:true}).click();
    await card.getByRole("button",{name:"Скопировать ссылку",exact:true}).waitFor();
    assert.equal(inviteRequests.at(-1).p_previous_invite_id,managerInvite);
    await back.click();
    await createInvite("master","Павел Тестов","pavel@example.invalid");
    await back.click();
    await chooseStatus("view:invitations");
    await list.getByRole("button",{name:/Павел Тестов/}).waitFor();
    assert.equal(await list.getByRole("button").count(),2);
    await chooseStatus("view:active");
    await list.getByRole("button",{name:/Иван Тестов/}).click();
    await card.getByRole("navigation",{name:"Разделы карточки сотрудника"}).waitFor();
    assert.equal(await card.locator("input").count(),0);
    assert.equal(await card.locator(".staff-overview-date dt").textContent(),"В команде с");
    await checkLayout();
    await openSection("Личные данные");
    assert.equal(await card.locator("input").count(),0);
    assert.equal(await card.locator(".staff-profile-info dd").count(),3);
    await card.getByRole("button",{name:"Редактировать данные",exact:true}).click();
    await card.getByLabel("Имя и фамилия",{exact:true}).fill("Не сохранять");
    await card.getByRole("button",{name:"Отмена",exact:true}).click();
    assert.equal(await card.locator("input").count(),0);
    await card.getByRole("button",{name:"Редактировать данные",exact:true}).click();
    const editName=card.getByLabel("Имя и фамилия",{exact:true});
    await editName.fill("Иван Тестов Обновлённый");
    await card.getByRole("button",{name:"Сохранить личные данные",exact:true}).click();
    await card.locator(".staff-profile-info").getByText("Иван Тестов Обновлённый",{exact:true}).waitFor();
    assert.equal(await card.locator("input").count(),0);
    await backToCard();
    await card.getByRole("heading",{name:"Иван Тестов Обновлённый",exact:true}).waitFor();
    await openSection("Права доступа");
    const ordersToggle=card.getByRole("checkbox",{name:"Заказы и календарь",exact:true});
    const toggle=await ordersToggle.evaluate(input=>({
      width:input.offsetWidth,height:input.offsetHeight,row:input.closest("label").offsetHeight
    }));
    assert.ok(toggle.width===42&&toggle.height===24&&toggle.row>=44,JSON.stringify(toggle));
    await ordersToggle.uncheck();
    await card.getByRole("button",{name:"Сохранить права",exact:true}).click();
    await card.getByText("Изменения сохранены.",{exact:true}).waitFor();
    await backToCard();
    await openSection("Рабочая статистика");
    await card.getByRole("heading",{name:"Незавершённые заказы",exact:true}).waitFor();
    await backToCard();
    await openSection("Управление аккаунтом");
    await card.getByLabel("Новая должность",{exact:true}).selectOption("manager");
    await card.getByRole("button",{name:"Сохранить должность",exact:true}).click();
    const block=card.getByRole("button",{name:"Заблокировать доступ",exact:true});
    await card.locator(".staff-section-context").getByText("Менеджер",{exact:true}).waitFor();
    await block.click();
    await card.getByText(/Доступ закрыт.*Незавершённых заказов: 1/).waitFor();
    await card.getByRole("button",{name:"Восстановить доступ",exact:true}).click();
    await block.waitFor();
    await card.getByRole("button",{name:"Архивировать сотрудника",exact:true}).click();
    await card.getByText("В архиве",{exact:true}).waitFor();
    await backToCard();
    await openSection("Журнал действий");
    await card.getByText("Доступ заблокирован",{exact:true}).waitFor();
    await checkLayout();
    assert.deepEqual(updates.map(item=>item.p_action),["profile","permissions","role","block","restore","archive"]);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

(async()=>{
  const type=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser=await type.launch({
    executablePath:process.env.TEST_BROWSER_PATH||process.env.CHROMIUM_PATH,
    ...(type===chromium?{args:["--no-sandbox"]}:{})
  });
  try{
    await scenario(browser,devices["iPhone 13"]);
    if(type===chromium){
      await scenario(browser,devices["Pixel 7"]);
      await scenario(browser,{viewport:{width:1280,height:800}});
    }
    console.log("Staff invitations, retry, filters, profile, access and account lifecycle passed on "+type.name());
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
