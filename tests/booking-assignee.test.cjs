"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const html=readFileSync(join(__dirname,"../index.html"),"utf8");
const source=html.slice(html.indexOf("const bookingMasterKey="),html.indexOf("function updateMasters()"));
const createLookup=new Function("getOrders","assignableMasterNames","currentRole","currentMasterName","currentUser","assignableMasters",
  source+"\nreturn {bookingAssigneeId,bookingMasters};");

test("booking preserves ambiguous names, explicit assignments and the current master's own ID",()=>{
  const rows=[
    {master:"Мастер",assignedUserId:"first"},
    {master:" мастер ",assignedUserId:"second"},
    {master:"МАСТЕР",assignedUserId:"first"},
    {master:"Другой",assignedUserId:null},
    {master:"Другой",assignedUserId:"third"},
    {master:"",assignedUserId:"fourth"}
  ];
  const {bookingAssigneeId}=createLookup(()=>rows,()=>[],"manager");
  assert.equal(bookingAssigneeId("Мастер"),null);
  assert.equal(bookingAssigneeId(" мастер",rows[0]),"first");
  assert.equal(bookingAssigneeId("ДРУГОЙ",rows[0]),"third");
  assert.equal(bookingAssigneeId(" "),null);
  const own=createLookup(()=>rows,()=>[],"master","Мастер",{id:"current"});
  assert.equal(own.bookingAssigneeId("мастер",rows[0]),"current");
});

test("booking scans each order once per snapshot and forgets assignments on replacement",()=>{
  let visits=0;
  const names=["Один","Два","Три"];
  let rows=names.map((name,index)=>({get master(){visits++;return name;},assignedUserId:"id"+index}));
  const {bookingMasters}=createLookup(()=>rows,()=>names,"owner");
  assert.deepEqual(bookingMasters(),names.map((master,index)=>({master,assignedUserId:"id"+index})));
  assert.deepEqual(bookingMasters("Два"),[{master:"Два",assignedUserId:"id1"}]);
  assert.equal(visits,rows.length);
  rows=[{master:"Два",assignedUserId:"new"}];
  assert.deepEqual(bookingMasters("Два"),[{master:"Два",assignedUserId:"new"}]);
  rows=[];
  assert.deepEqual(bookingMasters("Два"),[{master:"Два",assignedUserId:null}]);
});

test("when the roster provides user ids the payment preview never guesses from older orders",()=>{
  const roster={ids:new Map([["мастер","current"]])};
  const {bookingAssigneeId}=createLookup(()=>[{master:"Мастер",assignedUserId:"old"},
    {master:"Архив",assignedUserId:"inactive"}],()=>[],"manager",null,null,roster);
  assert.equal(bookingAssigneeId(" Мастер "),"current");
  assert.equal(bookingAssigneeId("Архив"),null);
  assert.equal(bookingAssigneeId("Мастер",{master:"Мастер",assignedUserId:"old"}),"old");
});
