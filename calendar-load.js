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

  // Experimental capacity colours. A date represents the number of additional
  // complete standard visits that fit in real, disjoint free windows.
  // This is a conservative planning hint, never a new write/booking restriction.
  const dayMinutes=1440;
  const masterKey=value=>String(value||"").trim().toLocaleLowerCase("ru-RU");
  const clockFormatter=new Intl.DateTimeFormat("en-GB",{
    timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",hourCycle:"h23"
  });
  function planningClock(now=new Date()){
    const p=Object.fromEntries(clockFormatter.formatToParts(now).map(item=>[item.type,item.value]));
    return {date:p.year+"-"+p.month+"-"+p.day,minutes:Number(p.hour)*60+Number(p.minute)};
  }
  function dateMinute(date){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date||"")))return null;
    const value=Date.parse(date+"T00:00:00Z");
    return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date?value/60000:null;
  }
  function freeWindows(blocks,start,end){
    if(!(end>start))return [];
    const sorted=blocks.map(([a,b])=>[Math.max(start,a),Math.min(end,b)])
      .filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
    let cursor=start;const windows=[];
    for(const [a,b] of sorted){
      if(a>cursor)windows.push([cursor,a]);
      cursor=Math.max(cursor,b);
    }
    if(cursor<end)windows.push([cursor,end]);
    return windows;
  }
  function createCapacityPlanner(orders,{
    masters=[],now=planningClock(),schedule=settings(),ready=true,excludeId=null,
    isWorkingDay=()=>true
  }={}){
    const shiftStart=appointmentMinutes(schedule.start),shiftEnd=appointmentMinutes(schedule.end);
    // The existing configurable 20-minute booking buffer is reused as reserve.
    const reserve=schedule.bookingTravelMinutes;
    const standardMinutes=5*schedule.radiatorMinutes+schedule.cityTravelMinutes+reserve;
    const keys=[...new Set(masters.map(masterKey).filter(Boolean))];
    const groups=new Map(keys.map(key=>[key,{blocks:[],unknown:new Set(),unfinishedBeforeToday:false}]));
    const unassigned=new Set(),pendingByDay=new Map();
    const today=dateMinute(now.date);
    const nowAbsolute=today===null?null:today+now.minutes;
    for(const order of Array.isArray(orders)?orders:[]){
      if(!order||order.status==="Отменён"||order.status==="Выполнен"||
         (excludeId!=null&&String(order.id)===String(excludeId)))continue;
      const date=order.date,absolute=dateMinute(date);
      if(absolute===null)continue; // No dated appointment to place in a window.
      pendingByDay.set(date,(pendingByDay.get(date)||0)+1);
      const key=masterKey(order.master);
      if(!key){unassigned.add(date);continue;}
      const group=groups.get(key);
      if(!group)continue;
      const time=appointmentMinutes(order.time);
      const r=quantity(order.radiators),f=quantity(order.floorLoops);
      const work=(r||0)*schedule.radiatorMinutes+(f||0)*schedule.loopMinutes;
      if(time===null||work<=0){
        group.unknown.add(date);
        if(date<=now.date&&order.status==="В работе")group.unfinishedBeforeToday=true;
        continue;
      }
      // An absent address uses the more conservative out-of-town estimate.
      const travel=String(order.address||"").trim()?travelMinutes(order.address,schedule):
        Math.max(schedule.cityTravelMinutes,schedule.outsideTravelMinutes);
      const from=absolute+time-travel,to=absolute+time+work+reserve;
      group.blocks.push({from,to,date});
      // Work that should have finished but is still active must not create
      // optimistic slots for the rest of the current day.
      if(date===now.date&&nowAbsolute!==null&&to<=nowAbsolute)
        group.unknown.add(date);
      if(date<now.date&&order.status==="В работе"&&to<=nowAbsolute)
        group.unfinishedBeforeToday=true;
    }
    for(const group of groups.values())group.blocks.sort((a,b)=>a.from-b.from||a.to-b.to);
    const cache=new Map();
    const answer=(date,level,capacity,label,extra={})=>({
      date,level,capacity,standardMinutes,label,incomplete:capacity===null,...extra
    });
    function compute(date){
      const day=dateMinute(date);
      if(day===null||today===null)return answer(date,"full",null,"Нужно уточнить дату");
      if(date<now.date){
        const unfinished=pendingByDay.get(date)||0;
        return answer(date,"completed",0,"Прошедший день"+(unfinished?" · незавершённых заказов: "+unfinished:""));
      }
      if(!ready||!keys.length||!Number.isFinite(standardMinutes)||standardMinutes<=0||
         shiftStart===null||shiftEnd===null||shiftEnd<=shiftStart)
        return answer(date,"full",null,"Доступность не подтверждена — уточните расписание мастеров");
      const working=keys.filter(key=>isWorkingDay(key,date));
      if(!working.length)return answer(date,"completed",0,"Нерабочий день");
      if(unassigned.has(date))return answer(date,"full",null,"Есть заказ без назначенного мастера — уточните расписание");
      const start=Math.max(day+shiftStart,date===now.date?nowAbsolute:day+shiftStart);
      const end=day+shiftEnd;
      if(start>=end)return answer(date,"full",0,"Рабочее время на сегодня закончилось");
      let capacity=0,uncertain=0,freeMinutes=0,longestFreeMinutes=0;
      for(const key of working){
        const group=groups.get(key);
        if(group.unknown.has(date)||(date===now.date&&group.unfinishedBeforeToday)){uncertain++;continue;}
        const intersecting=group.blocks.filter(block=>block.from<end&&block.to>start);
        // Overlapping estimated appointments are already a planning conflict.
        // Do not offer confident additional slots for this master.
        let previousEnd=-Infinity,overlap=false;
        for(const block of intersecting){
          if(block.from<previousEnd){overlap=true;break;}
          previousEnd=Math.max(previousEnd,block.to);
        }
        if(overlap){uncertain++;continue;}
        const windows=freeWindows(intersecting.map(block=>[block.from,block.to]),start,end);
        for(const [a,b] of windows){
          const duration=b-a;
          freeMinutes+=duration;longestFreeMinutes=Math.max(longestFreeMinutes,duration);
          capacity+=Math.floor(duration/standardMinutes);
        }
      }
      if(uncertain===working.length)
        return answer(date,"full",null,"Расписание требует уточнения: неполные данные, задержка или пересечение записей");
      const level=capacity>=3?"free":capacity===2?"light":capacity===1?"busy":"full";
      const label=(capacity?"Помещается примерно "+capacity+" стандартных заказов":"Нет окна для стандартного заказа")+
        " · стандарт: "+minutesDescription(standardMinutes)+
        (uncertain?" · часть расписания требует уточнения":"");
      return answer(date,level,capacity,label,{incomplete:uncertain>0,freeMinutes,longestFreeMinutes});
    }
    return date=>{
      if(!cache.has(date))cache.set(date,compute(date));
      return cache.get(date);
    };
  }

  const api={estimateDay,travelMinutes,isOutOfTown,quantity,appointmentMinutes,longestAvailableWindow,planningClock,createCapacityPlanner,freeWindows};
  if(root)root.__rdCalendarLoad=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:null);
