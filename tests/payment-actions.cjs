"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {parse,split,operation,day}=require("../modules/payment-actions.js");
const today="2030-01-03",date="2030-01-01";
const base={started_at:"2029-12-31T21:00:00Z",cash:32510,card:26540,
  staff:[{id:"employee",active:true,due:19055},{id:"blocked",active:false,due:72500},{id:"review",active:true,due:72500,review:true}],
  categories:[{id:"general",name:"Материалы"},{id:"ad",name:"Реклама",advertising:true}]};
const build=(kind,values,row)=>operation(kind,{date,method:"mixed",amount:"121,05",cash:"51,04",...values},base,row,today);

test("Amounts use whole kopecks, including pasted Russian and decimal amounts",()=>{
  assert.equal(parse("10 020,01"),1002001);
  assert.equal(parse("0.1"),10);
  assert.equal(parse("0"),0);
  for(const amount of ["-10","1e3","1,002","","3,50 ₽","1,2.4","20 00","202 0 ,20"])assert.equal(parse(amount),null);
  for(const cash of [0,-5,12105,19992,null,3.8])assert.equal(split(12105,"mixed",cash),null);
  assert.deepEqual(split(12105,"mixed",5104),{cash:5104,card:7001});
  assert.equal(split(1000000001,"card"),null);
});

test("Backdating starts on the Moscow cutover day, without losing the account split",()=>{
  assert.equal(day(base.started_at),date);
  for(const kind of ["deposit","withdraw"]){
    assert.deepEqual(build(kind),{date,cash:5104,card:7001});
    for(const bad of ["2029-12-31","2030-01-04","2030-01-00",""])assert.throws(()=>build(kind,{date:bad}),/дату/);
  }
  assert.deepEqual(build("transfer",{method:"cash"}),{date,cash:-12105,card:12105});
  assert.deepEqual(build("transfer",{method:"card"}),{date,cash:12105,card:-12105});
  assert.throws(()=>build("transfer"),/направление/);
});

test("Neither salary warnings nor edits permit a negative physical balance",()=>{
  assert.throws(()=>build("withdraw",{method:"cash",amount:"325,11"}),/наличных/);
  assert.throws(()=>build("transfer",{method:"card",amount:"265,41"}),/На карте/);
  const record={id:"p",kind:"withdraw",cash:-10000,card:0,input:{cash:10000,card:0}};
  const edit={amount:"425,10",method:"cash",reason:"Уточнение"};
  assert.equal(build("withdraw",edit,record).cash,42510);
  assert.throws(()=>build("withdraw",{...edit,amount:"425,11"},record),/наличных/);
  assert.throws(()=>build("void",{reason:"Возврат"},{id:"d",kind:"deposit",card:26541,cash:0}),/На карте/);
});

test("Advertising uses an explicit period and source only while its category is selected",()=>{
  const cost={category_id:"ad",source:"avito",months:"3",note:"  Показы  "};
  assert.deepEqual(build("expense",cost),{date,cash:5104,card:7001,note:"Показы",category_id:"ad",source:"avito",months:3});
  assert.deepEqual(build("expense",{...cost,category_id:"general",order_id:"abc"}),{
    date,cash:5104,card:7001,note:"Показы",category_id:"general",order_id:"abc"});
  assert.throws(()=>build("expense",{...cost,source:""}),/источник/);
  for(const months of [0,"1.5",61])assert.throws(()=>build("expense",{...cost,months}),/срок/);
  assert.throws(()=>build("expense",{}),/категорию/);
});

test("Payouts exclude blocked and unresolved people and edits reuse the previous amount only once",()=>{
  for(const member_id of ["blocked","review","missing"])assert.throws(()=>build("payout",{member_id}),/сотрудника/);
  const member_id="employee",reason="Уточнение",prior=build("payout",{member_id});
  const correction={member_id,reason,amount:"311,60"};
  assert.throws(()=>build("payout",correction),/осталось/);
  assert.deepEqual(build("payout",correction,{input:prior,kind:"payout",id:"record"}),{
    date,member_id,reason,cash:5104,card:26056,replace_id:"record"
  });
});

test("Adjustments are explicit counts, record the expected snapshot, and require a note",()=>{
  const values={cash:"0",card:"50,6",note:"Проверка"};
  assert.deepEqual(build("adjust",values),{date:today,cash:0,card:5060,note:"Проверка",expected_cash:32510,expected_card:26540});
  assert.throws(()=>build("adjust",{...values,note:" "}),/причину/);
  assert.throws(()=>build("adjust",{...values,cash:"325,10",card:"265,40"}),/совпадают/);
  assert.throws(()=>build("adjust",values,{kind:"adjust",id:"a",reason:"Уточнение"}),/причину/);
});

test("Corrections and cancellations need an original record and a reason",()=>{
  const record={id:"e",kind:"withdraw"};
  assert.throws(()=>build("withdraw",{},record),/причину/);
  assert.throws(()=>build("void",{reason:"  "},record),/причину/);
  assert.throws(()=>build("void",{reason:"Дублирование"},{...record,status:"void"}),/недоступна/);
  assert.deepEqual(build("void",{reason:"Дублирование"},record),{id:"e",reason:"Дублирование"});
  assert.deepEqual(build("withdraw",{reason:"Опечатка"},record),{date,cash:5104,card:7001,replace_id:"e",reason:"Опечатка"});
});
