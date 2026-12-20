"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const handler=require("../api/ai-chat.js");

const orders=[
 {id:"direct",name:"Тестовый клиент",phone:"79000000001",address:"Закрытый адрес",price:10000,
  status:"Выполнен",paid:true,master:"Рауль",assigned_user_id:"raul",payment_received_by:"company"},
 {id:"held",price:10000,status:"Выполнен",paid:true,master:"Рауль",assigned_user_id:"raul",payment_received_by:"master"},
 {id:"confirmed",price:12000,status:"Выполнен",paid:true,master:"Другой мастер",assigned_user_id:"other",payment_received_by:"master"},
 {id:"advance",price:4000,status:"Записан",paid:true,payment_received_by:"company",master:"__proto__"},
 {id:"cancelled",price:33000,status:"Отменён",paid:true,payment_received_by:"company"}
];
const operations=[
 {id:"expense",kind:"expense",amount:"600"},
 {id:"payout",kind:"raul_payout",master_user_id:"raul",amount:"2000"},
 {id:"duplicate-order-payout",kind:"timur_payout",master_user_id:"raul",order_id:"held",amount:"1500"},
 {id:"voided",kind:"expense",amount:"999",voided_at:"2026-10-01T10:00:00Z"}
];
const manualEntries=[
 {id:"extra-income",kind:"income",amount:"500",to_account:"cash"},
 {id:"extra-expense",kind:"expense",amount:"200",from_account:"account"},
 {id:"internal",kind:"transfer",amount:"700",from_account:"cash",to_account:"account"}
];
const accountingReceipts=[
 {order_id:"direct",master_id:"raul",amount:10000,payment_method:"cash"},
 {order_id:"held",master_id:"raul",amount:10000,payment_method:null},
 {order_id:"confirmed",master_id:"other",amount:12000,payment_method:"card"}
];
const payrollWithAccounting={
 version:3,state:"active",master_id:"raul",activated_at:"2026-11-24T20:00:00Z",accounting_version:1,
 earned:6500,paid:2000,due:4500,
 orders:[{order_id:"direct",paid_amount:10000,earned_amount:6500,company_share:3500,rule_version:3}],
 payouts:[{id:"private-payout",amount:2000,note:"Внутренняя пометка",kind:"raul_payout"}],
 holds:[{order_id:"held",order_number:112,payroll_on_hold:true,cash_on_hold:true,
   reason:"Приватные сведения сверки",earned_amount:6500,credited_amount:1000,
   linked_recorded_amount:2500,payment_amount:10000}],
 accounting_receipts:accountingReceipts,
 accounting_payouts:[
  {id:"private-payout",amount:2000,note:"Внутренняя пометка",payment_method:"cash"},
  {id:"private-held-payment",amount:1000,order_id:"held",note:"Вторая внутренняя пометка"}
 ]
};

function fixture(t,{authorized=true,payroll=payrollWithAccounting,payrollError=null,orderData=orders,proposal,override,
 settings={revision:0,instructions:"",allow_create:true,allow_move:true}}={}){
 const oldKey=process.env.OPENAI_API_KEY;
 process.env.OPENAI_API_KEY="isolated-fixture";
 t.after(()=>{
  if(oldKey===undefined)delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY=oldKey;
 });
 const calls=[];
 t.mock.method(globalThis,"fetch",async (input,options)=>{
  const url=new URL(input);
  const table=url.pathname.split("/").at(-1);
  calls.push({url,table,options});
  const intercepted=override?.(table,url,options);
  if(intercepted)return intercepted;
  if(url.hostname==="api.openai.com")return Response.json({output:proposal?[{
   type:"function_call",name:"prepare_order_action",arguments:JSON.stringify(proposal)
  }]:[{type:"message",role:"assistant",content:[{type:"output_text",text:"Итог проверен"}]}]});
  assert.equal(options.headers.Authorization,"Bearer synthetic-owner-token");
  assert.equal(options.method,undefined);
  const authMembership=table==="rabota_members"&&url.searchParams.has("role");
  if(table==="user")return Response.json({id:"fixture-owner"});
  if(authMembership)return Response.json(authorized?[{user_id:"fixture-owner"}]:[]);
  if(table==="rabota_ai_settings_snapshot")return Response.json(settings);
  if(table==="rabota_orders")return Response.json(orderData);
  if(table==="rabota_finance_operations")return Response.json([...operations,operations[0]]);
  if(table==="rabota_cashbook_entries")return Response.json(manualEntries);
  if(table==="rabota_payroll_snapshot_v3"){
   if(payrollError)return Response.json({code:payrollError.code},{status:payrollError.status});
   if(payroll)return Response.json(payroll);
   return Response.json({code:"PGRST202"},{status:404});
  }
  assert.fail("Unexpected fixture request: "+url);
 });
 const response={
  code:null, headers:{}, payload:null,
  setHeader(name,value){this.headers[name]=value;},
  status(code){this.code=code;return this;},
  json(payload){this.payload=payload;return this;}
 };
 const run=options=>handler({
  method:"POST",headers:{authorization:"Bearer synthetic-owner-token"},
  body:{messages:[{role:"user",content:"Итоговая касса и выплаты"}]},...options
 },response);
 return {calls,response,run};
}

function aiContext(fixture){
 const openai=fixture.calls.find(call=>call.url.hostname==="api.openai.com");
 assert.ok(openai);
 const request=JSON.parse(openai.options.body);
 const prompt=request.input[0].content;
 return {request,prompt,summary:JSON.parse(prompt.slice(prompt.indexOf("{")))};
}

test("AI uses full confirmed receipts and separates cash movements from company profit",async t=>{
 const f=fixture(t);
 await f.run();
 assert.equal(f.response.code,200);
 assert.equal(f.response.headers["Cache-Control"],"no-store");
 const {request,prompt,summary}=aiContext(f);
 const accounting=summary.accounting_rub;
 assert.equal(accounting.payroll_rule_version,3);
 assert.equal(accounting.raul_accrued,6500);
 assert.equal(accounting.raul_paid,2000);
 assert.equal(accounting.raul_due,4500);
 assert.equal(accounting.payroll_orders_under_review,1);
 assert.equal(accounting.orders_without_verified_company_share,1);
 assert.equal(accounting.completed_paid_order_receipts,32000);
 assert.equal(accounting.net_order_receipts,32000);
 assert.deepEqual(accounting.net_order_receipts_by_method,{cash:10000,card:12000,unknown:10000});
 assert.equal(accounting.payroll_payouts_recorded,3000,"includes a verified held payout and excludes the disputed duplicate");
 assert.equal(accounting.expenses_recorded,600);
 assert.equal(accounting.manual_income_recorded,500);
 assert.equal(accounting.manual_expense_recorded,200);
 assert.equal(accounting.net_recorded_movements,28700);
 assert.equal(accounting.company_share_before_expenses,15500);
 assert.equal(accounting.company_profit_after_expenses,14700);
 assert.equal(accounting.recorded_cash_balance,undefined);
 assert.equal(accounting.timur_due,undefined);
 assert.equal(summary.all_time.marked_paid_rub,36000,"an advance remains operational information only");
 assert.equal(Object.values(summary.by_master).reduce((total,master)=>total+master.paid_orders,0),
  summary.all_time.marked_paid_orders,"Cancelled orders do not count as paid in either view.");
 assert.match(summary.definitions.accounting,/учтённой прибылью/);
 assert.deepEqual(summary.order_examples,[]);
 assert.doesNotMatch(prompt,/79000000001|Закрытый адрес|Тестовый клиент|private-payout|private-held-payment|Внутренняя пометка|Приватные сведения сверки/);
 assert.equal(summary.by_master.__proto__.orders,1);
 assert.equal(Object.prototype.orders,undefined);
 assert.equal(request.store,false);
 assert.ok(!f.calls.some(call=>["rabota_cash_collections","rabota_cash_transfer_events"].includes(call.table)));
 assert.equal(f.calls.filter(call=>call.table==="rabota_members").length,1);
});

test("AI records a verified refund once even while the raw order has the original status",async t=>{
 const payroll={...payrollWithAccounting,earned:0,paid:0,due:0,orders:[],payouts:[],holds:[],
  accounting_receipts:[accountingReceipts[0],accountingReceipts[2]],accounting_payouts:[],
  refunds:[{order_id:"direct",amount:10000,refunded_at:"2026-11-25T20:00:00Z"}]};
 const f=fixture(t,{payroll});
 await f.run();
 assert.equal(f.response.code,200);
 const {summary}=aiContext(f);
 const accounting=summary.accounting_rub;
 assert.equal(accounting.completed_paid_order_receipts,22000);
 assert.equal(accounting.confirmed_refunds,10000);
 assert.equal(accounting.net_order_receipts,12000);
 assert.deepEqual(accounting.net_order_receipts_by_method,{cash:0,card:12000,unknown:0});
 assert.equal(accounting.net_recorded_movements,11700);
 assert.equal(accounting.company_share_before_expenses,12000);
 assert.equal(accounting.company_profit_after_expenses,11200);
 assert.equal(summary.all_time.marked_paid_rub,26000);
});

test("AI includes travel once in paid totals and excludes it from wash earnings and company share",async t=>{
 const payroll={...payrollWithAccounting,earned:7500,paid:2000,due:5500,balance:5500,overpaid:0,
  travel_earned:1000,travel_events:[{id:"road",order_id:"direct",order_number:123,delta:1000,
    occurred_at:"2026-11-25T16:00:00Z"}],holds:[],
  accounting_receipts:[{...accountingReceipts[0],amount:11000,travel_amount:1000}],
  accounting_payouts:[payrollWithAccounting.accounting_payouts[0]]};
 const f=fixture(t,{payroll,orderData:[{...orders[0],travel_amount:1000}]});
 await f.run({body:{messages:[{role:"user",content:"Покажи историю заказов и прибыль"}]}});
 assert.equal(f.response.code,200);
 const {summary}=aiContext(f);
 const accounting=summary.accounting_rub;
 assert.equal(accounting.net_order_receipts,11000);
 assert.equal(accounting.net_travel_receipts,1000);
 assert.equal(accounting.company_share_before_expenses,3500);
 assert.equal(accounting.company_profit_after_expenses,2700);
 assert.equal(accounting.raul_accrued,7500);
 assert.equal(accounting.raul_wash_accrued,6500);
 assert.equal(accounting.raul_travel_accrued,1000);
 assert.equal(accounting.raul_paid,2000);
 assert.equal(accounting.raul_balance,5500);
 assert.equal(summary.all_time.marked_paid_rub,11000);
 assert.equal(summary.all_time.marked_paid_travel_rub,1000);
 const [order]=summary.order_examples;
 assert.equal(order.wash_price_rub,10000);
 assert.equal(order.travel_rub,1000);
 assert.equal(order.customer_total_rub,11000);
});

test("owner AI separates diagnostic pay and includes the manager commission once",async t=>{
 const payroll={...payrollWithAccounting,earned:1500,paid:0,due:1500,payouts:[],holds:[],
  orders:[{order_id:"direct",service_type:"diagnostic",paid_amount:3000,earned_amount:1500,company_share:1500}],
  accounting_receipts:[{...accountingReceipts[0],service_type:"diagnostic",amount:3000}],accounting_payouts:[],
  manager_payroll_costs:[{id:"direct:order",order_id:"direct",amount:250,occurred_at:"2026-12-13T10:00:00Z"}]};
 const f=fixture(t,{payroll,orderData:[{...orders[0],service_type:"diagnostic",price:3000}]});
 await f.run({body:{messages:[{role:"user",content:"Покажи историю заказов и прибыль"}]}});
 assert.equal(f.response.code,200);
 const {summary}=aiContext(f);
 const [order]=summary.order_examples;
 assert.equal(order.service,"Диагностика");
 assert.equal(order.diagnostic_price_rub,3000);
 assert.equal(order.wash_price_rub,undefined);
 assert.equal(summary.accounting_rub.raul_wash_accrued,0);
 assert.equal(summary.accounting_rub.raul_diagnostic_accrued,1500);
 assert.equal(summary.accounting_rub.company_profit_after_expenses,1250-600-200);
});

test("AI order proposals keep explicit travel separate and reject invalid or move surcharges",async t=>{
 const proposal={action:"create",client_name:"Тест",date:"2026-12-18",time:"17:30",master:"Рауль",
  phone:"79000000000",price:10000,travel_amount:1000};
 await t.test("valid create",async subtest=>{
  const f=fixture(subtest,{proposal});
  await f.run();
  assert.equal(f.response.code,200);
  assert.equal(f.response.payload.proposal.price,10000);
  assert.equal(f.response.payload.proposal.travel_amount,1000);
  const {request}=aiContext(f);
  assert.match(request.instructions,/price означает только стоимость промывки/);
  assert.equal(request.tools[0].parameters.properties.travel_amount.minimum,0);
 });
 for(const [name,changes] of [["move",{action:"move"}],["extra decimals",{travel_amount:1.001}],
  ["negative",{travel_amount:-1}],["over the order limit",{price:10000000}]]){
  await t.test(name,async subtest=>{
   const f=fixture(subtest,{proposal:{...proposal,...changes}});
   await f.run();
   assert.equal(f.response.code,502);
   assert.match(f.response.payload.error,/дорогу/);
  });
 }
 for(const price of [-1,1000.001,"1000"])await t.test("invalid service price "+typeof price+" "+price,async subtest=>{
  const f=fixture(subtest,{proposal:{...proposal,price,travel_amount:null}});
  await f.run();
  assert.equal(f.response.code,502);
  assert.match(f.response.payload.error,/стоимость услуги/);
 });
});

test("AI uses owner instructions and accepts only proposals for configured actions",async t=>{
 const settings={revision:2,instructions:"Пиши короткими абзацами.",allow_create:false,allow_move:true};
 const proposal={action:"create",client_name:"Тест",date:"2026-12-18",time:"17:30",master:"Рауль",
  phone:"79000000000"};
 const f=fixture(t,{settings,proposal});
 await f.run();
 assert.equal(f.response.code,200);
 assert.equal(f.response.payload.proposal,undefined);
 assert.match(f.response.payload.reply,/отключено/);
 const {request}=aiContext(f);
 assert.match(request.instructions,/Пиши короткими абзацами/);
 assert.deepEqual(request.tools[0].parameters.properties.action.enum,["move"]);
});

test("AI analysis still works when order proposals are disabled",async t=>{
 const f=fixture(t,{settings:{revision:1,instructions:"",allow_create:false,allow_move:false}});
 await f.run();
 assert.equal(f.response.code,200);
 const {request}=aiContext(f);
 assert.equal(request.tools,undefined);
});

test("AI settings failures stop before retrieving CRM data or contacting the provider",async t=>{
 const f=fixture(t,{settings:{revision:0,allow_create:"true"}});
 await f.run();
 assert.equal(f.response.code,502);
 assert.deepEqual(f.calls.map(call=>call.table),["user","rabota_members","rabota_ai_settings_snapshot"]);
});

test("AI counts a single fully refunded order as zero paid orders globally and for its assigned master",async t=>{
 const payroll={...payrollWithAccounting,earned:0,paid:0,due:0,orders:[],payouts:[],holds:[],refunds:[],
  accounting_receipts:[accountingReceipts[2]],accounting_payouts:[],
  accounting_refunds:[{order_id:"confirmed",amount:12000,refunded_at:"2026-11-26T12:00:00Z"}]};
 const f=fixture(t,{payroll,orderData:[orders[2]]});
 await f.run();
 assert.equal(f.response.code,200);
 const {summary}=aiContext(f);
 assert.equal(summary.all_time.marked_paid_orders,0);
 assert.equal(summary.all_time.marked_paid_rub,0);
 assert.equal(summary.by_master["Другой мастер"].paid_orders,0);
 assert.equal(summary.accounting_rub.net_order_receipts,0);
});

test("AI applies customer refunds of other and unassigned masters to all accounting totals",async t=>{
 const unassigned={id:"unassigned",price:8000,status:"Выполнен",paid:true};
 const refundedAt="2026-11-26T12:00:00Z";
 const payroll={...payrollWithAccounting,refunds:[],
  accounting_receipts:[...accountingReceipts,{order_id:unassigned.id,master_id:null,amount:8000,payment_method:"cash"}],
  accounting_refunds:[{order_id:"confirmed",amount:12000,refunded_at:refundedAt},
    {order_id:unassigned.id,amount:8000,refunded_at:refundedAt}]};
 const f=fixture(t,{payroll,orderData:[...orders,unassigned]});
 await f.run();
 assert.equal(f.response.code,200);
 const {summary}=aiContext(f);
 const accounting=summary.accounting_rub;
 assert.equal(accounting.completed_paid_order_receipts,40000);
 assert.equal(accounting.confirmed_refunds,20000);
 assert.equal(accounting.net_order_receipts,20000);
 assert.deepEqual(accounting.net_order_receipts_by_method,{cash:10000,card:0,unknown:10000});
 assert.equal(accounting.net_recorded_movements,16700);
 assert.equal(accounting.company_share_before_expenses,3500);
 assert.equal(accounting.company_profit_after_expenses,2700);
 assert.equal(summary.all_time.marked_paid_rub,24000);
 assert.equal(summary.by_master["Другой мастер"].paid_orders,0);
 assert.equal(accounting.raul_accrued,6500);
});

test("before accounting activation the AI still sees orders with no invented ledger",async t=>{
 const oldSnapshot={...payrollWithAccounting};
 for(const key of ["accounting_version","accounting_receipts","accounting_payouts"])delete oldSnapshot[key];
 for(const [name,payroll] of [["missing RPC",null],["inactive",{version:3,state:"inactive"}],["older payroll",oldSnapshot]]){
  await t.test(name,async subtest=>{
   const f=fixture(subtest,{payroll});
   await f.run();
   assert.equal(f.response.code,200);
   const {summary}=aiContext(f);
   assert.equal(summary.accounting_rub,null);
   assert.equal(summary.all_time.orders,5);
   assert.ok(!f.calls.some(call=>["rabota_cash_collections","rabota_cash_transfer_events",
    "rabota_finance_operations","rabota_cashbook_entries"].includes(call.table)));
  });
 }
});

test("payroll authorization and malformed data fail closed before any provider call",async t=>{
 for(const options of [
  {payrollError:{code:"42501",status:403}},
  {payroll:{version:3,state:"active",orders:[]}},
  {payroll:{version:3,state:"not_applicable"}},
  {payroll:{...payrollWithAccounting,accounting_payouts:null}},
  {payroll:{...payrollWithAccounting,accounting_receipts:[accountingReceipts[0],accountingReceipts[0]]}},
  {payroll:{...payrollWithAccounting,accounting_refunds:[
    {order_id:"confirmed",amount:11000,refunded_at:"2026-11-26T12:00:00Z"}
  ]}}
 ])await t.test(JSON.stringify(options),async subtest=>{
  const f=fixture(subtest,options);
  await f.run();
  assert.equal(f.response.code,502);
  assert.ok(!f.calls.some(call=>call.url.hostname==="api.openai.com"));
 });
});

test("only a verified owner reaches the accounting data or provider",async t=>{
 const f=fixture(t,{authorized:false});
 await f.run();
 assert.equal(f.response.code,403);
 assert.deepEqual(f.calls.map(call=>call.table),["user","rabota_members"]);
 assert.equal(f.calls[1].url.searchParams.get("role"),"eq.owner");
 assert.equal(f.calls[1].url.searchParams.get("active"),"is.true");
});

test("malformed JSON returns a client error after the access backstop",async t=>{
 const f=fixture(t);
 await f.run({body:"{"});
 assert.equal(f.response.code,400);
 assert.deepEqual(f.calls.map(call=>call.table),["user","rabota_members"]);
});

test("AI distinguishes expired identity, missing membership and an unavailable access service",async t=>{
 const cases=[
  ["user",401,401],
  ["user",503,502],
  ["rabota_members",401,401],
  ["rabota_members",403,502],
  ["rabota_members",503,502]
 ];
 for(const [table,upstreamStatus,status] of cases)await t.test(table+" "+upstreamStatus,async subtest=>{
  const f=fixture(subtest,{override:stage=>stage===table?
   Response.json({message:"private upstream diagnostic"},{status:upstreamStatus}):null});
  await f.run();
  assert.equal(f.response.code,status);
  assert.doesNotMatch(f.response.payload.error,/private upstream diagnostic/);
  assert.deepEqual(f.calls.map(call=>call.table),table==="user"?["user"]:["user","rabota_members"]);
 });
});

test("AI requires an owner membership for the authenticated user",async t=>{
 const f=fixture(t,{override:table=>table==="rabota_members"?Response.json([{user_id:"different-user"}]):null});
 await f.run();
 assert.equal(f.response.code,403);
 assert.deepEqual(f.calls.map(call=>call.table),["user","rabota_members"]);
});

test("order detail queries preserve names without sending phone numbers and addresses from the database",async t=>{
 const f=fixture(t);
 await f.run({body:{messages:[{role:"user",content:"Покажи список заказов."}]}});
 assert.equal(f.response.code,200);
 const {summary,prompt}=aiContext(f);
 assert.equal(summary.order_examples[0].client,"Тестовый клиент");
 assert.doesNotMatch(prompt,/79000000001|Закрытый адрес/);
});

test("AI provider failures keep status distinctions without exposing diagnostics",async t=>{
 for(const [upstreamStatus,status] of [[400,502],[401,503],[429,429],[503,502]])await t.test(String(upstreamStatus),async subtest=>{
  const f=fixture(subtest,{override:table=>table==="responses"?
   Response.json({error:{message:"private provider diagnostic"}},{status:upstreamStatus}):null});
  await f.run();
  assert.equal(f.response.code,status);
  assert.doesNotMatch(f.response.payload.error,/private provider diagnostic/);
 });
 await t.test("invalid response",async subtest=>{
  const f=fixture(subtest,{override:table=>table==="responses"?Response.json({output:"invalid"}):null});
  await f.run();
  assert.equal(f.response.code,502);
 });
});

test("all pages share the Supabase deadline and a timed-out snapshot never reaches OpenAI",async t=>{
 const deadline = new AbortController();
 const nativeTimeout = AbortSignal.timeout;
 t.mock.method(AbortSignal,"timeout",milliseconds=>
  milliseconds===25000?deadline.signal:nativeTimeout(milliseconds));
 const f=fixture(t,{override(table,url){
  if(table!=="rabota_orders")return null;
  assert.equal(url.searchParams.get("offset"),"0");
  deadline.abort(new DOMException("snapshot timed out","TimeoutError"));
  return Response.json(Array(500).fill(orders[0]));
 }});
 await f.run();
 assert.equal(f.response.code,504);
 assert.equal(f.calls.filter(call=>call.table==="rabota_orders").length,1);
 assert.ok(!f.calls.some(call=>call.table==="responses"));
 assert.ok(f.calls.every(call=>call.options.signal.aborted));
});

const employeeHeaders={authorization:"Bearer synthetic-owner-token","x-rabota-access":"employee"};
const employeeProfile={user_id:"employee",role:"manager",revision:4,rights:{"ai.enabled":true,"ai.chat":true}};

test("delegated AI sends only the conversation and intersects action permissions with business settings",async t=>{
 const f=fixture(t,{
  settings:{revision:1,instructions:"private workflow",allow_create:true,allow_move:true},
  proposal:{action:"create",client_name:"QA",date:"2027-01-02",time:"11:00"},
  override:table=>table==="rabota_access_v1"?Response.json(employeeProfile):null
 });
 await f.run({headers:employeeHeaders});
 assert.equal(f.response.code,200);
 assert.equal(f.response.payload.proposal,undefined);
 assert.match(f.response.payload.reply,/отключено/);
 assert.deepEqual(f.calls.map(x=>x.table),["rabota_access_v1","rabota_ai_settings_snapshot","responses","rabota_access_v1"]);
 const {request,summary}=aiContext(f);
 assert.deepEqual(Object.keys(summary).sort(),["now","scope","timezone"]);
 assert.equal(request.tools,undefined);
 assert.doesNotMatch(JSON.stringify(request),/private workflow|accounting_rub|private-payout/);
});

test("delegated AI rejects a stale, incomplete or unauthorized employee profile",async t=>{
 for(const [name,profile] of [
  ["missing",{}],["owner",{...employeeProfile,role:"owner"}],
  ["malformed revision",{...employeeProfile,revision:"4"}],
  ["view only",{...employeeProfile,rights:{"ai.enabled":true}}],
  ["disabled",{...employeeProfile,rights:{"ai.enabled":false,"ai.chat":true}}]
 ]){
  await t.test(name,async subtest=>{
   const f=fixture(subtest,{override:table=>table==="rabota_access_v1"?Response.json(profile):null});
   await f.run({headers:employeeHeaders});
   assert.equal(f.response.code,403);
   assert.deepEqual(f.calls.map(x=>x.table),["rabota_access_v1"]);
  });
 }
 await t.test("revocation while awaiting the provider",async subtest=>{
  let revision=4;
  const f=fixture(subtest,{override:table=>table==="rabota_access_v1"?
   Response.json({...employeeProfile,revision:revision++}):null});
  await f.run({headers:employeeHeaders});
  assert.equal(f.response.code,403);
  assert.equal(f.response.payload.reply,undefined);
 });
});
