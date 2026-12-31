"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash,webcrypto}=require("node:crypto");
const {createStaffInvitation,digestStaffInvite}=require("../staff-invite.js");

const token="badcafe1".repeat(8);
const proof=createHash("sha256").update(token,"utf8").digest("hex");
const user={id:"10000000-0000-4000-8000-000000000001"};
const other={id:"10000000-0000-4000-8000-000000000002"};
const member={user_id:user.id,role:"manager",active:true};

function fixture({hash="#staff-invite="+token,origin="https://crm.test",previous,crypto=webcrypto}={}){
  const contents=previous?.contents??new Map();
  const location={hash,origin,pathname:"/",search:"?view=settings"};
  const state={settings:"staff"},addresses=[];
  let timestamp=1000;
  const controller=createStaffInvitation({location,history:{state,replaceState(actual,_title,path){
    assert.equal(actual,state);
    addresses.push(path);
    location.hash="";
  }},crypto,now:()=>timestamp,getStorage:()=>({getItem:key=>contents.get(key)??null,
    setItem:(key,value)=>contents.set(key,value),removeItem:key=>contents.delete(key)})});
  return {controller,location,addresses,contents,advance:period=>timestamp+=period};
}

const failure=code=>Object.assign(new Error("private error details"),{code});

test("staff signup returns only to the canonical CRM root on the production origin",()=>{
  const origin="https://rabota-rust.vercel.app";
  const tab=fixture({origin});
  const path=tab.controller.signupPath();
  const url=new URL(path,"https://auth.crm.test/auth/v1/");
  assert.equal(url.pathname,"/auth/v1/signup");
  assert.deepEqual([...url.searchParams],[["redirect_to",origin+"/"]]);
  tab.controller.discard();
  assert.equal(tab.controller.signupPath(),"signup");
  assert.equal(fixture({origin:origin+".example.test"}).controller.signupPath(),"signup");
  assert.equal(fixture().controller.signupPath(),"signup");
});

test("signup confirmation removes Auth credentials from the CRM address and preserves a pending invitation",async()=>{
  const origin="https://rabota-rust.vercel.app";
  const tab=fixture({origin});
  await tab.controller.accept({user,claim:async()=>{throw new TypeError("Offline");}});
  const hash="#access_token=fixture-access&refresh_token=fixture-refresh&type=signup";
  const returned=fixture({origin,hash,previous:tab});
  assert.equal(returned.location.hash,"");
  assert.deepEqual(returned.addresses,["/?view=settings"]);
  assert.equal(returned.controller.pending(),true);
  assert.equal(JSON.stringify([...tab.contents.values()]).includes("fixture-access"),false);
  const recovery=hash.replace("type=signup","type=recovery");
  assert.equal(fixture({origin,hash:recovery}).location.hash,recovery);
});

test("the invitation fragment is immediately scrubbed and only the digest reaches the RPC",async()=>{
  const {controller,location,addresses,contents}=fixture();
  assert.equal(location.hash,"");
  assert.deepEqual(addresses,["/?view=settings"]);
  assert.equal(controller.pending(),true);
  assert.equal(await digestStaffInvite(token,webcrypto),proof);
  const result=await controller.accept({user,claim:async credential=>{
    assert.equal(credential,proof);
    assert.equal(JSON.stringify([...contents.values()]).includes(token),false);
    return member;
  }});
  assert.deepEqual(result,{accepted:true});
  controller.discard();
  assert.equal(controller.pending(),false);
  assert.equal(contents.size,0);
});

test("a lost activation response is reconciled with the same account after reload",async()=>{
  const tab=fixture();
  let requests=0;
  const uncertain=await tab.controller.accept({user,claim:async()=>{
    requests++;
    throw new TypeError("Offline");
  }});
  assert.equal(uncertain.retry,true);
  const reloaded=fixture({hash:"",previous:tab});
  const result=await reloaded.controller.accept({user,member,claim:async()=>requests++});
  assert.equal(result,null);
  assert.equal(requests,1);
  assert.equal(reloaded.controller.pending(),false);
});

test("an existing session for a different person cannot reconcile a prior attempt",async()=>{
  const {controller}=fixture();
  await controller.accept({user,claim:async()=>{throw new TypeError("Offline");}});
  let requests=0;
  const result=await controller.accept({user:other,member:{...member,user_id:other.id},claim:async()=>{
    requests++;
    throw failure("42501");
  }});
  assert.equal(requests,1);
  assert.match(result.message,/подтверждённой почтой/);
  assert.equal(result.message.includes("private error details"),false);
  assert.equal(controller.pending(),true);
});

test("used, revoked or expired links display the same safe error",async()=>{
  const {controller}=fixture();
  const result=await controller.accept({user,member,claim:async()=>{throw failure("22023");}});
  assert.equal(result.retry,false);
  assert.equal(result.verifyMembership,false);
  assert.match(result.message,/уже использована/);
  assert.equal(result.message.includes("private error details"),false);
});

test("ordinary hashes are preserved and malformed invitations are removed without contacting the RPC",async()=>{
  const ordinary=fixture({hash:"#calendar"});
  assert.equal(ordinary.location.hash,"#calendar");
  assert.equal(ordinary.controller.pending(),false);
  const invalid=fixture({hash:"#staff-invite=malformed"});
  assert.equal(invalid.location.hash,"");
  const result=await invalid.controller.accept({user,claim:()=>assert.fail("unexpected network request")});
  assert.equal(result.retry,false);
  assert.match(result.message,/Ссылка недействительна/);
});

test("an invitation proof expires in the browser tab",async()=>{
  const tab=fixture();
  await tab.controller.accept({user,claim:async()=>{throw new TypeError("Offline");}});
  tab.advance(24*60*60*1000);
  assert.equal(tab.controller.pending(),false);
  assert.equal(tab.contents.size,0);
});

test("owner links survive a reload, never use staff acceptance, and require an owner receipt",async()=>{
  const tab=fixture({hash:"#company-invite="+token});
  assert.equal(tab.location.hash,"");
  assert.match(tab.controller.loginHint(),/владельцем/);
  const claim=()=>assert.fail("company link reached a staff RPC");
  const invalid=await tab.controller.accept({user,claim});
  assert.equal(invalid.retry,false);
  const reload=fixture({hash:"",previous:tab});
  const unexpected=await reload.controller.accept({user,claim,claimCompany:async value=>{
    assert.equal(value,proof);
    return member;
  }});
  assert.equal(unexpected.retry,true);
  const activated=await reload.controller.accept({user,claim,claimCompany:async value=>{
    assert.equal(value,proof);
    return {...member,role:"owner"};
  }});
  assert.equal(activated.accepted,true);
  const restored=fixture({hash:"",previous:tab});
  assert.equal(await restored.controller.accept({user,claim,member:{...member,role:"owner"},
    claimCompany:()=>assert.fail("lost receipt should reconcile from the active owner")}),null);
  assert.equal(restored.controller.pending(),false);
});

test("replacing an owner link with an employee link drops the previous proof",async()=>{
  const {controller,location}=fixture({hash:"#company-invite="+token});
  location.hash="#staff-invite="+"2".repeat(64);
  assert.equal(controller.capture(),true);
  const result=await controller.accept({user,claimCompany:()=>assert.fail("unexpected owner RPC"),claim:async value=>{
    assert.notEqual(value,proof);
    return member;
  }});
  assert.equal(result.accepted,true);
});
