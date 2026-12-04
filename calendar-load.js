/* CRM Работа: estimated calendar workload for the assigned master.
 * Display only. It never forbids early, late or additional bookings.
 * Moscow-local appointment times are already persisted as local HH:MM.
 */
"use strict";
(function(root){
  const baseline=(root?.__rdBusinessSettingsModel??require("./modules/business-settings.js")).defaults.schedule;
  const settings=()=>root?.__rdBusinessSettings?.value("schedule")??baseline;

  function quantity(value){
    if(value===null||value===undefined||String(value).trim()==="")return null;
    const result=Number(value);
    return Number.isInteger(result)&&result>=0&&result<=500?result:null;
  }
  function appointmentMinutes(value){
    const match=/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(value||"").trim());
    return match?Number(match[1])*60+Number(match[2]):null;
  }
  function isOutOfTown(address){
    const text=String(address||"").trim();
    // An explicitly out-of-town address is the only cue for the 60-minute estimate.
    // Don't treat street names like "Ардонская" as the city "Ардон".
    const distant=/(?:^|[\s,.;])(?:за\s+город(?:ом)?|вне\s+города|с(?:ело)?\.\s*\S+|село\s+|снт\s+|пос(?:елок|ёлок)?\.\s*\S+|пос[её]лок\s+|ст(?:аница)?\.\s*\S+|станица\s+|(?:верхний\s+)?фиагдон(?=$|[\s,.;])|гизель(?=$|[\s,.;])|беслан(?=$|[\s,.;])|ардон(?=$|[\s,.;])|чермен(?=$|[\s,.;]))/i;
    return distant.test(text);
  }
  function travelMinutes(address,schedule=settings()){
    return isOutOfTown(address)?schedule.outsideTravelMinutes:schedule.cityTravelMinutes;
  }
  function minutesDescription(minutes){
    const h=Math.floor(minutes/60),m=minutes%60;
    return h?(h+" ч"+(m?" "+m+" мин":"")):(m+" мин");
  }
  function longestAvailableWindow(intervals,schedule=settings()){
    const startOfDay=appointmentMinutes(schedule.start),endOfDay=appointmentMinutes(schedule.end);
    const sorted=intervals.map(([start,end])=>
      [Math.max(startOfDay,start),Math.min(endOfDay,end)])
      .filter(([start,end])=>end>start).sort((a,b)=>a[0]-b[0]);
    let cursor=startOfDay,best=0;
    for(const [start,end] of sorted){
      best=Math.max(best,start-cursor);
      cursor=Math.max(cursor,end);
    }
    return Math.max(best,endOfDay-cursor);
  }
  function estimateDay(orders,day,schedule=settings()){
    const workday=appointmentMinutes(schedule.end)-appointmentMinutes(schedule.start);
    const list=Array.isArray(orders)?orders.filter(order=>
      order&&order.date===day&&order.status!=="Отменён"):[];
    if(!list.length)return {
      level:"free",count:0,minutes:0,workMinutes:0,travelMinutes:0,
      incomplete:false,percent:0,longestFreeMinutes:workday,
      label:"Свободно: заказов нет"
    };
    // Completed work must never make the schedule appear busy.
    // A day is grey only if it contains real completed orders and no active work.
    // Cancelled jobs are excluded above and cannot turn an empty day grey.
    const pending=list.filter(order=>order.status!=="Выполнен");
    if(!pending.length)return {
      level:"completed",count:list.length,minutes:0,workMinutes:0,travelMinutes:0,
      incomplete:false,percent:0,longestFreeMinutes:workday,
      label:"Все заказы выполнены: "+list.length
    };
    let work=0,travel=0,missingWork=0,missingTime=0;
    const blocks=[];
    for(const order of pending){
      const r=quantity(order.radiators),f=quantity(order.floorLoops);
      const jobMinutes=(r||0)*schedule.radiatorMinutes+(f||0)*schedule.loopMinutes;
      const trip=travelMinutes(order.address,schedule);
      work+=jobMinutes;travel+=trip;
      if(!jobMinutes)missingWork++;
      const time=appointmentMinutes(order.time);
      if(time===null)missingTime++;
      else if(jobMinutes)blocks.push([time-trip,time+jobMinutes]);
    }
    const minutes=work+travel;
    const incomplete=missingWork>0||missingTime>0;
    const longestFreeMinutes=longestAvailableWindow(blocks,schedule);
    const standardVisit=5*schedule.radiatorMinutes+schedule.cityTravelMinutes;
    // Red also means no room for a typical five-radiator service in working hours.
    // Only use the fragmentation rule when all arrival times and durations are known.
    const noTypicalSlot=pending.length>1&&!incomplete&&longestFreeMinutes<standardVisit;
    const level=minutes>=workday*.85||noTypicalSlot?"full":
      (minutes>=workday*.35||pending.length>=3)?"busy":"light";
    const names={light:"Небольшая загрузка",busy:"Средняя загрузка",full:"Высокая загрузка"};
    return {
      level,count:pending.length,minutes,workMinutes:work,travelMinutes:travel,
      incomplete,percent:Math.min(100,Math.round(minutes/workday*100)),
      longestFreeMinutes,
      label:names[level]+": "+pending.length+" заказ(ов), примерно "+minutesDescription(minutes)+
        " работы и дороги"+(incomplete?". Оценка неполная — уточните время и объём работ.":"")+
        ". Можно записать по договорённости."
    };
  }
  const api={estimateDay,travelMinutes,isOutOfTown,quantity,appointmentMinutes,longestAvailableWindow};
  if(root)root.__rdCalendarLoad=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:null);
