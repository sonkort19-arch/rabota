"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const handler=require("../api/ai-connection.js");
const {validKey}=require("../server/openai-connection.js");
const fake="sk-proj-"+"x".repeat(32);
function fixture(t,{owner=true,mode="legacy",edgeStatus=200}={}){
 const previous=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY="legacy-test-value";
 t.after(()=>{if(previous===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previous;});
 const calls=[];
 t.mock.method(globalThis,"fetch",async (input,opts)=>{
   const u=new URL(input),path=u.pathname;
   calls.push({path,opts});
   if(path==="/auth/v1/user")return Response.json({id:"owner"});
   if(path.endsWith("/rabota_members"))return Response.json(owner?[{user_id:"owner"}]:[]);
   if(path.endsWith("/rabota_ai_connection_status"))return Response.json({mode,last4:mode==="vault"?"xxxx":null});
   if(u.hostname==="api.openai.com")return Response.json({output:[]});
   if(path.endsWith("/rabota-openai")){
     const body=JSON.parse(opts.body);
     if(edgeStatus!==200)return Response.json({error:fake},{status:edgeStatus});
     if(body.operation==="save")return Response.json({verified:true,mode:"vault",last4:"xxxx",key:fake});
     if(body.operation==="remove")return Response.json({mode:"disabled",last4:null});
     return Response.json({verified:true});
   }
   assert.fail("Unexpected endpoint");
 });
 const response={code:0,body:null,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 const run=(body,authorization="Bearer owner")=>handler({method:"POST",headers:{authorization},body},response);
 return {calls,response,run};
}
test("owner may save a valid key; response never includes plaintext",async t=>{
 const f=fixture(t);
 await f.run({operation:"save",key:fake});
 assert.equal(f.response.code,200);
 assert.deepEqual(f.response.body,{verified:true,mode:"vault",last4:"xxxx"});
 const call=f.calls.at(-1);
 assert.ok(call.path.endsWith("/rabota-openai"));
 assert.equal(JSON.parse(call.opts.body).key,fake);
 assert.ok(!JSON.stringify(f.response.body).includes(fake));
});
test("non-owner and anonymous cannot change or read connection",async t=>{
 const f=fixture(t,{owner:false});
 await f.run({operation:"save",key:fake});
 assert.equal(f.response.code,403);
 assert.equal(f.calls.length,2);
 await f.run({operation:"status"},"");
 assert.equal(f.response.code,401);
 assert.equal(f.calls.length,2);
});
test("invalid key is rejected before contacting the vault",async t=>{
 const f=fixture(t);
 await f.run({operation:"save",key:"bad"});
 assert.equal(f.response.code,400);
 assert.equal(f.calls.length,2);
 assert.equal(validKey("sk-abcdef\n"),false);
});
test("status exposes suffix only; disabling prevents fallback",async t=>{
 const f=fixture(t,{mode:"disabled"});
 await f.run({operation:"status"});
 assert.deepEqual(f.response.body,{mode:"disabled",last4:null});
 await f.run({operation:"test"});
 assert.equal(f.response.code,400);
 assert.ok(!f.calls.some(c=>c.path.endsWith("/responses")));
});
test("bad key upstream error is sanitized",async t=>{
 const f=fixture(t,{edgeStatus:401});
 await f.run({operation:"save",key:fake});
 assert.equal(f.response.code,400);
 assert.equal(f.response.body.error,"Ключ OpenAI недействителен.");
 assert.ok(!JSON.stringify(f.response.body).includes(fake));
});
test("legacy configuration remains usable until explicit removal",async t=>{
 const f=fixture(t);
 await f.run({operation:"test"});
 assert.equal(f.response.code,200);
 assert.ok(f.calls.some(c=>c.path.endsWith("/responses")));
 await f.run({operation:"remove"});
 assert.deepEqual(f.response.body,{mode:"disabled",last4:null});
});
