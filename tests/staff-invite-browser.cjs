"use strict";
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const fs=require("node:fs/promises");
const path=require("node:path");
const {chromium,webkit,devices}=require("playwright");
const {swipeOn,assertContinuousSwipe,assertPayrollReopen}=require("./module-navigation-browser.cjs");

const root=path.resolve(__dirname,"..");
const fakeSupabase="https://auth.crm.test";
const token="badcafe1".repeat(8);
const proof=createHash("sha256").update(token,"utf8").digest("hex");
const nextToken="c8ce1e42".repeat(8);
const nextProof=createHash("sha256").update(nextToken,"utf8").digest("hex");
const invited={id:"10000000-0000-4000-8000-000000000001",email:"invited@example.test"};
const existing={id:"10000000-0000-4000-8000-000000000002",email:"existing@example.test"};
const password="fixture-password";
const credential={access_token:"synthetic-access",refresh_token:"synthetic-refresh",expires_in:3600};
const member=(user,role)=>({user_id:user.id,role,active:true,master_name:role==="master"?"Тестовый мастер":""});

async function fixture(browser,device,{signedIn=false,role="manager",outcome="success",crmOrigin="https://crm.test"}={}){
  const context=await browser.newContext({...devices[device],serviceWorkers:"block",timezoneId:"Europe/Moscow"});
  let user=signedIn?existing:invited,confirmed=signedIn,active=signedIn?member(existing,"manager"):null;
  const counts={signup:0,signIn:0,claims:0};
  const forbiddenHelperReads=[],helperOrderId="10000000-0000-4000-8000-000000000033";
  let helperReported=false;
  const payroll={gates:new Map(),payouts:[]};
  const helperDay=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const membershipRead=Promise.withResolvers(),releaseMembershipRead=Promise.withResolvers();
  let holdMembershipRead=outcome==="replace-link";
  const page=await context.newPage();
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  if(signedIn)await context.addInitScript(session=>{
    localStorage.setItem("rabota-auth-session-v1",JSON.stringify({...session,expires_at:4102444800}));
  },credential);
  await context.route("**/*",async route=>{
    const request=route.request(),url=new URL(request.url());
    assert.equal(request.url().includes(token)||request.url().includes(nextToken),false);
    if(url.origin===crmOrigin){
      const file=path.resolve(root,"."+(url.pathname==="/"?"/index.html":url.pathname));
      if(!file.startsWith(root+path.sep))return route.abort();
      if(file.endsWith("index.html")){
        const html=await fs.readFile(file,"utf8");
        return route.fulfill({contentType:"text/html",body:html.replaceAll(/https:\/\/[a-z\d]+\.supabase\.co/g,fakeSupabase)});
      }
      return route.fulfill({path:file}).catch(()=>route.fulfill({status:404,body:""}));
    }
    if(url.origin!==fakeSupabase)return route.abort();
    const respond=(json,status=200)=>route.fulfill({status,json,headers:{
      "access-control-allow-origin":crmOrigin,"access-control-allow-headers":"*","access-control-allow-methods":"GET, POST, OPTIONS"
    }});
    if(request.method()==="OPTIONS")return respond({});
    if(url.pathname==="/auth/v1/signup"){
      counts.signup++;
      const expectedRedirect=crmOrigin==="https://rabota-rust.vercel.app"?[["redirect_to",crmOrigin+"/"]]:[];
      assert.deepEqual([...url.searchParams],expectedRedirect);
      assert.deepEqual(request.postDataJSON(),{email:invited.email,password});
      return respond({id:invited.id,email:invited.email});
    }
    if(url.pathname==="/auth/v1/token"){
      counts.signIn++;
      assert.deepEqual(request.postDataJSON(),{email:invited.email,password});
      if(!confirmed)return respond({msg:"Подтвердите электронную почту"},400);
      user=invited;
      return respond(credential);
    }
    if(url.pathname==="/auth/v1/user")return respond(user);
    if(url.pathname==="/auth/v1/logout"){
      active=null;
      return respond({});
    }
    if(url.pathname.endsWith("/rabota_members")){
      if(active&&holdMembershipRead){
        holdMembershipRead=false;
        membershipRead.resolve();
        await releaseMembershipRead.promise;
      }
      return respond(active?[active]:[]);
    }
    if(url.pathname.endsWith("/rabota_staff_accept_invite")){
      counts.claims++;
      assert.equal(request.headers().authorization,"Bearer "+credential.access_token);
      assert.deepEqual(request.postDataJSON(),{p_token:outcome==="replace-link"&&counts.claims===2?nextProof:proof});
      if(user.id!==invited.id)return respond({code:"42501",message:"Internal error"},403);
      if(outcome==="invalid"||active)return respond({code:"22023",message:"Internal error"},400);
      if(outcome==="abort"&&counts.claims===1)return route.abort("internetdisconnected");
      active=member(user,role);
      if(outcome==="after-commit"&&counts.claims===1)return route.abort("internetdisconnected");
      return respond(active);
    }
    if(active?.role==="helper"){
      const endpoint=url.pathname.split("/").pop();
      if(endpoint==="rabota_helper_access_v1")return respond({employee_id:user.id,hidden_modules:[]});
      if(endpoint==="rabota_helper_orders_v1")return respond([{id:helperOrderId,number:12345,date:helperDay,time:"12:00:00",
        status:"В работе",address:"Учебная улица",client_source:"2gis",master:"Рауль",radiators:5,floor_loops:0,
        radiator_type:"Алюминий",confirmed:false,reported:helperReported,paid:false,changed_at:new Date().toISOString()}]);
      if(endpoint==="rabota_helper_payroll_v1"){
        assert.deepEqual(request.postDataJSON(),{p_member:null});
        await payroll.gates.get(endpoint)?.promise;
        if(payroll.denyPayroll)return respond({code:"42501",message:"Forbidden"},403);
        const paid=payroll.payouts.reduce((sum,row)=>sum+row.amount,0);
        return respond({employee_id:user.id,employee_name:"Помощник QA",fee:1500,today:helperDay,
          earned:1500,paid,due:1500-paid,overpaid:0,accruals:[{id:helperOrderId+":order",order_id:helperOrderId,
            order_number:12345,kind:"order",amount:1500,occurred_at:new Date().toISOString()}],payouts:payroll.payouts});
      }
      if(endpoint==="rabota_helper_notices_v1")return respond([]);
      if(endpoint==="rabota_helper_report_v1"){
        assert.deepEqual(request.postDataJSON(),{p_order:helperOrderId});helperReported=true;return respond(true);
      }
      if(/^rabota_(orders|leads|finance_operations|cashbook_entries|payroll_snapshot_v3|staff_list)$/.test(endpoint)){
        forbiddenHelperReads.push(endpoint);return respond({code:"42501",message:"Forbidden"},403);
      }
    }
    return respond([]);
  });
  await page.goto(crmOrigin+"/#staff-invite="+token);
  await page.waitForFunction(()=>!location.hash);
  assert.equal(await page.evaluate(()=>JSON.stringify(sessionStorage).includes("badcafe1".repeat(8))),false);
  return {page,counts,payroll,membershipRead,releaseMembershipRead,confirmEmail:()=>{confirmed=true;},close:async()=>{
    releaseMembershipRead.resolve();
    await context.close();
    assert.deepEqual(errors,[]);
    assert.deepEqual(forbiddenHelperReads,[],"Helper never calls the unscoped business APIs");
  }};
}

async function enterCredentials(page){
  await page.locator("#loginEmail").fill(invited.email);
  await page.locator("#loginPassword").fill(password);
}

async function workspace(page,role){
  await page.locator("#appScreen").waitFor();
  assert.equal(await page.locator("#rdProfileRole").textContent(),role);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
}

async function helperPayrollReopen(browser){
  const helper=await fixture(browser,"iPhone 13",{role:"helper"});
  const {page,payroll}=helper;
  const report=page.locator("#helperScreen");
  const go=key=>report.locator('.rd-helper-nav button[data-page="'+key+'"]').click();
  try{
    helper.confirmEmail();
    await enterCredentials(page);
    await page.locator("#loginSubmit").click();
    await report.getByText("Заказ №12345",{exact:true}).waitFor();
    await go("salary");
    await report.locator('.fp-master-payroll[aria-busy="false"]').waitFor();
    await assertPayrollReopen({page,state:payroll,report,endpoint:"rabota_helper_payroll_v1",
      previous:/^1\s*500\s*₽$/,updated:/^1\s*400\s*₽$/,leave:()=>go("orders"),open:()=>go("salary"),
      payouts:payroll.payouts
    });
  }finally{await helper.close();}
}

async function run(){
  const engine=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH||process.env.CHROMIUM_PATH,
    ...(engine===chromium?{args:["--no-sandbox","--disable-background-networking","--host-resolver-rules=MAP * ~NOTFOUND"]}:{})});
  try{
    // Both origins are intercepted by the fixture. The browser never reaches production.
    const signup=await fixture(browser,"iPhone 13",{crmOrigin:"https://rabota-rust.vercel.app"});
    await signup.page.locator("#staffInviteLogin").waitFor();
    await enterCredentials(signup.page);
    await signup.page.locator("#signupBtn").click();
    await signup.page.getByText(/Подтвердите почту по письму/).waitFor();
    assert.equal(signup.counts.claims,0);
    signup.confirmEmail();
    await enterCredentials(signup.page);
    await signup.page.locator("#loginSubmit").click();
    await workspace(signup.page,"Менеджер");
    assert.deepEqual(signup.counts,{signup:1,signIn:1,claims:1});
    await signup.page.evaluate(fragment=>{location.hash=fragment;},"staff-invite="+token);
    await signup.page.locator("#staffInviteAccess").filter({hasText:/уже использована/}).waitFor();
    assert.equal(signup.counts.claims,2);
    await signup.page.locator("#cancelInviteAccess").click();
    await workspace(signup.page,"Менеджер");
    await signup.close();

    const existingAccount=await fixture(browser,"Pixel 7",{signedIn:true,role:"master"});
    await existingAccount.page.getByText(/с подтверждённой почтой/).waitFor();
    assert.equal(await existingAccount.page.locator("#requestAccess").isVisible(),false);
    await existingAccount.page.locator("#accessLogout").click();
    await enterCredentials(existingAccount.page);
    await existingAccount.page.locator("#loginSubmit").click();
    await workspace(existingAccount.page,"Мастер");
    assert.deepEqual(existingAccount.counts,{signup:0,signIn:1,claims:2});
    await existingAccount.close();

    const anotherLink=await fixture(browser,"iPhone 13",{outcome:"replace-link"});
    anotherLink.confirmEmail();
    await enterCredentials(anotherLink.page);
    await anotherLink.page.locator("#loginSubmit").click();
    await anotherLink.membershipRead.promise;
    await anotherLink.page.evaluate(fragment=>{location.hash=fragment;},"staff-invite="+nextToken);
    await anotherLink.page.waitForFunction(()=>!location.hash);
    anotherLink.releaseMembershipRead.resolve();
    await anotherLink.page.locator("#staffInviteAccess").filter({hasText:/уже использована/}).waitFor();
    assert.equal(anotherLink.counts.claims,2);
    await anotherLink.close();

    for(const outcome of ["abort","after-commit","invalid"]){
      const mobile=await fixture(browser,"iPhone 13",{outcome});
      mobile.confirmEmail();
      await enterCredentials(mobile.page);
      await mobile.page.locator("#loginSubmit").click();
      if(outcome==="invalid"){
        await mobile.page.locator("#staffInviteAccess").filter({hasText:/отозвана или просрочена/}).waitFor();
        assert.equal(await mobile.page.locator("#appScreen").isVisible(),false);
        assert.equal(await mobile.page.locator("#retryAccess").isVisible(),false);
      }else{
        await mobile.page.getByText(/Не удалось подтвердить подключение/).waitFor();
        await mobile.page.locator("#retryAccess").click();
        await workspace(mobile.page,"Менеджер");
        assert.equal(mobile.counts.claims,outcome==="abort"?2:1);
      }
      await mobile.close();
    }
    const helper=await fixture(browser,"iPhone 13",{role:"helper"});
    try{
      helper.confirmEmail();
      await enterCredentials(helper.page);
      await helper.page.locator("#loginSubmit").click();
      const cabinet=helper.page.locator("#helperScreen");
      await cabinet.waitFor();
      assert.equal(await helper.page.locator("#appScreen").isVisible(),false);
      assert.equal(await helper.page.locator("#rdProfileRole").textContent(),"Помощник");
      await cabinet.getByText("Заказ №12345",{exact:true}).waitFor();
      assert.deepEqual(await cabinet.locator(".rd-helper-nav button").allTextContents(),["Главная","Заказы","Зарплата","Настройки"]);
      const content=cabinet.locator(".rd-helper-content");
      const dock=cabinet.locator(".rd-helper-nav");
      const source=content.locator('article img[alt="Источник: 2ГИС"]');
      await source.waitFor();
      await assertContinuousSwipe(helper.page,dock,"home","orders");
      const start=await dock.boundingBox();
      for(const [delta,key] of [[-120,"orders"],[120,"home"]]){
        await swipeOn(content,delta);
        assert.equal(await dock.locator('[aria-current="page"]').getAttribute("data-page"),key);
        assert.deepEqual(await dock.boundingBox(),start);
      }
      await cabinet.locator(".rd-helper-nav button[data-page=orders]").click();
      await source.waitFor();
      await cabinet.getByRole("button",{name:"Отметить участие",exact:true}).click();
      await cabinet.getByText("Участие отмечено, ожидает подтверждения",{exact:true}).waitFor();
      await cabinet.locator(".rd-helper-nav button[data-page=salary]").click();
      await cabinet.getByRole("heading",{name:"История операций",exact:true}).waitFor();
      const accrual=cabinet.locator(".fp-ledger-row");
      await accrual.getByText("№12345",{exact:true}).waitFor();
      assert.match((await accrual.innerText()).replace(/\s/g,""),/\+1500₽/);
      assert.doesNotMatch(await accrual.innerText(),/Заказ на/);
      assert.equal(await cabinet.locator(".fp-guarantee,.fp-balance-payout").count(),0);
      await cabinet.getByRole("button",{name:"Выплаты",exact:true}).click();
      await cabinet.getByText("Выплат пока нет",{exact:true}).waitFor();
      assert.equal(await cabinet.locator(".fp-balance-value").innerText().then(x=>x.replace(/\s/g,"")),"1500₽");
      assert.equal(await cabinet.locator(".fp-v3-actions").count(),0);
      assert.equal(await cabinet.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      assert.equal(helper.counts.claims,1);
    }finally{await helper.close();}
    await helperPayrollReopen(browser);
    console.log("Staff invitations and the scoped helper workspace passed with synthetic accounts.");
  }finally{await browser.close();}
}

module.exports={helperPayrollReopen};
if(require.main===module)run().catch(error=>{console.error(error);process.exitCode=1;});
