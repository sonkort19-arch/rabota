"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {orderCustomerTotal,payableOrderTotal}=require("../order-model.js");
const {normalizePayrollSnapshot,masterPayroll,calculateRecordedCashFlow,fullyPaidAmount}=require("../finance-model.js");
const {filterRows,financialSummary,companySummary,csvFor}=require("../profit-report.js");
const sources=require("../order-field-report-model.js");

const date="2026-12-13T10:00:00Z";
const master={version:3,state:"active",master_id:"primary",activated_at:date,earned:0,paid:0,due:0,
  orders:[],payouts:[],refunds:[],holds:[],travel_events:[],travel_earned:0,balance:0,overpaid:0};
const visit={order_id:"visit",service_type:"diagnostic"};

// Model server confirmations, not the current pricing policy. The last case also
// exercises a different revision and fractional amounts persisted by PostgreSQL.
const cases=[
  [3000,0,3000,1500,250,1250],
  [3000,1000,4000,2500,250,1250],
  [0,0,0,0,0,0],
  [0,1000,1000,1000,0,0],
  [2000,500,2500,1500,250,750],
  [1000.01,5000,6000.01,5400,175.25,424.76]
];
function fixture([price,travelAmount,total,earned,fee],secondary=false){
  const masterId=secondary?"secondary":"primary";
  const order={id:visit.order_id,serviceType:visit.service_type,assignedUserId:masterId,price,travelAmount,
    status:"Выполнен",completedAt:date,paid:total>0,paymentAmount:total||null};
  const travel_events=travelAmount?[{id:"trip",order_id:order.id,delta:travelAmount,occurred_at:date}]:[];
  const servicePay=earned-travelAmount;
  const employee={...master,master_id:masterId,earned,due:earned,balance:earned,travel_earned:travelAmount,travel_events,
    orders:total?[{...visit,paid_amount:price,earned_amount:servicePay,company_share:price-servicePay,
      earned_at:date,rule_version:"diagnostic-1"}]:[]};
  const raw={...(secondary?master:employee),additional_masters:secondary?[employee]:[],accounting_version:1,
    accounting_receipts:total?[{...visit,master_id:masterId,amount:total,travel_amount:travelAmount,payment_method:"cash"}]:[],
    accounting_refunds:[],accounting_payouts:[],
    manager_payroll_costs:fee?[{...visit,id:"visit:order",amount:fee,occurred_at:date}]:[]};
  return {order,raw};
}

for(const example of cases){
  const [price,travel,total,earned,fee,net]=example;
  test("diagnostic report, customer, payroll, cash and sources agree for "+price+" + "+travel,()=>{
    for(const secondary of [false,true]){
      const {order,raw}=fixture(example,secondary);
      const payroll=normalizePayrollSnapshot(raw);
      const cash=calculateRecordedCashFlow({payroll});
      const options={payroll,period:"all",operations:[],cashbookEntries:[],orders:[order]};
      const rows=filterRows([order],options);
      const [row]=rows;
      assert.equal(orderCustomerTotal(order),total);
      assert.equal(payableOrderTotal(order),total||null);
      assert.equal(fullyPaidAmount(order),total||null);
      assert.equal(masterPayroll(payroll,order.assignedUserId).due,earned);
      assert.equal(masterPayroll(payroll,"unknown"),null);
      assert.equal(cash.companyProfit,net);
      assert.equal(cash.recordedNet,total);
      assert.equal(cash.managerPayrollCost,fee);
      assert.equal(cash.travelAccrual,travel);
      assert.equal(cash.unverifiedMarginCount,0);
      assert.equal(row.reportNetProfit,net);
      assert.equal(row.reportSalary+row.reportTravelEarned,earned);
      assert.equal(row.reportManagerSalary,fee);
      assert.equal(row.reportCalculated,true);
      assert.equal(financialSummary(rows).salary,earned+fee);
      assert.equal(financialSummary(rows).paid,total?1:0);
      assert.equal(companySummary(rows,options).managerPayrollCost,fee);
      assert.equal(companySummary(rows,options).netProfit,net);
      assert.equal(sources.build([{id:order.id,status:order.status,created_at:date,
        paid_at:total?date:null,amount:total||null}],{...options,owner:true}).totals.profit,net);
      assert.match(csvFor(rows),/Диагностика/);
      assert.equal(filterRows([order],{...options,status:"unpaid"}).length,0);
      if(!total){
        assert.match(csvFor(rows),/Бесплатно/);
        assert.doesNotMatch(csvFor(rows),/Не оплачено|Оплата подтверждена/);
        assert.equal(cash.receipts.length,0);
      }
    }
  });
}

test("owner overview separates employee balances, legacy washes and the monthly guarantee",()=>{
  const {order,raw}=fixture(cases[1],true);
  raw.orders=[{order_id:"old",paid_amount:10000,earned_amount:6500,company_share:3500}];
  raw.earned=raw.due=raw.balance=6500;
  raw.accounting_receipts.push({order_id:"old",amount:10000,master_id:master.master_id});
  raw.manager_payroll_costs.push({id:"old:order",order_id:"old",amount:500,occurred_at:date},
    {id:"minimum",amount:100,occurred_at:date});
  raw.accounting_payouts=[{id:"paid",amount:250}];
  const payroll=normalizePayrollSnapshot(raw);
  const legacy={id:"old",price:10000,paid:true,paymentAmount:10000,status:"Выполнен"};
  const options={payroll,operations:[],cashbookEntries:[],orders:[order,legacy]};
  const cash=calculateRecordedCashFlow({payroll});
  const rows=filterRows(options.orders,options);
  assert.equal(masterPayroll(payroll).due,6500);
  assert.equal(masterPayroll(payroll,"secondary").due,2500);
  assert.equal(rows.find(row=>row.id==="old").reportNetProfit,3500);
  assert.match(csvFor(rows),/Цена услуги/);
  assert.match(csvFor(rows.filter(row=>row.id==="old")),/Цена промывки/);
  assert.equal(cash.recordedNet,13750);
  assert.equal(cash.companyProfit,4150);
  assert.equal(companySummary(rows,options).netProfit,cash.companyProfit);
  assert.throws(()=>normalizePayrollSnapshot({...raw,additional_masters:[...raw.additional_masters,...raw.additional_masters]}),/повторный/);
  assert.throws(()=>normalizePayrollSnapshot({...raw,manager_payroll_costs:[...raw.manager_payroll_costs,...raw.manager_payroll_costs]}),/начисление/);
});

test("diagnostic refund reverses both service earnings and retains actual travel once",()=>{
  const {order,raw}=fixture(cases[1],true);
  const refund={...visit,amount:4000,travel_amount:1000,refunded_at:date,earned_reversed:1500};
  Object.assign(raw.additional_masters[0],{orders:[],earned:1000,due:1000,balance:1000,refunds:[refund]});
  raw.accounting_refunds=[refund];
  raw.manager_payroll_costs.push({...visit,id:"visit:refund",amount:-250,occurred_at:date});
  const payroll=normalizePayrollSnapshot(raw);
  const [row]=filterRows([order],{payroll});
  const cash=calculateRecordedCashFlow({payroll});
  assert.equal(row.reportManagerSalary,0);
  assert.equal(row.reportNetProfit,-1000);
  assert.equal(cash.companyProfit,-1000);
  assert.equal(cash.recordedNet,0);
});

test("missing payroll for a secondary master's paid diagnostic keeps the margin unverified",()=>{
  const {order,raw}=fixture(cases[0],true);
  const payroll=normalizePayrollSnapshot({...raw,additional_masters:[]});
  assert.equal(filterRows([order],{payroll})[0].reportCalculated,false);
  assert.equal(calculateRecordedCashFlow({payroll}).unverifiedMarginCount,1);
});
