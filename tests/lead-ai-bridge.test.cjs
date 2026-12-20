"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");

const read=name=>fs.readFileSync(path.join(__dirname,"..",name),"utf8");
const nav=read("redesign.js");
const chat=read("ai.html");

test("chat back links retain internal CRM pages without passing arbitrary URLs",()=>{
  const sections=JSON.parse(nav.match(/const sections=(\[[^;]+\]);/)[1]);
  const outbound=nav.slice(nav.indexOf("function aiChatUrl("),nav.indexOf("function openAiChat("));
  const inbound=chat.slice(chat.indexOf("const allowedReturnPages="),chat.indexOf("function syncSendAvailability("));
  const link={};
  for(const page of ["home","orders","calendar","clients","prospects","reminders","finance","reports","settings","expenses","growth",
    "leads","javascript:alert(1)","https://example.test/","//external.invalid/?a=1",null]){
    const expected=sections.includes(page)?page:"home";
    const href=vm.runInNewContext(outbound+"\naiChatUrl()",{activePage:page,sections,URLSearchParams});
    assert.equal(href,"/ai.html?from="+expected);
    vm.runInNewContext(inbound,{window:{location:{search:"?from="+encodeURIComponent(page)}},URLSearchParams,$:()=>link});
    assert.equal(link.href,"/?view="+expected);
  }
  assert.match(nav,/\$\("aiChatLink"\)\.addEventListener\("click".*href=aiChatUrl\(\)/);
});

test("retiring the old bridge preserves the order editor and owner chat",()=>{
  const html=read("index.html");
  assert.doesNotMatch(html,/lead-ai-bridge|__rdLeadContext|__rdLeadOpenOrder|leadAIBridge|__rdConsultation/);
  assert.match(html,/id="aiChatLink".*href="\/ai\.html"/);
  assert.match(html,/getElementById\("aiChatLink"\)\.hidden=!window\.__rdCan\("ai\.enabled",currentRole==="owner"\)/);
  assert.equal((html.match(/id="orderForm"/g)||[]).length,1);
  assert.match(html,/window\.__rdQuickSlotFill=/);
  assert.doesNotThrow(()=>new Function(html.split("<script>\n").at(-1).split("</script>")[0]));
});
