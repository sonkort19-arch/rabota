"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {normalizePayrollSnapshot,calculateRecordedCashFlow}=require("../finance-model.js");
const {filterRows,financialSummary,companySummary}=require("../profit-report.js");
const sources=require("../order-field-report-model.js");

// The existing payroll and receipt RPC returns roubles. Only its new wallet
// projection carries integer kopeks. No live order identifiers are used.
const paidAt="2026-12-19T21:00:00Z";
const refundedAt="2027-01-03T08:30:00Z";
const kopeks=n=>Math.round(n*100);
function snapshot({receiver="master",price=10000,travel=1000,master=6500,fee=250,
  discount=0,cash=5000,advance=0,service="flush"}={}){
  const total=(kopeks(price)+kopeks(travel))/100;
  const order={id:"visit",serviceType:service,assignedUserId:"worker",price,travelAmount:travel,
    status:"Выполнен",completedAt:paidAt,paid:true,paidAt,paymentAmount:total};
  const link={order_id:order.id,service_type:service};
  const earned=master+travel,held=receiver==="master"?earned-advance:0,paid=held+advance;
  const payout=advance?[{id:"trip-out",payment_method:"cash",amount:advance,created_at:paidAt}]:[];
  const card=kopeks(total)-kopeks(cash);
  const payment={order_id:order.id,wallet:true,receiver,cash:kopeks(cash),card,held:kopeks(held),
    service:kopeks(price),travel:kopeks(travel),discount:kopeks(discount),master:kopeks(master),manager:kopeks(fee),
    refunded_by:null,refunded:0,refund_cash:0,refund_card:0,refund_master:0,refund_company:0,prepaid_travel:kopeks(advance)};
  const raw={version:3,state:"active",master_id:order.assignedUserId,activated_at:paidAt,earned,paid,held,
    payroll_reallocated:0,payroll_reallocations:[],held_events:held?[{id:"hold",order_id:order.id,
      master_id:order.assignedUserId,occurred_at:paidAt,amount:held}]:[],
    due:earned-paid,balance:earned-paid,overpaid:0,refunds:[],payouts:payout,holds:[],
    orders:[{...link,paid_amount:price,earned_amount:master,company_share:price-master,earned_at:paidAt}],
    travel_earned:travel,travel_events:travel?[{...link,id:"trip",delta:travel,occurred_at:paidAt}]:[],
    accounting_version:1,accounting_payouts:payout,accounting_refunds:[],
    accounting_receipts:[{...link,master_id:order.assignedUserId,amount:total,travel_amount:travel,
      payment_method:!cash?"card":!card?"cash":"mixed",paid_at:paidAt,occurred_at:paidAt}],
    manager_payroll_costs:fee?[{...link,id:"commission",amount:fee,occurred_at:paidAt}]:[],
    wallet_payments:[payment],wallet_totals:{cash:0,card:0,expenses:[]}};
  return {order,raw,payment};
}
function reports({order,raw},operations=[]){
  const payroll=normalizePayrollSnapshot(raw);
  const options={period:"all",orders:[order],operations,payroll,cashbookEntries:[]};
  const rows=filterRows([order],options);
  const cash=calculateRecordedCashFlow({payroll,operations});
  const source=sources.build([{id:order.id,status:order.status,created_at:paidAt,paid_at:paidAt,
    cancelled_at:order.status==="Отменён"?refundedAt:null,amount:order.paymentAmount}],{...options,owner:true});
  return {payroll,cash,row:rows[0],orders:financialSummary(rows),company:companySummary(rows,options),source:source.totals};
}

for(const receiver of ["master","company"]){
  test("one mixed receipt at the Moscow boundary, physically received by "+receiver,()=>{
    const {payroll,cash,row,orders,company,source}=reports(snapshot({receiver}));
    const atCompany=receiver==="company";
    assert.equal(payroll.earned,7500);
    assert.equal(payroll.held,atCompany?0:7500);
    assert.equal(payroll.orders[0].held,payroll.held);
    assert.equal(payroll.due,atCompany?7500:0);
    assert.equal(cash.payoutTotal,0);
    assert.equal(orders.paid,1);
    assert.equal(cash.receiptTotal,11000);
    assert.equal(cash.receipts[0].receiver,receiver);
    assert.deepEqual(cash.receiptByMethod,{cash:5000,card:6000,unknown:0});
    assert.deepEqual(cash.companyMovement,{cash:atCompany?5000:0,card:atCompany?6000:0,unknown:0,unconfirmed:0});
    assert.equal(cash.companyShare,3500);
    assert.equal(row.reportTravelEarned,1000);
    assert.equal(row.reportManagerSalary,250);
    assert.equal(company.managerPayrollIncluded,250);
    assert.equal(orders.salary,7750);
    assert.equal(orders.profit,3250);
    assert.equal(company.netProfit,3250);
    assert.equal(cash.companyProfit,3250);
    assert.equal(source.profit,3250);
  });
}
test("a transfer moves two till balances without creating income, payroll or margin",()=>{
  const data=snapshot({price:73000,travel:0,master:38000,fee:700});
  const before=reports(data);
  Object.assign(data.raw.wallet_totals,{cash:2000000,card:1500000});
  const after=reports(data);
  assert.deepEqual(after.cash.companyMovement,{cash:20000,card:15000,unknown:0,unconfirmed:0});
  assert.equal(after.cash.companyShare,35000);
  assert.equal(after.cash.recordedNet,before.cash.recordedNet);
  assert.equal(after.cash.companyProfit,before.cash.companyProfit);
  assert.deepEqual(after.orders,before.orders);
  assert.deepEqual(after.company,before.company);
  assert.deepEqual(after.source,before.source);
  assert.equal(after.payroll.paid,before.payroll.paid);
});
test("8 radiators less a discount and a prepaid trip enter the statements exactly once",()=>{
  const {payroll,cash,row,company,source}=reports(snapshot({price:14000,discount:2000,master:8500,advance:1000}));
  assert.equal(cash.receiptTotal,15000);
  assert.equal(cash.payoutTotal,1000);
  assert.equal(cash.companyMovement.cash,-1000);
  assert.equal(payroll.earned,9500);
  assert.equal(payroll.held,8500);
  assert.equal(payroll.due,0);
  assert.equal(row.reportManagerSalary,250);
  assert.equal(cash.companyShare,5500);
  assert.equal(cash.companyProfit,5250);
  assert.equal(company.netProfit,5250);
  assert.equal(source.profit,5250);
});
for(const [price,master,fee,net] of [
  [14999.99,9000,250,5749.99],[15000,9000,500,5500],
  [24999.99,14000,500,10499.99],[25000,14000,700,10300]
]){
  test("posted commission and odd kopeks at service price "+price,()=>{
    const {cash,company,orders,source}=reports(snapshot({price,master,fee,cash:5000.01}));
    assert.equal(cash.companyProfit,net);
    assert.equal(company.netProfit,net);
    assert.equal(orders.profit,net);
    assert.equal(source.profit,net);
    assert.equal(cash.receiptByMethod.cash,5000.01);
    assert.equal(kopeks(cash.receiptByMethod.card),kopeks(price)+100000-500001);
  });
}
test("travel-only and paid diagnostics use the earned amount posted by the server",()=>{
  for(const [price,master,fee] of [[0,0,0],[3000,1500,250]]){
    const {cash,payroll,company}=reports(snapshot({service:"diagnostic",price,master,fee,cash:0}));
    assert.equal(cash.companyShare,price-master);
    assert.equal(company.netProfit,price-master-fee);
    assert.equal(payroll.held,master+1000);
    assert.equal(payroll.due,0);
    assert.equal(cash.companyMovement.card,0);
  }
});
function refund(data,{payer,master,trip=false,keep=false}){
  const {order,payment,raw}=data,travel=order.travelAmount;
  order.status="Отменён";
  const record={order_id:order.id,service_type:"flush",amount:order.paymentAmount,travel_amount:travel,
    refunded_at:refundedAt,earned_at:paidAt,earned_reversed:payment.master/100};
  Object.assign(payment,{refunded_by:payer,refunded:kopeks(record.amount),refund_master:kopeks(master),
    refund_company:kopeks(record.amount)-kopeks(master),refund_cash:payment.cash,refund_card:payment.card,
    held:trip&&payment.receiver==="master"?kopeks(travel):0});
  if(!keep){
    raw.manager_payroll_costs.push({order_id:order.id,id:"cancel",amount:-payment.manager/100,occurred_at:refundedAt});
    payment.manager=0;
  }
  if(travel&&!trip)raw.travel_events.push({order_id:order.id,id:"cancel-trip",delta:-travel,occurred_at:refundedAt});
  const earned=trip?travel:0,paid=payment.held/100;
  if(raw.held!==paid)raw.held_events.push({id:"reverse",order_id:order.id,
    master_id:order.assignedUserId,occurred_at:refundedAt,amount:paid-raw.held});
  Object.assign(raw,{accounting_refunds:[record],refunds:[record],orders:[],earned,paid,held:paid,
    travel_earned:earned,due:earned-paid,balance:earned-paid});
  return data;
}
for(const payer of ["master","company"]){
  test("full refund by "+payer+" separates burden from physical withdrawal",()=>{
    for(const [master,expected] of [[6500,0],[5000,-1500],[10000,3500],[0,-6500],[6400.01,-99.99]]){
      const {payroll,cash,company,orders,source}=reports(refund(snapshot({travel:0}),{payer,master}));
      const out=payer==="company"?-5000:0;
      assert.deepEqual(cash.companyMovement,{cash:out,card:out,unknown:0,unconfirmed:0});
      assert.equal(payroll.refunds[0].refundedBy,payer);
      assert.equal(payroll.refunds[0].master,master);
      assert.equal(cash.netReceiptTotal,0);
      assert.deepEqual(cash.netReceiptByMethod,{cash:0,card:0,unknown:0});
      assert.equal(orders.revenue,0);
      assert.equal(orders.profit,expected);
      assert.equal(cash.companyProfit,expected);
      assert.equal(company.netProfit,expected);
      assert.equal(source.cancelledCount,1);
      assert.equal(source.revenue,0);
    }
  });
}
test("refund preserves an earned trip and a retained manager commission independently",()=>{
  for(const trip of [true,false])for(const keep of [true,false]){
    const {payroll,cash,orders,company}=reports(refund(snapshot(),{payer:"master",trip,master:trip?6500:7500,keep}));
    const net=(trip?-1000:0)+(keep?-250:0);
    assert.equal(cash.companyProfit,net);
    assert.equal(company.netProfit,net);
    assert.equal(orders.profit,net);
    assert.equal(payroll.held,trip?1000:0);
    assert.equal(payroll.due,0);
    assert.equal(cash.managerPayrollCost,keep?250:0);
  }
});
test("a linked expense uses the full purchase for cash and only company cost for profit",()=>{
  for(const payer of ["master","company"])for(const company of [0,100001,200001]){
    const data=snapshot();
    const expense={id:"item",amount:200001,company,master:200001-company,method:"card",payer,
      status:"confirmed",operation_id:company?"expense":null,created_at:paidAt};
    const operations=company?[{id:"expense",amount:company/100,kind:"expense",payment_method:"card",created_at:paidAt}]:[];
    const card=payer==="company"?-200001:0;
    Object.assign(data.raw.wallet_totals,{expenses:[expense],card});
    const result=reports(data,operations);
    assert.equal(kopeks(result.cash.companyMovement.card),card);
    assert.equal(kopeks(result.company.netProfit),325000-company);
    assert.equal(kopeks(result.cash.companyProfit),325000-company);
    expense.status="void";
    data.raw.wallet_totals.card=0;
    if(company)operations[0].voided_at=refundedAt;
    const reversed=reports(data,operations);
    assert.equal(reversed.cash.companyMovement.card,0);
    assert.equal(reversed.company.netProfit,3250);
    assert.equal(reversed.cash.companyProfit,3250);
  }
});
test("legacy and disputed receipts never turn into guessed available cash",()=>{
  const data=snapshot({cash:11000,receiver:"company"});
  data.raw.wallet_payments=[];
  assert.deepEqual(reports(data).cash.companyMovement,{cash:0,card:0,unknown:0,unconfirmed:1});
  data.raw.accounting_receipts[0].paid_at="2026-12-19T20:59:59.999Z";
  const old=reports(data);
  assert.equal(old.cash.companyMovement.unconfirmed,0);
  assert.equal(old.cash.receiptTotal,11000);
  assert.equal(old.row.reportManagerSalary,0);
  assert.equal(old.company.netProfit,3250);
});
test("reject a duplicate source and inconsistent, orphaned or fractional kopek projections",()=>{
  for(const override of [{cash:500001},{card:599999.5},{receiver:"unknown"},{order_id:"missing"},{held:-1}]){
    const data=snapshot();
    Object.assign(data.payment,override);
    assert.throws(()=>reports(data),/Сверьте/);
  }
  const data=snapshot();
  data.raw.wallet_payments.push({...data.payment});
  assert.throws(()=>reports(data),/Сверьте/);
  const returned=refund(snapshot(),{payer:"master",master:7500});
  returned.payment.refund_company++;
  assert.throws(()=>reports(returned),/Сверьте/);
});
test("an already issued payroll payout survives a refund and leaves no salary deduction",()=>{
  const data=refund(snapshot({receiver:"company",travel:0}),{payer:"master",master:6500});
  const payout={id:"salary",amount:6500,payment_method:"card",created_at:"2026-12-29T12:15:00Z"};
  data.raw.payouts=[payout];
  data.raw.accounting_payouts=[payout];
  data.raw.payroll_reallocated=6500;
  data.raw.payroll_reallocations=[{id:"shift",order_id:data.order.id,master_id:"worker",occurred_at:refundedAt,amount:6500}];
  const {payroll,cash}=reports(data);
  assert.equal(payroll.reallocated,6500);
  assert.equal(payroll.payrollReallocations[0].occurredAt,refundedAt);
  assert.equal(payroll.due,0);
  assert.equal(payroll.overpaid,0);
  assert.equal(cash.payoutTotal,6500);
  assert.deepEqual(cash.companyMovement,{cash:5000,card:-1500,unknown:0,unconfirmed:0});
  assert.equal(cash.companyProfit,0);
  data.raw.payroll_reallocations[0].amount=6499.99;
  assert.throws(()=>reports(data),/сверка/);
});

test("customer-held payroll reversals remain dated, scoped and balanced to the kopek",()=>{
  const data=refund(snapshot(),{payer:"company",master:6500,trip:true});
  assert.deepEqual(reports(data).payroll.heldEvents.map(entry=>[entry.occurredAt,entry.amount]),
    [[paidAt,7500],[refundedAt,-6500]]);
  for(const override of [{id:"hold"},{order_id:"missing"},{master_id:"different"},{amount:-6500.01}]){
    const altered=structuredClone(data);
    Object.assign(altered.raw.held_events[1],override);
    assert.throws(()=>reports(altered),/сверка/);
  }
});

test("an unresolved receipt and refund never create a one-sided company withdrawal",()=>{
  const data=refund(snapshot({travel:0,cash:10000,receiver:"company"}),{payer:"master",master:6500});
  data.raw.wallet_payments=[];
  assert.deepEqual(reports(data).cash.companyMovement,{cash:0,card:0,unknown:0,unconfirmed:1});
});
