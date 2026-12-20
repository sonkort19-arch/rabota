/* Existing editor + prospects. All network traffic is intercepted by fixture(). */
"use strict";
const assert=require("node:assert/strict");
const path=require("node:path");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.resolve(__dirname,"..",process.argv.includes("--built")?"dist":".");
const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date());

async function run(browser){
  const f=await fixture(browser,root,390,"manager",{height:844});
  const {page}=f;
  page.setDefaultNavigationTimeout(30000);
  page.setDefaultTimeout(15000);
  f.state.assignableMasters=["Рауль"];
  const client={id:"prospect",inquiry_id:"inquiry",version:1,name:"Проверка записи",
    phone:"79000000011",source:"avito",status:"active",created_by:"fixture-manager",
    employee_name:"Менеджер",next_date:today,mode:"call",attempts:0,due:true};
  const orders=[],links=[],queries=[],decisions=[],contacts=[];
  let link=false,reject=true;
  page.on("dialog",async dialog=>{
    decisions.push(dialog.message());
    if(link)await dialog.accept();else await dialog.dismiss();
  });
  const stamp=()=>new Date().toISOString();
  const record=fields=>{
    const row={...fields,created_at:stamp(),updated_at:stamp(),created_by:"fixture-manager",
      order_number:12000+orders.length};
    orders.push(row);
    return row;
  };
  await page.addInitScript(()=>document.addEventListener("click",event=>{
    if(event.target.closest('a[href^="tel:"]'))event.preventDefault();
  },true));
  await page.route("https://wa.me/**",route=>route.fulfill({status:204}));
  await page.route(/\/rpc\/rabota_prospect_read(?:\?|$)/,route=>{
    const request=route.request();
    const query=request.method()==="GET"?JSON.parse(new URL(request.url()).searchParams.get("p_query")):
      request.postDataJSON().p_query;
    const count=Number(client.status==="active");
    switch(query.action){
      case "count":return route.fulfill({json:{count}});
      case "list":return route.fulfill({json:{items:count||query.tab==="all"?[client]:[],count,staff:[]}});
      case "lookup":queries.push(query);return route.fulfill({json:{item:client}});
      case "detail":return route.fulfill({json:{item:client,history:[]}});
      default:return route.abort();
    }
  });
  await page.route("**/rpc/rabota_prospect_write",route=>{
    const {p_data:data}=route.request().postDataJSON();
    if(["lock","release"].includes(data.action)){
      contacts.push(data);
      client.locked_by=data.action==="lock"?client.created_by:null;
      return route.fulfill({json:{item:client}});
    }
    assert.equal(data.action,"resume");
    assert.equal(data.id,client.id);
    assert.equal(data.next_date,today);
    client.status="active";client.version++;
    return route.fulfill({json:{item:client}});
  });
  await page.route("**/rpc/rabota_prospect_order",route=>{
    const {p_order,p_inquiry_id,p_version}=route.request().postDataJSON();
    assert.equal(p_inquiry_id,client.inquiry_id);
    assert.equal(p_version,client.version);
    assert.equal(client.status,"active");
    if(reject)return route.fulfill({status:409,json:{code:"40001",message:"Ошибка тестовой записи"}});
    const saved=record(p_order);
    links.push(saved.id);
    client.status="booked";client.version++;
    return route.fulfill({json:[saved]});
  });
  await page.route(/\/rest\/v1\/rabota_orders(?:\?|$)/,route=>{
    const req=route.request();
    if(req.method()==="GET")return route.fulfill({json:orders});
    if(req.method()==="POST")return route.fulfill({json:[record(req.postDataJSON())]});
    assert.equal(req.method(),"PATCH");
    const changes=req.postDataJSON();
    assert.equal(changes.status,"Отменён");
    const cancelled=orders[0];
    Object.assign(cancelled,changes,{updated_at:stamp()});
    client.status="cancelled";client.version++;
    return route.fulfill({json:[cancelled]});
  });
  const submit=()=>page.locator("#orderForm button.save").click();
  const closed=()=>page.locator("#orderOverlay").waitFor({state:"hidden"});
  const start=async()=>{
    await page.locator(".pc-card .pc-open").click();
    await page.getByRole("button",{name:"Создать заказ",exact:true}).click();
    await page.locator("#orderForm").waitFor();
    assert.equal(await page.inputValue("#clientName"),client.name);
    assert.equal(await page.inputValue("#clientPhone"),client.phone);
    assert.equal(await page.inputValue("#clientSource"),client.source);
  };
  try{
    await page.goto("https://crm.test/?view=prospects");
    await page.waitForFunction(()=>window.__rdBusinessSettings?.ready("pricing")&&ordersLoaded);
    await page.locator(".pc-card .pc-call").click();
    await page.getByRole("button",{name:"Указать результат",exact:true}).click();
    await page.getByRole("button",{name:"Создать заказ",exact:true}).click();
    await page.locator("#orderForm").waitFor();
    assert.deepEqual(contacts.map(row=>row.action),["lock"]);
    const released=page.waitForResponse("**/rpc/rabota_prospect_write");
    await page.locator("#closeOrderBtn").click();
    await released;
    assert.deepEqual(contacts.map(row=>row.action),["lock","release"]);
    assert.equal(contacts[1].lock_id,contacts[0].request_id);
    assert.equal(orders.length,0);
    assert.equal(client.status,"active");
    await start();
    await page.fill("#orderTime","11:00");
    await page.fill("#master","Рауль");
    await submit();
    await page.getByText("Ошибка тестовой записи").waitFor();
    assert.equal(orders.length,0);
    assert.equal(client.status,"active");
    reject=false;
    await submit();await closed();
    assert.equal(orders.length,1);
    assert.equal(links[0],orders[0].id);
    assert.equal(client.status,"booked");
    await page.locator("#rdMobileNav [data-page=orders]").click();
    await page.evaluate(id=>openForm(id),orders[0].id);
    await page.locator("#orderAdvanced summary").evaluate(el=>el.parentElement.open=true);
    await page.selectOption("#orderStatus","Отменён");
    await submit();await closed();
    const dialog=page.locator(".pc-sheet");
    await dialog.getByText("Заказ отменён").waitFor();
    assert.equal(await dialog.getByText("Завершить обращение").isVisible(),true);
    assert.equal(queries.at(-1).order_id,orders[0].id);
    await dialog.getByText("Вернуть в потенциальные клиенты").click();
    await dialog.getByRole("button",{name:"Сегодня",exact:true}).click();
    await dialog.getByRole("button",{name:"Сохранить",exact:true}).click();
    await dialog.waitFor({state:"hidden"});
    assert.equal(client.status,"active");
    for(const answer of [false,true]){
      link=answer;
      await page.locator("#newOrderBtn").click();
      await page.fill("#clientName",client.name);
      await page.fill("#clientPhone","8 900 000 00 11");
      await page.selectOption("#clientSource",client.source);
      await page.fill("#orderTime",link?"16:00":"13:00");
      await page.fill("#master","Рауль");
      await submit();await closed();
      assert.equal(queries.at(-1).phone,client.phone);
      assert.equal(client.status,answer?"booked":"active");
    }
    assert.deepEqual(decisions,Array(2).fill("Этот клиент есть в потенциальных. Связать с обращением?"));
    assert.equal(orders.length,3);
    assert.deepEqual(links,[orders[0].id,orders[2].id]);
    assert.equal(new Set(orders.map(row=>row.id)).size,3);
    assert.equal(orders[0].status,"Отменён");
  }finally{await f.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);console.log("PASS",engine,"prospect editor, abort, rejection, booking, cancellation and confirmed rebooking");}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
