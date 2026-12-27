/* Calendar availability across the masters shown in the current view. */
"use strict";
(function(root){
  const timeline=root?.__rdBookingTimeline??require("./booking-timeline.js");

  function masterList(orders,masters){
    if(Array.isArray(masters)&&masters.length)return masters;
    const names=new Map(),assigned=new Map(),assignedNames=new Set();
    for(const row of orders){
      const name=String(row?.master??"").trim().toLocaleLowerCase("ru-RU");
      if(row?.assignedUserId){
        assigned.set(row.assignedUserId,{master:row.master,assignedUserId:row.assignedUserId});
        assignedNames.add(name);
      }else if(name)names.set(name,{master:row.master});
    }
    return [...assigned.values(),...[...names].filter(([name])=>!assignedNames.has(name)).map(([,master])=>master)];
  }

  function createCalendar(orders,{rules=timeline.schedule(),masters,countAllOrders=false}={}){
    const rows=Array.isArray(orders)?orders:[];
    const scope=masterList(rows,masters);
    const drafts=(scope.length?scope:[{}]).map(master=>typeof master==="string"?{master}:master);
    const plans=timeline.createSchedules(rows,drafts,{rules});
    const counts=new Map();
    if(countAllOrders)for(const row of rows){
      if(!row?.date||row.status==="Отменён")continue;
      if(!counts.has(row.date))counts.set(row.date,{activeCount:0,completedCount:0});
      const count=counts.get(row.date);
      if(row.status==="Выполнен")count.completedCount++;
      else count.activeCount++;
    }

    function day(date,options){
      if(plans.length===1&&!countAllOrders)return plans[0].day(date,options);
      const results=plans.map(plan=>plan.day(date,options));
      const activeCount=countAllOrders?counts.get(date)?.activeCount??0:
        results.reduce((count,result)=>count+result.activeCount,0);
      const completedCount=countAllOrders?counts.get(date)?.completedCount??0:
        results.reduce((count,result)=>count+result.completedCount,0);
      const offered=results.filter(result=>result.available)
        .sort((a,b)=>a.earliest.localeCompare(b.earliest));
      const result=offered.find(item=>!item.existingOverrun)??offered[0]??results[0];
      const finished=completedCount>0&&!activeCount;
      const level=finished?"completed":!result.available||result.existingOverrun?"full":
        activeCount||results.some(item=>item.level==="light")?"light":"free";
      const incomplete=results.some(item=>item.incomplete);
      let label=finished?"Все заказы выполнены":activeCount?activeCount+" заказ(ов)":"Заказов нет";
      if(result.existingOverrun)label+=". Запланированные работы заканчиваются после "+rules.end;
      if(incomplete)label+=". Оценка неполная";
      label+=result.available?". Можно записать с "+result.earliest:". Нет подходящего времени";
      return {...result,level,label,activeCount,completedCount,incomplete,count:activeCount||completedCount};
    }

    return {day};
  }

  function estimateDay(orders,day,rules=timeline.schedule(),draft){
    return draft?timeline.analyzeDay(orders,day,draft,{rules}):createCalendar(orders,{rules}).day(day);
  }

  const api={createCalendar,estimateDay,travelMinutes:timeline.travelMinutes,tripMinutes:timeline.tripMinutes,
    isOutOfTown:timeline.isOutOfTown,
    quantity:timeline.quantity,appointmentMinutes:timeline.minute};
  if(root)root.__rdCalendarLoad=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:null);
