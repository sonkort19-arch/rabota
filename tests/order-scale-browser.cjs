/* Isolated cold starts. Run after building dist, optionally with BASELINE_ROOT
 * pointing at another built dist. No live sessions, API traffic or timer mocks. */
"use strict";
const {fixture}=require("./module-navigation-browser.cjs");
const {chromium,webkit}=require("playwright");
const path=require("node:path");
const assert=require("node:assert/strict");
const engine=process.env.TEST_BROWSER||"chromium";
const current=path.resolve(__dirname,"../dist");
const baseline=process.env.BASELINE_ROOT;
const stamp="2026-12-01T10:00:00Z";
const orders=Array.from({length:10000},(_,i)=>({
  id:"test-"+(i+1),name:"Тестовый клиент "+(i+1),master:"Рауль",assigned_user_id:"fixture-master",
  phone:String(79000000000+i),address:"Тестовая улица, "+i,status:"Выполнен",price:1000,
  appointment_date:new Date(Date.UTC(2026,10,26-i%365)).toISOString().slice(0,10),
  appointment_time:"12:00:00",created_at:stamp,updated_at:stamp
}));

async function sample(browser,source,size){
  const f=await fixture(browser,source,390,"owner",{height:844});
  const page=f.page;
  let active=0,peak=0,calls=0,counts=0;
  try{
    await page.route("**/rabota_orders?*",async route=>{
      const request=route.request(),params=new URL(request.url()).searchParams;
      assert.equal(request.method(),"GET");
      assert.equal(params.get("select"),"*");
      assert.equal(request.headers().authorization,"Bearer fixture-access");
      const start=Number(params.get("offset")),limit=Number(params.get("limit"));
      const rows=orders.slice(start,Math.min(start+limit,size));
      const count=request.headers().prefer==="count=exact";
      calls++;if(count)counts++;
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setTimeout(resolve,75));
      active--;
      const range=rows.length?start+"-"+(start+rows.length-1):"*";
      await route.fulfill({status:count?206:200,json:rows,headers:{
        "Content-Range":range+"/"+(count?size:"*"),"Access-Control-Expose-Headers":"Content-Range"
      }});
    });
    await page.goto("https://crm.test/?view=clients");
    await page.waitForFunction(()=>document.querySelectorAll("#rdClientsList .rd-client").length===60);
    const start=await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return Math.round(performance.now());
    });
    assert.equal(await page.locator("#rdClientCount").textContent(),"("+size+")");
    assert.deepEqual(await page.evaluate(()=>getOrders().map(order=>order.id)),orders.slice(0,size).map(order=>order.id));
    if(source===current){
      assert.equal(counts,size>1000?1:0);
      assert.equal(peak,size>3000?3:1);
    }
    await page.locator("#rdClientSearch").fill(String(79000000000+size-1));
    await page.locator("#rdClientsList .rd-client").getByText("Тестовый клиент "+size,{exact:true}).waitFor();
    assert.deepEqual(f.writes,[]);
    return {start,calls,peak};
  }finally{await f.close();}
}
(async()=>{
  const browser=await ({chromium,webkit})[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const size of [500,5500,10000]){
      const runs=baseline?[baseline,current]:[current];
      for(let trial=1;trial<=(baseline?5:1);trial++){
        for(const source of runs){
          const result=await sample(browser,source,size);
          console.log(JSON.stringify({engine,size,trial,version:source===current?"after":"before",...result}));
        }
        runs.reverse();
      }
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
