"use strict";

// Two company origins in one browser profile, with all traffic intercepted.
// The offline CI image has no esbuild. Exercise the same prepared files there.
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const fs = require("node:fs");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {chromium,webkit,devices} = require("playwright");
const build = require("../scripts/build-shell.cjs");
const packed = !process.argv.includes("--source") &&
  fs.existsSync(path.resolve(__dirname,"../scripts/node_modules/esbuild/package.json"));
const prepare = packed ? build : build.prepareFiles;
const digest = text => createHash("sha256").update(text).digest("hex");

async function activate(context, directory, id) {
  const origin = "https://company-"+id+".example.test";
  const backend = "https://"+id.repeat(20)+".supabase.co";
  const key = "sb_publishable_"+id.repeat(31);
  const output = path.join(directory,id);
  prepare(output,{RABOTA_COMPANY_ORIGIN:origin,RABOTA_COMPANY_SUPABASE_URL:backend,
    RABOTA_COMPANY_PUBLISHABLE_KEY:key});
  const page = await context.newPage();
  const issue = [], calls = [];
  page.on("pageerror",error=>issue.push(error.name));
  const token = id.repeat(64), session = "fixture-"+id;
  const user = {id:"10000000-0000-4000-8000-00000000000"+id,email:id+"@example.test"};
  const owner = {user_id:user.id,role:"owner",active:true,access_api:1};
  let active = false, employee, holder=null, ready=false;
  const master={kind:"member",user_id:"20000000-0000-4000-8000-00000000000"+id,active:true,status:"active",
    master_name:"Тест",role:"master",full_name:"Тестовый мастер",email:"staff-"+id+"@example.test"};
  page.on("dialog",dialog=>void dialog.accept());
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"clipboard",{value:{async writeText(value){window.fixtureLink=value;}}});
  });
  await page.route("**/*",route=>{
    const req = route.request(), url = new URL(req.url());
    const reject = reason=>{issue.push(reason);return route.abort();};
    if (req.url().includes(token) || req.postData()?.includes(token)) return reject("raw invitation in request");
    if (url.origin === origin) {
      if (url.pathname === "/api/companies") return reject("operator endpoint");
      if (url.pathname === "/") {
        const html = fs.readFileSync(path.join(output,"index.html"),"utf8");
        // Avoid speculative sockets outside Playwright's HTTP interception.
        return route.fulfill({contentType:"text/html",body:html.replace(/<link rel="preconnect"[^>]+>/g,"")});
      }
      const file = path.resolve(output,"."+url.pathname);
      if (!file.startsWith(output+path.sep) || !fs.existsSync(file)) return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if (url.origin !== backend) return reject("unexpected origin");
    const respond = json=>route.fulfill({json,headers:{"access-control-allow-origin":origin,
      "access-control-allow-headers":"*","access-control-allow-methods":"GET, POST, OPTIONS"}});
    if (req.method() === "OPTIONS") return respond({});
    const endpoint = url.pathname.split("/").at(-1);
    calls.push(endpoint);
    if(endpoint==="rabota_payroll_snapshot_v3"){
      if(!holder)return reject("payroll read before the first wallet exists");
      return respond({version:3,state:"active",accounting_version:1,master_id:holder,activated_at:"2026-11-24T09:00:00Z",
        earned:0,paid:0,due:0,orders:[],payouts:[],accounting_receipts:[],accounting_payouts:[],refunds:[],holds:[]});
    }
    if (req.headers().apikey !== key) return reject("incorrect project key");
    if (endpoint === "signup") {
      if (url.searchParams.get("redirect_to") !== origin+"/") return reject("incorrect confirmation redirect");
      return respond(user);
    }
    if (endpoint === "token") return respond({access_token:session,refresh_token:"fixture",expires_in:3600});
    if (req.headers().authorization !== "Bearer "+session) return reject("foreign session");
    if (endpoint === "user") return respond(user);
    if (endpoint === "rabota_members") return respond(active?[owner]:[]);
    if (endpoint === "rabota_company_claim_v1") {
      if (active || req.postDataJSON().p_proof !== digest(token)) return reject("invalid claim");
      active = true;
      return respond(owner);
    }
    if (endpoint === "rabota_access_v1") return respond({...owner,revision:1,rights:{},wallet_master_id:holder});
    if (endpoint === "rabota_company_wallet_v1") {
      if (!ready || req.postDataJSON().p_master_id!==master.user_id) return reject("unexpected wallet holder");
      holder=master.user_id;
      return respond({master_id:holder});
    }
    if (endpoint === "rabota_staff_invite") {
      const body = req.postDataJSON();
      employee = {kind:"invitation",id:body.p_request_id,role:body.p_role,status:"invited",
        full_name:body.p_full_name,email:body.p_email,expires_at:new Date(Date.now()+3600000).toISOString()};
      return respond(employee);
    }
    if (endpoint === "rabota_staff_list") return respond(ready?[master]:employee?[employee]:[]);
    return respond([]);
  });

  await page.goto(origin+"/#company-invite="+token);
  await page.locator("#staffInviteLogin").filter({hasText:/владельцем компании/}).waitFor();
  assert.ok(await page.evaluate(()=>!location.hash && !localStorage.getItem("rabota-auth-session-v1")));
  const fill = async()=>{
    await page.locator("#loginEmail").fill(user.email);
    await page.locator("#loginPassword").fill("fixture-password");
  };
  await fill();
  await page.locator("#signupBtn").click();
  await page.getByText(/Подтвердите почту по письму/).waitFor();
  assert.ok(!active);
  await fill();
  await page.locator("#loginSubmit").click();
  await page.locator("#appScreen.rd-owner").waitFor();
  const settings = page.locator("#rdSettings");
  assert.equal(await page.locator("#syncStatus").isVisible(),false);
  await page.getByRole("button",{name:"Настроить компанию"}).click();
  await settings.getByRole("button",{name:"Открыть сотрудников"}).click();
  assert.equal(await settings.locator('[data-settings-page="companies"]').count(),0);
  const panel = page.locator("#teamPanel"), card = panel.locator(".staff-card");
  await panel.getByRole("button",{name:"Добавить сотрудника",exact:true}).click();
  await card.getByLabel("Имя и фамилия",{exact:true}).fill("Иван Тестов");
  await card.getByLabel("Телефон",{exact:true}).fill("8 (900) 000-00-12");
  await card.getByLabel("Электронная почта для подтверждения",{exact:true}).fill("staff-"+id+"@example.test");
  await card.getByLabel("Должность",{exact:true}).selectOption("master");
  await card.getByRole("button",{name:"Создать приглашение",exact:true}).click();
  await card.getByRole("button",{name:"Скопировать ссылку",exact:true}).click();
  const link = new URL(await page.evaluate(()=>window.fixtureLink));
  assert.equal(link.origin,origin);
  assert.ok(/^#staff-invite=[0-9a-f]{64}$/.test(link.hash));
  assert.equal(calls.filter(name=>name === "rabota_company_claim_v1").length,1);
  assert.ok(!calls.includes("rabota_staff_accept_invite"));
  assert.equal(employee.role,"master");
  ready=true;
  await page.getByRole("button",{name:"Назад к сотрудникам",exact:true}).click();
  await page.getByRole("button",{name:"Назад к настройкам",exact:true}).click();
  const setup=settings.locator('[data-settings-panel="companySetup"]');
  await setup.locator("select").selectOption(master.user_id);
  await setup.getByText(master.email,{exact:true}).waitFor();
  await setup.getByRole("button",{name:"Подключить кассу"}).click();
  await page.waitForFunction(()=>window.__rdRights.walletMasterId()!==null);
  await page.waitForFunction(()=>!document.getElementById("appScreen").hidden);
  assert.equal(holder,master.user_id);
  assert.deepEqual(await page.evaluate(id=>[
    window.__rdWhatsApp.isRaul({master:"Тест",assignedUserId:id}),
    window.__rdWhatsApp.isRaul({master:"Рауль",assignedUserId:"other"}),
    window.__rdWhatsApp.isRaul({master:"Рауль"})
  ],holder),[true,false,false]);
  assert.equal(await page.locator("#rdCompanyStart").isVisible(),false);
  assert.equal(calls.filter(name=>name==="rabota_company_wallet_v1").length,1);
  assert.ok(calls.includes("rabota_payroll_snapshot_v3"));
  return async()=>{
    assert.ok(await page.evaluate(expected=>
      JSON.parse(localStorage.getItem("rabota-auth-session-v1")).access_token===expected,session));
    assert.deepEqual(issue,[]);
  };
}

async function run(){
  const engine = process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser = await engine.launch({executablePath:process.env.TEST_BROWSER_PATH,
    args:engine===chromium?["--no-sandbox","--disable-background-networking","--host-resolver-rules=MAP * ~NOTFOUND"]:[]});
  const directory = fs.mkdtempSync(path.join(tmpdir(),"rabota-company-browser-"));
  try {
    const context = await browser.newContext({...devices["iPhone 13"],serviceWorkers:"block"});
    context.setDefaultTimeout(8000);
    await context.route("**/*",route=>route.abort());
    const first = await activate(context,directory,"a");
    const second = await activate(context,directory,"b");
    await first();
    await second();
    await context.close();
    console.log("PASS",engine.name(),packed?"packed":"source","company activation, staff invitation, origin isolation");
  } finally {
    await browser.close();
    fs.rmSync(directory,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
