/* Same CRM editor and master sheet, synthetic PostgREST responses only. */
"use strict";
const assert=require("node:assert/strict");
const path=require("node:path");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.resolve(__dirname,"..");
const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date());

async function run(browser){
  const rows=[],payments=[],actions=[];
  const open=async role=>{
    const f=await fixture(browser,root,390,role,{height:844});
    const {page}=f;
    f.state.assignableMasters=["Рауль"];
    page.setDefaultTimeout(15000);
    await page.route("https://wa.me/**",route=>route.fulfill({status:204}));
    await page.route(/\/rest\/v1\/rabota_orders(?:\?|$)/,route=>{
      const req=route.request();
      if(req.method()==="GET")return route.fulfill({json:rows});
      assert.equal(role,"manager");
      assert.equal(req.method(),"POST");
      const data=req.postDataJSON();
      assert.equal(data.service_type,"diagnostic");
      assert.equal(data.service_revision,1);
      assert.equal(data.radiators,null);
      assert.equal(data.floor_loops,null);
      assert.equal(data.radiator_type,"");
      assert.equal(data.paid,false);
      const now=new Date().toISOString();
      const row={...data,created_at:now,updated_at:now,service_minutes:30,
        assigned_user_id:"fixture-master",created_by:"fixture-manager",order_number:90210+rows.length};
      rows.push(row);
      return route.fulfill({json:[row]});
    });
    await page.route("**/rpc/rabota_master_action",route=>{
      assert.equal(role,"master");
      const {p_action,p_order_id}=route.request().postDataJSON();
      const row=rows.find(o=>o.id===p_order_id);
      actions.push(p_action);
      row.status=p_action==="accept"?"В работе":"Выполнен";
      return route.fulfill({json:row.status});
    });
    await page.route("**/rpc/rabota_record_order_payment",route=>{
      const data=route.request().postDataJSON();
      const row=rows.find(o=>o.id===data.p_order_id);
      payments.push(data);
      Object.assign(row,{paid:true,status:"Выполнен",payment_amount:data.p_amount,
        payment_method:data.p_method,payment_received_by:"master"});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto("https://crm.test/?view=orders");
    await page.waitForFunction(()=>window.__rdBusinessSettings?.ready("diagnostic")&&ordersLoaded);
    return f;
  };
  const editor=await open("manager");
  try{
    const {page}=editor;
    for(const [time,travel] of [["11:00",0],["19:30",1000]]){
      await page.locator("#newOrderBtn").click();
      assert.equal(await page.inputValue("#serviceType"),"flush");
      await page.fill("#radiators","9");
      await page.selectOption("#serviceType","diagnostic");
      for(const field of ["radiators","floorLoops","radiatorType"]){
        assert.equal(await page.locator("#"+field).isVisible(),false);
        assert.equal(await page.locator("#"+field).isDisabled(),true);
      }
      assert.equal(await page.inputValue("#price"),"3000");
      await page.fill("#price","0");
      await page.fill("#orderTravelAmount",String(travel));
      await page.fill("#clientName","Проверка "+time);
      await page.fill("#clientPhone","79000000018");
      await page.selectOption("#clientSource","unknown");
      await page.fill("#master","Рауль");
      assert.equal(await page.inputValue("#orderDate"),day);
      await page.fill("#orderTime",time);
      await page.locator("#orderForm button.save").click();
      await page.locator("#orderOverlay").waitFor({state:"hidden"}).catch(async error=>{
        throw new Error(await page.locator("#formStatus").textContent(),{cause:error});
      });
    }
    assert.deepEqual(rows.map(o=>[o.price,o.travel_amount]),[[0,0],[0,1000]]);
  }finally{await editor.close();}
  const master=await open("master");
  try{
    const {page}=master;
    for(const row of rows){
      await page.evaluate(id=>window.__rdOpenMasterOrder(id),row.id);
      const button=page.locator(".master-order-sheet .master-action:visible");
      await button.click();
      await page.waitForFunction(id=>getOrders().find(o=>o.id===id).status==="В работе",row.id);
      await button.click();
      if(row.travel_amount){
        await page.locator(".rd-pay-confirm").waitFor();
        assert.equal(await page.locator(".rd-pay-unpaid").isVisible(),false);
        assert.match((await page.locator(".rd-pay-breakdown").textContent()).replace(/\s/g,""),/Диагностика0₽·Дорога1000₽/);
        await page.locator(".rd-pay-confirm").click();
      }
      await page.waitForFunction(id=>getOrders().find(o=>o.id===id).status==="Выполнен",row.id);
      assert.equal(await page.locator(".rd-pay-dialog").count(),0);
      if(!row.travel_amount)assert.deepEqual(payments,[]);
      await page.keyboard.press("Escape");
    }
    assert.deepEqual(actions,["accept","complete","accept"]);
    assert.deepEqual(payments,[{p_order_id:rows[1].id,p_amount:1000,p_method:"cash",p_service_type:"diagnostic",p_price:0}]);
  }finally{await master.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);console.log("PASS",engine,"manager booking, free completion and road-only payment");}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
