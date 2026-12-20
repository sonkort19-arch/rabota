"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const {summary,prepare,allocate,comparison}=require("../modules/payment-income.js");

const order={
  id:"first",client:"lead",order_number:1,created_at:"2026-11-29T11:00:00Z",
  paid_at:"2026-11-30T21:00:00Z",paid:true,status:"Выполнен",verified:true,
  revenue:1100000,original_master:750000,original_helper:0,original_manager:25000,
  original_profit:325000,profit:325000,master:750000,helper:0,manager:25000
};
const ledger=(changes={})=>({
  role:"owner",user_id:"owner",as_of:"2026-12-20T15:00:00Z",
  clients:[{id:"lead",source:"avito",created_at:"2026-11-01T10:00:00Z"}],orders:[order],
  manager:[{order_id:order.id,amount:25000,at_time:order.paid_at}],expenses:[],...changes
});
const december=report=>summary(prepare(report),"2026-12-01","2026-12-31");

test("Profit is based on actual payment time in Moscow, including travel and manager once",()=>{
  const data=prepare(ledger());
  const nov=summary(data,"2026-11-01","2026-11-30");
  const dec=summary(data,"2026-12-01","2026-12-31");
  assert.deepEqual([nov.sales,nov.profit,nov.groups.get("avito").converted],[0,0,1]);
  assert.equal(dec.revenue,1100000);
  assert.equal(dec.profit,325000);
  assert.equal(dec.costs,775000);
  assert.equal(dec.groups.get("avito").contacts,0);
  assert.equal(dec.groups.get("avito").newProfit,325000);
  assert.equal(dec.groups.get("avito").repeatProfit,0);
  assert.equal(dec.perOrder.size,1);
});

test("Repeat customer stays with the first source, unlinked expenses remain separate",()=>{
  const report=ledger({
    orders:[{...order,id:"later",created_at:"2026-12-10",paid_at:"2026-12-15",source:"vk"},order],
    manager:[...ledger().manager,{order_id:"later",amount:25000,at_time:"2026-12-15"},
      {amount:10001,at_time:"2026-12-15"}],
    expenses:[
      {kind:"expense",order_id:"later",amount:10000,category:"Запчасти",at_time:"2026-12-16"},
      {kind:"expense",amount:25000,category:"Общие",at_time:"2026-12-01"},
      {kind:"withdraw",amount:100000,at_time:"2026-12-11"},
      {kind:"expense",source:"avito",months:3,amount:30001,at_time:"2026-12-11"}]
  });
  const result=december(report),group=result.groups.get("avito");
  assert.deepEqual([result.sales,group.paid,group.received,group.orders.size],[2,2,1,2]);
  assert.equal(result.groups.size,1);
  assert.deepEqual([group.newProfit,group.repeatProfit,group.ads,group.profit],[325000,315000,10001,629999]);
  assert.deepEqual([result.profit,result.withdrawn,result.retained],[594998,100000,494998]);
  assert.equal(result.profit,result.linked-result.ads-result.common);
  assert.equal(result.profit,result.revenue-result.costs);
  assert.equal(result.lines.get("expense:Запчасти").sum,-10000);
});

test("Costs per new contact and per paying person use people, not jobs",()=>{
  const result=december(ledger({
    clients:["lead","two","three"].map(id=>({id,source:"Авито",created_at:"2026-12-01"})),
    orders:[{...order,created_at:"2026-12-01"},
      {id:"next",client:"two",created_at:"2026-12-03",status:"В работе",paid:false}],
    expenses:[{kind:"expense",source:"avito",months:1,amount:10001,at_time:"2026-12-02"}]
  }));
  const g=result.groups.get("avito");
  assert.deepEqual([g.contacts,g.booked,g.converted,g.contactPrice,g.customerPrice],[3,2,1,3334,10001]);
});

test("Distribute ads to the kopeck across calendar months, no future spend",()=>{
  const parts=allocate(20002,"2026-12-15",3);
  assert.deepEqual(parts,[{day:"2026-12-15",amount:6668},{day:"2027-01-01",amount:6667},{day:"2027-02-01",amount:6667}]);
  for(let months=1;months<=60;months++){
    assert.equal(allocate(20002,"2026-12-15",months).reduce((s,p)=>s+p.amount,0),20002);
  }
  const ad={kind:"expense",source:"vk",months:3,amount:20002,at_time:"2026-12-15"};
  const report=ledger({expenses:[ad]});
  assert.equal(summary(prepare(report),"2026-12-15","2027-02-28").ads,6668);
  report.as_of="2027-02-20";
  assert.equal(summary(prepare(report),"2026-12-15","2027-02-28").ads,20002);
  const second=summary(prepare(report),"2027-01-01","2027-01-31");
  assert.deepEqual(second.groups.get("vk").expenses[0].allocation,{index:2,months:3,amount:20002});
  assert.equal(summary(prepare(report),"2026-12-01","2026-12-14").ads,0);
  assert.throws(()=>allocate(100,"2026-12-15",0));
});

test("Refund is dated separately and retained manager pay is never reversed twice",()=>{
  const at="2027-01-01";
  for(const retain of [true,false]){
    const refunded={...order,status:"Отменён",refunded_at:at,cancelled_at:at,
      profit:retain?-25000:0,master:0,manager:retain?25000:0};
    const report=ledger({as_of:at,orders:[refunded]});
    if(!retain)report.manager.push({order_id:order.id,amount:-25000,at_time:at});
    const data=prepare(report);
    const dec=summary(data,"2026-12-01","2026-12-31");
    const jan=summary(data,"2027-01-01","2027-01-31");
    assert.deepEqual([dec.profit,dec.revenue,dec.sales],[325000,1100000,1]);
    assert.deepEqual([jan.profit,jan.revenue,jan.refunds],[retain?-350000:-325000,-1100000,1100000]);
    assert.equal(jan.groups.get("avito").cancelled,1);
    assert.equal(dec.profit+jan.profit,refunded.profit);
  }
});

test("Correction manager delta and helper do not create a second receipt",()=>{
  const report=ledger({
    orders:[{...order,original_master:640000,original_helper:110000,original_manager:50000,original_profit:300000}],
    manager:[...ledger().manager,{order_id:order.id,amount:25000,at_time:"2026-12-10"}]
  });
  const result=december(report);
  assert.deepEqual([result.revenue,result.sales,result.profit,result.lines.get("helper").sum],[1100000,1,300000,-110000]);
});

test("Unverified payments need review, missing dates cannot be guessed, unknown sources stay distinct",()=>{
  const report=ledger({clients:[],orders:[
    {...order,client:null,verified:false,source:"unknown"},
    {...order,id:"legacy",paid_at:null,client:null},
    {id:"cancel",created_at:order.created_at,status:"Отменён"},
    {id:"new",created_at:"2026-12-03",source:"",paid:false,status:"В работе"}
  ],manager:[]});
  const data=prepare(report),result=december(report);
  assert.deepEqual([result.known,result.pending,result.profit,result.revenue,result.reviews.size],[false,true,0,1100000,1]);
  assert.deepEqual([data.undated.length,data.missingCancellation.length],[1,1]);
  assert.deepEqual([result.groups.get("unknown").paid,result.groups.get("").received],[1,1]);
});

test("Travel on cancelled orders, prior calendar months and exact custom windows",()=>{
  const result=december(ledger({orders:[{...order,paid:false,paid_at:null,revenue:null,cancelled_at:"2026-12-15",
    status:"Отменён",lost_trip:30000}],manager:[]}));
  assert.deepEqual([result.profit,result.sales,result.withdrawn],[-30000,0,0]);
  assert.deepEqual(comparison("2028-03-01","2028-03-31"),["2028-02-01","2028-02-29"]);
  assert.deepEqual(comparison("2027-01-01","2027-01-07"),["2026-12-25","2026-12-31"]);
});

test("Reject unauthorised, duplicate or fractional payloads",()=>{
  assert.throws(()=>prepare(ledger({role:"master"})));
  assert.throws(()=>prepare(ledger({orders:[order,order]})));
  assert.throws(()=>prepare(ledger({orders:[{...order,revenue:1.75}]})));
  assert.throws(()=>prepare(ledger({orders:[{...order,original_profit:325001}]})));
  assert.throws(()=>prepare(ledger({expenses:[{kind:"expense",at_time:order.paid_at,amount:-1}]})));
});
