/* Work duration and arrival windows for CRM appointments in Moscow local time. */
"use strict";
(function(root){
  const MINUTES_PER_DAY=24*60;
  // The date strip holds up to 140 days, sometimes requested both at opening
  // time and at the current minute. Leave room for a separate month grid.
  const MAX_DAY_RESULTS=2*140+31;
  const settings=root?.__rdBusinessSettingsModel??require("./modules/business-settings.js");
  const {isDiagnostic}=root?.__rdOrderServices??require("./order-model.js").orderServices;
  const schedule=()=>root?.__rdBusinessSettings?.value("schedule")??settings.defaults.schedule;

  function dayNumber(date){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date||"")))return NaN;
    const timestamp=Date.parse(date+"T00:00:00Z");
    return Number.isFinite(timestamp)&&new Date(timestamp).toISOString().slice(0,10)===date
      ?timestamp/86400000:NaN;
  }

  function minute(value){
    const match=/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(value||"").trim());
    return match?Number(match[1])*60+Number(match[2]):null;
  }

  function appointmentMinute(date,time){
    const day=dayNumber(date),start=minute(time);
    return Number.isFinite(day)&&start!==null?day*MINUTES_PER_DAY+start:null;
  }

  function quantity(value){
    if(value===null||value===undefined||String(value).trim()==="")return null;
    const number=Number(value);
    return Number.isInteger(number)&&number>=0&&number<=500?number:null;
  }

  function format(minutes){
    if(!Number.isFinite(minutes)||minutes<0)return "—";
    const days=Math.floor(minutes/MINUTES_PER_DAY),within=minutes%MINUTES_PER_DAY;
    const value=String(Math.floor(within/60)).padStart(2,"0")+":"+
      String(within%60).padStart(2,"0");
    return days?value+" (+"+days+" дн.)":value;
  }

  function isOutOfTown(address){
    // Place names are matched as words so "Ардонская улица" stays a city address.
    const distant=/(?:^|[\s,.;])(?:за\s+город(?:ом)?|вне\s+города|с(?:ело)?\.\s*\S+|село\s+|снт\s+|пос(?:елок|ёлок)?\.\s*\S+|пос[её]лок\s+|ст(?:аница)?\.\s*\S+|станица\s+|(?:верхний\s+)?фиагдон(?=$|[\s,.;])|гизель(?=$|[\s,.;])|беслан(?=$|[\s,.;])|ардон(?=$|[\s,.;])|чермен(?=$|[\s,.;]))/i;
    return distant.test(String(address||"").trim());
  }

  function travelMinutes(address,rules=schedule()){
    return tripMinutes(address,rules);
  }

  function route(order,rules){
    const address=typeof order==="string"?order:order?.address;
    const raw=order?.travelAmount;
    const amount=order?.travelAmountKnown!==false&&
      (typeof raw==="number"||typeof raw==="string"&&raw.trim()!=="")?Number(raw):NaN;
    const tariff=rules.travelTariffs?.find(item=>item.amount===amount);
    return {outside:isOutOfTown(address),tariffMinutes:tariff?.minutes??null};
  }

  function legMinutes(from,to,rules){
    // The arriving client's fare sets the duration of this leg.
    return to.tariffMinutes??(from.outside||to.outside?rules.outsideTravelMinutes:rules.cityTravelMinutes);
  }

  function tripMinutes(order,rules=schedule()){
    const destination=route(order,rules);
    return legMinutes(destination,destination,rules);
  }

  function transitionMinutes(from,to,rules=schedule()){
    return legMinutes(route(from,rules),route(to,rules),rules);
  }

  function workMinutes(order,rules=schedule()){
    // Existing visits retain the duration booked. New drafts use the owner's current setting.
    if(isDiagnostic(order))return Number(order.serviceMinutes??
      root?.__rdBusinessSettings?.value("diagnostic")?.durationMinutes??settings.defaults.diagnostic.durationMinutes);
    const services=(quantity(order?.radiators)??0)*rules.radiatorMinutes+
      (quantity(order?.floorLoops)??0)*rules.loopMinutes;
    return rules.setupMinutes+(services||rules.defaultWorkMinutes)+rules.packMinutes;
  }

  function masterKey(name){
    return String(name??"").trim().toLocaleLowerCase("ru-RU");
  }

  function forMaster(orders,masterOrDraft,excludeId){
    const master=typeof masterOrDraft==="string"?{master:masterOrDraft}:masterOrDraft??{};
    const name=masterKey(master.master);
    return (Array.isArray(orders)?orders:[]).filter(row=>{
      if(!row||(excludeId!=null&&String(row.id)===String(excludeId)))return false;
      if(master.assignedUserId&&row.assignedUserId)return master.assignedUserId===row.assignedUserId;
      return !name&&!master.assignedUserId||Boolean(name)&&masterKey(row.master)===name;
    });
  }

  function lowerBound(blocks,start){
    let lo=0,hi=blocks.length;
    while(lo<hi){
      const mid=Math.floor((lo+hi)/2);
      if(blocks[mid].arrival<start)lo=mid+1;
      else hi=mid;
    }
    return lo;
  }

  function indexBlocks(blocks){
    const previous=[];
    let city=null,outside=null;
    for(const block of blocks){
      previous.push({city,outside});
      if(block.route.outside){
        if(!outside||block.finish>=outside.finish)outside=block;
      }else if(!city||block.finish>=city.finish)city=block;
    }
    previous.push({city,outside});
    return {blocks,previous};
  }

  function previousBlock(index,i,destination,rules){
    const {city,outside}=index.previous[i];
    if(!city||!outside)return city??outside;
    const cityArrival=city.finish+legMinutes(city.route,destination,rules);
    const outsideArrival=outside.finish+legMinutes(outside.route,destination,rules);
    return cityArrival>=outsideArrival?city:outside;
  }

  function buildWindows(index,start,end,duration,destination,rules,maxTravel){
    const windows=[];
    for(let i=lowerBound(index.blocks,start);i<=index.blocks.length;i++){
      const before=previousBlock(index,i,destination,rules),after=index.blocks[i];
      const first=before?Math.max(start,before.finish+legMinutes(before.route,destination,rules)):start;
      const last=after?Math.min(end,after.arrival-legMinutes(destination,after.route,rules)-duration):end;
      if(first<=last)windows.push({start:first,end:last});
      if(!after||after.arrival>=end+duration+maxTravel)break;
    }
    return windows;
  }

  function excludeStarts(windows,exactStarts){
    const allowed=[];
    for(const {start,end} of windows){
      let first=start;
      for(const booked of exactStarts){
        if(booked<first||booked>end)continue;
        if(booked>first)allowed.push({start:first,end:booked-1});
        first=booked+1;
      }
      if(first<=end)allowed.push({start:first,end});
    }
    return allowed;
  }

  // Partition a single authorized snapshot in source order. If both sides have
  // an ID, only IDs may match. A legacy row can match multiple same-name masters.
  function createSchedules(orders,drafts,{rules=schedule()}={}){
    if(drafts.length<=1)return drafts.map(draft=>createSchedule(orders,draft,{rules}));
    const ids=new Map(),legacy=new Map(),names=new Map(),unscoped=[];
    function register(map,key,bucket){
      if(!map.has(key))map.set(key,[]);
      map.get(key).push(bucket);
    }
    const buckets=drafts.map(draft=>{
      const bucket=[],name=masterKey(draft.master);
      if(draft.assignedUserId){
        register(ids,draft.assignedUserId,bucket);
        if(name)register(legacy,name,bucket);
      }else if(name)register(names,name,bucket);
      else unscoped.push(bucket);
      return bucket;
    });
    function append(targets,row){
      if(targets)for(const bucket of targets)bucket.push(row);
    }
    for(const row of Array.isArray(orders)?orders:[]){
      if(!row||row.status==="Отменён")continue;
      const id=row.assignedUserId;
      if(id)append(ids.get(id),row);
      if(!id||names.size){
        const name=masterKey(row.master);
        if(!id)append(legacy.get(name),row);
        if(names.size)append(names.get(name),row);
      }
      if(unscoped.length)append(unscoped,row);
    }
    return buckets.map((rows,i)=>calculateSchedule(visitIndex(rows,rules),drafts[i],{rules}));
  }

  // This index belongs to one master, snapshot, rules revision and edit session.
  // It contains earlier and later dates as both can constrain the selected day.
  function visitIndex(rows,rules){
    const byDay=new Map(),active=[];
    for(const row of rows){
      if(row.status==="Отменён")continue;
      const date=row.date;
      let info=byDay.get(date);
      if(!info){
        const number=dayNumber(date);
        if(!Number.isFinite(number))continue;
        info={offset:number*MINUTES_PER_DAY,blocks:[],exactStarts:[],missingTime:0,unknownVolume:false,activeCount:0,completedCount:0};
        byDay.set(date,info);
      }
      const start=minute(row.time);
      if(start!==null)info.exactStarts.push(start);
      if(row.status==="Выполнен"){
        info.completedCount++;
        continue;
      }
      info.activeCount++;
      if(!isDiagnostic(row)&&!(quantity(row.radiators)||quantity(row.floorLoops)))info.unknownVolume=true;
      if(start===null){
        info.missingTime++;
        continue;
      }
      const offset=info.offset,end=start+workMinutes(row,rules);
      const block={id:row.id,date:row.date,name:String(row.name||"Клиент"),address:row.address,serviceType:row.serviceType,
        route:route(row,rules),start,end,arrival:offset+start,finish:offset+end};
      active.push(block);
      info.blocks.push(block);
    }
    active.sort((a,b)=>a.arrival-b.arrival);
    return {byDay,active,index:indexBlocks(active)};
  }

  function prepareDraft(orders,master,{rules=schedule(),excludeId}={}){
    const original=excludeId==null?null:orders?.find(row=>String(row?.id)===String(excludeId));
    const visits=visitIndex(forMaster(orders,master,excludeId),rules);
    return (draft,options={})=>calculateSchedule(visits,draft,{...options,rules,original});
  }

  function createSchedule(orders,draft={},options={}){
    return prepareDraft(orders,draft,options)(draft,options);
  }

  function calculateSchedule(visits,draft,options){
    const {byDay,active,index}=visits;
    const {rules,original,existingOrder=false}=options;
    const diagnostic=isDiagnostic(draft);
    const changingService=original&&(original.serviceType??"flush")!==(draft.serviceType??"flush");
    const r=quantity(draft.radiators),f=quantity(draft.floorLoops);
    const general=!diagnostic&&!existingOrder&&(r===null||f===null||r+f===0);
    const minimum={radiators:rules.generalRadiators,floorLoops:0};
    const duration=workMinutes(general?minimum:draft,rules);
    const nextVisit=diagnostic?{serviceType:draft.serviceType,travelAmount:0}:minimum;
    const destination=route(draft,rules),city=route(nextVisit,rules);
    const maxTravel=Math.max(rules.cityTravelMinutes,rules.outsideTravelMinutes,
      ...(rules.travelTariffs??[]).map(tariff=>tariff.minutes));
    const startOfDay=minute(rules.start),closeOfDay=minute(rules.end);
    const arrivalLimit=minutes=>diagnostic?closeOfDay-minutes:minute(rules.lastArrival);
    const lastArrival=arrivalLimit(duration);
    const arrivalHint=lastArrival<startOfDay?"Работы не помещаются в рабочий день.":
      "Время прибытия с "+rules.start+" до "+format(lastArrival)+".";
    const days=new Map();
    function overlapAt(source,at){
      const insertion=lowerBound(source.blocks,at);
      const before=previousBlock(source,insertion,destination,rules),after=source.blocks[insertion];
      if(before&&before.finish+legMinutes(before.route,destination,rules)>at)return before;
      if(after&&at+duration+legMinutes(destination,after.route,rules)>after.arrival)return after;
      return null;
    }

    function day(date,{earliestMinute=options.earliestMinute??startOfDay}={}){
      const key=date+"T"+earliestMinute;
      if(days.has(key))return days.get(key);
      const offset=dayNumber(date)*MINUTES_PER_DAY;
      const info=byDay.get(date);
      const activeCount=info?.activeCount??0,completedCount=info?.completedCount??0;
      const finished=completedCount>0&&!activeCount;
      const exactStarts=[...new Set(info?.exactStarts??[])].sort((a,b)=>a-b);
      const minStart=offset+Math.max(startOfDay,earliestMinute);
      const maxStart=offset+Math.min(lastArrival,closeOfDay-duration);
      const usable=Number.isFinite(offset)&&!info?.missingTime;
      const availableWindows=(usable&&minStart<=maxStart?buildWindows(index,minStart,maxStart,duration,destination,rules,maxTravel):[])
        .map(window=>({start:window.start-offset,end:window.end-offset}));
      // The exact-start reservation remains in the database for a completed order.
      // This excludes a single timestamp. Its work and travel leave the schedule.
      const windows=excludeStarts(availableWindows,exactStarts);
      const earliest=windows.length?format(windows[0].start):null;
      const first=lowerBound(active,offset),previous=index.previous[first];
      const spills=[previous.city,previous.outside].filter(block=>block&&
        block.finish+legMinutes(block.route,destination,rules)>offset);
      const carryover=spills.some(block=>
        block.finish+legMinutes(block.route,destination,rules)>offset+startOfDay);
      const dayBlocks=(info?.blocks??[]).slice().sort((a,b)=>a.start-b.start);
      const existingOverrun=dayBlocks.some(block=>block.end>closeOfDay)||
        spills.some(block=>block.finish>offset+closeOfDay);
      const incomplete=Boolean(info?.missingTime||info?.unknownVolume);
      const available=earliest!==null;
      const level=finished?"completed":!available||existingOverrun?"full":activeCount||carryover?"light":"free";
      let label=finished?"Все заказы выполнены":existingOverrun?"Запланированные работы заканчиваются после "+rules.end:
        activeCount?activeCount+" заказ(ов)":"Заказов нет";
      if(incomplete)label+=". Оценка неполная";
      label+=available?". Можно записать с "+earliest:". Нет подходящего времени";

      function nextAfter(at){
        const cityDuration=workMinutes(nextVisit,rules);
        const firstPossible=at+duration+legMinutes(destination,city,rules);
        const finalPossible=offset+Math.min(arrivalLimit(cityDuration),closeOfDay-cityDuration);
        if(firstPossible>finalPossible)return null;
        // The proposed visit ends before the search interval. Its only constraint
        // on the next arrival (including the trip) is already in firstPossible.
        const next=buildWindows(index,firstPossible,finalPossible,cityDuration,city,rules,maxTravel)
          .map(window=>({start:window.start-offset,end:window.end-offset}));
        const nextWindow=excludeStarts(next,exactStarts)[0];
        return nextWindow?format(nextWindow.start):null;
      }

      function check(time){
        const start=minute(time),end=start===null?null:start+duration;
        const at=offset+start;
        const known=start!==null&&Number.isFinite(offset);
        const overlap=known?overlapAt(index,at):null;
        const exactConflict=known&&exactStarts.includes(start);
        const conflict=Boolean(overlap)||exactConflict;
        const arrivalOutsideHours=known&&(start<startOfDay||start>lastArrival);
        const afterClosing=known&&end>closeOfDay;
        const outsideHours=arrivalOutsideHours||afterClosing;
        const selected=known&&usable&&start>=earliestMinute&&!conflict&&!outsideHours;
        // Legacy wash-only estimates are advisory. A diagnostic visit or a service change
        // requires a valid gap, including both trips, even when the time is typed manually.
        let blocking=false;
        if(diagnostic)blocking=!selected;
        else if(changingService)blocking=!usable||conflict;
        else if(overlap){
          // A wash-only overlap can hide a protected diagnostic farther along.
          // Keep this second index only if needed, once per prepared snapshot.
          visits.diagnosticIndex??=indexBlocks(active.filter(isDiagnostic));
          blocking=Boolean(overlapAt(visits.diagnosticIndex,at));
        }
        return {available:selected,blocking,conflict,exactConflict,overlap,arrivalOutsideHours,afterClosing,outsideHours,
          arrivalHint,
          duration,end,next:selected?nextAfter(at):null,alternative:selected?null:earliest};
      }

      const blocks=[...spills,...dayBlocks].map(block=>({
        ...block,offsetMinutes:block.arrival-block.start-offset
      }));
      const occupiedWork=dayBlocks.reduce((sum,block)=>sum+block.end-block.start,0);
      const occupiedTravel=dayBlocks.slice(1).reduce((sum,block,i)=>
        sum+legMinutes(dayBlocks[i].route,block.route,rules),0);
      const result={date,level,available,earliest,windows,duration,general,diagnostic,check,label,blocks,existingOverrun,incomplete,
        activeCount,completedCount,count:activeCount||completedCount,
        workMinutes:occupiedWork,travelMinutes:occupiedTravel,minutes:occupiedWork+occupiedTravel};
      if(days.size>=MAX_DAY_RESULTS)days.delete(days.keys().next().value);
      days.set(key,result);
      return result;
    }

    return {day};
  }

  function analyzeDay(orders,date,draft,options){
    return createSchedule(orders,draft,options).day(date);
  }

  const api={schedule,minute,quantity,format,appointmentMinute,isOutOfTown,travelMinutes,tripMinutes,transitionMinutes,
    workMinutes,forMaster,prepareDraft,createSchedule,createSchedules,analyzeDay};
  if(root)root.__rdBookingTimeline=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:null);
