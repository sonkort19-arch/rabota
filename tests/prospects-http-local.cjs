"use strict";
// Only started by prospects-local.sh on its disposable cluster. Route the
// existing mobile shell to a real local PostgREST for all prospect operations.
const assert=require("node:assert/strict");
const {spawn,execFileSync}=require("node:child_process");
const {createHmac,randomBytes,randomUUID}=require("node:crypto");
const {once}=require("node:events");
const {setTimeout:delay}=require("node:timers/promises");
const {resolve}=require("node:path");
const net=require("node:net");
const {PGHOST,PATH,RABOTA_POSTGREST_BIN,TEST_BROWSER,TEST_BROWSER_PATH}=process.env;
assert.match(PGHOST||"",/^\/tmp\/rabota-prospects\.[a-zA-Z0-9]{8}$/);
const db=sql=>execFileSync("psql",["-XqAt","-h",PGHOST,"-p","5432","-U","postgres","-d","postgres",
  "-v","ON_ERROR_STOP=1","-c",sql],{encoding:"utf8",env:{PATH}}).trim();
assert.equal(db("SHOW data_directory"),PGHOST+"/data");
db(`CREATE ROLE authenticator LOGIN NOINHERIT;
  GRANT anon,authenticated TO authenticator;
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT (current_setting('request.jwt.claims',true)::jsonb->>'sub')::uuid $$;`);
const secret=randomBytes(32).toString("hex");
const uid=i=>"00000000-0000-0000-0000-00000000000"+i;
function auth(i){
  if(!i)return {};
  const part=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload=part({alg:"HS256",typ:"JWT"})+"."+part({sub:uid(i),role:"authenticated",
    exp:Math.floor(Date.now()/1000)+600});
  return {Authorization:"Bearer "+payload+"."+createHmac("sha256",secret).update(payload).digest("base64url")};
}
const count="/rpc/rabota_prospect_read?p_query="+encodeURIComponent(JSON.stringify({action:"count"}));
async function check(url){
  const read=(i,path=count)=>fetch(url+path,{headers:auth(i)});
  const post=async(i,action,fields)=>fetch(url+"/rpc/rabota_prospect_write",{method:"POST",
    headers:{...auth(i),"Content-Type":"application/json"},
    body:JSON.stringify({p_data:{request_id:randomUUID(),action,...fields}})});
  assert.equal((await read(0)).status,401);
  assert.equal((await read(3)).status,403);
  assert.equal((await read(4)).status,403);
  assert.equal((await read(2,"/rpc/rabota_prospect_report")).status,403);
  assert.deepEqual(await (await read(1)).json(),{count:0});
  assert.equal((await read(2,"/rabota_prospects")).status,404);
  const day=db("SELECT (now() AT TIME ZONE 'Europe/Moscow')::date");
  const same={phone:"8 900 000 00 51",source:"avito",next_date:day};
  const creates=await Promise.all([post(1,"create",same),post(2,"create",{...same,phone:"79000000051"})]);
  assert.deepEqual(creates.map(r=>r.status).sort(),[200,409]);
  const {item}=await creates.find(r=>r.ok).json();
  const lock={id:item.id,version:item.version,channel:"call"};
  const requests=[1,2].map(()=>({...lock,request_id:randomUUID()}));
  const attempts=await Promise.all(requests.map((body,index)=>post(index+1,"lock",body)));
  assert.equal(attempts.filter(r=>r.ok).length,1);
  assert.equal((await attempts.find(r=>!r.ok).json()).code,"55P03");
  const winner=attempts.findIndex(r=>r.ok);
  assert.ok((await post(winner+1,"release",{...lock,lock_id:requests[winner].request_id})).ok);
  const order={id:randomUUID(),name:"Fixture",phone:"79000000051",client_source:"avito",address:"",
    details:"",radiator_type:"",master:"",service_type:"flush",travel_amount:0,paid:false,status:"Записан"};
  const book=()=>fetch(url+"/rpc/rabota_prospect_order",{method:"POST",
    headers:{...auth(1),"Content-Type":"application/json"},
    body:JSON.stringify({p_order:order,p_inquiry_id:item.inquiry_id,p_version:item.version})});
  const first=await book();
  const saved=await first.json();
  assert.ok(first.ok,JSON.stringify(saved));
  assert.equal(saved[0].id,order.id);
  assert.deepEqual(await (await book()).json(),saved);
  assert.ok((await post(1,"archive",{id:item.id,version:item.version+1})).ok);
  assert.deepEqual(await (await read(2)).json(),{count:0});
  db(`INSERT INTO public.rabota_module_visibility(user_id,shown_modules) VALUES ('${uid(3)}','{prospects}')`);
  assert.equal((await read(3)).status,200);
  db(`UPDATE public.rabota_module_visibility SET shown_modules='{}' WHERE user_id='${uid(3)}'`);
  assert.equal((await read(3)).status,403);
  console.log("PASS: real PostgREST, concurrent duplicate and lock, RLS, revocation");
  if(!TEST_BROWSER)return;

  const {fixture}=require("./module-navigation-browser.cjs");
  const browser=await require("playwright")[TEST_BROWSER].launch({executablePath:TEST_BROWSER_PATH});
  try{
    const app=await fixture(browser,resolve(__dirname,"../dist"),390,"owner",{height:844,standalone:true});
    const {page}=app;
    page.setDefaultTimeout(20000);
    await page.route(/\/rest\/v1\/rpc\/rabota_prospect_(read|write|order|report)(\?|$)/,async route=>{
      const req=route.request(),target=new URL(req.url());
      assert.equal(req.headers().authorization,"Bearer fixture-access");
      const res=await fetch(url+target.pathname.slice("/rest/v1".length)+target.search,{
        method:req.method(),headers:{...auth(1),"Content-Type":"application/json"},body:req.postData()});
      await route.fulfill({status:res.status,contentType:"application/json",body:await res.text()});
    });
    const modal=page.locator("dialog.pc-sheet");
    const button=name=>modal.getByRole("button",{name,exact:true});
    const save=async()=>{
      await button("Сохранить").click();
      await modal.waitFor({state:"detached"});
    };
    await page.goto("https://crm.test/?view=prospects");
    await page.locator("#rdProspects .pc-add").click();
    await modal.locator("input[type=tel]").fill("8 (900) 000-00-52");
    await modal.locator("select").selectOption("yandex");
    await button("Сегодня").click();
    await save();
    const card=page.locator(".pc-card .pc-open");
    await card.waitFor();
    assert.equal(await page.locator('#rdMobileNav [data-page="prospects"] .rd-reminder-badge').innerText(),"1");
    await card.click();
    await button("Результат звонка").click();
    await button("Не дозвонился").click();
    await save();
    await page.locator('.pc-tabs [value="upcoming"][aria-pressed="true"]').waitFor();
    await card.click();
    await modal.getByText(/Не дозвонились/).waitFor();
    await button("Результат звонка").click();
    await button("Отказался").click();
    await modal.locator("select").selectOption("timing");
    await save();
    const report=await (await read(1,"/rpc/rabota_prospect_report")).json();
    assert.deepEqual(report.inquiries.map(i=>i.status),["declined"]);
    assert.equal(report.events.filter(e=>e.reason==="timing").length,1);
    assert.deepEqual(await (await read(1)).json(),{count:0});
    await app.close();
    console.log("PASS: "+TEST_BROWSER+" production build → local PostgREST → PostgreSQL → owner report");
  }finally{await browser.close();}
}
async function run(){
  const probe=net.createServer().listen(0,"127.0.0.1");
  await once(probe,"listening");
  const {port}=probe.address();
  probe.close();await once(probe,"close");
  const url="http://127.0.0.1:"+port;
  const server=spawn(RABOTA_POSTGREST_BIN,[],{stdio:"ignore",env:{PATH,
    PGRST_SERVER_HOST:"127.0.0.1",PGRST_SERVER_PORT:port,PGRST_DB_SCHEMAS:"public",
    PGRST_DB_ANON_ROLE:"anon",PGRST_JWT_SECRET:secret,
    PGRST_DB_URI:"postgres://authenticator@/postgres?host="+encodeURIComponent(PGHOST)+"&port=5432"}});
  try{
    await once(server,"spawn");
    for(let n=0;n<150&&server.exitCode===null;n++){
      const ready=await fetch(url+"/",{method:"HEAD"}).catch(()=>null);
      if(ready?.ok)return await check(url);
      await delay(100);
    }
    throw Error("PostgREST did not become ready");
  }finally{if(server.kill())await once(server,"exit");}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
