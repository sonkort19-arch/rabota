"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const id="11111111-1234-4234-8234-123456789012";
test("only the signed wallet hook can claim a notice, once and without sensitive data",async()=>{
  const {createPushHandler}=await import("../supabase/functions/rabota-push/handler.mjs");
  const notices=[],results=[];
  let claimed=false;
  const handler=createPushHandler({
    databaseUrl:"https://fixture.invalid",serviceRoleKey:"synthetic",
    requestFetch:async(url,params)=>{
      assert.equal(params.headers.Authorization,"Bearer synthetic");
      const data=JSON.parse(params.body);
      if(url.endsWith("/rpc/rabota_internal_push_secrets"))
        return Response.json({webhook_secret:"hook",private_key:"synthetic-only"});
      assert.equal(data.p_id,id);
      if(url.endsWith("/rpc/rabota_wallet_push_jobs_v1")){
        assert.equal(data.p_limit,1);
        if(claimed)return Response.json([]);
        claimed=true;
        return Response.json([{id,recipient:"fixture",subscriptions:[{endpoint:"https://web.push.apple.com/synthetic"}]}]);
      }
      assert.equal(url,"https://fixture.invalid/rest/v1/rpc/rabota_wallet_push_done_v1");
      results.push(data);
      return new Response(null,{status:204});
    },
    send:async(_subscription,notice)=>{notices.push(notice);return 201;}
  });
  const invoke=hook=>handler(new Request("https://fixture.invalid/",{method:"POST",
    headers:{"x-rabota-hook":hook},body:JSON.stringify({action:"wallet",job_id:id})}));
  assert.equal((await invoke("invalid")).status,401);
  assert.equal(claimed,false);
  await Promise.all([invoke("hook"),invoke("hook")]);
  assert.deepEqual(notices,[{title:"Работа",body:"Есть обновление. Откройте приложение.",
    tag:"rabota-wallet-"+id,url:"/?view=wallet&wallet_event="+id}]);
  assert.deepEqual(results,[{p_id:id,p_ok:true}]);
});
test("work notices share the signed queue and contain no customer or financial fields",async()=>{
  const {createPushHandler}=await import("../supabase/functions/rabota-push/handler.mjs");
  const notices=[];
  let work;
  const handler=createPushHandler({
    databaseUrl:"https://fixture.invalid",serviceRoleKey:"synthetic",
    requestFetch:async(url,params)=>{
      if(url.endsWith("/rpc/rabota_internal_push_secrets"))
        return Response.json({webhook_secret:"hook",private_key:"synthetic-only"});
      const data=JSON.parse(params.body);
      assert.equal(data.p_id,id);
      if(url.endsWith("/rpc/rabota_wallet_push_jobs_v1"))
        return Response.json([{id,recipient:"fixture",work,amount:12345,reason:"QA",
          subscriptions:[{endpoint:"https://web.push.apple.com/synthetic"}]}]);
      assert.equal(url,"https://fixture.invalid/rest/v1/rpc/rabota_wallet_push_done_v1");
      return new Response(null,{status:204});
    },
    send:async(_subscription,notice)=>{notices.push(notice);return 201;}
  });
  for(work of ["departure","change","cancel","move","correction"]){
    const res=await handler(new Request("https://fixture.invalid/",{method:"POST",
      headers:{"x-rabota-hook":"hook"},body:JSON.stringify({action:"wallet",job_id:id})}));
    assert.equal(res.status,200);
    assert.deepEqual(notices.at(-1),{title:"Работа",
      body:work==="departure"?"Скоро выезд. Проверьте расписание.":"Есть изменения по заказу. Откройте приложение.",
      tag:"rabota-work-"+id,url:"/?work_event="+id});
  }
});
