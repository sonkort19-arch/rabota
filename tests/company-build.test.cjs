"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const {tmpdir} = require("node:os");
const {createHash,webcrypto} = require("node:crypto");
const build = require("../scripts/build-shell.cjs");
const {PRIMARY_ORIGIN,PRIMARY_REF,PRIMARY_PUBLISHABLE_KEY} = require("../scripts/company-config.cjs");

const primary = {VERCEL_PROJECT_PRODUCTION_URL:new URL(PRIMARY_ORIGIN).hostname,VERCEL_ENV:"production"};
const company = {
  VERCEL_ENV:"production",VERCEL_PROJECT_PRODUCTION_URL:"north.example.test",
  RABOTA_COMPANY_ORIGIN:"https://north.example.test",
  RABOTA_COMPANY_SUPABASE_URL:"https://aaaaaaaaaaaaaaaaaaaa.supabase.co",
  RABOTA_COMPANY_PUBLISHABLE_KEY:"sb_publishable_"+"b".repeat(31),
  RABOTA_PUSH_VAPID_PUBLIC_KEY:Buffer.alloc(65,4).toString("base64url")
};
const {deployment} = build;

test("the operator and companies cannot accidentally share deployment configuration",()=>{
  assert.equal(deployment({}),null);
  assert.equal(deployment(primary),null);
  assert.throws(()=>deployment({VERCEL_ENV:"production"}));
  assert.equal(deployment(company).origin,company.RABOTA_COMPANY_ORIGIN);
  assert.throws(()=>deployment({...primary,VERCEL_PROJECT_PRODUCTION_URL:"north.example.test"}));
  assert.throws(()=>deployment({...company,...primary}));
  assert.throws(()=>deployment({...company,RABOTA_COMPANY_POOL:"[]"}));
  assert.throws(()=>deployment({...company,RABOTA_PLATFORM_ADMIN_ID:"operator"}));
  for (const key of ["RABOTA_COMPANY_ORIGIN","RABOTA_COMPANY_SUPABASE_URL","RABOTA_COMPANY_PUBLISHABLE_KEY"]) {
    assert.throws(()=>deployment({...company,[key]:undefined}));
    assert.throws(()=>deployment({...company,[key]:""}));
  }
  assert.equal(deployment({...company,RABOTA_PUSH_VAPID_PUBLIC_KEY:undefined}).pushKey,"");
});

test("connection values must be public, distinct from the operator, and safe for static markup",()=>{
  for (const origin of [PRIMARY_ORIGIN,"https://rabota-sonkort19-6069s-projects.vercel.app",
    "https://x.supabase.co","https://127.0.0.1","http://crm.test","https://company.test/",
    "https://x.test:443","https://x.test?q","https://x.test#y","https://a@x.test",'https://x.test"'])
    assert.throws(()=>deployment({...company,RABOTA_COMPANY_ORIGIN:origin}));
  for (const url of ["https://"+PRIMARY_REF+".supabase.co",company.RABOTA_COMPANY_SUPABASE_URL+".test","https://x.test"])
    assert.throws(()=>deployment({...company,RABOTA_COMPANY_SUPABASE_URL:url}));
  for (const key of [PRIMARY_PUBLISHABLE_KEY,"sb_secret_"+"a".repeat(31),"private",'sb_publishable_"'])
    assert.throws(()=>deployment({...company,RABOTA_COMPANY_PUBLISHABLE_KEY:key}));
  assert.throws(()=>deployment({...company,RABOTA_PUSH_VAPID_PUBLIC_KEY:"private"}));
});

test("preview builds isolate both operator QA and new company projects",()=>{
  const preview = {VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"codex/company-workspaces"};
  for (const env of [preview,{...company,VERCEL_ENV:"preview"}]) {
    const target = deployment(env);
    assert.equal(target.url,"https://rabota-qa.invalid");
    assert.equal(target.publishableKey,"synthetic-preview-only");
    assert.equal(target.pushKey,"");
  }
});

test("company labels and WhatsApp defaults are neutral without changing assignments or operator copy",t=>{
  const tmp = fs.mkdtempSync(path.join(tmpdir(),"rabota-company-labels-"));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const operator = path.join(tmp,"operator"), tenant = path.join(tmp,"tenant");
  build.prepareFiles(operator,primary);
  build.prepareFiles(tenant,company);
  const read = (root,file)=>fs.readFileSync(path.join(root,file),"utf8");
  const checks = source=>source.split("\n").filter(line=>line.includes('==="рауль"'));
  const previewOrder = 'id:"preview",name:"Тестовый клиент",master:"Рауль",address:"Тестовая улица"';
  for (const file of fs.readdirSync(tenant,{recursive:true})) {
    if (!/\.(?:html|css|js|webmanifest)$/.test(file)) continue;
    const source = read(tenant,file), original = read(path.join(__dirname,".."),file);
    assert.ok(read(operator,file)===original,"operator copy changed in "+file);
    assert.deepEqual(checks(source),checks(original));
    const visible = file==="whatsapp-settings.js"?source.replace(previewOrder,""):source;
    assert.ok(!/Раул|РАУЛ|MOBA|МоБаТеК/.test(visible),"operator label in "+file);
  }
  assert.ok(read(tenant,"modules/wallet.js").includes("Касса мастера"));
  assert.ok(read(tenant,"whatsapp-settings.js").includes(previewOrder));
  const wa = require(path.join(tenant,"whatsapp-client.js"));
  const order = {name:"Ирина",master:"Сергей",phone:"+79000000011",date:"2027-01-03",time:"13:00",serviceType:"diagnostic"};
  const review = wa.reviewText(order,"https://reviews.example.test/");
  assert.match(review,/Оставить отзыв[\s\S]+https:\/\/reviews\.example\.test\/[\s\S]+С уважением, команда мастеров\./);
  assert.match(wa.bookingText(order),/диагностику системы отопления\.[\s\S]+Мастер: Сергей/);
  assert.match(wa.bookingText({...order,master:"Рауль"}),/Мастер: Рауль/);
  assert.match(new URL(wa.reminderLink(order)).searchParams.get("text"),/С уважением, команда мастеров\.$/);
  const drafts = require(path.join(tenant,"whatsapp-order.js"));
  const now = new Date("2027-01-02T09:00:00Z");
  const preview = {...order,master:"Рауль"};
  assert.ok(drafts.isRaul(preview) && !drafts.isRaul(order));
  assert.ok(drafts.singleDraft(preview).includes("Ирина"));
  assert.match(drafts.dailyDraft([order,preview],now),/^Расписание мастера на .+\nЗаказов: 1/);
});

// The dependency-free CI job runs config tests. Run this complete static build
// after npm ci --prefix scripts, as in the release build.
const installed = fs.existsSync(path.resolve(__dirname,"../scripts/node_modules/esbuild/package.json"));
test("company bundles, standalone links, cache hashes and employee redirects use the same project",
  {skip:!installed && "requires scripts/node_modules/esbuild"}, t=>{
    const output = fs.mkdtempSync(path.join(tmpdir(),"rabota-company-"));
    t.after(()=>fs.rmSync(output,{recursive:true,force:true}));
    const read = name=>fs.readFileSync(path.join(output,name),"utf8");
    build(output,{...company,RABOTA_PUSH_VAPID_PRIVATE_KEY:"synthetic-server-only"});
    const html = read("index.html");
    assert.ok(html.includes('const COMPANY_ORIGIN = "'+company.RABOTA_COMPANY_ORIGIN+'";'));
    assert.ok(html.includes('rel="preconnect" href="'+company.RABOTA_COMPANY_SUPABASE_URL+'"'));
    assert.ok(html.includes('const SUPABASE_URL = "'+company.RABOTA_COMPANY_SUPABASE_URL+'";'));
    assert.ok(html.includes(company.RABOTA_COMPANY_PUBLISHABLE_KEY));
    assert.ok(html.includes(company.RABOTA_PUSH_VAPID_PUBLIC_KEY));
    assert.ok(!fs.existsSync(path.join(output,"icons/mobatek-profile-20261206.webp")));
    assert.ok(read("modules/system-settings.js").includes("/project/aaaaaaaaaaaaaaaaaaaa/database/backups"));
    let redirects = false;
    for (const file of fs.readdirSync(output,{recursive:true})) {
      if (!/\.(?:html|css|js|webmanifest)$/.test(file)) continue;
      const source = read(file);
      for (const forbidden of [PRIMARY_ORIGIN,PRIMARY_REF,PRIMARY_PUBLISHABLE_KEY,"synthetic-server-only","mobatek-profile"])
        assert.ok(!source.includes(forbidden),"unexpected configuration in "+file);
      const asset = file.match(/^crm-(\w+)-([a-f0-9]{20})\.(?:css|js)$/);
      if (!asset) continue;
      assert.equal(createHash("sha256").update(source).digest("hex").slice(0,20),asset[2]);
      assert.ok(html.includes("/"+file+"?v="+asset[2]));
      if (asset[1] === "core") redirects = source.includes(company.RABOTA_COMPANY_ORIGIN);
    }
    assert.ok(redirects);
    const {createStaffInvitation} = require(path.join(output,"staff-invite.js"));
    for (const invitation of ["staff-invite","company-invite"]) {
      const location = new URL("/#"+invitation+"="+"a".repeat(64),company.RABOTA_COMPANY_ORIGIN);
      const tab = createStaffInvitation({location,crypto:webcrypto,history:{replaceState(){}}});
      const signup = new URL(tab.signupPath(),company.RABOTA_COMPANY_SUPABASE_URL);
      assert.equal(signup.searchParams.get("redirect_to"),location.origin+"/");
    }
  });
