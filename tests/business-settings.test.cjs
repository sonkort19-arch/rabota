const {test}=require("node:test");
const assert=require("node:assert/strict");
const {defaults,validate,estimatePrice,estimateTravel,normalizeSchedule,createStore}=require("../modules/business-settings.js");
const {estimateDay,travelMinutes}=require("../calendar-load.js");

test("settings preserve baseline and apply precise future estimates",()=>{
  for(const [section,value] of Object.entries(defaults))assert.equal(validate(section,value),true);
  assert.equal(estimatePrice(1,1),11000);
  assert.equal(estimatePrice(3,3),13000);
  assert.equal(estimatePrice(0,4),10000);
  assert.equal(estimatePrice(9,3),21000);
  assert.equal(estimateTravel(19999,true),null);
  assert.equal(estimateTravel(20000,true),0);
  assert.equal(estimatePrice(6,1),13000);
  const pricing={...defaults.pricing,radiatorPrice:1250.85,minimumPrice:8000,cityFare:300,outsideFare:850,freeTravelFrom:9000};
  assert.equal(estimatePrice(7,2,pricing),10755.95);
  assert.equal(estimateTravel(8000,false,pricing),300);
  assert.equal(estimateTravel(null,true,pricing),850);
  assert.equal(estimateTravel(9000,true,pricing),0);
  assert.equal(estimateTravel(9000,true),null);
  assert.equal(validate("pricing",{...pricing,loopPrice:100.001}),false);
});

test("diagnostic settings accept zero fees and validate the owner's complete policy",()=>{
  assert.deepEqual(defaults.diagnostic,{price:3000,durationMinutes:30,ratePercent:50,managerFee:250});
  const valid=patch=>validate("diagnostic",{...defaults.diagnostic,...patch});
  assert.equal(valid({price:0,managerFee:0,ratePercent:0,durationMinutes:1}),true);
  assert.equal(valid({price:10000000,managerFee:250.01,ratePercent:100,durationMinutes:480}),true);
  for(const patch of [
    {price:-1},{managerFee:10000001},{managerFee:0.001},{ratePercent:100.01},{ratePercent:"50"},
    {durationMinutes:0},{durationMinutes:20.5},{durationMinutes:481},{travelTariffs:[]}
  ])assert.equal(valid(patch),false);
  assert.equal(validate("diagnostic",{price:3000,durationMinutes:30}),false);
});

test("diagnostic estimates for staff omit payroll, updates and history remain owner-only",async()=>{
  const offer={price:0,durationMinutes:45};
  for(const role of ["master","manager"]){
    const store=createStore({
      getRole:()=>role,
      request:async(path,method)=>{
        assert.equal(path,"rpc/rabota_business_settings_v1?p_services=true");
        assert.equal(method,"GET");
        return {...Object.fromEntries(["pricing","payments","schedule"].map(section=>[section,
          {revision:1,settings:defaults[section]}])),diagnostic:{revision:2,settings:offer}};
      }
    });
    assert.deepEqual(store.value("diagnostic"),{price:3000,durationMinutes:30});
    await store.load();
    assert.deepEqual(store.value("diagnostic"),offer);
    assert.equal(store.revision("diagnostic"),2);
    await assert.rejects(store.history("diagnostic"),/владельцу/);
    await assert.rejects(store.save("diagnostic",{revision:2,values:defaults.diagnostic}),/владелец/);
  }
});

test("original business rules still load before service settings are available",async()=>{
  const store=createStore({
    getRole:()=>"owner",
    request:async path=>{
      if(path.includes("?p_services="))throw Object.assign(Error(),{code:"PGRST202"});
      assert.equal(path,"rpc/rabota_business_settings_v1");
      return {
        pricing:{revision:2,settings:{...defaults.pricing,radiatorPrice:2350}},
        payments:{revision:1,settings:defaults.payments},schedule:{revision:3,settings:defaults.schedule}
      };
    }
  });
  await store.load();
  assert.equal(store.ready("diagnostic"),false);
  assert.equal(store.value("pricing").radiatorPrice,2350);
  assert.equal(store.revision("schedule"),3);
});

test("schedule validates working hours and updates estimates without changing reservations",()=>{
  const schedule={...defaults.schedule,start:"08:30",lastArrival:"16:40",end:"17:30",
    setupMinutes:35,radiatorMinutes:45,outsideTravelMinutes:90};
  assert.equal(validate("schedule",schedule),true);
  assert.equal(validate("schedule",{...schedule,end:schedule.start}),false);
  assert.equal(validate("schedule",{...schedule,lastArrival:"17:31"}),false);
  assert.equal(validate("schedule",{...schedule,generalRadiators:0}),false);
  assert.equal(validate("schedule",{...schedule,setupMinutes:1.5}),false);
  const order={date:"2026-12-10",time:"11:00",radiators:2,floorLoops:3,address:"село Дальнее"};
  const estimate=estimateDay([order],order.date,schedule);
  assert.equal(estimate.workMinutes,185);
  assert.equal(estimate.travelMinutes,0);
  assert.equal(travelMinutes("ул. Ардонская",schedule),40);
  assert.equal(travelMinutes(order.address,schedule),90);
  assert.equal(order.time,"11:00");
});

test("older and restored schedules load with modern defaults and retain owner overrides",async()=>{
  const old={start:"10:00",end:"18:00",radiatorMinutes:20,loopMinutes:10,
    defaultWorkMinutes:180,cityTravelMinutes:30,outsideTravelMinutes:60,bookingTravelMinutes:20};
  assert.deepEqual(normalizeSchedule(old),defaults.schedule);
  const custom={...old,end:"18:45",cityTravelMinutes:35};
  assert.deepEqual(normalizeSchedule(custom),{...defaults.schedule,lastArrival:"18:45",cityTravelMinutes:35});
  const snapshot=Object.fromEntries(Object.entries(defaults).map(([section,value])=>[
    section,{revision:1,settings:section==="schedule"?custom:value}
  ]));
  const store=createStore({getRole:()=>"manager",request:async()=>snapshot});
  await store.load();
  assert.equal(store.value("schedule").lastArrival,"18:45");
  assert.equal(store.value("schedule").end,"20:00");
  assert.deepEqual(store.value("schedule").travelTariffs,defaults.schedule.travelTariffs);
});

test("travel tariffs validate distinct amounts and whole minutes, preserving schedules restored from history",()=>{
  const {travelTariffs,...untiered}=defaults.schedule;
  assert.deepEqual(travelTariffs.map(({amount,minutes})=>[amount,minutes]),
    [[0,40],[500,60],[1000,120],[2000,180],[5000,240]]);
  assert.deepEqual(normalizeSchedule({...untiered,start:"12:00"}),{...defaults.schedule,start:"12:00"});
  const schedule=tariffs=>({...defaults.schedule,travelTariffs:tariffs});
  const edit=tariff=>[...travelTariffs.slice(0,-1),tariff];
  assert.equal(validate("schedule",schedule(edit({amount:3250.50,minutes:199}))),true);
  for(const tariffs of [
    travelTariffs.slice(1),null,edit({amount:500,minutes:5}),edit({amount:5.001,minutes:5}),
    edit({amount:5,minutes:5.5}),edit({amount:5,minutes:481}),edit({amount:5,minutes:5,extra:1}),
    edit({amount:"5",minutes:5})
  ])assert.equal(validate("schedule",schedule(tariffs)),false);
});

test("expense labels can be preserved in the ledger note format and payment options stay canonical",()=>{
  assert.equal(validate("expenses",{categories:["Выезд","Инструмент"]}),true);
  assert.equal(validate("expenses",{categories:["Выезд","Выезд"]}),false);
  assert.equal(validate("expenses",{categories:["[Выезд]"]}),false);
  assert.equal(validate("expenses",{categories:["Выезд\n"]}),false);
  assert.equal(validate("payments",{methods:["card"]}),true);
  assert.equal(validate("payments",{methods:[42]}),false);
  assert.equal(validate("payments",{methods:["cash","cash"]}),false);
  assert.equal(validate("payroll",{ratePercent:32.25,bonus:170}),true);
  assert.equal(validate("payroll",{ratePercent:100.01,bonus:170}),false);
});

test("newer settings survive an older in-flight read and reset invalidates that read",async()=>{
  let resolveRead,role="owner",seen=0;
  const snapshot=(revision,price)=>Object.fromEntries(Object.entries(defaults).map(([key,settings])=>[
    key,{revision:key==="pricing"?revision:1,settings:key==="pricing"?{...settings,radiatorPrice:price}:settings}
  ]));
  const store=createStore({
    getRole:()=>role,onChange:()=>seen++,
    request(path,method,payload){
      if(method==="GET")return new Promise(resolve=>{resolveRead=resolve;});
      assert.equal(path,"rpc/rabota_business_settings_save_v1");
      assert.equal(payload.p_revision,1);
      assert.equal(payload.p_request_id,"same");
      return Promise.resolve(snapshot(2,2700).pricing);
    }
  });
  const first=store.load();
  assert.equal(store.load(),first);
  await store.save("pricing",{revision:1,values:snapshot(2,2700).pricing.settings,requestId:"same"});
  resolveRead(snapshot(1,2000));
  await first;
  assert.equal(store.value("pricing").radiatorPrice,2700);
  assert.equal(store.revision("pricing"),2);
  assert.equal(seen,2);
  const stale=store.load();
  store.reset();
  role="master";
  resolveRead(snapshot(2,2700));
  await assert.rejects(stale,/Сеанс изменился/);
  assert.equal(store.ready("pricing"),false);
  assert.equal(store.value("pricing").radiatorPrice,2000);
  await assert.rejects(store.history("pricing"),/доступна владельцу/);
});
