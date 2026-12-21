/* CRM «Работа»: учёт подтверждённых поступлений, выплат и прочих расходов.
 * Поступления и начисления подтверждает сервер. Записи и права контролируют RPC.
 */
"use strict";
(function(root){
  const services=root?.__rdOrderServices??
    (typeof require==="function"?require("./order-model.js").orderServices:null);
  const serviceInfo=row=>row.service_type?{serviceType:row.service_type}:{};
  const money=amount=>Number(amount||0).toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽";
  const sumBy=(rows,fn)=>rows.reduce((total,row)=>total+Number(fn(row)||0),0);
  const roundMoney=value=>Math.round((Number(value)+Number.EPSILON)*100)/100;
  function monetaryValue(value){
    if(typeof value!=="number"&&(typeof value!=="string"||!value.trim()))return null;
    const number=Number(value);
    return Number.isFinite(number)&&Number.isSafeInteger(Math.round(number*100))?roundMoney(number):null;
  }
  function fullyPaidAmount(order){
    if(order?.paid!==true||order.status!=="Выполнен")return null;
    const price=monetaryValue(order.price);
    const travel=monetaryValue(order.travelAmount??0);
    const payment=monetaryValue(order.paymentAmount);
    return price!==null&&price>=0&&travel!==null&&travel>=0&&payment>0&&
      payment===roundMoney(price+travel)?payment:null;
  }
  // Reference formula for legacy washing tests. Production payroll comes from
  // the saved per-order allocation, including any later policy revisions.
  function payrollSplitV3(actualPaid){
    const payment=monetaryValue(actualPaid);
    if(!(payment>0))return null;
    const cents=Math.round(payment*100);
    const raulCents=Math.round(cents/2)+150000;
    return {gross:payment,raul:raulCents/100,company:(cents-raulCents)/100};
  }
  function normalizeAccounting(snapshot){
    const hasRefunds=Object.hasOwn(snapshot,"accounting_refunds");
    if(snapshot.accounting_version==null){
      if(snapshot.accounting_receipts!=null||snapshot.accounting_payouts!=null||hasRefunds)
        throw Error("Сервер вернул учётные операции без версии расчёта.");
      return {};
    }
    if(snapshot.accounting_version!==1)
      throw Error("Неизвестная версия учёта поступлений.");
    const receiptsRaw=snapshot.accounting_receipts,payoutsRaw=snapshot.accounting_payouts;
    if(receiptsRaw==null&&payoutsRaw==null&&!hasRefunds)return {accountingVersion:1};
    if(!Array.isArray(receiptsRaw)||(payoutsRaw!=null&&!Array.isArray(payoutsRaw)))
      throw Error("Сервер вернул неполный журнал учёта.");
    const receiptByOrder=new Map();
    const receipts=receiptsRaw.map(row=>{
      const {order_id:orderId,master_id:masterId,payment_method:method,paid_at:paidAt,occurred_at:occurredAt}=row??{};
      const amount=monetaryValue(row?.amount);
      const travelAmount=Object.hasOwn(row??{},"travel_amount")?monetaryValue(row.travel_amount):undefined;
      if(typeof orderId!=="string"||!orderId||receiptByOrder.has(orderId)||amount===null||amount<=0||
         travelAmount===null||travelAmount<0||travelAmount>amount||
         !Object.hasOwn(row??{},"master_id")||
         (masterId!=null&&(typeof masterId!=="string"||!masterId)))
        throw Error("Сервер вернул неверную запись поступления.");
      const receipt={orderId,masterId:masterId??null,amount,method:method??null,paidAt:paidAt??null,occurredAt:occurredAt??null,
        ...serviceInfo(row)};
      if(travelAmount!==undefined)receipt.travelAmount=travelAmount;
      receiptByOrder.set(orderId,receipt);
      return receipt;
    });
    const payoutIds=new Set();
    const payouts=payoutsRaw?.map(row=>{
      const {id,order_id:orderId,payment_method:method,created_at:occurredAt,note}=row??{};
      const amount=monetaryValue(row?.amount);
      if(typeof id!=="string"||!id||payoutIds.has(id)||amount===null||amount<=0)
        throw Error("Сервер вернул неверную запись учтённой выплаты.");
      payoutIds.add(id);
      return {id,orderId:orderId??null,amount,method:method??null,occurredAt:occurredAt??null,note:note??""};
    })??null;
    const accounting={version:1,receipts,payouts};
    if(Object.hasOwn(snapshot,"manager_payroll_costs")){
      if(!Array.isArray(snapshot.manager_payroll_costs))throw Error("Не удалось проверить начисления менеджеров.");
      const ids=new Set();
      accounting.managerCosts=snapshot.manager_payroll_costs.map(row=>{
        const amount=monetaryValue(row?.amount);
        if(typeof row?.id!=="string"||!row.id||ids.has(row.id)||amount===null||!payrollDate(row.occurred_at))
          throw Error("Сервер вернул неверное начисление менеджера.");
        ids.add(row.id);
        return {id:row.id,amount,occurredAt:row.occurred_at,...serviceInfo(row),
          ...(row.order_id?{orderId:row.order_id}:{})};
      });
    }
    if(hasRefunds){
      if(!Array.isArray(snapshot.accounting_refunds))
        throw Error("Сервер вернул неверный список учтённых возвратов.");
      const orderIds=new Set();
      accounting.refunds=snapshot.accounting_refunds.map(row=>{
        const {order_id:orderId,refunded_at:occurredAt}=row??{};
        const amount=monetaryValue(row?.amount);
        const travelAmount=Object.hasOwn(row??{},"travel_amount")?monetaryValue(row.travel_amount):undefined;
        if(typeof orderId!=="string"||!orderId||orderIds.has(orderId)||amount===null||amount<=0||
           travelAmount===null||travelAmount<0||travelAmount>amount||
           typeof occurredAt!=="string"||!Number.isFinite(Date.parse(occurredAt)))
          throw Error("Сервер вернул неверную запись учтённого возврата.");
        const receipt=receiptByOrder.get(orderId);
        if(receipt?.amount!==amount||(receipt?.travelAmount??0)!==(travelAmount??0))
          throw Error("Сервер вернул возврат без соответствующего поступления.");
        orderIds.add(orderId);
        return travelAmount===undefined?{orderId,amount,occurredAt}:{orderId,amount,occurredAt,travelAmount};
      });
    }
    return {accountingVersion:1,accounting};
  }
  function normalizeTravelPayroll(snapshot,earned,paid,due){
    const fields=["travel_events","travel_earned","balance","overpaid"];
    if(!fields.some(field=>Object.hasOwn(snapshot,field))){
      if(roundMoney(earned-paid)!==due)throw Error("Сервер вернул неверную сумму зарплаты.");
      return {};
    }
    const travelEarned=monetaryValue(snapshot.travel_earned);
    const balance=monetaryValue(snapshot.balance),overpaid=monetaryValue(snapshot.overpaid);
    if(!Array.isArray(snapshot.travel_events)||travelEarned===null||travelEarned<0||travelEarned>earned||
       balance===null||overpaid===null||balance!==roundMoney(earned-paid)||
       due!==Math.max(0,balance)||overpaid!==Math.max(0,-balance))
      throw Error("Сервер вернул неверную сумму зарплаты с доплатой за дорогу.");
    const ids=new Set();
    const travelHistory=snapshot.travel_events.map(row=>{
      const {id,order_id:orderId,order_number:orderNumber,occurred_at:occurredAt}=row??{};
      const delta=monetaryValue(row?.delta);
      if(typeof id!=="string"||!id||ids.has(id)||typeof orderId!=="string"||!orderId||
         delta===null||delta===0||typeof occurredAt!=="string"||!Number.isFinite(Date.parse(occurredAt))||
         orderNumber!=null&&(!Number.isSafeInteger(orderNumber)||orderNumber<=0))
        throw Error("Сервер вернул неверное начисление за дорогу.");
      ids.add(id);
      return {id,orderId,orderNumber:orderNumber??null,delta,occurredAt};
    });
    if(roundMoney(sumBy(travelHistory,row=>row.delta))!==travelEarned)
      throw Error("Сервер вернул несогласованный итог начислений за дорогу.");
    return {travelHistory,travelEarned,baseEarned:roundMoney(earned-travelEarned),balance,overpaid};
  }
  // Associate a payment with one existing accounting receipt. Separate amounts
  // kept from the customer from payouts that moved money out of a company till.
  function attachSettlements(snapshot,payroll){
    if(snapshot.held!==undefined){
      payroll.held=monetaryValue(snapshot.held);
      payroll.reallocated=monetaryValue(snapshot.payroll_reallocated??0);
      if(payroll.held===null||payroll.held<0||payroll.reallocated===null||payroll.reallocated<0)
        throw Error("Не удалось проверить удержанные начисления.");
    }
    const rows=snapshot.wallet_payments,totals=snapshot.wallet_totals;
    if(rows===undefined&&totals===undefined)return;
    const invalid=()=>{throw Error("Сверьте получателя, возврат и разбивку оплаты по кассам.");};
    const cents=n=>Number.isSafeInteger(n)&&n>=0;
    if(!Array.isArray(rows))invalid();
    const account=payroll.accounting;
    const index=items=>new Map((items??[]).map(item=>[item.orderId,item]));
    const receipts=index(account?.receipts),refunds=index(account?.refunds);
    const wages=index([...(payroll.orders??[]),...(payroll.refunds??[])]);
    const used=new Set();
    for(const entry of rows){
      const {order_id:id,cash,card,receiver,held}=entry;
      if(!id||used.has(id)||!cents(cash)||!cents(card)||!["company","master"].includes(receiver))invalid();
      if(payroll.state==="active"?!cents(held):held!==undefined)invalid();
      used.add(id);
      const wage=wages.get(id);
      if(wage)wage.held=held/100;
      const receipt=receipts.get(id);
      if(!receipt){
        if(totals)invalid();
        continue; // An employee can have payroll without an order history.
      }
      if(cash+card!==Math.round(receipt.amount*100)||
         receipt.method!==(cash===0?"card":card===0?"cash":"mixed"))invalid();
      Object.assign(receipt,{cash:cash/100,card:card/100,receiver,wallet:entry.wallet===true});
      const refund=refunds.get(id);
      if(!totals||!refund){
        if(totals&&entry.refunded)invalid();
        continue;
      }
      const {refunded,refund_cash,refund_card,refund_master,refund_company,refunded_by}=entry;
      if(![refund_cash,refund_card,refund_master,refund_company].every(cents)||
         refunded!==cash+card||refund_cash+refund_card!==refunded||refund_master+refund_company!==refunded||
         !["company","master"].includes(refunded_by))invalid();
      const split={refundedBy:refunded_by,master:refund_master/100,company:refund_company/100};
      if(wage)Object.assign(wage,split);
      Object.assign(refund,split,{cash:refund_cash/100,card:refund_card/100});
      if(entry.wallet){
        if(!cents(entry.master)||!cents(entry.travel))invalid();
        // A taken trip remains a separate uncovered cost in the profit model.
        refund.marginAdjustment=(refund_master-entry.master-entry.travel)/100;
      }
    }
    if(totals){
      if(!Number.isSafeInteger(totals.cash)||!Number.isSafeInteger(totals.card)||!Array.isArray(totals.expenses))invalid();
      account.settlement={cash:totals.cash,card:totals.card,expenses:totals.expenses};
    }
  }

  function physicalCash(account,refunds,expenses,manual){
    if(!account.settlement)return {};
    const {settlement,receipts,payouts}=account;
    const start=Date.parse("2026-12-20T00:00:00+03:00");
    const balances={cash:settlement.cash,card:settlement.card,unknown:0};
    const linked=new Set(settlement.expenses.map(e=>e.operation_id).filter(Boolean));
    const post=(key,amount)=>{balances[key==="cash"||key==="card"?key:"unknown"]+=Math.round(amount*100);};
    function move(row,sign){
      if(row.cash!==undefined){post("cash",sign*row.cash);post("card",sign*row.card);}
      else post(row.method,sign*row.amount);
    }
    // Historical book receipts remain in recordedNet. No assumption about an
    // opening cash/card split, or who held a disputed legacy receipt.
    const disputed=new Set();
    for(const row of receipts){
      if(!(Date.parse(row.paidAt)>=start)||row.receiver==="master")continue;
      if(!row.receiver){disputed.add(row.orderId);continue;}
      move(row,1);
    }
    for(const row of refunds)
      if(Date.parse(row.occurredAt)>=start&&row.refundedBy!=="master"&&!disputed.has(row.orderId))move(row,-1);
    for(const row of payouts)
      if(Date.parse(row.occurredAt)>=start)move(row,-1);
    for(const row of expenses)
      if(!row.voidedAt&&!linked.has(row.id)&&Date.parse(row.occurredAt)>=start)move(row,-1);
    for(const row of manual){
      if(!(Date.parse(row.occurredAt)>=start))continue;
      if(row.kind!=="income")post(row.from,-row.amount);
      if(row.kind!=="expense")post(row.to,row.amount);
    }
    return {companyMovement:{cash:balances.cash/100,card:balances.card/100,unknown:balances.unknown/100,unconfirmed:disputed.size}};
  }
  function normalizePayrollSnapshot(snapshot){
    const {version,state}=snapshot??{};
    if(version!==3||!["active","inactive","not_applicable"].includes(state))
      throw Error("Неизвестный формат расчётов зарплаты.");
    const accounting=normalizeAccounting(snapshot);
    if(state!=="active"){
      const projection={version,state,...accounting};
      if(snapshot.wallet_payments!==undefined){
        if(!projection.accounting||snapshot.wallet_totals!==undefined||snapshot.held!==undefined)
          throw Error("Сервер вернул неверную проекцию поступлений.");
        attachSettlements(snapshot,projection);
      }
      return projection;
    }
    const receipts=accounting.accounting?.receipts;
    const byOrder=receipts&&new Map(receipts.map(row=>[row.orderId,row]));
    const payroll={...normalizeMaster(snapshot,byOrder),...accounting};
    attachSettlements(snapshot,payroll);
    if(snapshot.additional_masters===undefined)return payroll;
    if(!Array.isArray(snapshot.additional_masters)||!accounting.accounting?.payouts)
      throw Error("Сервер вернул неполные данные мастеров.");
    if(!snapshot.additional_masters.length)return payroll;
    // Keep individual balances separate. Company reports use one combined ledger.
    const additional=snapshot.additional_masters.map(row=>normalizeMaster(row,byOrder));
    const masters=[payroll,...additional];
    if(new Set(masters.map(row=>row.masterId)).size!==masters.length)
      throw Error("Сервер вернул повторный расчёт мастера.");
    const combined=key=>masters.flatMap(master=>master[key]??[]);
    const team={orders:combined("orders"),holds:combined("holds"),refunds:combined("refunds"),
      travelHistory:combined("travelHistory"),travelEarned:roundMoney(sumBy(masters,row=>row.travelEarned))};
    for(const rows of [team.travelHistory,combined("payouts")]){
      if(new Set(rows.map(row=>row.id)).size!==rows.length)
        throw Error("Сервер вернул повторную операцию мастера.");
    }
    return {...payroll,additionalMasters:additional,team};
  }
  function masterPayroll(payroll,employeeId){
    if(!employeeId||employeeId===payroll?.masterId)return payroll;
    return payroll?.additionalMasters?.find(item=>item.masterId===employeeId)??null;
  }
  const payrollDate=value=>typeof value==="string"&&Number.isFinite(Date.parse(value));
  const payrollDay=value=>payrollDate(value)&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value).toISOString().slice(0,10)===value;
  function exactMoney(value){
    const amount=monetaryValue(value);
    return amount===Number(value)?amount:null;
  }
  // The opening credit is included in paid, never in the cash ledger.
  function payrollOpening(data){
    if(data.opening_paid===undefined&&data.opening_day===undefined)return {};
    const amount=exactMoney(data.opening_paid),occurredAt=data.opening_day;
    if(amount===0&&occurredAt===null)return {};
    if(amount===null||amount<0||!payrollDay(occurredAt))
      throw Error("Сервер вернул неверную начальную сверку зарплаты.");
    return amount?{opening:{amount,occurredAt}}:{};
  }
  // Only the extended snapshot carries these events. A correction can post
  // a negative amount in a later month. Never merge it into the original day.
  function settlementEvents(snapshot,orderIds,refundedIds,payouts){
    const credit=payrollOpening(snapshot);
    const noEvents=snapshot.held_events===undefined&&snapshot.payroll_reallocations===undefined;
    if(noEvents&&snapshot.opening_paid===undefined)return {};
    const invalid=()=>{throw Error("Не сходятся удержания и выплаты сотрудника. Нужна сверка.");};
    function cents(value){
      const amount=exactMoney(value);
      if(amount===null)invalid();
      return Math.round(amount*100);
    }
    function history(rows,expected){
      if(!Array.isArray(rows)||expected<0)invalid();
      const ids=new Set();
      let total=0;
      const events=rows.map(row=>{
        const {id,order_id:orderId,master_id:masterId,occurred_at:occurredAt}=row??{};
        const delta=cents(row?.amount);
        if(!delta||typeof id!=="string"||!id||ids.has(id)||masterId!==snapshot.master_id||
           (!orderIds.has(orderId)&&!refundedIds.has(orderId))||
           typeof occurredAt!=="string"||!Number.isFinite(Date.parse(occurredAt)))invalid();
        ids.add(id);
        total+=delta;
        if(!Number.isSafeInteger(total))invalid();
        return {id,orderId,occurredAt,amount:delta/100};
      });
      if(total!==expected)invalid();
      return events;
    }
    const held=cents(snapshot.held),reallocated=cents(snapshot.payroll_reallocated);
    const issued=payouts.reduce((sum,row)=>sum+cents(row.amount),0);
    const total=issued+cents(credit.opening?.amount??0)+held-reallocated,paid=cents(snapshot.paid);
    if(!Number.isSafeInteger(issued)||!Number.isSafeInteger(total)||held<0||reallocated<0)invalid();
    // A personal statement restricted to selected tills omits both event
    // lists and payouts from other tills. Only a lower bound is observable.
    if(noEvents&&snapshot.payroll_projection){
      if(total>paid)invalid();
      return credit;
    }
    if(total!==paid)invalid();
    return {...credit,held:held/100,reallocated:reallocated/100,
      heldEvents:history(snapshot.held_events,held),
      payrollReallocations:history(snapshot.payroll_reallocations,reallocated)};
  }
  function normalizeMaster(snapshot,receiptsByOrder){
    const {version,state,master_id:masterId,activated_at:activatedAt,payroll_projection:scope}=snapshot??{};
    if(version!==3||state!=="active"||typeof masterId!=="string"||!masterId||typeof activatedAt!=="string"||!activatedAt||
       !Array.isArray(snapshot.orders)||!Array.isArray(snapshot.payouts))
      throw Error("Сервер вернул неполный расчёт зарплаты.");
    // Staff statements include the employee's accruals. Only a separate
    // receipt grant includes customer amounts. Keep owner validation strict.
    const personal=scope!==undefined,hideReceipts=scope==="salary_only";
    if(personal&&(!["salary_only","salary_receipts"].includes(scope)||hideReceipts===Boolean(receiptsByOrder)||
       ["wallet_totals","accounting_payouts","additional_masters","manager_payroll_costs"].some(k=>Object.hasOwn(snapshot,k))))
      throw Error("Сервер вернул неверную область расчёта зарплаты.");
    const earned=monetaryValue(snapshot.earned),paid=monetaryValue(snapshot.paid),due=monetaryValue(snapshot.due);
    if(earned===null||paid===null||due===null||earned<0||paid<0)
      throw Error("Сервер вернул неверную сумму зарплаты.");
    const travel=normalizeTravelPayroll(snapshot,earned,paid,due);
    const orderIds=new Set();
    const orders=snapshot.orders.map(row=>{
      const {order_id:orderId,earned_at:earnedAt,rule_version:ruleVersion}=row??{};
      const orderEarned=monetaryValue(row?.earned_amount);
      const actualPaid=monetaryValue(row?.paid_amount);
      const companyShare=monetaryValue(row?.company_share);
      if(typeof orderId!=="string"||!orderId||orderIds.has(orderId)||
         orderEarned===null||orderEarned<0||
         (hideReceipts?Object.hasOwn(row,"paid_amount"):actualPaid===null||actualPaid<0)||
         (personal?Object.hasOwn(row,"company_share"):companyShare===null))
        throw Error("Сервер вернул неверное начисление по заказу.");
      orderIds.add(orderId);
      return {orderId,earned:orderEarned,actualPaid,companyShare,earnedAt:earnedAt??null,ruleVersion:ruleVersion??null,
        ...serviceInfo(row)};
    });
    const payoutIds=new Set();
    const payouts=snapshot.payouts.map(row=>{
      const {id,order_id:orderId,created_at:occurredAt,payment_method:method,note,kind}=row??{};
      const amount=exactMoney(row?.amount);
      if(typeof id!=="string"||!id||payoutIds.has(id)||amount===null||amount<=0)
        throw Error("Сервер вернул неверную запись выплаты.");
      payoutIds.add(id);
      const entry={id,orderId:orderId??null,amount,occurredAt:occurredAt??null,method:method??null,note:note??"",kind:kind??null};
      if(row.recorded_amount!==undefined||row.held_amount!==undefined){
        const recorded=monetaryValue(row.recorded_amount),held=monetaryValue(row.held_amount);
        if(recorded===null||held===null||held<0||roundMoney(amount+held)>recorded)
          throw Error("Сервер вернул неверную сумму выплаты на сверке.");
        Object.assign(entry,{recorded,held});
      }
      return entry;
    });
    if(snapshot.refunds!==undefined&&!Array.isArray(snapshot.refunds))
      throw Error("Сервер вернул неверный список возвратов.");
    const refundedIds=new Set();
    const refunds=(snapshot.refunds??[]).map(row=>{
      const {order_id:orderId,refunded_at:occurredAt,earned_at:earnedAt}=row??{};
      const amount=monetaryValue(row?.amount);
      const earnedReversed=monetaryValue(row?.earned_reversed);
      if(typeof orderId!=="string"||!orderId||refundedIds.has(orderId)||orderIds.has(orderId)||
         (hideReceipts?Object.hasOwn(row,"amount"):amount===null||amount<=0)||typeof occurredAt!=="string"||!occurredAt||
         (row?.earned_reversed!==undefined&&(earnedReversed===null||earnedReversed<0))||
         (earnedAt!=null&&typeof earnedAt!=="string"))
        throw Error("Сервер вернул неверную запись возврата.");
      refundedIds.add(orderId);
      return {orderId,amount,occurredAt,earnedReversed,earnedAt:earnedAt??null};
    });
    if(snapshot.holds!==undefined&&!Array.isArray(snapshot.holds))
      throw Error("Сервер вернул неверный список операций на сверке.");
    const heldIds=new Set();
    const holds=(snapshot.holds??[]).map(row=>{
      const {order_id:orderId,order_number:orderNumber,payroll_on_hold:payrollOnHold,
        cash_on_hold:cashOnHold,reason}=row??{};
      const heldEarned=monetaryValue(row?.earned_amount),credited=monetaryValue(row?.credited_amount);
      const linkedRecorded=monetaryValue(row?.linked_recorded_amount),paymentAmount=monetaryValue(row?.payment_amount);
      if(typeof orderId!=="string"||!orderId||heldIds.has(orderId)||refundedIds.has(orderId)||
         typeof payrollOnHold!=="boolean"||typeof cashOnHold!=="boolean"||!(payrollOnHold||cashOnHold)||
         typeof reason!=="string"||!reason.trim()||
         (payrollOnHold&&(orderIds.has(orderId)||[heldEarned,credited,linkedRecorded].some(n=>n===null||n<0)||credited>heldEarned))||
         (hideReceipts&&(cashOnHold||Object.hasOwn(row,"payment_amount")))||
         (cashOnHold&&(paymentAmount===null||paymentAmount<=0)))
        throw Error("Сервер вернул неверную запись на сверке.");
      heldIds.add(orderId);
      return {orderId,orderNumber:orderNumber??null,payrollOnHold,cashOnHold,reason,
        earned:heldEarned,credited,linkedRecorded,paymentAmount};
    });
    if(receiptsByOrder){
      for(const refund of refunds)
        if(receiptsByOrder.get(refund.orderId)?.amount!==refund.amount)
          throw Error("Сервер вернул возврат без соответствующего поступления.");
      for(const order of orders){
        const receipt=receiptsByOrder.get(order.orderId);
        if(!receipt||roundMoney(receipt.amount-(receipt.travelAmount??0))!==order.actualPaid||receipt.masterId!==masterId)
          throw Error("Сервер вернул начисление без соответствующего поступления.");
      }
    }
    return {version,state,masterId,activatedAt,earned,paid,due,orders,payouts,refunds,holds,...travel,
      ...settlementEvents(snapshot,orderIds,refundedIds,payouts),
      ...(snapshot.master_name?{masterName:snapshot.master_name}:{})};
  }
  async function readPayrollSnapshot(dbRequest){
    let snapshot;
    try{snapshot=await dbRequest("rpc/rabota_payroll_snapshot_v3","GET");}
    catch(error){
      if(error?.code==="PGRST202"||(error?.code==="42883"&&
        /function\s+(?:(?:public|"public")\.)?"?rabota_payroll_snapshot_v3"?\(\)\s+does not exist/i.test(
          error.upstreamMessage||error.message||"")))return null;
      throw error;
    }
    return normalizePayrollSnapshot(snapshot);
  }
  const isEmployeeId=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
  async function readStaffPayroll(dbRequest,employeeId,{history=false,signal}={}){
    if(!isEmployeeId(employeeId))throw Error("Некорректный сотрудник.");
    const id=employeeId.toLowerCase();
    const data=await dbRequest("rpc/rabota_staff_payroll_v1","POST",
      {p_member_id:id,p_history:history},{signal});
    if(data?.employee_id!==id||typeof data.employee_name!=="string"||!data.employee_name.trim()||
       typeof data.active_master!=="boolean"||!Object.hasOwn(data,"terms"))
      throw Error("Не удалось проверить данные зарплаты сотрудника.");
    let terms=null;
    if(data.terms!==null){
      const {rate_percent:rate,bonus,activated_at:activatedAt}=data.terms;
      if(typeof rate!=="number"||!Number.isFinite(rate)||rate<0||rate>100||
         monetaryValue(bonus)===null||bonus<0||!payrollDate(activatedAt))
        throw Error("Сервер вернул неверные условия начисления.");
      terms={ratePercent:rate,bonus:monetaryValue(bonus),activatedAt,
        ...(data.terms.diagnostic===true?{diagnostic:true}:{})};
    }
    let payouts=[];
    if(history&&!terms){
      if(!Array.isArray(data.payouts))throw Error("Сервер вернул неполную историю выплат.");
      const ids=new Set();
      payouts=data.payouts.map(row=>{
        const {id,created_at:occurredAt,payment_method:method,note,voided_at:voidedAt}=row??{};
        const amount=monetaryValue(row?.amount);
        if(!isEmployeeId(id)||ids.has(id)||!(amount>0)||!payrollDate(occurredAt)||
           (voidedAt!==null&&!payrollDate(voidedAt))||(note!==null&&typeof note!=="string"))
          throw Error("Сервер вернул неверную запись выплаты.");
        ids.add(id);
        return {id,amount,occurredAt,method,note,voidedAt};
      });
    }
    return {employeeId:id,employeeName:data.employee_name,activeMaster:data.active_master,terms,payouts,
      ...(data.employee_role?{employeeRole:data.employee_role}:{})};
  }
  function formatStaffPayrollTerms(terms){
    if(!terms)return "Условия начисления в CRM не настроены.";
    const rate=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2}).format(terms.ratePercent);
    if(terms.diagnostic)return rate+"% от стоимости диагностики. Дорога учитывается отдельно.";
    return rate+"% от подтверждённой оплаты промывки и "+money(terms.bonus)+" за заказ. Дорога учитывается отдельно.";
  }
  const managerDefaults=Object.freeze({revision:0,threshold1:15000,threshold2:25000,fee1:250,fee2:500,fee3:700,minimum:15000,first_day:20});
  function normalizeManagerPayroll(data,expectedId,actorId,owner=false){
    if(!data||typeof data.employee_id!=="string"||data.employee_id!==expectedId||
       typeof data.employee_name!=="string"||!data.employee_name.trim()||typeof data.configured!=="boolean")
      throw Error("Не удалось проверить сотрудника.");
    const base={managerPayroll:true,employeeId:expectedId,actorId,employeeName:data.employee_name,configured:data.configured};
    if(!data.configured)return {...base,active:false,ready:true,canPay:false,managerTerms:{...managerDefaults}};
    const t=data.terms??{};
    if(!Number.isSafeInteger(t.revision)||t.revision<1||!Number.isInteger(t.first_day)||t.first_day<1||t.first_day>28||
       ["threshold1","threshold2","fee1","fee2","fee3","minimum"].some(k=>monetaryValue(t[k])===null||t[k]<0)||
       !(t.threshold1>0&&t.threshold2>t.threshold1)||!/^\d{4}-\d{2}-\d{2}$/.test(data.today??"")||
       !Array.isArray(data.accruals)||!Array.isArray(data.payouts)||!Array.isArray(data.months))
      throw Error("Сервер вернул неверные условия оплаты.");
    const credit=payrollOpening(data);
    const ids=new Set(),paidIds=new Set(),months=new Set();
    const accruals=data.accruals.map(row=>{
      const amount=exactMoney(row?.amount),gross=monetaryValue(row?.gross);
      const hidden=row?.hidden===true;
      if(typeof row?.id!=="string"||!row.id||ids.has(row.id)||amount===null||
        (hidden&&(owner||actorId!==expectedId||!/^hidden:\d+$/.test(row.id)||row.kind==="minimum"||
          row.order_id!=null||row.order_number!=null||row.service_type!=null||row.gross!=null))||
        (row.fixed!==undefined&&(row.fixed!==true||row.kind!=="minimum"))||
        !["order","refund","minimum"].includes(row.kind)||!payrollDate(row.occurred_at)||
        (row.kind==="refund"?amount>0:amount<0)||
        (!hidden&&row.kind!=="minimum"&&(!(gross>0)||!Number.isInteger(row.order_number)||row.order_number<=0)))
        throw Error("Сервер вернул неверное начисление менеджера.");
      ids.add(row.id);
      return {orderId:row.order_id??null,reference:row.order_number==null?"":"№"+String(row.order_number).padStart(5,"0"),
        kind:row.kind,earned:amount,actualPaid:gross,earnedAt:row.occurred_at,...(row.fixed?{fixed:true}:{}),
        ...(hidden?{hidden:true}:{}),...(row.kind==="minimum"&&row.id.startsWith("guarantee:")?{guarantee:true}:{}),...serviceInfo(row)};
    });
    const payouts=data.payouts.map(row=>{
      const amount=exactMoney(row?.amount);
      if(typeof row?.id!=="string"||!row.id||paidIds.has(row.id)||!(amount>0)||
        !payrollDate(row.occurred_at)||!["cash","card"].includes(row.method)||typeof row.note!=="string")
        throw Error("Сервер вернул неверную выплату менеджера.");
      paidIds.add(row.id);
      return {id:row.id,amount,method:row.method,occurredAt:row.occurred_at,note:row.note};
    });
    const managerMonths=data.months.map(row=>{
      const minimum=monetaryValue(row?.minimum),earned=monetaryValue(row?.earned),topup=monetaryValue(row?.topup);
      const fixed=exactMoney(row?.fixed);
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(row?.month??"")||months.has(row.month)||
        minimum===null||minimum<0||earned===null||topup===null||topup!==Math.max(0,roundMoney(minimum-earned))||
        typeof row.closed!=="boolean"||!Number.isInteger(row.first_day)||row.first_day<1||row.first_day>28)
        throw Error("Сервер вернул неверный расчёт месяца.");
      months.add(row.month);
      if(row.fixed!=null||row.work_from!=null){
        if(fixed===null||fixed!==earned||fixed!==minimum||topup!==0||
          !payrollDay(row.work_from)||!row.work_from.startsWith(row.month+"-"))
          throw Error("Сервер вернул неверную фиксированную оплату за месяц.");
      }
      if(row.guarantee!=null&&(minimum!==exactMoney(row.guarantee)||fixed!==null||
        !Number.isInteger(row.unpaid_days)||row.unpaid_days<0||row.unpaid_days>31||
        typeof row.daily!=="boolean"))throw Error("Проверьте расчёт гарантии.");
      return {month:row.month,minimum,earned,topup,closed:row.closed,firstDay:row.first_day,
        ...(row.guarantee!=null?{guarantee:minimum,daily:row.daily,unpaid:row.unpaid_days}:{}),
        ...(fixed!==null?{fixed,workFrom:row.work_from}:{})};
    });
    const fixedMonths=managerMonths.filter(row=>row.fixed!=null),fixedEntries=accruals.filter(row=>row.fixed);
    if(fixedMonths.length!==fixedEntries.length||fixedMonths.length>1||fixedMonths[0]?.fixed!==fixedEntries[0]?.earned)
      throw Error("Не сходится фиксированная оплата менеджера.");
    const earned=exactMoney(data.earned),paid=exactMoney(data.paid),due=exactMoney(data.due),overpaid=exactMoney(data.overpaid);
    const credited=payouts.reduce((sum,row)=>sum+Math.round(row.amount*100),Math.round((credit.opening?.amount??0)*100));
    const restricted=!owner&&actorId===expectedId&&data.restricted===true;
    if(earned===null||paid===null||due===null||overpaid===null||earned!==roundMoney(sumBy(accruals,row=>row.earned))||
       !Number.isSafeInteger(credited)||(restricted?Math.round(paid*100)<credited:Math.round(paid*100)!==credited)||
       due!==Math.max(0,roundMoney(earned-paid))||
       overpaid!==Math.max(0,roundMoney(paid-earned)))throw Error("Баланс зарплаты менеджера не сходится.");
    return {...base,...credit,active:true,ready:true,canPay:owner,earned,paid,due,overpaid,accruals,payouts,
      managerTerms:{...t},managerMonths,today:data.today};
  }
  async function readManagerPayroll(request,employeeId,actorId,{owner=false,signal}={}){
    const data=await request("rpc/rabota_manager_payroll_v1","POST",{p_member:owner?employeeId:null},{signal});
    return normalizeManagerPayroll(data,employeeId,actorId,owner);
  }
  async function saveManagerPayroll(request,employeeId,actorId,{revision,values,requestId,signal}){
    const data=await request("rpc/rabota_manager_payroll_save_v1","POST",
      {p_member:employeeId,p_revision:revision,p_values:values,p_request:requestId},{signal});
    return normalizeManagerPayroll(data,employeeId,actorId,true);
  }
  function calculateRecordedCashFlow({payroll,operations=[],manualEntries=[]}){
    const account=payroll?.accounting;
    if(payroll?.state!=="active"||account?.version!==1||!Array.isArray(account.payouts))return null;
    const {receipts,payouts}=account;
    const receiptByOrder=new Map(receipts.map(row=>[row.orderId,row]));
    const ledger=payroll.team??payroll;
    const payrollByOrder=new Map(ledger.orders.map(row=>[row.orderId,row]));
    const heldOrders=new Set(ledger.holds.filter(row=>row.payrollOnHold).map(row=>row.orderId));
    const refunds=(account.refunds??ledger.refunds).map(refund=>{
      const receipt=receiptByOrder.get(refund.orderId);
      return {...refund,method:receipt.method,
        ...(receipt.travelAmount!==undefined?{travelAmount:receipt.travelAmount}:{})};
    });
    const refundedOrders=new Set(refunds.map(row=>row.orderId));
    const receiptByMethod={cash:0,card:0,unknown:0},refundByMethod={cash:0,card:0,unknown:0};
    const method=row=>row.method==="cash"||row.method==="card"?row.method:"unknown";
    function addSplit(target,row){
      if(row.cash!==undefined){
        target.cash=roundMoney(target.cash+row.cash);
        target.card=roundMoney(target.card+row.card);
      }else target[method(row)]=roundMoney(target[method(row)]+row.amount);
    }
    for(const row of receipts)addSplit(receiptByMethod,row);
    for(const row of refunds)addSplit(refundByMethod,row);
    const netReceiptByMethod={
      cash:roundMoney(receiptByMethod.cash-refundByMethod.cash),
      card:roundMoney(receiptByMethod.card-refundByMethod.card),
      unknown:roundMoney(receiptByMethod.unknown-refundByMethod.unknown)
    };
    const orderShares=[];
    for(const receipt of receipts){
      if(refundedOrders.has(receipt.orderId))continue;
      const projection=payrollByOrder.get(receipt.orderId);
      const serviceAmount=roundMoney(receipt.amount-(receipt.travelAmount??0));
      const requiresPayroll=receipt.masterId===payroll.masterId||services?.isDiagnostic(receipt);
      const companyShare=heldOrders.has(receipt.orderId)?null:
        projection?.companyShare??(requiresPayroll?null:serviceAmount);
      orderShares.push({orderId:receipt.orderId,companyShare,
        payrollCost:companyShare===null?null:roundMoney(serviceAmount-companyShare)});
    }
    const expenses=[];
    for(const row of new Map(operations.map(operation=>[operation.id,operation])).values()){
      if(row.kind!=="expense")continue;
      const amount=monetaryValue(row.amount);
      if(!row.id||amount===null||amount<=0)throw Error("Некорректная запись расхода.");
      expenses.push({id:row.id,amount,method:row.payment_method??null,occurredAt:row.created_at??null,
        voidedAt:row.voided_at??null,note:row.note??""});
    }
    let manualIncome=0,manualExpense=0;
    const manual=[];
    for(const row of new Map(manualEntries.map(entry=>[entry.id,entry])).values()){
      const amount=monetaryValue(row.amount);
      if(!row.id||amount===null||amount<=0||!["income","expense","transfer"].includes(row.kind))
        throw Error("Некорректная запись учётной кассы.");
      manual.push({id:row.id,kind:row.kind,amount,from:row.from_account??null,to:row.to_account??null,
        occurredAt:row.created_at??null,note:row.note??""});
      if(row.kind==="income")manualIncome=roundMoney(manualIncome+amount);
      if(row.kind==="expense")manualExpense=roundMoney(manualExpense+amount);
    }
    const receiptTotal=roundMoney(sumBy(receipts,row=>row.amount));
    const refundTotal=roundMoney(sumBy(refunds,row=>row.amount));
    const netReceiptTotal=roundMoney(receiptTotal-refundTotal);
    const payoutTotal=roundMoney(sumBy(payouts,row=>row.amount));
    const expenseTotal=roundMoney(sumBy(expenses,row=>row.voidedAt?0:row.amount));
    const companyShare=roundMoney(sumBy(orderShares,row=>row.companyShare));
    const managerPayrollCost=roundMoney(sumBy(account.managerCosts??[],row=>row.amount));
    const unverifiedMarginCount=orderShares.filter(row=>row.companyShare===null).length;
    const travelReceiptTotal=roundMoney(sumBy(receipts,row=>row.travelAmount));
    const travelRefundTotal=roundMoney(sumBy(refunds,row=>row.travelAmount));
    const netTravelReceiptTotal=roundMoney(travelReceiptTotal-travelRefundTotal);
    const travelAccrual=ledger.travelEarned??0;
    const uncoveredTravel=Math.max(0,roundMoney(travelAccrual-netTravelReceiptTotal));
    const refundAdjustment=roundMoney(sumBy(refunds,row=>row.marginAdjustment===undefined?0:
      row.marginAdjustment+sumBy(ledger.travelHistory??[],e=>e.orderId===row.orderId?e.delta:0)));
    return {
      ...physicalCash(account,refunds,expenses,manual),
      receipts,refunds,payouts,expenses,manualEntries:manual,orderShares,
      receiptTotal,refundTotal,netReceiptTotal,receiptByMethod,netReceiptByMethod,payoutTotal,expenseTotal,
      manualIncome,manualExpense,recordedNet:roundMoney(netReceiptTotal+manualIncome-payoutTotal-expenseTotal-manualExpense),
      travelReceiptTotal,travelRefundTotal,netTravelReceiptTotal,travelAccrual,uncoveredTravel,
      companyShare,companyProfit:roundMoney(companyShare+refundAdjustment-expenseTotal-manualExpense-uncoveredTravel-managerPayrollCost),
      ...(account.managerCosts?{managerPayrollCost}:{}),
      unverifiedMarginCount
    };
  }
  // A confirmed write invalidates old reads. Readers share one request and
  // follow it with one new read if the data changed while it was in flight.
  function createFinanceReader({load,onUpdate=()=>{},equal=Object.is,now=Date.now}){
    let value=null,error=null,updatedAt=null,revision=0,account=0,sequence=0,dirty=false,request=null;
    function state(){
      const message=error?.message||"";
      return {
        value,revision,updatedAt,ready:value!==null,
        loading:value===null&&!error,refreshing:value!==null&&request!==null,
        stale:dirty||Boolean(value!==null&&error),
        error:value===null?message:"",refreshError:message
      };
    }
    function invalidate(){
      sequence++;
      dirty=true;
      onUpdate(state(),"invalidate");
    }
    function reset(){
      account++;
      revision++;
      request=null;value=null;error=null;updatedAt=null;dirty=false;sequence=0;
    }
    function refresh({maxAge=0}={}){
      if(request)return request;
      if(value!==null&&!dirty&&!error&&updatedAt!==null&&now()-updatedAt<maxAge)
        return Promise.resolve(value);
      const readerAccount=account;
      request=Promise.resolve().then(async()=>{
        try {
          while(readerAccount===account){
            const attempt=sequence;
            const isCurrent=()=>readerAccount===account&&attempt===sequence;
            try{
              const next=await load({fresh:dirty,isCurrent});
              if(!isCurrent())continue;
              if(next==null)throw Error("Не удалось получить финансовые данные.");
              if(value===null||!equal(value,next)){value=next;revision++;}
              updatedAt=now();dirty=false;error=null;
            }catch(reason){
              if(!isCurrent())continue;
              error=reason instanceof Error?reason:new Error(String(reason));
              if([401,403].includes(error.status)||error.code==="42501"){
                if(value!==null)revision++;
                value=null;updatedAt=null;
              }
            }
            return value;
          }
          return null;
        }finally{
          if(readerAccount===account){
            request=null;
            onUpdate(state(),"settle");
          }
        }
      });
      onUpdate(state(),"start");
      return request;
    }
    return {state,refresh,invalidate,reset};
  }
  function createFinanceModel(deps){
    if(!deps||typeof deps.dbRequest!=="function"||
       typeof deps.getRole!=="function"||
       typeof deps.getUserId!=="function"||typeof deps.nextGeneration!=="function"||
       typeof deps.isCurrentGeneration!=="function")
      throw new TypeError("Неверные зависимости финансового модуля");
    let operationsRead=null;
    let operationsGeneration=0;
    function resetOperations(){
      operationsGeneration++;
      operationsRead=null;
    }
    async function readLedger(table,{isCurrent,readError,invalidRow,limitError}){
      const pageSize=1000,maxRows=100000;
      const rows=new Map();
      for(let offset=0;offset<=maxRows;offset+=pageSize){
        if(!isCurrent())return null;
        const limit=offset===maxRows?1:pageSize;
        const page=await deps.dbRequest(
          table+"?select=*&order=created_at.desc,id.desc&limit="+limit+"&offset="+offset,"GET");
        if(!isCurrent())return null;
        if(!Array.isArray(page)||page.length>limit)throw Error(readError);
        if(offset===maxRows&&page.length)throw Error(limitError);
        for(const row of page){
          if(typeof row?.id!=="string"||!row.id)throw Error(invalidRow);
          rows.set(row.id,row);
        }
        if(page.length<limit)return [...rows.values()];
      }
    }
    function readCashbook({isCurrent}){
      return readLedger("rabota_cashbook_entries",{
        isCurrent,readError:"Не удалось загрузить движения денег.",
        invalidRow:"Сервер вернул неверную запись кассы.",
        limitError:"История кассы превышает лимит загрузки."
      });
    }
    function readOperations({fresh=false}={}){
      const role=deps.getRole(),userId=deps.getUserId();
      if(role!=="owner"&&role!=="master")
        return Promise.reject(new Error("Финансовые операции недоступны."));
      const previous=operationsRead?.role===role&&operationsRead.userId===userId?operationsRead:null;
      if(!fresh&&previous)return previous.promise;
      const generation=operationsGeneration;
      const read={role,userId,promise:null};
      read.promise=(async()=>{
        if(previous)await previous.promise.catch(()=>{});
        if(generation!==operationsGeneration)
          throw new Error("Аккаунт изменился во время загрузки операций.");
        const rows=await readLedger("rabota_finance_operations",{
          isCurrent:()=>generation===operationsGeneration,
          readError:"Не удалось загрузить финансовые операции",
          invalidRow:"Сервер вернул неверную финансовую операцию.",
          limitError:"История финансовых операций превышает лимит загрузки."
        });
        if(rows===null)throw new Error("Аккаунт изменился во время загрузки операций.");
        return rows;
      })().finally(()=>{
        if(operationsRead===read)operationsRead=null;
      });
      operationsRead=read;
      return read.promise;
    }
    async function loadFinance({fresh=true,operations:providedOperations,isCurrent=()=>true}={}){
      const currentRole=deps.getRole();
      if(currentRole!=="owner"&&currentRole!=="master")return;
      const generation=deps.nextGeneration();
      const current=()=>isCurrent()&&deps.isCurrentGeneration(generation);
      let operations;
      try{
        operations=currentRole==="owner"?(await (providedOperations||readOperations({fresh}))):[];
      }catch(error){
        if(current())throw error;
        return;
      }
      if(!current())return;
      const snapshot={operations};
      deps.onSnapshot?.(snapshot);
      return snapshot;
    }
    return {loadFinance,readOperations,readCashbook,resetOperations,readPayrollSnapshot:()=>readPayrollSnapshot(deps.dbRequest),
      calculateRecordedCashFlow,masterPayroll,money,sumBy,roundMoney,payrollSplitV3,fullyPaidAmount};
  }
  if(root){
    root.__rdCreateFinanceModel=createFinanceModel;
    root.__rdCreateFinanceReader=createFinanceReader;
    root.__rdStaffPayroll={read:readStaffPayroll,formatTerms:formatStaffPayrollTerms,isEmployeeId};
    root.__rdManagerPayroll={read:readManagerPayroll,save:saveManagerPayroll,defaults:managerDefaults};
  }
  if(typeof module!=="undefined"&&module.exports)
    module.exports={createFinanceModel,createFinanceReader,money,sumBy,roundMoney,payrollSplitV3,fullyPaidAmount,
      normalizePayrollSnapshot,masterPayroll,readPayrollSnapshot,readStaffPayroll,formatStaffPayrollTerms,calculateRecordedCashFlow,
      normalizeManagerPayroll,readManagerPayroll,saveManagerPayroll};
})(typeof window!=="undefined"?window:null);
