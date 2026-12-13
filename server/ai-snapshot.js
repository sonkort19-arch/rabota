"use strict";

const { calculateRecordedCashFlow, readPayrollSnapshot, roundMoney } = require("../finance-model.js");
const { orderServices } = require("../order-model.js");

/* Owner-scoped read-only data, aggregated for the AI features using the shared finance model. */
const BUSINESS_ZONE = "Europe/Moscow";
const dateFormat=new Intl.DateTimeFormat("sv-SE",{
  timeZone:BUSINESS_ZONE,year:"numeric",month:"2-digit",day:"2-digit"
});
function moscowDate(instant) {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return null;
  return dateFormat.format(date);
}
function shiftDate(iso, days) {
  const date = new Date(iso+"T12:00:00Z");
  date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}
function monday(iso) {
  const day = new Date(iso+"T12:00:00Z").getUTCDay();
  return shiftDate(iso,-((day+6)%7));
}
function amount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}
function sum(rows,fn){return roundMoney(rows.reduce((n,row)=>n+amount(fn(row)),0))}
const isMarkedPaid=order=>order.paid&&order.status!=="Отменён";
function clientKey(row){
  const digits=String(row.phone||"").replace(/\D/g,"");
  return digits.length>=10 ? "phone:"+digits.slice(-10) : "name:"+String(row.name||"").trim().toLocaleLowerCase("ru-RU");
}
async function readPayroll(client) {
 return readPayrollSnapshot(async path=>{
  const response=await client.readRest(path);
  const snapshot=await response.json().catch(error=>{
   if(error?.name!=="SyntaxError")throw error;
   return null;
  });
  if(!response.ok){
   const error=new Error("Не удалось прочитать расчёт зарплаты (HTTP "+response.status+").");
   error.code=snapshot?.code;
   error.upstreamMessage=snapshot?.message;
   throw error;
  }
  return snapshot;
 });
}
function periodStats(rows,kind,start,end) {
  const selected=rows.filter(o=>{
    const date=kind==="created" ? o.createdDay : o.appointment_date;
    return date && date>=start && date<=end && o.status!=="Отменён";
  });
  const markedPaid=selected.filter(o=>o.paid);
  return {
    from:start,to:end,orders:selected.length,unique_clients:new Set(selected.map(clientKey)).size,
    completed:selected.filter(o=>o.status==="Выполнен").length,
    paid_orders:markedPaid.length,
    planned_amount_rub:sum(selected,o=>o.customerTotal),
    planned_travel_rub:sum(selected,o=>o.travel_amount),
    marked_paid_amount_rub:sum(markedPaid,o=>o.customerTotal),
    marked_paid_travel_rub:sum(markedPaid,o=>o.travel_amount),
    completed_paid_amount_rub:sum(markedPaid.filter(o=>o.status==="Выполнен"),o=>o.customerTotal)
  };
}
function shortOrder(row) {
 const service={serviceType:row.service_type};
 return {
  client:String(row.name||"").slice(0,110),
  appointment_date:row.appointment_date,appointment_time:row.appointment_time,
  master:String(row.master||"").slice(0,100),status:row.status,
  service:orderServices.label(service),
  ...(orderServices.isDiagnostic(service)?{diagnostic_price_rub:row.price}:{wash_price_rub:row.price}),
  travel_rub:row.travel_amount,customer_total_rub:row.customerTotal,paid:!!row.paid,
  created_at:row.created_at,completed_at:row.completed_at
 };
}
async function businessSnapshot(client, question) {
 const [orderRows,payroll]=await Promise.all([
  client.readRows("rabota_orders","id,name,phone,appointment_date,appointment_time,master,status,paid,service_type,price,travel_amount,created_at,completed_at","created_at.desc,id.asc"),
  readPayroll(client)
 ]);
 if(payroll?.state==="not_applicable"||payroll?.accountingVersion===1&&!Array.isArray(payroll.accounting?.payouts))
   throw Error("Не удалось прочитать учётную кассу для текущей роли.");
 let accounting=null;
 if(payroll?.state==="active"&&payroll.accountingVersion===1){
   const [operations,manualEntries]=await Promise.all([
     client.readRows("rabota_finance_operations","id,kind,amount,voided_at,payment_method,created_at",
       "created_at.desc,id.asc"),
     client.readRows("rabota_cashbook_entries","id,kind,amount,from_account,to_account,created_at",
       "created_at.desc,id.asc")
   ]);
   accounting=calculateRecordedCashFlow({payroll,operations,manualEntries});
 }
 const refundRows=payroll?.accounting?.refunds??payroll?.refunds??[];
 const refundedOrders=new Set(refundRows.map(row=>row.orderId));
 const orders=orderRows.map(row=>{
   const price=row.price==null?null:amount(row.price);
   const travel=amount(row.travel_amount);
   return {...row,createdDay:moscowDate(row.created_at),
     status:refundedOrders.has(row.id)?"Отменён":row.status,
     price,travel_amount:travel,customerTotal:price===null?null:roundMoney(price+travel)};
 });
 const markedPaidOrders=orders.filter(isMarkedPaid);
 const today=moscowDate(Date.now());
 const thisWeek=monday(today),lastWeek=shiftDate(thisWeek,-7);
 const thisMonth=today.slice(0,7),lastMonth=shiftDate(thisMonth+"-01",-1).slice(0,7);
 const monthEnd=month=>shiftDate(shiftDate(month+"-01",32).slice(0,7)+"-01",-1);
 const currentWeekEnd=shiftDate(thisWeek,6);
 const monthly=[];
 for(let i=0;i<18;i++){
   const d=new Date(thisMonth+"-01T12:00:00Z");
   d.setUTCMonth(d.getUTCMonth()-i);
   const month=d.toISOString().slice(0,7);
   monthly.push({month,appointments:periodStats(orders,"appointment",month+"-01",monthEnd(month)),
     newly_created:periodStats(orders,"created",month+"-01",monthEnd(month))});
 }
 const weeks=[];
 for(let i=0;i<12;i++){
  const start=shiftDate(thisWeek,-7*i);
  weeks.push({week_start:start,appointments:periodStats(orders,"appointment",start,shiftDate(start,6)),
    newly_created:periodStats(orders,"created",start,shiftDate(start,6))});
 }
 const byMaster=Object.create(null);
 for(const o of orders) {
  const name=String(o.master||"Не назначен").slice(0,100);
  if(!byMaster[name])byMaster[name]={orders:0,completed:0,paid_orders:0};
  byMaster[name].orders++;
  if(o.status==="Выполнен")byMaster[name].completed++;
  if(isMarkedPaid(o))byMaster[name].paid_orders++;
 }
 const questionLower=String(question||"").toLocaleLowerCase("ru-RU");
 const needsNames=/кто|кому|кого|какие|когда|во сколько|с кем|список|покажи|завтра|сегодня|вчера|записан|перенос|клиент|не оплатил|неоплачен|расписан|заказы на|все заказы|истори/i.test(questionLower) ||
   orders.some(o=>String(o.name||"").trim().length>=4 &&
     questionLower.includes(String(o.name||"").trim().toLocaleLowerCase("ru-RU")));
 const nearby=[];
 const detail=[];
 if(needsNames){
  const nearbyFrom=shiftDate(today,-14),nearbyTo=shiftDate(today,45);
  const booked=orders.filter(o=>o.appointment_date&&o.appointment_date>=nearbyFrom&&
   o.appointment_date<=nearbyTo&&o.status!=="Отменён")
   .sort((a,b)=>(a.appointment_date+" "+(a.appointment_time||"")).localeCompare(b.appointment_date+" "+(b.appointment_time||"")))
   .slice(0,100);
  const seen=new Set();
  nearby.push(...booked.map(shortOrder));
  for(const row of [...booked,...orders.slice(0,140)]){
   if(!seen.has(row.id)){seen.add(row.id);detail.push(shortOrder(row));}
   if(detail.length>=210)break;
  }
 }
 const statusCounts=Object.create(null);
 for(const o of orders)statusCounts[String(o.status||"Не указан")]=(statusCounts[String(o.status||"Не указан")]||0)+1;
 const diagnosticAccrued=sum(payroll?.orders??[],row=>orderServices.isDiagnostic(row)?row.earned:0);
 return {
  source:"Живые таблицы приложения «Работа» в Supabase, чтение по правам владельца.",
  read_at_moscow:new Intl.DateTimeFormat("ru-RU",{timeZone:BUSINESS_ZONE,dateStyle:"medium",timeStyle:"short"}).format(new Date()),
  today_moscow:today,
  definitions:{
    appointments:"Заказы по дате записи (appointment_date), не дата создания и не дата получения оплаты. Отменённые исключены из сравнений.",
    newly_created:"Заказы по created_at, время Москвы. Отменённые исключены из сравнений.",
    unique_clients:"Уникальные номера телефона, а при отсутствии телефона — нормализованные имена; оценка, не гарантированное число реальных людей.",
    money:"Суммы в рублях. Стоимость услуги и доплата за дорогу складываются в итог для клиента. При нулевом итоге диагностики оплата не требуется, задолженности нет. Показатели оплаченных заказов по датам визита или создания показывают отметки и итоговые суммы заказов. Подтверждённое поступление включает дорогу один раз. Возврат отражается отдельной записью и уменьшает чистые поступления.",
    accounting:"Учтённые операции показывают поступления и расходы по журналу. Сумм фактического наличия денег в кассе и банковского баланса в снимке нет. Дорога начисляется отдельно. После выполнения и полной оплаты платной диагностики мастер получает процент от стоимости услуги без надбавки за промывку, менеджер получает фиксированную сумму. Дорожные поступления уже входят в общие поступления. Общая выплата сотруднику не разбита на услуги и дорогу. Прибыль берётся из company_profit_after_expenses. Учтены подтверждённая доля компании, начисления менеджерам, расходы и непокрытая дорога. Повторно их и выплаченную зарплату не вычитай. Если orders_without_verified_company_share больше нуля, называй результат учтённой прибылью и указывай количество заказов, доля которых ещё не подтверждена. Если accounting_rub отсутствует, подтверждённые учётные итоги недоступны."
  },
  all_time:{orders:orders.length,unique_clients:new Set(orders.map(clientKey)).size,status_counts:statusCounts,
    marked_paid_orders:markedPaidOrders.length,marked_paid_rub:sum(markedPaidOrders,o=>o.customerTotal),
    marked_paid_travel_rub:sum(markedPaidOrders,o=>o.travel_amount)},
  calendar_periods:{
    current_week_appointments:periodStats(orders,"appointment",thisWeek,currentWeekEnd),
    last_week_appointments:periodStats(orders,"appointment",lastWeek,shiftDate(lastWeek,6)),
    current_week_created:periodStats(orders,"created",thisWeek,currentWeekEnd),
    last_week_created:periodStats(orders,"created",lastWeek,shiftDate(lastWeek,6)),
    current_month_appointments:periodStats(orders,"appointment",thisMonth+"-01",monthEnd(thisMonth)),
    last_month_appointments:periodStats(orders,"appointment",lastMonth+"-01",monthEnd(lastMonth)),
    current_month_created:periodStats(orders,"created",thisMonth+"-01",monthEnd(thisMonth)),
    last_month_created:periodStats(orders,"created",lastMonth+"-01",monthEnd(lastMonth))
  },
  weekly_history:weeks,monthly_history:monthly,
  accounting_rub:accounting?{
    completed_paid_order_receipts:accounting.receiptTotal,
    confirmed_refunds:accounting.refundTotal,net_order_receipts:accounting.netReceiptTotal,
    travel_receipts:accounting.travelReceiptTotal??0,refunded_travel:accounting.travelRefundTotal??0,
    net_travel_receipts:accounting.netTravelReceiptTotal??0,uncovered_travel:accounting.uncoveredTravel??0,
    net_order_receipts_by_method:accounting.netReceiptByMethod,
    payroll_payouts_recorded:accounting.payoutTotal,expenses_recorded:accounting.expenseTotal,
    ...(accounting.managerPayrollCost!==undefined?{manager_payroll_accrued:accounting.managerPayrollCost}:{}),
    manual_income_recorded:accounting.manualIncome,manual_expense_recorded:accounting.manualExpense,
    net_recorded_movements:accounting.recordedNet,
    company_share_before_expenses:accounting.companyShare,company_profit_after_expenses:accounting.companyProfit,
    orders_without_verified_company_share:accounting.unverifiedMarginCount,
    payroll_rule_version:payroll.version,raul_financial_orders:payroll.orders.length,
    raul_accrued:payroll.earned,raul_wash_accrued:roundMoney((payroll.baseEarned??payroll.earned)-diagnosticAccrued),
    raul_diagnostic_accrued:diagnosticAccrued,
    raul_travel_accrued:payroll.travelEarned??0,raul_paid:payroll.paid,raul_due:payroll.due,
    raul_balance:payroll.balance??payroll.due,raul_overpaid:payroll.overpaid??0,
    payroll_orders_under_review:payroll.holds.filter(row=>row.payrollOnHold).length
  }:null,
  by_master:byMaster,scheduled_nearby:nearby,
  order_examples:detail,
  notes:["order_examples ограничен 210 заказами, агрегаты рассчитаны по всем доступным заказам.",
    "Телефоны и адреса не включаются в снимок заказов из базы. Однако введённые самим владельцем в сообщения телефон и адрес отправляются в OpenAI для подготовки заявки.",
    "Если клиент или заказ не найден в детальных примерах, нельзя утверждать, что его нет в базе; попроси уточнить период или имя.",
    "Данные только из «Работа», не из других направлений и не из Instagram."]
 };
}

module.exports = { businessSnapshot };
