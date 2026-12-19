"use strict";
// The navigation fixture intercepts every request, including Supabase and assets.
const assert=require("node:assert/strict");
const path=require("node:path");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const root=process.env.REPORT_ROOT||path.resolve(__dirname,"..",process.argv.includes("--built")?"dist":".");
const shot=process.env.REPORT_SCREENSHOTS;
const day="2026-12-17",now=day+"T08:00:00Z";
const staff=[{id:"fixture-owner",name:"Владелец"},{id:"fixture-manager",name:"Тестовый менеджер"}];
const inquiries=["Александр","Мария","Виктор","Татьяна","Сергей","Анна","Анна","Олег"].map((client,i)=>({
  id:"inquiry-"+i,prospect_id:"prospect-"+(i===6?5:i),client,created_at:now,is_repeat:i===6,
  created_by:staff[i%2].id,status:["booked","booked","booked","active","active","declined","active","declined"][i],
  mode:i===3?"client":"call",due_at:i===3?"2026-12-17T21:00:00Z":"2026-12-16T21:00:00Z",
  overdue_at:i===4?"2026-12-16T21:00:00Z":"2026-12-17T21:00:00Z",
  source:i%2?"vk":"avito"
}));
const orders=inquiries.slice(0,3).map((item,i)=>({
  id:"fixture-order-"+i,inquiry_id:item.id,status:"Записан",created_at:now,created_by:staff[1].id
}));
const events=[3,4,5,7].map(i=>({id:"event-"+i,inquiry_id:inquiries[i].id,actor_id:staff[1].id,
  created_at:now,call_attempt:true,action:i>4?"decline":"missed",reason:i>4?"expensive":null}));
const endpoint=/\/rpc\/rabota_prospect_report(?:\?|$)/;
async function run(browser,width,role="owner"){
  const app=await fixture(browser,root,width,role,{height:844,standalone:true,touch:true,
    safeArea:{top:47,right:0,bottom:34,left:0},shownModules:role==="manager"?["reports"]:[]});
  const {page}=app;
  try{
    page.setDefaultTimeout(30000);
    await page.clock.setFixedTime(new Date(now));
    let calls=0,invalid=width===375;
    await page.route(endpoint,route=>{
      calls++;
      assert.equal(role,"owner");
      assert.equal(route.request().method(),"GET");
      assert.equal(route.request().headers().authorization,"Bearer fixture-access");
      const user_id=invalid?"foreign":"fixture-owner";
      invalid=false;
      return route.fulfill({json:{role,user_id,staff,inquiries,orders,events,as_of:now}});
    });
    await page.route(/\/rpc\/rabota_prospect_read(?:\?|$)/,route=>{
      const req=route.request();
      const query=req.method()==="GET"?JSON.parse(new URL(req.url()).searchParams.get("p_query")):req.postDataJSON().p_query;
      if(query.action!=="detail")return route.fallback();
      const entry=inquiries.find(item=>item.prospect_id===query.id);
      return route.fulfill({json:{
        item:{...entry,id:entry.prospect_id,inquiry_id:entry.id,name:entry.client,phone:"79000000011",employee_name:staff[1].name},
        history:[{...events[2],actor_name:staff[1].name}]
      }});
    });
    await page.goto("https://crm.test/?view=reports"+(role==="owner"?"":"&section=prospects"));
    await page.locator("#appScreen").waitFor();
    const entry=page.locator(".rd-prospect-report-entry");
    if(role!=="owner"){
      assert.equal(await entry.count(),0);
      assert.equal(await page.locator("#rdProspectReport").count(),0);
      assert.equal(calls,0);
      await assert.rejects(page.evaluate(()=>window.__rdReadProspectReport()),/Нет доступа/);
      return;
    }
    await entry.waitFor();
    assert.equal(calls,0);
    const sourceEntry=await page.locator(".rd-order-field-report-entry").boundingBox();
    const box=await entry.boundingBox();
    assert.ok(box.y>=sourceEntry.y+sourceEntry.height-1,"entry appears below source report");
    if(shot&&width===390)await page.screenshot({path:path.join(shot,"reports-"+engine+".png")});
    await entry.click();
    const report=page.locator("#rdProspectReport");
    if(width===375){
      await report.getByRole("button",{name:"Повторить"}).click();
      assert.equal(calls,2);
    }
    const metric=key=>report.locator('[data-metric="'+key+'"]');
    const value=key=>metric(key).locator("strong").innerText();
    const select=key=>report.locator('[data-period="'+key+'"]');
    const choose=async key=>{
      await report.locator(".of-period").click();
      await select(key).click();
    };
    const fit=async()=>{
      const widths=width===390?[360,375,393,414,430,390]:[width];
      for(const size of widths){
        if(page.viewportSize().width!==size)await page.setViewportSize({width:size,height:844});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const issues=await report.evaluate(panel=>[panel,...panel.querySelectorAll("button,label,h2,.psr-item span")]
          .filter(el=>el.offsetWidth&&(el.scrollWidth>el.clientWidth+1||el.getBoundingClientRect().right>innerWidth+1))
          .map(el=>[el.className,el.textContent,el.getBoundingClientRect().right,el.clientWidth,el.scrollWidth,innerWidth]));
        assert.deepEqual(issues,[],size+" px");
      }
    };
    await metric("inquiries").waitFor();
    assert.match(await value("converted"),/37,5\s*%/);
    assert.equal(await value("clients"),"7");
    assert.equal(await value("inquiries"),"8");
    assert.equal(await value("repeated"),"1");
    assert.equal(await value("overdue"),"1");
    assert.equal(await value("waiting"),"1");
    assert.equal(await value("attempts"),"4");
    assert.equal(await value("orders"),"3");
    assert.match(await value("expensive"),/2 · 100\s*%/);
    assert.equal(await report.locator(".of-caption").innerText(),"14–20 декабря 2026");
    await fit();
    if(shot&&width===390){
      await page.screenshot({path:path.join(shot,"prospect-report-"+engine+".png")});
      await report.locator(".psr-rules").evaluate(el=>el.scrollIntoView({block:"start"}));
      await page.screenshot({path:path.join(shot,"prospect-reasons-"+engine+".png")});
      await report.locator(".of-period").evaluate(el=>el.scrollIntoView({block:"start"}));
    }
    await report.locator(".of-period").click();
    assert.equal(await report.locator("[data-period]").count(),8);
    await fit();
    await select("lastWeek").click();
    assert.equal(await value("converted"),"—");
    await choose("custom");
    await report.locator('[data-day="'+day+'"]').click();
    await report.locator('[data-day="'+day+'"]').click();
    assert.equal(await value("inquiries"),"8");
    await report.getByLabel("Сотрудник",{exact:true}).selectOption("fixture-manager");
    assert.equal(await value("inquiries"),"4");
    assert.equal(await value("orders"),"3");
    await report.getByLabel("Источник",{exact:true}).selectOption("vk");
    assert.equal(await value("orders"),"1");
    assert.equal(await report.locator(".psr-select .rd-source-icon").count(),1);
    await fit();
    await metric("expensive").click();
    assert.equal(await report.locator(".psr-item").count(),2);
    await fit();
    await report.locator(".psr-item").first().click();
    await page.locator(".pc-log").waitFor();
    await page.locator(".pc-sheet .pc-close").click();
    await page.locator("#rdScreenBack").click();
    await metric("orders").click();
    assert.equal(await report.locator(".psr-item").count(),1);
    await report.locator(".psr-item").click();
    await page.locator("#rdOrderDialogTitle").waitFor();
    assert.deepEqual(app.writes,[]);
  }finally{await app.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const width of [390,375])await run(browser,width);
    await run(browser,390,"manager");
    console.log("PASS",engine,"prospect report, 6 widths, owner scope, filters, retries and drill-down");
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
