const {test}=require("node:test");
const assert=require("node:assert/strict");
const {defaults,validate,estimatePrice,estimateTravel,suggestedTimes,createStore}=require("../modules/business-settings.js");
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

test("schedule validates working hours and updates estimates without changing reservations",()=>{
  const schedule={...defaults.schedule,start:"08:30",end:"17:30",radiatorMinutes:45,outsideTravelMinutes:90};
  assert.equal(validate("schedule",schedule),true);
  assert.equal(validate("schedule",{...schedule,end:schedule.start}),false);
  assert.deepEqual(suggestedTimes(schedule),["08:30","10:00","15:00","17:30"]);
  assert.deepEqual(suggestedTimes(defaults.schedule),["10:00","15:00","18:00"]);
  const order={date:"2026-12-10",time:"11:00",radiators:2,floorLoops:3,address:"село Дальнее"};
  const estimate=estimateDay([order],order.date,schedule);
  assert.equal(estimate.workMinutes,120);
  assert.equal(estimate.travelMinutes,90);
  assert.equal(travelMinutes("ул. Ардонская",schedule),30);
  assert.equal(order.time,"11:00");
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
