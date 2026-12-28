"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

const read=name=>fs.readFileSync(path.join(__dirname,"..",name),"utf8");

test("retiring the chat preserves the standard order editor and quick slots",()=>{
  const html=read("index.html");
  assert.doesNotMatch(html,/lead-ai-bridge|__rdLeadContext|__rdLeadOpenOrder|leadAIBridge|__rdConsultation/);
  assert.doesNotMatch(html,/aiChatLink|ai-chat-entry|ai-settings\.js/);
  assert.equal((html.match(/id="orderForm"/g)||[]).length,1);
  assert.match(html,/window\.__rdQuickSlotFill=/);
  assert.doesNotThrow(()=>new Function(html.split("<script>\n").at(-1).split("</script>")[0]));
});
