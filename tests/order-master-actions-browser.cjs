"use strict";
// Full CRM with local fixtures only. No account, order or subscription is real.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {chromium,webkit}=require("playwright");
const {fixture}=require("./module-navigation-browser.cjs");
const notes=require("../order-notes.js");
const root=path.resolve(__dirname,"..");
const engine=process.env.TEST_BROWSER||"chromium";
const day="2032-05-10",stamp=day+"T06:00:00Z";
const master="fixture-master";
const endpoint=key=>new RegExp("/rest/v1/"+key+"(?:\\?|$)");
async function run(browser,role){
  const scenario=await fixture(browser,root,390,role,{height:844,standalone:true,masterName:"Учебный мастер"});
  const {page}=scenario,actor="fixture-"+role;
  const order={id:"10000000-0000-4000-8000-000000000001",order_number:1234,
    appointment_date:day,appointment_time:"14:30:00",name:"Учебный клиент",phone:"79000000001",address:"Тестовый дом",
    master:"Учебный мастер",assigned_user_id:master,status:"Записан",paid:false,price:10000,
    radiators:5,floor_loops:0,travel_amount:1000,created_at:stamp,updated_at:stamp,
    details:notes.pack("Нужен шланг","Только для владельца")};
  const paid={...order,id:"10000000-0000-4000-8000-000000000002",order_number:1235,appointment_time:"16:00:00",
    name:"Учебная оплата",status:"Выполнен",paid:true,payment_amount:11000,paid_at:stamp};
  const rights=Object.fromEntries(["orders.enabled","orders.full","orders.raul_workspace","orders.edit","orders.create",
    "orders.accept","orders.complete","orders.pay","orders.history","orders.reschedule","orders.cancel",
    "calendar.enabled","wallet.enabled","wallet.balance"].map(key=>[key,true]));
  rights["orders.scope"]="assigned";
  const archive={id:"10000000-0000-4000-8000-000000000003",order_number:1236,assigned_user_id:master,
    appointment_date:"2026-12-02",name:"Архивный заказ",status:"Выполнен",archived_finance:true};
  const bookings=[order,paid];
  let revision=1;
  const edits=[],cancels=[];
  let historyCount=0,masterReads=0;
  try{
    await page.clock.setFixedTime(new Date(stamp));
    await page.route("https://wa.me/**",route=>route.fulfill({status:204}));
    const rpc=(key,fn)=>page.route(endpoint("rpc/"+key),route=>fn(route,route.request().postDataJSON()));
    await page.route(endpoint("rabota_members"),route=>route.fulfill({json:[{user_id:actor,role,
      master_name:role==="master"?order.master:null,access_api:1,active:true}]}));
    await page.route(endpoint("rpc/rabota_access_v1"),route=>route.fulfill({json:{
      user_id:actor,role,revision,rights,wallet_master:role==="master",wallet_master_id:master}}));
    await page.route(endpoint("rpc/rabota_raul_archive_v1"),route=>route.fulfill({json:{user_id:actor,orders:[archive]}}));
    await page.route(endpoint("rpc/rabota_wallet_v1"),route=>route.fulfill({json:{count:0,rights:{balance:true},balance:0}}));
    await page.route(endpoint("rpc/rabota_raul_orders_v1"),route=>{
      assert.equal(role,"master");
      assert.equal(route.request().method(),"GET");
      const params=new URL(route.request().url()).searchParams;
      if(params.get("select")==="id,updated_at")
        return route.fulfill({json:bookings.map(({id,updated_at})=>({id,updated_at}))});
      assert.equal(params.get("select"),"*");
      assert.equal(params.get("order"),"created_at.desc,id.desc");
      assert.equal(params.get("offset"),"0");
      assert.ok(Number(params.get("limit"))>0);
      masterReads++;
      return route.fulfill({json:bookings.map(row=>({...row,details:notes.pack(notes.parse(row.details).master,"")}))});
    });
    await page.route(endpoint("rabota_orders"),route=>{
      const request=route.request();
      if(request.method()==="GET"){
        assert.equal(role,"owner","the master never receives rows with internal notes");
        return route.fulfill({json:bookings});
      }
      if(request.method()==="POST"){
        const draft=request.postDataJSON();
        assert.equal(draft.master,order.master);
        assert.equal(draft.status,"Записан");
        assert.equal(draft.paid,false);
        assert.equal(draft.client_source,"unknown");
        assert.equal(draft.appointment_time,"14:30");
        const saved={...draft,assigned_user_id:actor,created_by:actor,order_number:1237,
          updated_at:stamp,created_at:stamp};
        bookings.push(saved);
        return route.fulfill({json:[saved]});
      }
      assert.fail("Unexpected direct order write: "+request.method());
    });
    await rpc("rabota_edit_own_order_v1",(route,payload)=>{
      assert.equal(role,"master");
      assert.equal(route.request().method(),"POST");
      edits.push(payload);
      if(edits.length===3){
        assert.notEqual(payload.p_request_id,edits[0].p_request_id);
        assert.equal(payload.p_version,order.updated_at);
        return route.fulfill({status:500,json:{code:"40001",message:"Устаревшая версия"}});
      }
      if(edits.length===1){
        assert.match(payload.p_request_id,/^[0-9a-f-]{36}$/i);
        assert.deepEqual(payload,{p_request_id:payload.p_request_id,p_order_id:order.id,p_version:order.updated_at,
          p_name:"Клиент после правки",p_phone:"79000000002",p_comment:"Звонить заранее",
          p_address:"Дом 10 · Геометка 55.7558, 37.6173"});
        Object.assign(order,{name:payload.p_name,phone:payload.p_phone,address:payload.p_address,
          details:notes.pack(payload.p_comment,notes.parse(order.details).internal),updated_at:day+"T06:10:00.123456+00:00"});
        return route.abort("connectionreset");
      }
      assert.deepEqual(payload,edits[0]);
      return route.fulfill({json:{ok:true,request_id:payload.p_request_id,order_id:order.id,version:order.updated_at}});
    });
    await rpc("rabota_raul_order_actions_v1",(route,payload)=>{
      historyCount++;
      assert.equal(role,"owner");
      assert.equal(payload.p_order_id,order.id);
      return route.fulfill({json:[{action:"edit",at:stamp,actor_name:"Учебный мастер",
        before:{name:"Старое имя"},after:{name:"Новое имя"}}]});
    });
    await rpc("rabota_order_money_info_v1",route=>route.fulfill({json:{wallet:true,version:stamp}}));
    await rpc("rabota_reschedule_order",(route,payload)=>{
      assert.equal(payload.p_order_id,order.id);
      assert.equal(payload.p_expected_updated_at,order.updated_at);
      order.appointment_date=payload.p_appointment_date;
      order.appointment_time=payload.p_appointment_time;
      order.updated_at=day+"T06:12:00Z";
      return route.fulfill({json:{state:"saved",event:{new_date:order.appointment_date,new_time:order.appointment_time}}});
    });
    await rpc("rabota_cancel_own_order_v1",(route,payload)=>{
      cancels.push(payload);
      if(cancels.length===1)return route.abort("connectionreset");
      assert.deepEqual(payload,cancels[0]);
      assert.equal(payload.p_order_id,order.id);
      assert.equal(payload.p_version,order.updated_at);
      assert.equal(payload.p_reason,"Переезд");
      assert.equal(payload.p_travel_taken,false);
      Object.assign(order,{status:"Отменён",updated_at:day+"T06:20:00Z",travel_taken:false});
      return route.fulfill({json:{ok:true,request_id:payload.p_request_id,order_id:order.id}});
    });
    await page.goto("https://crm.test/?view=orders");
    await page.locator("#owViewSwitch").waitFor();
    await page.locator('[data-ow-mode="all"]').click();
    if(role==="owner"){
      await page.locator("#orders .rd-list-row").filter({hasText:order.name}).locator(".rd-list-toggle").click();
      const events=page.locator(".rd-master-changes");
      await events.waitFor();
      assert.equal(historyCount,0);
      await events.locator("summary").click();
      await events.getByText("Старое имя → Новое имя",{exact:false}).waitFor();
      assert.equal(historyCount,1);
      return;
    }
    const open=async target=>{
      await page.locator("#orders .master-schedule-card").filter({hasText:target.name}).locator("button").first().click();
      await page.locator(".master-order-sheet").waitFor();
    };
    async function screenshot(name){
      if(!process.env.ORDER_MASTER_SCREEN_DIR)return;
      fs.mkdirSync(process.env.ORDER_MASTER_SCREEN_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.ORDER_MASTER_SCREEN_DIR,name+".png"),scale:"css"});
    }
    const sheet=page.locator(".master-order-sheet");
    const action=key=>sheet.locator('[data-order-action="'+key+'"]');
    await open(archive);
    assert.equal(await sheet.locator(".rd-master-order-actions,.edit,.rd-helper-assignment,.master-action,.master-sheet-price").count(),0);
    assert.ok(!(await sheet.textContent()).includes("₽"));
    await sheet.locator(".mw-order-modal-close").click();
    await open(paid);
    assert.equal(await sheet.locator(".rd-master-order-actions,.edit,.rd-helper-assignment").count(),0);
    await sheet.locator(".mw-order-modal-close").click();
    await open(order);
    assert.ok(masterReads>0);
    const beforeEdit=masterReads;
    await screenshot("order");
    assert.equal(await sheet.locator(".rd-helper-assignment").count(),0);
    await action("edit").click();
    const modal=page.locator(".rd-master-order-edit");
    assert.ok(!(await modal.textContent()).includes("Только для владельца"));
    assert.equal(await modal.locator("textarea").count(),1);
    assert.equal(await modal.getByLabel("Комментарий").inputValue(),"Нужен шланг");
    for(const width of [360,390,430,1024]){
      await page.setViewportSize({width,height:800});
      assert.ok(await modal.evaluate(node=>node.scrollWidth<=node.clientWidth+1&&node.getBoundingClientRect().right<=innerWidth));
    }
    await page.setViewportSize({width:390,height:844});
    await modal.getByLabel("Имя клиента").fill("Клиент после правки");
    await modal.getByLabel("Телефон").fill("79000000002");
    await modal.getByLabel("Адрес").fill("Дом 10");
    await modal.getByLabel("Комментарий").fill("Звонить заранее");
    await modal.getByLabel("Координаты").fill("90.1, 21");
    await modal.getByText("Сохранить изменения").click();
    await modal.getByText(/Укажите широту/).waitFor();
    assert.equal(edits.length,0);
    await modal.getByLabel("Координаты").fill("55.7558, 37.6173");
    await screenshot("edit");
    await modal.getByText("Сохранить изменения").click();
    const checkEdit=modal.getByText("Проверить изменения");
    await checkEdit.waitFor();
    assert.ok(await modal.getByLabel("Телефон").isDisabled());
    assert.equal(edits.length,1);
    await checkEdit.click();
    await modal.waitFor({state:"detached"});
    assert.equal(edits.length,2);
    assert.ok(masterReads>beforeEdit);
    assert.equal(order.name,"Клиент после правки");
    assert.equal(notes.parse(order.details).master,"Звонить заранее");
    assert.equal(notes.parse(order.details).internal,"Только для владельца");
    assert.equal(new URL(await sheet.locator(".map-link").getAttribute("href")).searchParams.get("text"),"55.7558, 37.6173");
    await action("reschedule").click();
    await page.locator("[data-reschedule-slot]").first().click();
    await page.getByText("Подтвердить перенос").click();
    await page.getByText("Заказ перенесён",{exact:true}).waitFor();
    await page.locator(".rd-reschedule-whatsapp").waitFor();
    await page.locator(".rd-reschedule-close").click();
    assert.ok(await sheet.isVisible());
    await action("cancel").click();
    const submit=modal.getByText("Подтвердить отмену");
    await submit.click();
    assert.equal(cancels.length,0);
    await modal.getByLabel("Причина отмены").selectOption("other");
    await modal.getByLabel("Состоялась ли поездка?").selectOption("no");
    await modal.getByLabel("Комментарий").fill("     ");
    await submit.click();
    await modal.getByText("Укажите причину отмены.").waitFor();
    assert.equal(cancels.length,0);
    await modal.getByLabel("Комментарий").fill("Переезд");
    await screenshot("cancel");
    await submit.click();
    const retry=modal.getByText("Проверить отмену");
    await retry.waitFor();
    assert.ok(await modal.getByLabel("Причина отмены").isDisabled());
    await retry.click();
    await modal.waitFor({state:"detached"});
    assert.equal(cancels.length,2);
    assert.equal(order.status,"Отменён");
    assert.equal(await sheet.locator("[data-order-action]").count(),0);
    assert.equal(historyCount,0);
    await sheet.locator(".mw-order-modal-close").click();
    Object.assign(order,{status:"Записан",updated_at:day+"T06:30:00Z"});
    await page.reload();
    await page.locator('[data-ow-mode="all"]').click();
    await open(order);
    await action("edit").click();
    await modal.waitFor();
    await modal.getByLabel("Имя клиента").fill("Конкурирующее изменение");
    const stale=modal.getByText("Сохранить изменения");
    await stale.click();
    await modal.getByText(/Заказ изменился/).waitFor();
    assert.ok(await stale.isDisabled());
    assert.equal(edits.length,3);
    await modal.locator(".rd-reschedule-close").click();
    await action("edit").click();
    await modal.waitFor();
    rights["orders.edit"]=false;
    revision++;
    await page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await modal.waitFor({state:"detached",timeout:20000});
    await page.locator('[data-ow-mode="all"]').click();
    await open(order);
    assert.equal(await action("edit").count(),0);
    assert.ok(await action("cancel").isVisible());
    await sheet.locator(".mw-order-modal-close").click();
    await page.locator("#newOrderBtn").click();
    assert.equal(await page.locator("#master").inputValue(),order.master);
    assert.ok(await page.locator("#master").evaluate(node=>node.readOnly));
    assert.ok(await page.locator("#orderInternalNoteSection").isHidden());
    await page.locator("#clientName").fill("Новая запись мастера");
    await page.locator("#clientPhone").fill("79000000003");
    await page.locator("#clientSource").selectOption("unknown");
    await page.locator("#price").fill("10000");
    await page.locator("#radiators").fill("5");
    await page.locator("#orderTime").fill(order.appointment_time.slice(0,5));
    const saveBooking=page.locator("#orderForm .save");
    await saveBooking.click();
    await page.getByText(/Не хватает времени|уже есть заказ на выбранное время/).first().waitFor();
    assert.equal(bookings.length,2);
    await page.locator("#orderTime").fill("14:30");
    await saveBooking.click();
    await page.locator("#orderOverlay").waitFor({state:"hidden"});
    assert.equal(bookings.length,3);
    assert.equal(bookings[2].name,"Новая запись мастера");
  }finally{await scenario.close();}
}
(async()=>{
  const browser=await ({chromium,webkit})[engine].launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const role of ["master","owner"])await run(browser,role);
    console.log("PASS",engine,"master booking conflict, contact, map, move, protected cancellation retry and owner audit");
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
