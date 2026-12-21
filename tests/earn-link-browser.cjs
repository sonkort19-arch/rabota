"use strict";
// Real wallet dialog, synthetic local transport. All external traffic blocked.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const root=path.resolve(__dirname,"..",process.argv.includes("--built")?"dist":".");
const engine=require("playwright")[process.env.TEST_BROWSER==="webkit"?"webkit":"chromium"];
async function check(browser,width){
  const context=await browser.newContext({viewport:{width,height:750},serviceWorkers:"block",isMobile:width<600});
  try{
    await context.route("**/*",route=>{
      const url=new URL(route.request().url());
      if(url.origin!=="https://wallet.test")return route.abort();
      if(url.pathname==="/")return route.fulfill({contentType:"text/html",body:
        '<!doctype html><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><body class="rd"><div id="rdWallet"></div>'});
      const name=path.resolve(root,"."+url.pathname);
      return name.startsWith(root+path.sep)&&fs.existsSync(name)?route.fulfill({path:name}):route.abort();
    });
    const page=await context.newPage(),errors=[];
    page.setDefaultTimeout(5000);
    page.on("pageerror",error=>errors.push(error.message));
    await page.goto("https://wallet.test/");
    for(const file of ["ui-theme.css","app-shell.css","wallet.css"])await page.addStyleTag({url:"/"+file});
    for(const file of ["app-services.js","modules/wallet.js"])await page.addScriptTag({url:"/"+file});
    await page.evaluate(async()=>{
      window.__rdRights={earningsEnabled:()=>true};
      const stamp="2032-03-04T08:12:34Z";
      const item={order_id:"order-fixture",order_number:123,amount:123478,paid_at:stamp,version:"draft-1",
        receipts:[{id:"receipt-fixture",at_time:stamp,title:"Пополнение",cash:100000,card:23478,amount:123478}]};
      const data=window.qa={owner:false,candidate:false,linked:false,reads:[],writes:[],checks:[],item};
      const transfer={kind:"payment",delta:item.amount,saldo:item.amount,created_at:stamp,
        detail:{order_number:item.order_number,backdated:true}};
      const link={kind:"correction",delta:-item.amount,saldo:0,created_at:stamp,
        detail:{order_number:item.order_number,early_deposit:true,reason:"Уже учтено"}};
      const request=async(path,method,payload)=>{
        if(method!=="POST")throw Error("unexpected method");
        if(path==="rpc/rabota_wallet_v1")return {count:0,master:false,revision:data.linked?2:1,
          balance:data.linked?0:item.amount,entries:data.linked?[transfer,link]:[transfer],corrections:data.linked?[link]:[]};
        if(path==="rpc/rabota_earn_links_v1"){
          if(payload.p_request){
            data.checks.push(payload.p_request);
            return {linked:data.linked};
          }
          data.reads.push(data.owner);
          return {orders:data.candidate&&!data.linked?[item]:[]};
        }
        if(path==="rpc/rabota_earn_link_v1"){
          data.writes.push(payload);
          if(data.writes.length===2)data.linked=true;
          throw Error("synthetic connection failure");
        }
        throw Error("Unexpected route");
      };
      data.wallet=window.__rdCreateWallet({root:document.getElementById("rdWallet"),request,
        withDeadline:work=>work(new AbortController().signal),canRead:()=>true,actor:()=>"synthetic",
        isOwner:()=>data.owner,isMaster:()=>false,can:key=>key==="reconcile",changed:()=>{}});
      await data.wallet.show(true);
    });
    const button=name=>page.getByRole("button",{name,exact:true});
    const action=button("Деньги уже получил"),dialog=page.locator("dialog.wl-sheet");
    const save=button("Связать с поступлением");
    assert.equal(await action.count(),0);
    assert.deepEqual(await page.evaluate(()=>qa.reads),[]);
    await page.evaluate(async()=>{qa.owner=true;await qa.wallet.refresh();});
    assert.equal(await action.count(),0);
    await page.evaluate(async()=>{qa.candidate=true;await qa.wallet.refresh();});
    await action.click();
    await dialog.waitFor();
    await page.evaluate(async()=>{qa.candidate=false;await qa.wallet.refresh();});
    assert.equal(await dialog.count(),0);
    assert.equal(await action.count(),0);
    await page.evaluate(async()=>{qa.candidate=true;await qa.wallet.refresh();});
    await action.click();
    await dialog.locator("select").last().selectOption("receipt-fixture");
    const details=(await dialog.innerText()).replace(/\s/g,"");
    assert.match(details,/Долякомпании1234,78₽/);
    assert.match(details,/Наличные1000,00₽/);
    assert.match(details,/Карта234,78₽/);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await dialog.locator("textarea").fill("   ");
    await save.click();
    assert.equal(await page.evaluate(()=>qa.writes.length),0);
    await dialog.locator("textarea").fill("Уже учтено");
    await context.setOffline(true);
    await page.waitForFunction(()=>navigator.onLine===false);
    await save.click();
    await dialog.getByText(/Нет связи/).waitFor();
    assert.equal(await page.evaluate(()=>qa.writes.length),0);
    await context.setOffline(false);
    await page.waitForFunction(()=>navigator.onLine===true);
    await save.click();
    const retry=button("Проверить и повторить");
    await retry.waitFor();
    await retry.click();
    await dialog.waitFor({state:"detached"});
    await button("Сверка баланса").click();
    await dialog.locator("summary").filter({hasText:"Деньги получены ранее"}).click();
    await dialog.getByText(/Причина — Уже учтено/).waitFor();
    await dialog.locator("summary").filter({hasText:"Оплата №"}).click();
    await dialog.getByText("Оплата внесена позже").waitFor();
    const {writes,checks}=await page.evaluate(()=>({writes:qa.writes,checks:qa.checks}));
    assert.equal(writes.length,2);
    assert.deepEqual(writes[1],writes[0]);
    const id=writes[0].p_request;
    assert.ok(id);
    assert.deepEqual(writes[0],{p_order:"order-fixture",p_receipt:"receipt-fixture",
      p_version:"draft-1",p_reason:"Уже учтено",p_request:id});
    assert.deepEqual(checks,[id,id,id]);
    await page.keyboard.press("Escape");
    assert.equal(await action.count(),0);
    await page.evaluate(async()=>{qa.linked=false;await qa.wallet.refresh();});
    await action.click();
    await page.evaluate(async()=>{qa.owner=false;await qa.wallet.refresh();});
    assert.equal(await dialog.count(),0);
    assert.equal(await action.count(),0);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
(async()=>{
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH||
    (engine.name()==="chromium"?process.env.CHROMIUM_PATH:undefined)});
  try{for(const width of [360,430,1120])await check(browser,width);}
  finally{await browser.close();}
  console.log("PASS",engine.name(),"recorded receipt match, owner only, no match, stale data, offline and lost acknowledgments");
})().catch(error=>{console.error(error);process.exitCode=1;});
