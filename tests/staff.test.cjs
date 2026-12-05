"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {createStaffModule,matchesRow,internationalPhone,invitationUrl}=require("../modules/staff.js");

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

test("staff filters keep pending requests, disabled accounts and invitation expiry distinct",()=>{
  const expired={kind:"invitation",status:"invited",role:"manager",full_name:"Анна Соколова",expires_at:"2000-01-01T00:00:00Z"};
  const pending={kind:"member",status:"pending",role:"master"};
  const archived={kind:"member",status:"archived",role:"master"};
  assert.equal(matchesRow(expired,{view:"invitations",role:"manager",status:"expired",query:"сокол"}),true);
  assert.equal(matchesRow(expired,{view:"invitations",status:"invited"}),false);
  assert.equal(matchesRow(pending,{view:"pending"}),true);
  assert.equal(matchesRow(pending,{view:"blocked"}),false);
  assert.equal(matchesRow(archived,{view:"blocked"}),true);
});

test("invitation sharing uses a local fragment and validates the contact phone",()=>{
  const token="a".repeat(64);
  const url=new URL(invitationUrl("https://crm.test",token));
  assert.equal(url.origin,"https://crm.test");
  assert.equal(url.search,"");
  assert.equal(url.hash,"#staff-invite="+token);
  assert.equal(internationalPhone("8 (900) 000-00-12"),"+79000000012");
  assert.equal(internationalPhone("+44 20 1234 5678"),"+442012345678");
  assert.equal(internationalPhone("service:9000000012"),null);
});
