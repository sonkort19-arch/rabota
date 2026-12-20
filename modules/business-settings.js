/* Shared settings model and defaults. */
"use strict";
(function(root){
  const diagnosticOffer=Object.freeze({price:3000,durationMinutes:30});
  const defaults=Object.freeze({
    pricing:Object.freeze({
      radiatorPrice:2000,loopPrice:1000,minimumPrice:10000,
      cityFare:null,outsideFare:null,freeTravelFrom:null
    }),
    diagnostic:Object.freeze({...diagnosticOffer,ratePercent:50,managerFee:250}),
    schedule:Object.freeze({
      start:"11:00",lastArrival:"18:00",end:"20:00",
      setupMinutes:25,radiatorMinutes:25,loopMinutes:10,packMinutes:30,
      cityTravelMinutes:40,outsideTravelMinutes:60,generalRadiators:1,
      defaultWorkMinutes:180,bookingTravelMinutes:20,
      travelTariffs:Object.freeze([
        Object.freeze({amount:0,minutes:40}),Object.freeze({amount:500,minutes:60}),
        Object.freeze({amount:1000,minutes:120}),Object.freeze({amount:2000,minutes:180}),
        Object.freeze({amount:5000,minutes:240})
      ])
    }),
    expenses:Object.freeze({categories:Object.freeze([
      "Запчасти","Расходники","Реклама","Оборудование","Транспорт","Прочее"
    ])}),
    payments:Object.freeze({methods:Object.freeze(["cash","card"])})
  });
  const legacySchedule=Object.freeze({
    start:"10:00",end:"18:00",radiatorMinutes:20,loopMinutes:10,
    defaultWorkMinutes:180,cityTravelMinutes:30,outsideTravelMinutes:60,bookingTravelMinutes:20
  });
  const {travelTariffs,...untieredSchedule}=defaults.schedule;
  const hour=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const money=(value,max=10000000)=>typeof value==="number"&&Number.isFinite(value)&&
    value>=0&&value<=max&&Number(value.toFixed(2))===value;
  const minutes=(value,min)=>Number.isInteger(value)&&value>=min&&value<=480;
  const isCategory=value=>typeof value==="string"&&Array.from(value).length>=1&&
    Array.from(value).length<=25&&value.trim()===value&&!/[\x00-\x1f\x7f\[\]]/.test(value);

  function sameFields(baseline,values){
    return Boolean(baseline&&values&&typeof values==="object"&&
      Object.keys(baseline).length===Object.keys(values).length&&
      Object.keys(baseline).every(key=>Object.hasOwn(values,key)));
  }
  const time=value=>typeof value==="string"&&hour.test(value);
  const legacyMinutes=values=>["radiatorMinutes","loopMinutes","defaultWorkMinutes"].every(key=>minutes(values[key],1))&&
    ["cityTravelMinutes","outsideTravelMinutes","bookingTravelMinutes"].every(key=>minutes(values[key],0));

  function normalizeSchedule(values){
    if(sameFields(untieredSchedule,values))return {...values,travelTariffs};
    const {travelTariffs:tariffs=travelTariffs,...legacy}=values??{};
    if(!sameFields(legacySchedule,legacy)||!time(legacy.start)||!time(legacy.end)||
      legacy.start>=legacy.end||!legacyMinutes(legacy))return values;
    const rules={...defaults.schedule,travelTariffs:tariffs};
    // Legacy `end` was an arrival suggestion. Preserve historical owner edits
    // with their original meaning, using the new default when that value was untouched.
    for(const [key,value] of Object.entries(legacy)){
      if(value!==legacySchedule[key])rules[key==="end"?"lastArrival":key]=value;
    }
    if(rules.lastArrival<rules.start)rules.lastArrival=rules.start;
    if(rules.end<rules.lastArrival)rules.end=rules.lastArrival;
    return rules;
  }

  function validTravelTariffs(tariffs){
    return Array.isArray(tariffs)&&tariffs.length===travelTariffs.length&&
      tariffs.every(tariff=>sameFields(travelTariffs[0],tariff)&&money(tariff.amount)&&minutes(tariff.minutes,0))&&
      new Set(tariffs.map(tariff=>tariff.amount)).size===tariffs.length;
  }

  function validate(section,values,role="owner"){
    if(section==="diagnostic"){
      const owner=role==="owner";
      return sameFields(owner?defaults.diagnostic:diagnosticOffer,values)&&
        money(values.price)&&minutes(values.durationMinutes,1)&&
        (!owner||money(values.ratePercent,100)&&money(values.managerFee));
    }
    const baseline=section==="payroll"?{ratePercent:0,bonus:0}:defaults[section];
    if(!sameFields(baseline,values))return false;
    switch(section){
      case "pricing":
        return ["radiatorPrice","loopPrice","minimumPrice"].every(key=>money(values[key]))&&
          ["cityFare","outsideFare","freeTravelFrom"].every(key=>values[key]===null||money(values[key]));
      case "schedule":
        return time(values.start)&&time(values.lastArrival)&&time(values.end)&&
          values.start<=values.lastArrival&&values.lastArrival<=values.end&&values.start<values.end&&
          legacyMinutes(values)&&minutes(values.setupMinutes,0)&&minutes(values.packMinutes,0)&&
          Number.isInteger(values.generalRadiators)&&values.generalRadiators>=1&&values.generalRadiators<=500&&
          validTravelTariffs(values.travelTariffs);
      case "expenses":
        return Array.isArray(values.categories)&&values.categories.length>=1&&values.categories.length<=20&&
          values.categories.every(isCategory)&&new Set(values.categories).size===values.categories.length;
      case "payments":
        return Array.isArray(values.methods)&&["cash","card","cash,card"].includes(values.methods.join(","))&&
          values.methods.every(value=>value==="cash"||value==="card");
      case "payroll":
        return money(values.ratePercent,100)&&money(values.bonus);
    }
    return false;
  }
  function estimatePrice(radiators,loops,pricing=defaults.pricing){
    const parse=value=>value==null||value===""?0:Number(value);
    const r=parse(radiators),l=parse(loops);
    if(!Number.isInteger(r)||!Number.isInteger(l)||r<0||l<0||r+l===0)return null;
    const radiatorCost=r*Math.round(pricing.radiatorPrice*100),loopCost=l*Math.round(pricing.loopPrice*100);
    const minimum=Math.round(pricing.minimumPrice*100);
    // The radiator package minimum applies before adding floor circuits.
    // Floor-only pricing retains the existing shared minimum pending a separate policy.
    return (r>0?Math.max(minimum,radiatorCost)+loopCost:Math.max(minimum,loopCost))/100;
  }
  // Existing unset threshold means the company's confirmed 20,000-ruble rule.
  // An explicitly configured owner value still takes precedence.
  const freeTravelThreshold=pricing=>pricing.freeTravelFrom??20000;
  function estimateTravel(price,outside,pricing=defaults.pricing){
    if(typeof price==="number"&&Number.isFinite(price)&&price>=freeTravelThreshold(pricing))return 0;
    return outside?pricing.outsideFare:pricing.cityFare;
  }
  function createStore({request,getRole,onChange=()=>{}}){
    let snapshot={},generation=0,pending=null;
    const allowed=(section,action)=>getRole()==="owner"||Boolean(root?.__rdCan?.("business."+section)&&
      (!action||root.__rdCan("business."+action)));
    const publicOffer=section=>section==="diagnostic"&&!allowed(section);
    function parseEntry(section,row){
      const data=row?.settings;
      const values=section==="schedule"?normalizeSchedule(data):
        publicOffer(section)?{price:data?.price,durationMinutes:data?.durationMinutes}:data;
      if(!Number.isSafeInteger(row?.revision)||row.revision<1||!validate(section,values,allowed(section)?"owner":getRole()))
        throw Error("Сервер вернул недопустимые настройки.");
      if(section==="schedule")for(const tariff of values.travelTariffs)Object.freeze(tariff);
      for(const value of Object.values(values))if(Array.isArray(value))Object.freeze(value);
      return {revision:row.revision,settings:Object.freeze(values)};
    }
    function accept(section,row){
      if((snapshot[section]?.revision||0)>=row.revision)return false;
      snapshot[section]=row;
      return true;
    }
    function load(){
      if(!getRole())return Promise.reject(Error("Требуется вход в аккаунт."));
      if(pending)return pending;
      const scope=generation;
      const work=(async()=>{
        let result;
        try{
          result=await request("rpc/rabota_business_settings_v1?p_services=true","GET");
        }catch(error){
          // During rollout the previous RPC still supplies all flushing rules.
          if(error.code!=="PGRST202"||scope!==generation)throw error;
          result=await request("rpc/rabota_business_settings_v1","GET");
        }
        if(scope!==generation)throw Error("Сеанс изменился.");
        if(!result||typeof result!=="object"||Array.isArray(result))
          throw Error("Сервер вернул недопустимые настройки.");
        const entries=Object.entries(result).map(([section,row])=>[section,parseEntry(section,row)]);
        if(!["pricing","schedule","payments"].every(section=>Object.hasOwn(result,section)))
          throw Error("Сервер вернул неполные настройки.");
        const changed=[];
        for(const [section,row] of entries)if(accept(section,row))changed.push(section);
        if(changed.length)onChange(changed);
      })().finally(()=>{if(pending===work)pending=null;});
      pending=work;
      return work;
    }
    async function history(section,before=null){
      if(!allowed(section,"history"))throw Error("История настроек доступна владельцу и сотрудникам с правом просмотра истории.");
      const scope=generation;
      const data=await request("rpc/rabota_business_settings_history_v1","POST",{
        p_section:section,p_before_revision:before
      });
      if(scope!==generation)throw Error("Сеанс изменился.");
      if(!Array.isArray(data))throw Error("Сервер вернул недопустимую историю.");
      return data.map(row=>({...row,...parseEntry(section,row)}));
    }
    async function save(section,{revision,values,restoreRevision=null,requestId}){
      if(!allowed(section,restoreRevision?"restore":"edit"))throw Error("Настройки изменяют владелец и уполномоченные сотрудники.");
      const scope=generation;
      const row=await request("rpc/rabota_business_settings_save_v1","POST",{
        p_section:section,p_revision:revision,p_settings:values,p_request_id:requestId,
        p_restore_revision:restoreRevision
      });
      if(scope!==generation)throw Error("Сеанс изменился.");
      if(accept(section,parseEntry(section,row)))onChange([section]);
      return snapshot[section];
    }
    return {
      load,history,save,
      value:section=>snapshot[section]?.settings??(publicOffer(section)?diagnosticOffer:defaults[section])??null,
      revision:section=>snapshot[section]?.revision??(defaults[section]?1:null),
      ready:section=>Object.hasOwn(snapshot,section),
      reset(){generation++;snapshot={};pending=null;}
    };
  }
  const api={defaults,validate,normalizeSchedule,estimatePrice,estimateTravel,freeTravelThreshold,createStore};
  if(root)root.__rdBusinessSettingsModel=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:null);
