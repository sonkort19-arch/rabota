/* Keep the stage-07 entry point to prevent accidental exposure of CRM data. */
"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");

test("the shell and server no longer send orders, payments or chat data to OpenAI",()=>{
  const html=read("index.html");
  const scripts=Array.from(html.matchAll(/<script src="\/([^"?]+\.js)/g),m=>m[1]);
  assert.ok(scripts.includes("money-workspace.js"));
  assert.ok(scripts.includes("redesign.js"));
  const api=fs.readdirSync(path.join(root,"api"),{recursive:true})
    .filter(file=>/\.[cm]?[jt]s$/.test(file)).map(file=>"api/"+file);
  assert.ok(api.includes("api/app-version.js"));
  for(const file of ["index.html",...scripts,...api]){
    assert.doesNotMatch(read(file),/OPENAI_API_KEY|api\.openai\.com|\/api\/ai-chat|rabota_ai_|__rdAISettingsSection/,file);
  }
});
