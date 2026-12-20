"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {createAccess,createDraft,checked}=require("../modules/access.js");
const sql=fs.readFileSync(path.resolve(__dirname,"../sql/20261220011030_rabota_personal_access.sql"),"utf8");
const catalog=JSON.parse(sql.split("$json$")[1]);
const employee={user_id:"employee",role:"manager",access_api:1};
const base={...employee,revision:1,overrides:{"orders.edit":false},
  rights:{"orders.enabled":true,"orders.edit":false,"wallet.enabled":false},
  defaults:{"orders.enabled":true,"orders.full":true,"orders.edit":true,"orders.create":true,"orders.scope":"own"},
  catalog};
test("isolated permissions, deny on missing schema after activation, no identity inferred from a name",async()=>{
  const access=createAccess();
  assert.equal(await access.read({...employee,access_api:undefined},()=>assert.fail()),null);
  assert.throws(()=>checked({...base,user_id:"another"},employee));
  assert.throws(()=>checked({...base,role:"owner"},employee));
  assert.throws(()=>checked([],employee));
  access.accept(await access.read(employee,async()=>({...base,master_name:"Рауль"})));
  assert.equal(access.isWalletMaster(),false);
  assert.equal(access.can("orders.edit",true),false);
  assert.equal(access.can("orders.enabled"),true);
  assert.equal(access.can("orders.unknown",true),false);
  assert.equal(access.can("wallet.receive"),false);
  await assert.rejects(access.read({...employee,access_api:undefined},()=>assert.fail()),/версию/);
  const updated={...base,rights:{...base.rights,"wallet.enabled":true,"wallet.receive":true}};
  assert.equal(access.changed(updated),true);
  access.accept(updated);
  assert.equal(access.can("wallet.receive"),true);
  access.accept({...base,rights:{...base.rights,"wallet.receive":true}});
  assert.equal(access.can("wallet.receive"),false);
  access.reset();
  assert.equal(access.ready(),false);
  assert.equal(access.can("wallet.receive"),false);
});
test("presets replace only wallet actions and never grant rejection, history or company finance",()=>{
  const draft=createDraft(checked(base,employee,true));
  assert.equal(draft.changed(),false);
  assert.equal(draft.can("orders.create"),true);
  assert.equal(draft.can("orders.edit"),false);
  draft.preset("Приём и сверка");
  assert.equal(draft.can("wallet.receive"),true);
  assert.equal(draft.can("wallet.reconcile"),true);
  assert.equal(draft.can("wallet.balance"),true);
  for(const key of ["wallet.reject","wallet.expenses","wallet.transfers","wallet.profit","salary.enabled","orders.edit"])
    assert.equal(draft.can(key),false,key);
  draft.preset("Приём денег");
  assert.equal(draft.can("wallet.receive"),true);
  assert.equal(draft.can("wallet.reconcile"),false);
  assert.equal(draft.can("wallet.balance"),false);
  draft.preset("Только просмотр");
  assert.equal(draft.can("wallet.balance"),true);
  assert.equal(draft.can("wallet.receive"),false);
  draft.write("wallet.enabled",false);
  assert.equal(draft.can("wallet.balance"),false);
  assert.equal(draft.can("orders.create"),true);
  assert.equal(Object.hasOwn(draft.overrides,"orders.create"),false);
});
test("nested requirements, scopes, duplicate filters and separation of duties",()=>{
  const draft=createDraft(base);
  for(const key of ["prospects.enabled","prospects.process","prospects.book"])draft.write(key,true);
  assert.equal(draft.can("prospects.book"),true);
  draft.write("orders.enabled",false);
  assert.equal(draft.can("prospects.book"),false);
  assert.ok(draft.missing("prospects.book").includes("Создавать заказы"));
  draft.write("orders.scope","all");assert.equal(draft.read("orders.scope"),"all");
  draft.write("orders.scope","own");assert.equal(Object.hasOwn(draft.overrides,"orders.scope"),false);
  const available=user=>createDraft(user).catalog.find(s=>s.key==="wallet").actions.map(item=>item.key);
  assert.ok(!available(base).includes("send"));
  assert.ok(!available(base).includes("confirm_reverse"));
  const master=available({...base,wallet_master:true});
  for(const key of ["receive","reject","reverse","correct_closed"])assert.ok(!master.includes(key));
  assert.ok(master.includes("send"));
  assert.ok(master.includes("correct"));
});
