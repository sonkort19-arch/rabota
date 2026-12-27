/* Complete local shell, synthetic responses only, including the conditional write.
 * Optionally use BASELINE_ROOT for a before/after comparison. */
"use strict";
const path=require("node:path");
const assert=require("node:assert/strict");
const {fixture}=require("./module-navigation-browser.cjs");
const {snapshotVersion}=require("../order-sync.js");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.resolve(__dirname,process.argv.includes("--built")?"../dist":"..");
const uuid=n=>"40000000-0000-4000-8000-"+String(n).padStart(12,"0");
const actor=uuid(20000);
const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date());
const stamp=minute=>today+"T10:0"+minute+":00.123456+00:00";

async function sample(browser,source,baseline=false){
  const f=await fixture(browser,source,390,"owner",{height:844});
  const p=f.page;
  const rows=Array.from({length:10000},(_,i)=>({
    id:uuid(i+1),name:"Тестовый клиент "+i,master:"Рауль",assigned_user_id:"fixture-master",
    phone:String(79000000000+i),address:"Тестовая улица, "+i,status:i<10?"Записан":"Выполнен",
    price:1000,appointment_date:new Date(Date.parse(today)-Math.floor(i/5)*864e5).toISOString().slice(0,10),
    appointment_time:(10+i%5*2)+":00:00",created_at:stamp(0),updated_at:stamp(0),details:"Тест"
  }));
  let pages=0,patches=0,summaries=0,singles=0;
  try{
    await p.route("**/auth/v1/user",r=>r.fulfill({json:{id:actor,email:"owner@test.invalid"}}));
    await p.route("**/rest/v1/rabota_members?*",r=>r.fulfill({json:[{user_id:actor,role:"owner",active:true}]}));
    await p.route("**/rpc/rabota_order_summary_v1",async r=>{
      summaries++;
      assert.equal(r.request().method(),"GET");
      const version=await snapshotVersion(new Map(rows.map(o=>[o.id,o.updated_at])),()=>true);
      return r.fulfill({json:{actor,total:rows.length,version,as_of:stamp(3),
        recent:rows.slice(0,8).map(({id,updated_at})=>({id,updated_at}))}});
    });
    await p.route("**/rabota_orders?*",async r=>{
      const req=r.request(),params=new URL(req.url()).searchParams;
      assert.equal(req.headers().authorization,"Bearer fixture-access");
      await new Promise(resolve=>setTimeout(resolve,75));
      if(req.method()==="PATCH"){
        assert.equal(params.get("id"),"eq."+rows[0].id);
        assert.equal(params.get("updated_at"),"eq."+rows[0].updated_at);
        assert.deepEqual(req.postDataJSON(),{name:"Новая запись"});
        Object.assign(rows[0],req.postDataJSON(),{updated_at:stamp(++patches)});
        return r.fulfill({json:[rows[0]]});
      }
      assert.equal(req.method(),"GET");
      assert.equal(params.get("select"),"*");
      if(params.has("id")){
        assert.equal(params.get("id"),"in.("+rows[1].id+")");
        singles++;
        return r.fulfill({json:[rows[1]]});
      }
      const start=+params.get("offset"),batch=rows.slice(start,start+Number(params.get("limit")));
      const count=req.headers().prefer==="count=exact";
      pages++;
      return r.fulfill({status:count?206:200,json:batch,headers:{
        "Content-Range":start+"-"+(start+batch.length-1)+"/"+(count?rows.length:"*"),
        "Access-Control-Expose-Headers":"Content-Range"
      }});
    });
    await p.goto("https://crm.test/?view=orders");
    await p.locator("#weekDays .day.active").first().waitFor();
    await p.waitForTimeout(500);
    const cold=pages;
    const saved=await p.evaluate(async()=>{
      const base=getOrders()[0],start=performance.now();
      const result=await persistOrder({...base,name:"Новая запись"},{base});
      return {ms:Math.round(performance.now()-start),ok:!!result&&!result.refreshError&&
        getOrders()[0].name==="Новая запись"&&getOrders()[0].details==="Тест",count:getOrders().length};
    });
    console.log(JSON.stringify({engine,baseline,cold,repeat:pages-cold,...saved}));
    assert.equal(patches,1);
    assert.ok(saved.ok);
    assert.equal(saved.count,10000);
    if(baseline)return;
    assert.equal(pages,cold);
    const unchanged=await p.evaluate(()=>{
      render();
      const toggle=document.querySelectorAll("#orders .rd-list-toggle")[2];
      toggle.focus();
      render();
      return toggle.isConnected&&document.activeElement===toggle;
    });
    assert.ok(unchanged,"unchanged rows retain keyboard focus");
    await p.evaluate(()=>loadOrderData(true));
    assert.deepEqual([summaries,singles,pages],[1,0,cold]);
    Object.assign(rows[1],{name:"Другая запись",updated_at:stamp(2)});
    await p.evaluate(()=>loadOrderData(true));
    assert.equal(await p.evaluate(()=>getOrders()[1].name),"Другая запись");
    assert.deepEqual([summaries,singles,pages],[2,1,cold]);
    rows.pop();
    await p.evaluate(()=>loadOrderData(true));
    assert.equal(await p.evaluate(()=>getOrders().length),rows.length);
    assert.ok(pages>cold);
    assert.equal(patches,1);
    assert.deepEqual(f.writes,[]);
  }finally{await f.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{
    const repeats=Number(process.env.BENCH_RUNS||1);
    assert.ok(Number.isInteger(repeats)&&repeats>0&&repeats<=30);
    for(let i=0;i<repeats;i++){
      const before=()=>sample(browser,path.resolve(process.env.BASELINE_ROOT),true);
      if(process.env.BASELINE_ROOT&&i%2===0)await before();
      await sample(browser,root);
      if(process.env.BASELINE_ROOT&&i%2===1)await before();
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
