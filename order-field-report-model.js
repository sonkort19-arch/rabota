"use strict";
(function(root){
  const profit=root?.__rdProfitReportModel??
    (typeof module==="object"&&module.exports?require("./profit-report.js"):null);
  const sources=root?.__rdClientWhatsApp??
    (typeof module==="object"&&module.exports?require("./whatsapp-client.js"):null);
  const PERIODS=[
    ["week","Неделя"],["month","Месяц"],["year","Год"],["all","Весь период"],["custom","Даты"]
  ];
  const {moscowDay}=profit;
  const cents=amount=>Math.round(amount*100);
  const latestFirst=field=>(a,b)=>Date.parse(b[field])-Date.parse(a[field]);

  function confirmedProfit(row,record){
    if(!row||row.status!=="Выполнен"||!row.paid||row.reportPaymentMismatch||
      cents(row.reportReceived)!==cents(record.amount)||
      (row.paidAt&&moscowDay(row.paidAt)!==moscowDay(record.paid_at)))return null;
    return profit.orderProfit(row);
  }

  function bounds(period="week",today=moscowDay(new Date()),from,to){
    if(period==="year")return [today.slice(0,4)+"-01-01",today.slice(0,4)+"-12-31"];
    const interval=profit.bounds(period,today,from,to);
    if(period!=="week"&&period!=="month")return interval;
    // The financial report ends today. Sources use the whole calendar period.
    const end=new Date(interval[0]+"T00:00:00Z");
    if(period==="week")end.setUTCDate(end.getUTCDate()+6);
    else end.setUTCMonth(end.getUTCMonth()+1,0);
    return [interval[0],end.toISOString().slice(0,10)];
  }

  function build(records,{period="week",today,from,to,owner=false,orders=[],payroll,operations,masterId,hiddenAmounts=false}={}){
    const [start,end]=bounds(period,today,from,to);
    const showProfit=owner===true;
    const inPeriod=day=>day&&(period==="all"||(day>=start&&day<=end));
    const groupsByKey=new Map(),sourceCodes=new Map(),seen=new Set();
    function addSource(key,label){
      const group={key,label,received:[],paid:[],cancelled:[]};
      groupsByKey.set(key,group);
      return group;
    }
    for(const {value,label} of sources.CLIENT_SOURCES){
      addSource(value,label);
      sourceCodes.set(value.toLocaleLowerCase("ru-RU"),value);
      sourceCodes.set(label.toLocaleLowerCase("ru-RU"),value);
    }
    addSource("","Не указан");
    let missingCancellationDates=0,missingPaymentDates=0;
    for(const record of records){
      if(seen.has(record.id))continue;
      seen.add(record.id);
      const raw=String(record.client_source??"").trim();
      const key=sourceCodes.get(raw.toLocaleLowerCase("ru-RU"))??raw;
      const group=groupsByKey.get(key)??addSource(key,key);
      if(record.status==="Отменён"){
        const day=moscowDay(record.cancelled_at);
        if(!day)missingCancellationDates++;
        else if(inPeriod(day))group.cancelled.push(record);
        continue;
      }
      if(inPeriod(moscowDay(record.created_at)))group.received.push(record);
      // The scoped RPC supplies an amount only for a verified full receipt.
      if(record.status!=="Выполнен"||!(record.amount>0||hiddenAmounts&&record.paid_at&&record.amount===null))continue;
      const day=moscowDay(record.paid_at);
      if(!day)missingPaymentDates++;
      else if(inPeriod(day))group.paid.push(record);
    }

    // Keep the entire finance snapshot when resolving expenses by order number.
    // A missing or inconsistent projection must never appear as zero profit.
    const financialRows=showProfit&&payroll?new Map(profit.filterRows(orders,{period:"all",payroll,operations,masterId})
      .map(row=>[row.id,row])):null;
    const groups=[...groupsByKey.values()];
    const totals={count:0,cancelledCount:0,revenue:0,profit:null};
    const review=[];
    let totalNet=0,confirmed=0;
    for(const group of groups){
      group.received.sort(latestFirst("created_at"));
      group.paid.sort(latestFirst("paid_at"));
      group.cancelled.sort(latestFirst("cancelled_at"));
      group.count=group.received.length;
      let revenue=0,net=0,verified=0;
      if(financialRows)group.review=[];
      for(const record of group.paid){
        revenue+=cents(record.amount);
        if(!financialRows)continue;
        const row=financialRows.get(record.id);
        const value=confirmedProfit(row,record);
        if(value===null){
          const reason=(row?.reportPayrollOnHold&&row.reportHoldReason.trim())||
            (row&&profit.reconciliationReasons(row).join(" · "))||
            "Данные заказа и оплаты не совпадают. Обновите отчёт.";
          const entry={...record,label:group.label,reason};
          group.review.push(entry);
          review.push(entry);
          continue;
        }
        net+=cents(value);
        verified++;
      }
      group.revenue=revenue/100;
      // Zero confirmed margin differs from a period where every payment needs review.
      group.profit=showProfit&&(!group.paid.length||verified>0)?net/100:null;
      totals.count+=group.count;
      totals.cancelledCount+=group.cancelled.length;
      totals.revenue+=revenue;
      totalNet+=net;
      confirmed+=verified;
    }
    if(showProfit&&(!totals.revenue||confirmed>0))totals.profit=totalNet/100;
    totals.revenue/=100;
    groups.sort((a,b)=>{
      if(a.count||b.count)return b.count-a.count;
      return Number(b.paid.length>0)-Number(a.paid.length>0);
    });
    return {groups,totals,missingCancellationDates,missingPaymentDates,
      ...(financialRows?{review:review.sort(latestFirst("paid_at"))}:{})};
  }
  const model={PERIODS,build,moscowDay,bounds};
  if(root)root.__rdOrderFieldReportModel=model;
  if(typeof module==="object"&&module.exports)module.exports=model;
})(typeof window!=="undefined"?window:null);
