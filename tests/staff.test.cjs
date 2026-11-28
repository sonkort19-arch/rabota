"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {createStaffModule}=require("../modules/staff.js");

function fixture(){
  let scope=1,role="owner";
  const calls=[];
  const status={};
  const staff=createStaffModule({
    elements:{
      requests:{replaceChildren(){}},members:{replaceChildren(){}},status,
      refresh:{addEventListener(){}}
    },
    dbRequest:(path,method)=>new Promise(resolve=>calls.push({path,method,resolve})),
    getRole:()=>role,getScope:()=>scope,getPage:()=>"home",onMastersChange:()=>{}
  });
  return {calls,staff,status,switchAccount(){scope++;staff.reset();},setRole(next){role=next;}};
}

const member=name=>({role:"master",active:true,master_name:name});

test("staff snapshot is shared by concurrent reads and refresh can request new data",async()=>{
  const {calls,staff}=fixture();
  const pending=staff.loadTeam();
  assert.equal(staff.loadTeam({force:true}),pending);
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,"GET");
  calls[0].resolve([member(" Рауль "),{...member("Неактивный"),active:false}]);
  await pending;
  assert.deepEqual(staff.getActiveMasterNames(),["Рауль"]);
  await staff.loadTeam();
  assert.equal(calls.length,1);
  const refreshed=staff.loadTeam({force:true});
  calls[1].resolve([member("Второй мастер")]);
  await refreshed;
  assert.deepEqual(staff.getActiveMasterNames(),["Второй мастер"]);
});

test("staff discards an older account response and denies non-owner reads",async()=>{
  const {calls,staff,status,switchAccount,setRole}=fixture();
  const previous=staff.loadTeam();
  switchAccount();
  assert.equal(status.hidden,true);
  setRole("manager");
  assert.deepEqual(await staff.loadTeam({force:true}),[]);
  assert.equal(calls.length,1);
  setRole("owner");
  const current=staff.loadTeam();
  calls[1].resolve([member("Текущий мастер")]);
  await current;
  calls[0].resolve([member("Мастер прошлого аккаунта")]);
  assert.deepEqual(await previous,[]);
  assert.deepEqual(staff.getActiveMasterNames(),["Текущий мастер"]);
});
