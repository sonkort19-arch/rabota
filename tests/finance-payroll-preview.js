/* Финансы: безопасный UI smoke-test. Только синтетические данные, без сети или Supabase.
 * Запуск: node tests/finance-payroll-preview.js
 */
"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const code=fs.readFileSync(path.join(__dirname,"../finance-payroll.js"),"utf8");
class Element {
 constructor(tag){
  this.tagName=tag.toUpperCase();this.className="";this.children=[];this.events={};
  this.parent=null;this.attrs={};this.hidden=false;this.value="";this.disabled=false;this.id="";this.style={};
  this._text="";
 }
 set textContent(value){this._text=String(value);this.children=[]}
 get textContent(){return this._text+this.children.map(e=>e.textContent).join("")}
 get firstChild(){return this.children[0]||null}
 append(...children){children.forEach(e=>this.appendChild(e))}
 appendChild(e){if(e.parent)e.parent.children=e.parent.children.filter(v=>v!==e);
  this.children.push(e);e.parent=this}
 replaceChildren(...children){this.children=[];this.append(...children)}
 remove(){if(this.parent)this.parent.children=this.parent.children.filter(e=>e!==this);this.parent=null}
 contains(node){return node===this||this.children.some(child=>child.contains?.(node))}
 setAttribute(key,value){this.attrs[key]=String(value)}
 getAttribute(key){return this.attrs[key]}
 addEventListener(key,fn){(this.events[key]??=[]).push(fn)}
 click(){for(const fn of this.events.click||[])fn({target:this,preventDefault(){}})}
 input(){for(const fn of this.events.input||[])fn({target:this})}
 focus(){}
 querySelector(query){
  if(query===":scope > h2.finance-title")return this.children.find(
    e=>e.tagName==="H2"&&e.className.split(" ").includes("finance-title"))||null;
  return null;
 }
}
const mk=(tag,cls,txt)=>{const e=new Element(tag);e.className=cls||"";if(txt!==undefined)e.textContent=txt;return e};
const select=(root,cls)=>{
 const result=[];function visit(e){if(e.className.split(" ").includes(cls))result.push(e);e.children.forEach(visit)}visit(root);return result
};
const defaultPayroll={active:true,ready:true,actorId:"owner",employeeId:"raul",
 earned:6500,paid:2000,due:4500,accruals:[],payouts:[]};
function fixture({preview=true,activePayroll=defaultPayroll,storage=new Map(),sendPayout,clock=Date}={}){
 const body=mk("body"),salaryRoot=mk("div");
 const document={body,createElement:t=>mk(t),getElementById:id=>id==="rdSalaryReport"?salaryRoot:null,
  addEventListener(){},removeEventListener(){}};
 const window={location:{hostname:preview?"rabota-test123456-sonkort19-6069s-projects.vercel.app":"crm.test"},
  crypto:{randomUUID},
  sessionStorage:{
   getItem:key=>storage.get(key)??null,
   setItem:(key,value)=>storage.set(key,value),
   removeItem:key=>storage.delete(key)
  }};
 window.__rdMoneyUi={payroll:()=>activePayroll,payrollPayout:sendPayout};
 window.__rdOrderServices=require("../order-model.js").orderServices;
 vm.runInNewContext(code,{document,window,Intl,Date:clock,Number,String,Array,AbortController,setTimeout,clearTimeout});
 let back=0;
 const payroll=window.__rdPayrollReport.mount(salaryRoot,{onBack:()=>{back++}});
 return {body,salaryRoot,payroll,window,get back(){return back}};
}

const tick=()=>new Promise(setImmediate);
function managerFixture(t){
 let now=Date.parse("2026-12-13T10:00:00Z");
 const {window,salaryRoot}=fixture({clock:class extends Date{static now(){return now;}}});
 t.after(()=>window.__rdResetPayrollUi());
 const requests=[];
 function load(employeeId,signal){
   const pending=Promise.withResolvers();
   requests.push({employeeId,signal,...pending});
   return pending.promise;
 }
 let scope;
 function open(employeeId="agent1",generation=1){
   scope="manager:"+employeeId+":"+generation;
   return window.__rdPayrollReport.mountManager(salaryRoot,{employeeId,getScope:()=>scope,load,owner:false});
 }
 async function respond(index,due){
   await tick();
   const {employeeId,resolve}=requests[index];
   resolve({employeeId,actorId:employeeId,managerPayroll:true,configured:true,active:true,ready:true,canPay:false,
     today:"2026-12-13",earned:due,paid:0,due,payouts:[],
     accruals:[{reference:"№00087",earned:due,actualPaid:3000,earnedAt:"2026-12-12T10:00:00Z"}]});
   await tick();
 }
 return {open,requests,respond,advance:ms=>{now+=ms;},reset:()=>window.__rdResetPayrollUi(),
   balance:()=>select(salaryRoot,"fp-balance-value")[0]?.textContent,
   payoutCount:()=>select(salaryRoot,"fp-balance-payout").length};
}

test("returning manager sees a recent balance immediately, then a confirmed update, never expired amounts",async t=>{
 const f=managerFixture(t),first=f.open();
 await f.respond(0,250);
 assert.equal(f.balance(),"250 ₽");
 first.dispose();
 f.advance(29999);
 const second=f.open();
 assert.equal(f.balance(),"250 ₽");
 assert.equal(f.payoutCount(),0);
 await f.respond(1,500);
 assert.equal(f.balance(),"500 ₽");
 second.dispose();
 f.advance(30000);
 f.open();
 assert.equal(f.balance(),undefined);
 await f.respond(2,700);
 assert.equal(f.balance(),"700 ₽");
 assert.equal(f.payoutCount(),0);
});

test("manager balances are isolated by account and access generation and cleared on reset",async t=>{
 const f=managerFixture(t);
 let view=f.open();
 await f.respond(0,250);
 view.dispose();
 view=f.open("agent2");
 assert.equal(f.balance(),undefined);
 await f.respond(1,500);
 assert.equal(f.balance(),"500 ₽");
 view.dispose();
 view=f.open("agent2",2);
 assert.equal(f.balance(),undefined);
 await f.respond(2,700);
 view.dispose();
 f.reset();
 f.open("agent2",2);
 assert.equal(f.balance(),undefined);
 await f.respond(3,0);
 assert.equal(f.balance(),"0 ₽");
});

test("manager re-entry shares the pending read without aborting it",async t=>{
 const f=managerFixture(t),first=f.open();
 await tick();
 first.dispose();
 f.open();
 await tick();
 assert.equal(f.requests.length,1);
 assert.equal(f.requests[0].signal.aborted,false);
 await f.respond(0,250);
 assert.equal(f.balance(),"250 ₽");
});

test("late manager response cannot restore cached salary after reset",async t=>{
 const f=managerFixture(t),first=f.open();
 await tick();
 first.dispose();
 f.reset();
 assert.equal(f.requests[0].signal.aborted,true);
 const second=f.open();
 assert.equal(f.balance(),undefined);
 await f.respond(1,500);
 await f.respond(0,250);
 assert.equal(f.balance(),"500 ₽");
 second.dispose();
 f.open();
 assert.equal(f.balance(),"500 ₽");
 await f.respond(2,700);
 assert.equal(f.balance(),"700 ₽");
});

test("a forbidden manager refresh removes the displayed salary and its cached copy",async t=>{
 const f=managerFixture(t),first=f.open();
 await f.respond(0,250);
 first.dispose();
 const second=f.open();
 assert.equal(f.balance(),"250 ₽");
 await tick();
 f.requests[1].reject(Object.assign(Error("Forbidden"),{status:403}));
 await tick();
 assert.equal(f.balance(),undefined);
 second.dispose();
 f.open();
 assert.equal(f.balance(),undefined);
 await f.respond(2,500);
 assert.equal(f.balance(),"500 ₽");
});

test("active payroll shows Raul only and leaves the payout controls out of the master's view",()=>{
 const activePayroll={active:true,ready:true,actorId:"owner",employeeId:"raul",employeeName:"Рауль",today:"2026-11-23",
  earned:6500,paid:2000,due:4500,accruals:[{reference:"№00052",title:"Синтетический заказ",
  earned:6500,actualPaid:10000,earnedAt:"2026-11-22T21:30:00Z"}],
  payouts:[{amount:2000,method:"card",note:"Синтетическая выплата",occurredAt:"2026-11-23T10:00:00Z"}],
  refunds:[{reference:"№00053",title:"Возврат по заказу",amount:4000,earnedReversed:3500,
    earnedAt:"2026-11-21T10:00:00Z",occurredAt:"2026-11-23T12:00:00Z"}]};
 const f=fixture({activePayroll});
 const report=select(f.salaryRoot,"fp-v3-payroll")[0];
 assert.ok(report);
 assert.match(report.textContent,/Рауль/);
 assert.doesNotMatch(report.textContent,/Тимур/);
 assert.equal(select(report,"fp-v3-actions").length,1);
 assert.match(report.textContent,/№00052.*Синтетический заказ/);
 select(report,"fp-subtab")[1].click();
 assert.match(f.salaryRoot.textContent,/Синтетическая выплата.*Карта/);
 select(f.salaryRoot,"fp-subtab")[2].click();
 assert.match(f.salaryRoot.textContent.replace(/\s/g," "),/Возвращено клиенту 4 000 ₽.*−3 500 ₽/);
 assert.doesNotMatch(f.salaryRoot.textContent,/Синтетическая выплата/);
 const master=mk("div");
 f.window.__rdPayrollReport.mount(master,{master:true});
 assert.equal(select(master,"fp-v3-actions").length,0);
 assert.match(master.textContent,/Баланс к выплате/);
});

test("salary-only history displays own earnings and reversals without invented zero receipts",()=>{
 const activePayroll={...defaultPayroll,actorId:"raul",today:"2026-11-23",
  accruals:[{reference:"№00052",earned:6500,actualPaid:null,earnedAt:"2026-11-21T11:00:00Z"}],
  refunds:[{reference:"№00053",amount:null,earnedReversed:3500,
    earnedAt:"2026-11-21T11:00:00Z",occurredAt:"2026-11-22T11:00:00Z"}]};
 const f=fixture({activePayroll});
 const master=mk("div");
 f.window.__rdPayrollReport.mount(master,{master:true});
 const rows=()=>select(master,"fp-ledger-row")[0].textContent.replace(/\s/g," ");
 assert.match(rows(),/№00052.*6 500 ₽/);
 assert.doesNotMatch(rows(),/на 0 ₽/);
 select(master,"fp-subtab")[2].click();
 assert.match(rows(),/Сторно начисления.*−3 500 ₽/);
 assert.doesNotMatch(rows(),/Возвращено клиенту/);
 assert.equal(select(master,"fp-v3-actions").length,0);
});

test("only the owner sees disputed historical entries separate from the payable balance",()=>{
 const activePayroll={active:true,ready:true,actorId:"owner",employeeId:"raul",
  earned:5500,paid:5500,due:0,accruals:[],payouts:[],holds:[
   {orderNumber:101,payrollOnHold:true,cashOnHold:false,earned:6500,credited:6500,
    linkedRecorded:6500,reason:"Проверить повторную запись"},
   {orderNumber:102,payrollOnHold:false,cashOnHold:true,paymentAmount:8000,
    reason:"Уточнить местонахождение наличных"}
  ]};
 const f=fixture({activePayroll});
 const review=select(f.salaryRoot,"fp-cutover-review")[0];
 assert.match(review.textContent.replace(/\s/g," "),/Архив сверки · 2 заказов.*№00101.*в старом журнале по заказу 6 500,00 ₽.*№00102.*Получено от клиента 8 000,00 ₽.*историческая запись на сверке/);
 assert.equal(select(f.salaryRoot,"fp-balance-payout")[0].disabled,true);
 const master=mk("div");
 f.window.__rdPayrollReport.mount(master,{master:true});
 assert.equal(select(master,"fp-cutover-review").length,0);
});

test("a paid trip reversal remains in the accrual history and shows repayment credit without payment controls",()=>{
 const activePayroll={...defaultPayroll,today:"2026-11-23",earned:0,paid:1000,due:0,balance:-1000,overpaid:1000,
  baseEarned:0,travelEarned:0,travelHistory:[
   {orderId:"trip",orderNumber:52,delta:1000,occurredAt:"2026-11-22T10:00:00Z"},
   {orderId:"trip",orderNumber:52,delta:-1000,occurredAt:"2026-11-23T10:00:00Z"}
  ],payouts:[{amount:1000,method:"cash",occurredAt:"2026-11-22T11:00:00Z"}]};
 const f=fixture({activePayroll});
 const compact=value=>value.textContent.replace(/\s/g," ");
 assert.equal(compact(select(f.salaryRoot,"fp-balance-value")[0]),"0 ₽");
 assert.match(compact(select(f.salaryRoot,"fp-travel-overpayment")[0]),/Переплата 1 000 ₽/);
 assert.equal(select(f.salaryRoot,"fp-balance-payout")[0].disabled,true);
 assert.equal(select(f.salaryRoot,"fp-balance-payout").length,1);
 const [adjustment,accrual]=select(f.salaryRoot,"fp-travel-row");
 assert.match(compact(adjustment),/Дорога · №00052.*Корректировка начисления за дорогу.*−1 000 ₽/);
 assert.match(compact(accrual),/Дорога · №00052.*Доплата за дорогу.*1 000 ₽/);
 select(f.salaryRoot,"fp-subtab")[1].click();
 assert.match(compact(f.salaryRoot),/Выплата зарплаты.*1 000 ₽/);
});

test("after a lost payout response the next page resumes the original intent, even at zero due",async()=>{
 const storage=new Map(),calls=[],committed=new Map();
 const activePayroll={active:true,ready:true,actorId:"original-owner",employeeId:"raul",
  earned:8000.50,paid:0,due:8000.50,accruals:[],payouts:[]};
 const sendPayout=async intent=>{
  calls.push(intent);
  if(!committed.has(intent.requestId)){
   committed.set(intent.requestId,{id:"fixture-receipt",amount:intent.amount,due:0});
   throw Error("Соединение потеряно после записи");
  }
  return {receipt:committed.get(intent.requestId)};
 };
 const first=fixture({preview:false,activePayroll,storage,sendPayout});
 select(first.salaryRoot,"fp-balance-payout")[0].click();
 assert.equal(select(first.body,"fp-input")[0].value,"8000,50");
 select(first.body,"fp-primary")[0].click();
 await new Promise(setImmediate);
 assert.equal(select(first.body,"fp-primary")[0].textContent,"Повторить отправку");
 assert.equal(select(first.body,"fp-input").every(input=>input.disabled),true);

 const nextSnapshot={...activePayroll,paid:8000.50,due:0};
 const unrelated=fixture({preview:false,activePayroll:{...nextSnapshot,actorId:"other-owner"},storage,sendPayout});
 assert.doesNotMatch(unrelated.salaryRoot.textContent,/Продолжить выплату/);
 const resumed=fixture({preview:false,activePayroll:nextSnapshot,storage,sendPayout});
 const proceed=select(resumed.salaryRoot,"fp-balance-payout")[0];
 assert.equal(proceed.textContent,"Продолжить выплату");proceed.click();
 select(resumed.body,"fp-primary")[0].click();
 await new Promise(setImmediate);
 assert.equal(calls.length,2);
 assert.equal(calls[0].requestId,calls[1].requestId);
 assert.equal(calls[0].amount,calls[1].amount);
 assert.equal(committed.size,1);
 assert.equal(storage.size,0);
 assert.match(resumed.body.textContent,/Выплата проведена/);
});

test("account reset closes an in-flight payroll dialog and ignores its late receipt",async()=>{
 const activePayroll={active:true,ready:true,actorId:"owner",employeeId:"raul",
  earned:6500,paid:0,due:6500,accruals:[],payouts:[]};
 let confirm;
 const response=new Promise(resolve=>{confirm=resolve;});
 const storage=new Map(),f=fixture({preview:false,activePayroll,storage,sendPayout:()=>response});
 select(f.salaryRoot,"fp-balance-payout")[0].click();
 select(f.body,"fp-primary")[0].click();
 assert.equal(select(f.body,"fp-modal").length,1);
 f.window.__rdResetPayrollUi();
 assert.equal(select(f.body,"fp-modal").length,0);
 const [key,previous]=storage.entries().next().value;
 const replacement=JSON.stringify({...JSON.parse(previous),requestId:randomUUID()});
 storage.set(key,replacement);
 confirm({id:"test",amount:6500,due:0});
 await new Promise(setImmediate);
 assert.equal(select(f.body,"fp-modal").length,0);
 assert.equal(storage.get(key),replacement);
});
test("owner salary starts with one balance, history tabs and two totals",()=>{
 const f=fixture();
 const hero=select(f.salaryRoot,"fp-balance-hero")[0];
 assert.ok(hero);
 assert.match(hero.textContent.replace(/\s/g," "),/Рауль.*4 500 ₽/);
 assert.equal(select(f.salaryRoot,"fp-person-summary-item").length,2);
 const tabs=select(f.salaryRoot,"fp-subtab");
 assert.equal(tabs.length,2);
 assert.equal(tabs[0].getAttribute("aria-pressed"),"true");
 tabs[1].click();
 assert.match(f.salaryRoot.textContent,/Выплат пока нет/);
 assert.equal(select(f.salaryRoot,"fp-subtab")[1].getAttribute("aria-pressed"),"true");
 assert.doesNotMatch(f.salaryRoot.textContent,/Тимур|Передать|Подтвердить получение/);
});
test("preview refuses a real payout even when the owner form is open",()=>{
 let writes=0;
 const f=fixture({sendPayout:()=>{writes++}});
 select(f.salaryRoot,"fp-balance-payout")[0].click();
 assert.equal(select(f.body,"fp-modal").length,1);
 select(f.body,"fp-primary")[0].click();
 assert.equal(writes,0);
 assert.match(f.body.textContent,/не записана в Supabase/);
});
test("reports retain navigation and block salary when access is absent",()=>{
 const f=fixture();
 select(f.salaryRoot,"fp-link")[0].click();
 assert.equal(f.back,1);
 const denied=fixture({activePayroll:{active:false,ready:true}});
 assert.match(denied.salaryRoot.textContent,/только владельцу/);
 assert.equal(select(denied.salaryRoot,"fp-v3-payroll").length,0);
});

test("one Moscow-month selector filters both totals and histories without changing payable balance",()=>{
 const f=fixture({activePayroll:{...defaultPayroll,earned:11000,paid:8000,due:3000,
   baseEarned:10000,travelEarned:1000,accruals:[
    {earned:6000,actualPaid:9000,earnedAt:"2026-11-30T21:15:00Z",title:"Декабрьский заказ"},
    {earned:4000,actualPaid:5000,earnedAt:"2026-11-30T20:45:00Z",title:"Ноябрьский заказ"}],
   travelHistory:[{delta:1000,occurredAt:"2026-12-01T12:00:00Z",reference:"№00042"}],
   payouts:[{amount:5000,occurredAt:"2026-12-20T12:00:00Z",note:"Декабрьская выплата"},
            {amount:3000,occurredAt:"2026-11-20T12:00:00Z",note:"Ноябрьская выплата"}]}});
 const selectDecember=select(f.salaryRoot,"fp-summary-period")[0];
 selectDecember.value="2026-12";selectDecember.events.change[0]();
 const values=()=>select(f.salaryRoot,"fp-person-summary-item").map(row=>row.children[1].textContent.replace(/\s/g,""));
 assert.deepEqual(values(),["7000₽","5000₽"]);
 assert.equal(select(f.salaryRoot,"fp-balance-value")[0].textContent.replace(/\s/g,""),"3000₽");
 assert.match(f.salaryRoot.textContent,/Декабрьский заказ/);
 assert.doesNotMatch(f.salaryRoot.textContent,/Ноябрьский заказ/);
 select(f.salaryRoot,"fp-subtab")[1].click();
 assert.equal(select(f.salaryRoot,"fp-summary-period")[0].value,"2026-12");
 assert.match(f.salaryRoot.textContent,/Декабрьская выплата/);
 assert.doesNotMatch(f.salaryRoot.textContent,/Ноябрьская выплата/);
 assert.deepEqual(values(),["7000₽","5000₽"]);
});


test("salary history paginates after month filtering and sorting without limiting totals",()=>{
 let formatted=0;
 const accruals=Array.from({length:101},(_,i)=>({
   reference:"№"+String(i+1).padStart(5,"0"),earned:1.25,
   earnedAt:new Date(Date.UTC(2026,11,12,10,i)).toISOString(),
   get actualPaid(){formatted++;return 100;}
 }));
 accruals.push({earned:7,earnedAt:"2026-11-30T20:59:59Z",get actualPaid(){throw Error("wrong month");}});
 const activePayroll={...defaultPayroll,revision:1,today:"2026-12-13",earned:133.25,paid:0,due:133.25,accruals};
 const f=fixture({activePayroll});
 const items=cls=>select(f.salaryRoot,cls);
 const rows=()=>items("fp-ledger-row"),more=()=>items("fp-history-more")[0];
 assert.equal(rows().length,50);
 assert.equal(formatted,50);
 assert.match(rows()[0].textContent,/№00101/);
 assert.equal(items("fp-person-summary-item")[0].children[1].textContent,"126,25 ₽");
 assert.equal(items("fp-balance-value")[0].textContent,"133,25 ₽");
 more().click();
 assert.equal(rows().length,100);
 assert.equal(formatted,100);
 activePayroll.revision++;
 f.payroll.render();
 assert.equal(rows().length,100);
 more().click();
 assert.equal(more(),undefined);
 assert.deepEqual(rows().map(row=>row.textContent.slice(0,6)),accruals.slice(0,101).reverse().map(row=>row.reference));
 items("fp-subtab")[1].click();
 assert.equal(rows().length,0);
 items("fp-subtab")[0].click();
 assert.equal(rows().length,50);
});

test("compact manager salary preserves the real balance, minimum forecast and fractional amounts",()=>{
 const m={...defaultPayroll,employeeName:"Тестовый менеджер",managerPayroll:true,
  today:"2026-12-12",earned:250,paid:0,due:250,
  managerMonths:[{month:"2026-12",earned:250,minimum:15000,topup:14750,closed:false,firstDay:20}],
  accruals:[{reference:"№00087",earned:250,actualPaid:3000.5,earnedAt:"2026-12-12T10:00:00Z"}]};
 const f=fixture({activePayroll:m}), employee=mk("div");
 f.window.__rdPayrollReport.mount(employee,{master:true,initialMonth:"2026-12"});
 const compact=node=>node.textContent.replace(/\s/g," ");
 assert.equal(compact(select(employee,"fp-balance-value")[0]),"250 ₽");
 assert.equal(compact(select(employee,"fp-forecast-value")[0]),"15 000 ₽");
 const forecast=compact(select(employee,"fp-guarantee")[0]);
 assert.match(forecast,/Ожидаемая зарплата/);
 assert.match(forecast,/1,7%/);
 assert.match(forecast,/14 750 ₽/);
 assert.match(forecast,/Заработано250 ₽/);
 assert.equal(select(employee,"fp-guarantee-progress")[0].value,250);
 assert.equal(select(employee,"fp-payday-row").length,0);
 assert.equal(select(employee,"fp-v3-actions").length,0);
 assert.match(compact(select(employee,"fp-ledger-row")[0]),/12\.12\.2026.*3 000,50 ₽.*\+250 ₽/);
});

test("master and manager ledger rows describe the diagnostic, excluding its trip from the service price",()=>{
 for(const managerPayroll of [false,true]){
   const amount=managerPayroll?250:1500;
   const {salaryRoot}=fixture({activePayroll:{...defaultPayroll,managerPayroll,
     today:"2026-12-13",earned:managerPayroll?250:2500,paid:0,due:managerPayroll?250:2500,
     accruals:[{serviceType:"diagnostic",orderId:"visit",reference:"№00087",earned:amount,actualPaid:3000,earnedAt:"2026-12-13T09:00:00Z"}],
     travelHistory:managerPayroll?[]:[{orderId:"visit",reference:"№00087",delta:1000,occurredAt:"2026-12-13T08:00:00Z"}]}});
   const rows=select(salaryRoot,"fp-ledger-row").map(row=>row.textContent.replace(/\s/g,""));
   assert.match(rows[0],/Диагностикана3000₽/);
   assert.ok(rows[0].endsWith("+"+amount+"₽"));
   assert.equal(rows.length,managerPayroll?1:2);
   if(!managerPayroll)assert.match(rows[1],/Дорога.*\+1000₽/);
 }
});

test("closed month shows the actual total and caps progress above the minimum",()=>{
 const m={...defaultPayroll,managerPayroll:true,today:"2026-12-31",earned:18000.5,paid:0,due:18000.5,
  managerMonths:[{month:"2026-12",earned:18000.5,minimum:15000,topup:0,closed:true,firstDay:20}]};
 const f=fixture({activePayroll:m});
 const compact=node=>node.textContent.replace(/\s/g," ");
 assert.equal(compact(select(f.salaryRoot,"fp-balance-value")[0]),"18 000,50 ₽");
 const forecast=compact(select(f.salaryRoot,"fp-guarantee")[0]);
 assert.match(forecast,/Итого за месяц.*18 000,50 ₽/);
 assert.match(forecast,/Минимум15 000 ₽/);

 assert.match(forecast,/100%/);
 assert.match(forecast,/Начислена доплата0 ₽/);
});

test("no guarantee for a zero minimum or missing month, empty histories preserve the debt",()=>{
 const f=fixture({activePayroll:{...defaultPayroll,managerPayroll:true,today:"2027-01-03",
   managerMonths:[{month:"2027-01",minimum:0,earned:0,topup:0,closed:false},
     {month:"2026-12",minimum:15000,earned:6500,topup:8500,closed:false}],
   accruals:[{reference:"№00052",earned:6500,actualPaid:10000,earnedAt:"2026-12-27T12:00:00Z"}],
   payouts:[{amount:2000,occurredAt:"2026-12-28T12:00:00Z"}]}});
 const items=cls=>select(f.salaryRoot,cls);
 const change=value=>{
   const period=items("fp-summary-period")[0];
   period.value=value;period.events.change[0]();
 };
 assert.equal(items("fp-summary-period")[0].value,"2027-01");
 assert.equal(items("fp-guarantee").length,0);
 assert.match(items("fp-empty-history")[0].textContent,/Начислений пока нет/);
 items("fp-subtab")[1].click();
 assert.match(items("fp-empty-history")[0].textContent,/Выплат пока нет/);
 change("2026-12");
 assert.match(items("fp-guarantee")[0].textContent.replace(/\s/g,""),/Доплата8500₽/);
 assert.equal(items("fp-ledger-row").length,1);
 change("2026-11");
 assert.equal(items("fp-guarantee").length,0);
 assert.equal(items("fp-ledger-row").length,0);
 assert.equal(items("fp-balance-value")[0].textContent.replace(/\s/g,""),"4500₽");
 assert.deepEqual(items("fp-person-summary-item").map(row=>row.children[1].textContent),["0 ₽","0 ₽"]);
});

test("owner can enter a partial amount and must recheck it if the available balance changes",()=>{
 const activePayroll={...defaultPayroll};
 let writes=0;
 const f=fixture({activePayroll,preview:false,sendPayout:()=>{writes++}});
 select(f.salaryRoot,"fp-balance-payout")[0].click();
 const amount=select(f.body,"fp-input")[0];
 assert.equal(amount.value,"4500,00");
 amount.value="123,45";amount.input();
 activePayroll.due=3000;
 select(f.body,"fp-primary")[0].click();
 assert.equal(writes,0);
 assert.equal(amount.value,"123,45");
 assert.match(f.body.textContent,/Остаток изменился/);
});

test("employee-held work and travel appear once in the payout period, without a new payout",()=>{
 const activePayroll={...defaultPayroll,today:"2026-12-20",earned:7500,paid:7500,held:7500,due:0,
   accruals:[{orderId:"job",reference:"№00087",earned:6500,held:7500,actualPaid:10000,earnedAt:"2026-12-20T08:00:00Z"}],
   travelHistory:[{orderId:"job",delta:1000,occurredAt:"2026-12-20T08:00:00Z"}]};
 const {salaryRoot}=fixture({activePayroll});
 const moneyText=el=>el.textContent.replace(/\s/g,"");
 assert.deepEqual(select(salaryRoot,"fp-person-summary-item").map(row=>moneyText(row.children[1])),["7500₽","7500₽"]);
 assert.equal(moneyText(select(salaryRoot,"fp-balance-value")[0]),"0₽");
 assert.equal(select(salaryRoot,"fp-balance-payout")[0].disabled,true);
 select(salaryRoot,"fp-subtab")[1].click();
 const rows=select(salaryRoot,"fp-ledger-row");
 assert.equal(rows.length,1);
 assert.match(moneyText(rows[0]),/Полученоиззаказа.*№00087.*7500₽/);
 assert.equal(activePayroll.payouts.length,0);
});

test("employee-held reversals and payroll reallocations follow posting month in Moscow",()=>{
 const before={occurredAt:"2026-12-31T20:59:59Z",reference:"№00087"};
 const after={occurredAt:"2026-12-31T21:00:00Z",reference:"№00087"};
 const activePayroll={...defaultPayroll,today:"2027-01-03",earned:1000,paid:1000,held:1000,reallocated:500,due:0,
   heldEvents:[{...before,amount:7500},{...after,amount:-6500}],
   payrollReallocations:[{...after,amount:500}],
   refunds:[{...after,earnedAt:before.occurredAt,held:1000,amount:11000,earnedReversed:6500}],
   payouts:[{...before,amount:500,method:"card"}]};
 const {salaryRoot}=fixture({activePayroll});
 const paid=()=>select(salaryRoot,"fp-person-summary-item")[1].children[1].textContent.replace(/\s/g,"");
 const setMonth=value=>{
   const period=select(salaryRoot,"fp-summary-period")[0];
   period.value=value;period.events.change[0]();
 };
 assert.equal(paid(),"-7000₽");
 assert.match(salaryRoot.textContent,/Во взаиморасчёты перенесено 500 ₽/);
 select(salaryRoot,"fp-subtab")[1].click();
 let rows=select(salaryRoot,"fp-ledger-row");
 assert.equal(rows.length,2);
 assert.match(rows[0].textContent,/Уменьшение выплаты из заказа.*\+6\s500 ₽/);
 assert.match(rows[1].textContent,/Перенесено во взаиморасчёты.*\+500 ₽/);
 setMonth("2026-12");
 assert.equal(paid(),"8000₽");
 rows=select(salaryRoot,"fp-ledger-row");
 assert.equal(rows.length,2);
 assert.match(rows[1].textContent,/Получено из заказа.*−7\s500 ₽/);
 setMonth("all");
 assert.equal(paid(),"1000₽");
 assert.equal(select(salaryRoot,"fp-ledger-row").length,4);
});
