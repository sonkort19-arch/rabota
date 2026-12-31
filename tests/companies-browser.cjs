"use strict";
// One owner in the main UI. All requests intercepted, including the operator API.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {chromium,webkit,devices}=require("playwright");
const root=path.resolve(__dirname,".."),site="https://crm.example.test";
const origin="https://north.example.test";
const identity="10000000-0000-4000-8000-000000000001";
const link=origin+"/#company-invite="+"af".repeat(32);
async function run(browser){
  const context=await browser.newContext({...devices["iPhone 13"],serviceWorkers:"block"});
  const errors=[],changes=[];
  let company={origin,revision:0,status:"free",name:null,email:null,expires_at:null};
  let offline=true,denied=false;
  await context.route("**/*",route=>{
    const req=route.request(),url=new URL(req.url());
    const json=data=>route.fulfill({json:data});
    if(url.origin===site){
      if(url.pathname==="/api/companies"){
        assert.equal(req.headers().authorization,"Bearer synthetic-access");
        if(denied)return route.fulfill({status:403,json:{}});
        if(req.method()==="GET")return json({companies:[company]});
        assert.equal(req.method(),"POST");
        assert.equal(req.headers().origin,site);
        const change=req.postDataJSON();
        assert.equal(change.origin,origin);
        assert.ok(change.operation);
        changes.push(change);
        if(offline){offline=false;return route.abort();}
        assert.equal(change.revision,company.revision);
        if(change.action==="invite"){
          company={origin,name:change.name,email:change.email,revision:change.revision+1,
            status:"pending",expires_at:new Date(Date.now()+3600000).toISOString()};
          return json({company,inviteUrl:link});
        }
        if(change.action==="rename")company={...company,revision:change.revision+1,name:change.name};
        else {
          assert.equal(change.action,"revoke");
          company={origin,revision:change.revision+1,status:"free",name:null,email:null,expires_at:null};
        }
        return json({company});
      }
      const file=path.resolve(root,url.pathname==="/"?"index.html":"."+url.pathname);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
      if(file.endsWith("/index.html"))return route.fulfill({contentType:"text/html",
        body:fs.readFileSync(file,"utf8").replaceAll(/https:\/\/[a-z\d]+\.supabase\.co/g,"https://db.example.test")});
      return route.fulfill({path:file});
    }
    if(url.origin!=="https://db.example.test")return route.abort();
    if(url.pathname.endsWith("/rabota_payroll_snapshot_v3"))return json({
      version:3,state:"active",accounting_version:1,master_id:identity,activated_at:"2026-11-24T09:00:00Z",
      earned:0,paid:0,due:0,orders:[],payouts:[],accounting_receipts:[],accounting_payouts:[],refunds:[],holds:[]
    });
    if(url.pathname.endsWith("/user"))return json({id:identity,email:"operator@example.test"});
    if(url.pathname.endsWith("/rabota_members"))return json([{user_id:identity,role:"owner",active:true}]);
    return json([]);
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7500);
  page.on("pageerror",error=>errors.push(error.message));
  page.on("dialog",dialog=>void dialog.accept());
  await page.addInitScript(()=>{
    localStorage.setItem("rabota-auth-session-v1",JSON.stringify({
      access_token:"synthetic-access",refresh_token:"fixture-refresh",expires_at:4102444800
    }));
    Object.defineProperty(navigator,"clipboard",{value:{async writeText(value){window.copied=value;}}});
  });
  await page.goto(site+"/?view=settings");
  const box=page.locator('#rdSettings [data-settings-panel="companies"]');
  const click=name=>box.getByRole("button",{name,exact:true}).click();
  await page.locator('#rdSettings [data-settings-page="companies"]').click();
  await box.getByLabel("Название компании").fill("Север и партнёры");
  await box.getByLabel("Почта владельца").fill("test@example.test");
  await click("Создать приглашение");
  await box.getByText(/Нет подтверждения операции/).waitFor();
  await click("Создать приглашение");
  await click("Скопировать ссылку");
  assert.deepEqual(changes[0],changes[1]);
  assert.equal(await page.evaluate(()=>window.copied),link);
  assert(!await page.evaluate(()=>/company-invite|test@example.test/.test(JSON.stringify([localStorage,sessionStorage]))));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await click("Отозвать приглашение");
  await box.getByText("Приглашение отозвано.").waitFor();
  assert.equal(company.status,"free");
  company={origin,name:"Север",email:"test@example.test",status:"active",revision:4,expires_at:null};
  await click("Обновить список");
  await click("Изменить название");
  await box.getByLabel("Название компании").fill("Восток");
  await click("Сохранить");
  await box.getByText("Восток",{exact:true}).waitFor();
  assert.equal(await box.getByLabel("Почта владельца").count(),0);
  denied=true;
  await click("Обновить список");
  await box.getByText(/только создателю/).waitFor();
  assert(!/test@example.test|Восток/.test(await box.innerText()));
  assert.deepEqual(errors,[]);
  await context.close();
}
(async()=>{
  const type=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser=await type.launch({executablePath:process.env.TEST_BROWSER_PATH,
    ...(type===chromium?{args:["--no-sandbox"]}:{})});
  try{await run(browser);console.log("Company registration, retry, revocation and rename passed on "+type.name());}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
