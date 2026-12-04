/* One existing owner dialog; role-specific actions remain authorized. */
"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
const read=name=>fs.readFileSync(path.join(root,name),"utf8");
const html=read("index.html"),list=read("orders-list.js");
test("no independent master order-dialog renderer or stylesheet remains",()=>{
  assert.doesNotMatch(html,/buildMasterSheetParts|master-sheet-|master-order-sheet\.css/);
  assert.equal(fs.existsSync(path.join(root,"master-order-sheet.css")),false);
  assert.match(html,/return Boolean\(window\.__rdOpenOrderDetail\?\.\(String\(order\.id\)\)\)/);
  assert.match(list,/text\("section","","rd-order-dialog"\)/);
  assert.match(list,/const order=currentRole==="master"\?assignedOrder\(activeId\)/);
  assert.match(list,/__rdOrderPolicy\.canReadOrder\(order,currentRole,currentUser\.id\)/);
  assert.match(read("order-model.js"),/order\.assignedUserId===userId/);
});
test("shared details keep existing master actions, payment guards, notes and contacts",()=>{
  assert.match(list,/mainAction:card\.querySelector\(":scope > \.master-action"\)/);
  assert.match(list,/payload\.mainAction\.className="rd-order-primary"/);
  assert.match(list,/footer\.append\(payload\.mainAction\)/);
  assert.match(list,/currentRole!=="master"&&ctaLabel/);
  assert.match(list,/window\.__rdOrderNotes\?\.display\(order\.details,currentRole\)/);
  assert.match(list,/labeledRow\("Телефон",phoneForDisplay\(order\.phone\)\)/);
  assert.match(list,/labeledRow\("Дорога",formatMoney\(travel\)/);
  assert.match(list,/labeledRow\("Радиаторы",radiator\)/);
  assert.match(list,/labeledRow\("Тёплый пол"/);
  assert.match(read("order-model.js"),/await dbRequest\("rpc\/rabota_master_action","POST"/);
  assert.match(html,/if \(currentRole !== "master"&&!locked\)/);
});
