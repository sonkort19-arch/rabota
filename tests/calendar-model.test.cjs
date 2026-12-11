"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {localDate,parseDate,addDays,formatDate,weekDates,canPrefillSlot,createCalendarModule}=require("../calendar-model.js");
const {createCalendar}=require("../calendar-load.js");

class Node {
  constructor(tag="",className="",content=null) {
    this.tag=tag;this.className=className;this.children=[];
    this.textContent=content==null?"":String(content);
    this.dataset={};this.scrollLeft=0;this.clientWidth=0;
    this.attrs={};this.listeners={};this.value="";this.type="";
  }
  replaceChildren(){this.children=[];}
  append(...children){for(const child of children)child.parent=this;this.children.push(...children);}
  prepend(...children){for(const child of children)child.parent=this;this.children.unshift(...children);}
  get firstElementChild(){return this.children[0];}
  get lastElementChild(){return this.children.at(-1);}
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}}
  get offsetLeft(){return this.parent?Math.round(this.parent.children.indexOf(this)*(this.parent.tilePitch||50)):0;}
  get offsetWidth(){return 47;}
  get scrollWidth(){return this.children.length*50;}
  setAttribute(k,v){this.attrs[k]=v;}
  getAttribute(k){return this.attrs[k]??null;}
  removeAttribute(k){delete this.attrs[k];}
  addEventListener(k,fn){this.listeners[k]=fn;}
  fire(k){assert.equal(typeof this.listeners[k],"function");this.listeners[k]();}
}
function build({date="2026-11-13",role="owner",orders=[],unified=false,bookingMasters,showLoad=true,countAllOrders=false}={}){
  const elements={
    calendarDate:new Node(),
    weekDays:new Node(),
    ordersWeekDays:new Node(),
    ordersDayDateLabel:new Node()
  };
  const buttons=Object.fromEntries([
    "prevWeek","nextWeek","goToday","rdOrdersPrevWeek","rdOrdersNextWeek","rdOrdersToday","masterCalendarDateText"
  ].map(id=>[id,new Node()]));
  let selectedDate=date,currentTab="calendar",currentRole=role,renderCount=0;
  let scroll=380;const restores=[];let queued=[];
  let revision=0;let currentOrders=orders;
  let scheduleRevision=1,schedule,availabilityRevision=0;
  let clock={date:"2026-11-14",minutes:11*60};
  const observers=[];
  const module=createCalendarModule({
    elements,
    make:(tag,css,text)=>new Node(tag,css,text),
    getOrders:()=>currentOrders,getOrdersRevision:()=>revision,
    getScheduleRevision:()=>scheduleRevision,
    getAvailabilityRevision:()=>availabilityRevision,
    getSelectedDate:()=>selectedDate,
    setSelectedDate:date=>{selectedDate=date;},
    getCurrentRole:()=>currentRole,getCurrentTab:()=>currentTab,isUnified:()=>unified,
    createAvailability:rows=>showLoad?createCalendar(rows,{rules:schedule,masters:bookingMasters,countAllOrders}):null,
    setCurrentTab:tab=>{currentTab=tab;},
    render:()=>{renderCount++;},
    verticalScrollPosition:()=>scroll,
    restoreVerticalScroll:y=>{restores.push(y);},
    requestAnimationFrame:fn=>{queued.push(fn);},
    ResizeObserver:class {constructor(cb){this.cb=cb;observers.push(this);}observe(){}},
    getElement:id=>buttons[id],
    masterClock:()=>clock
  });
  return {
    module,elements,buttons,restores,
    getSelected:()=>selectedDate,getTab:()=>currentTab,getRenders:()=>renderCount,
    setRole:x=>{currentRole=x;},setTab:x=>{currentTab=x;},
    setOrders:x=>{currentOrders=x;revision++;},
    setSchedule:x=>{schedule=x;scheduleRevision++;},
    setBookingMasters:x=>{bookingMasters=x;availabilityRevision++;},
    setClock:x=>{clock=x;},
    triggerResize:()=>{observers.forEach(observer=>observer.cb());},
    runFrames:()=>{queued.splice(0).forEach(fn=>fn());}
  };
}
test("Monday-first weeks include all seven dates at boundaries",()=>{
  assert.deepEqual(weekDates("2026-11-13").days,[
    "2026-11-09","2026-11-10","2026-11-11","2026-11-12",
    "2026-11-13","2026-11-14","2026-11-15"
  ]);
  assert.equal(weekDates("2026-12-31").sunday,"2027-01-03");
  assert.equal(weekDates("2026-01-01").monday,"2025-12-29");
});
test("date helpers handle leap days, week jumps and invalid labels",()=>{
  assert.equal(addDays("2024-02-28",1),"2024-02-29");
  assert.equal(addDays("2024-02-29",1),"2024-03-01");
  assert.equal(addDays("2026-01-01",-7),"2025-12-25");
  assert.equal(formatDate(""),"Дата не указана");
  assert.equal(localDate(parseDate("2026-11-13")),"2026-11-13");
});
test("calendar renders seven original and compact day selectors",()=>{
  const app=build();app.module.renderCalendar();
  assert.equal(app.elements.weekDays.children.length,7);
  assert.equal(app.elements.ordersWeekDays.children.length,7);
  assert.equal(app.elements.calendarDate.value,"2026-11-13");
  assert.equal(app.elements.weekDays.children[4].attrs["aria-pressed"],"true");
  assert.ok(app.elements.ordersWeekDays.children[4].className.includes("is-selected"));
});
test("active orders mark days; cancelled orders do not",()=>{
  const app=build({orders:[
    {date:"2026-11-11",status:"Отменён"},
    {date:"2026-11-12",status:"Записан"},
    {date:"2026-11-15",status:"Выполнен"}
  ]});
  app.module.renderCalendar();
  assert.ok(!app.elements.weekDays.children[2].className.includes("has-orders"));
  assert.ok(app.elements.weekDays.children[3].className.includes("has-orders"));
  assert.ok(app.elements.ordersWeekDays.children[6].className.includes("has-orders"));
});
test("Raul's existing date tiles are colored, selected and accessible without new UI",()=>{
  const app=build({role:"master",orders:[
    {date:"2026-11-09",status:"Отменён",radiators:25,time:"10:00"},
    {date:"2026-11-10",status:"Записан",radiators:5,time:"11:00",address:"Владикавказ"},
    {date:"2026-11-11",status:"Записан",radiators:2,time:"11:00"},
    {date:"2026-11-11",status:"Записан",radiators:2,time:"14:00"},
    {date:"2026-11-13",status:"Записан",radiators:15,time:"11:00"}
  ]});
  app.module.renderCalendar();
  const cells=app.elements.weekDays.children;
  assert.ok(cells.length>7,"native strip buffers adjacent days for smooth drag");
  const day=date=>cells.find(node=>node.dataset.date===date);
  assert.ok(day("2026-11-09").className.includes("workload-free"),"cancelled is not load");
  assert.ok(day("2026-11-10").className.includes("workload-light"));
  assert.ok(day("2026-11-11").className.includes("workload-light"));
  assert.ok(day("2026-11-13").className.includes("workload-full"));
  assert.ok(day("2026-11-13").className.includes("active"));
  assert.match(day("2026-11-13").attrs["aria-label"],/нет|недоступ|не помещ/i);
  assert.ok(day("2026-11-13").attrs.title);
  assert.equal(day("2026-11-13").children.length,2,"no extra badges");

});
test("owner calendar uses availability in both date selectors",()=>{
  const app=build({role:"owner",orders:[{date:"2026-11-13",status:"Записан",radiators:22,time:"11:00"}]});
  app.module.renderCalendar();
  const day=app.elements.weekDays.children[4];
  assert.ok(day.className.includes("has-orders"));
  assert.match(day.className,/workload-full/);
  assert.match(app.elements.ordersWeekDays.children[4].className,/workload-full/);
});

test("unchanged orders keep the week date index, invalidated by the snapshot or revision",()=>{
  let dateReads=0;
  const orders=Array.from({length:1000},()=>({
    get date(){dateReads++;return "2026-11-20";},
    status:"Записан"
  }));
  const app=build({orders,showLoad:false});
  app.module.renderCalendar();
  assert.equal(dateReads,1000);
  app.module.renderCalendar();
  assert.equal(dateReads,1000);
  app.setOrders(orders);
  app.module.renderCalendar();
  assert.equal(dateReads,2000);
  app.setOrders([]);
  app.module.renderCalendar();
  assert.equal(dateReads,2000);
});

test("owner changing day updates date and redraws once",()=>{
  const app=build();app.module.renderCalendar();
  app.elements.weekDays.children[1].fire("click");
  assert.equal(app.getSelected(),"2026-11-10");
  assert.equal(app.getTab(),"calendar");
  assert.equal(app.getRenders(),1);
  assert.equal(app.restores.length,0);
});
test("master day switch preserves mobile scroll after animation frame",()=>{
  const app=build({role:"master"});app.module.renderCalendar();
  app.elements.weekDays.children.find(x=>x.dataset.date==="2026-11-14").fire("click");
  assert.equal(app.getSelected(),"2026-11-14");
  assert.deepEqual(app.restores,[380]);
  app.runFrames();assert.deepEqual(app.restores,[380,380]);
});
test("compact day selector does not force scroll restoration",()=>{
  const app=build({role:"master"});app.module.renderCalendar();
  app.elements.ordersWeekDays.children[0].fire("click");
  app.runFrames();
  assert.equal(app.getSelected(),"2026-11-09");
  assert.equal(app.restores.length,0);
});
test("both week-navigation toolbars move exactly seven days",()=>{
  const app=build();app.module.bindNavigation();
  app.buttons.prevWeek.fire("click");assert.equal(app.getSelected(),"2026-11-06");
  app.buttons.rdOrdersNextWeek.fire("click");assert.equal(app.getSelected(),"2026-11-13");
  app.buttons.nextWeek.fire("click");assert.equal(app.getSelected(),"2026-11-20");
  app.buttons.rdOrdersPrevWeek.fire("click");assert.equal(app.getSelected(),"2026-11-13");
  assert.equal(app.getRenders(),4);
});
test("today button respects Moscow date for the master",()=>{
  const app=build({role:"master"});app.module.bindNavigation();
  app.buttons.goToday.fire("click");
  assert.equal(app.getSelected(),"2026-11-14");
  app.buttons.rdOrdersToday.fire("click");
  assert.equal(app.getSelected(),"2026-11-14");
});
test("manual date changes remain supported",()=>{
  const app=build();app.module.bindNavigation();
  app.elements.calendarDate.value="2026-11-21";
  app.elements.calendarDate.fire("change");
  assert.equal(app.getSelected(),"2026-11-21");
  assert.equal(app.getRenders(),1);
});
test("quick-slot validation rejects invalid roles, times, and unavailable slots",()=>{
  const slot={role:"owner",date:"2026-11-15",time:"13:30",master:"Рауль"};
  assert.equal(canPrefillSlot(slot,()=>"available"),true);
  assert.equal(canPrefillSlot({...slot,role:"manager"},()=>"tight"),true);
  assert.equal(canPrefillSlot({...slot,role:"master"},()=>"available"),false);
  assert.equal(canPrefillSlot({...slot,time:"24:00"},()=>"available"),false);
  assert.equal(canPrefillSlot({...slot,date:"November 15"},()=>"available"),false);
  assert.equal(canPrefillSlot({...slot,master:"  "},()=>"available"),false);
  assert.equal(canPrefillSlot(slot,()=>"busy"),false);
  assert.equal(canPrefillSlot(slot,()=>undefined),false);
});
test("app loads calendar before use while preserving availability scripts",()=>{
  const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
  const sourceTag=html.match(/src="\/calendar-model\.js\?v=[^"]+"/)?.[0];
  assert.ok(sourceTag,"the calendar asset has a version for the PWA shell");
  assert.match(html,/src="\/order-availability\.js(?:\?[^"]*)?"/);
  assert.match(html,/src="\/quick-slots\.js\?v=[^"]+"/);
  assert.match(html,/calendarModule\.renderCalendar\(\)/);
  assert.match(html,/calendarModule\.bindNavigation\(\)/);
  assert.match(html,/__rdCalendarUtils\.canPrefillSlot/);
  assert.ok(html.indexOf(sourceTag)<
    html.indexOf("const calendarModule=window.__rdCreateCalendarModule"));
  const inline=html.split("<script>\n").at(-1).split("</script>")[0];
  assert.doesNotThrow(()=>new Function(inline));
});


test("master calendar title stays the Today action without a separate row",()=>{
  const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
  const start=html.indexOf('<section class="panel master-calendar-compact" id="calendarPanel">');
  const end=html.indexOf('<div class="week" id="weekDays">',start);
  assert.ok(start>=0&&end>start,"compact master calendar exists");
  const section=html.slice(start,end);
  assert.match(section,/<h2><button id="goToday"[^>]+aria-label="Календарь — вернуться к сегодняшнему дню"/);
  assert.ok(!section.includes("masterCalendarTodayRow"),"no separate Today container");
  assert.ok(!section.includes(">Сегодня</button>"),"no separate Today button");
  assert.equal((section.match(/id="goToday"/g)||[]).length,1);
  assert.match(section,/id="calendarDate"/);
  assert.match(section,/id="prevWeek"/);
  assert.match(section,/id="nextWeek"/);
  const app=build({role:"master",date:"2026-11-20"});
  app.module.bindNavigation();
  app.buttons.goToday.fire("click");
  assert.equal(app.getSelected(),"2026-11-14");
  assert.equal(app.getRenders(),1);
});


test("master week strip is a continuous native-scroll carousel, not a seven-day swipe handler",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  app.module.bindNavigation();
  app.module.renderCalendar();
  const all=app.elements.weekDays.children;
  assert.ok(all.length>=90,"both previous and future dates are buffered");
  assert.equal(all.filter(x=>x.attrs["aria-pressed"]==="true").length,1);
  assert.ok(all.find(x=>x.dataset.date==="2026-11-16"));
  assert.ok(all.find(x=>x.dataset.date==="2026-11-23"));
  assert.equal(app.elements.weekDays.listeners.touchend,undefined,
    "JavaScript no longer jumps seven days on finger release");
  assert.equal(typeof app.elements.weekDays.listeners.scroll,"function");
  all.find(x=>x.dataset.date==="2026-11-18").fire("click");
  assert.equal(app.getSelected(),"2026-11-18","tapping visible day selects exact date");
});
test("calendar arrows and date picker keep selecting exact dates outside carousel window",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  app.module.bindNavigation();
  app.buttons.nextWeek.fire("click");
  assert.equal(app.getSelected(),"2026-11-24");
  app.elements.calendarDate.value="2027-05-04";
  app.elements.calendarDate.fire("change");
  assert.equal(app.getSelected(),"2027-05-04");
  app.module.renderCalendar();
  assert.ok(app.elements.weekDays.children.some(x=>x.dataset.date==="2027-05-04"));
});

test("iPhone day carousel aligns the chosen week after a hidden panel becomes visible",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  app.module.bindNavigation();
  app.module.renderCalendar();
  assert.equal(app.elements.weekDays.scrollLeft,0,"hidden panel cannot measure tiles");
  app.elements.weekDays.clientWidth=350;
  app.triggerResize();
  assert.equal(app.elements.weekDays.scrollLeft,28*50,"starts on Monday 16 November");
  app.elements.weekDays.scrollLeft+=100;
  app.module.renderCalendar();
  assert.equal(app.elements.weekDays.scrollLeft,28*50+100,
    "a new render cannot reset the finger's horizontal scroll");
});
test("carousel grows smoothly in both directions and leaves date unselected until tap",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  app.elements.weekDays.clientWidth=350;
  app.module.bindNavigation();
  app.module.renderCalendar();
  const bar=app.elements.weekDays;
  const before=bar.children.length;
  bar.scrollLeft=100;
  bar.listeners.scroll();
  assert.equal(bar.children.length,before+28);
  assert.equal(bar.scrollLeft,100+28*50,"prepended days preserve the viewport");
  bar.scrollLeft=bar.scrollWidth-bar.clientWidth-5;
  bar.listeners.scroll();
  assert.equal(bar.children.length,before+28,"buffer is capped after the second extension");
  assert.equal(app.getSelected(),"2026-11-17","dragging does not select another appointment");
});

test("native strip reuses DOM nodes during background updates and keeps the offset",()=>{
  const app=build({role:"master",date:"2026-11-17",orders:[]});
  const bar=app.elements.weekDays;
  bar.clientWidth=350;
  app.module.renderCalendar();
  const first=bar.children[0],selected=bar.children.find(x=>x.dataset.date==="2026-11-17");
  bar.scrollLeft+=150;
  const offset=bar.scrollLeft;
  app.setOrders([{date:"2026-11-17",radiators:25,time:"10:00",status:"Записан"}]);
  app.module.renderCalendar();
  assert.equal(bar.children[0],first,"existing buttons are retained");
  assert.equal(bar.children.find(x=>x.dataset.date==="2026-11-17"),selected);
  assert.equal(bar.scrollLeft,offset,"an updated order does not scroll the carousel");
  assert.ok(selected.className.includes("workload-full"),"load colours reflect new data");
});
test("master workload repaints under newer schedule rules without replacing the calendar or moving it",()=>{
  const {defaults}=require("../modules/business-settings.js");
  const date="2026-11-17",orders=[{date,radiators:5,time:"11:00",status:"Записан"}];
  const app=build({role:"master",date,orders}),bar=app.elements.weekDays;
  bar.clientWidth=350;
  app.module.renderCalendar();
  const tile=bar.children.find(item=>item.dataset.date===date);
  assert.match(tile.className,/workload-light/);
  bar.scrollLeft+=150;
  const offset=bar.scrollLeft;
  app.setSchedule({...defaults.schedule,radiatorMinutes:100});
  app.module.renderCalendar();
  assert.equal(bar.children.find(item=>item.dataset.date===date),tile);
  assert.equal(bar.scrollLeft,offset);
  assert.match(tile.className,/workload-full/);
});
test("ResizeObserver aligns a hidden initial calendar when it becomes visible",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  const bar=app.elements.weekDays;
  app.module.bindNavigation();
  app.module.renderCalendar();
  app.runFrames();
  assert.equal(bar.scrollLeft,0);
  bar.clientWidth=350;
  app.triggerResize();
  assert.equal(bar.scrollLeft,28*50,"today is in the initial week");
  assert.equal(bar.children.find(x=>x.dataset.date==="2026-11-17").attrs["aria-pressed"],"true");
  bar.scrollLeft+=200;
  app.triggerResize();
  assert.equal(bar.scrollLeft,28*50+200,"returning to calendar must not reset position");
});
test("native carousel keeps only bounded tiles after many swipes",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  const bar=app.elements.weekDays;
  bar.clientWidth=350;
  app.module.bindNavigation();
  app.module.renderCalendar();
  for(let n=0;n<9;n++){
    bar.scrollLeft=bar.scrollWidth-bar.clientWidth-5;
    bar.listeners.scroll();
    assert.ok(bar.children.length<=140,"native scrolling must not leak day buttons");
  }
  assert.equal(app.getSelected(),"2026-11-17","scroll never changes booking date");
});

test("swiping past 30 November updates the viewed month, not the selected booking",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  const bar=app.elements.weekDays;
  bar.clientWidth=350;app.module.bindNavigation();app.module.renderCalendar();
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Ноябрь 2026");
  const at=day=>bar.children.find(x=>x.dataset.date===day).offsetLeft-
    bar.firstElementChild.offsetLeft;
  bar.scrollLeft=at("2026-11-30");bar.fire("scroll");
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Ноябрь 2026");
  bar.scrollLeft=at("2026-12-01");bar.fire("scroll");
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Декабрь 2026");
  assert.equal(app.elements.calendarDate.value,"2026-12-01","picker opens in visible month");
  assert.equal(app.getSelected(),"2026-11-17","scrolled dates cannot select bookings");
  assert.equal(app.getRenders(),0,"scroll changes heading without full render");
  bar.scrollLeft=at("2026-11-30");bar.fire("scroll");
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Ноябрь 2026");
});
test("carousel month and year follow the displayed days, while taps still select a date",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  const bar=app.elements.weekDays;
  bar.clientWidth=350;app.module.bindNavigation();app.module.renderCalendar();
  const at=day=>bar.children.find(x=>x.dataset.date===day).offsetLeft-
    bar.firstElementChild.offsetLeft;
  bar.scrollLeft=at("2027-01-01");bar.fire("scroll");
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Январь 2027");
  assert.equal(app.getSelected(),"2026-11-17");
  bar.children.find(x=>x.dataset.date==="2027-01-02").fire("click");
  assert.equal(app.getSelected(),"2027-01-02");
  app.module.renderCalendar();
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Январь 2027");
  app.buttons.goToday.fire("click");
  app.module.renderCalendar();
  assert.equal(app.getSelected(),"2026-11-14","Today follows Moscow clock");
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Ноябрь 2026");
});
test("refreshing orders cannot revert a viewed month to selected day's month",()=>{
  const app=build({role:"master",date:"2026-11-17"});
  const bar=app.elements.weekDays;bar.clientWidth=350;
  app.module.bindNavigation();app.module.renderCalendar();
  const d=bar.children.find(x=>x.dataset.date==="2026-12-01");
  bar.scrollLeft=d.offsetLeft-bar.firstElementChild.offsetLeft;
  bar.fire("scroll");const left=bar.scrollLeft;
  app.setOrders([{date:"2026-12-01",radiators:4,status:"Записан"}]);
  app.module.renderCalendar();
  assert.equal(bar.scrollLeft,left);
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Декабрь 2026");
  assert.equal(app.getSelected(),"2026-11-17");
});

test("completed days stay grey and separately indicate availability in all roles",()=>{
  const done={date:"2026-11-14",status:"Выполнен",radiators:20,time:"12:00"};
  for(const role of ["owner","manager","master"]){
    const app=build({date:"2026-11-13",role,unified:true,orders:[done]});
    app.module.renderCalendar();
    const tile=app.elements.weekDays.children.find(x=>x.dataset.date===done.date);
    assert.match(tile.className,/workload-completed/);
    assert.match(tile.className,/completed-with-availability/);
    assert.match(tile.attrs["aria-label"],/Все заказы выполнены.*11:00/);
    assert.equal(tile.attrs["aria-pressed"],"false");
    app.setClock({date:done.date,minutes:18*60+1});
    app.module.renderCalendar();
    assert.match(tile.className,/workload-completed/);
    assert.doesNotMatch(tile.className,/completed-with-availability/);
  }
  assert.match(require("node:fs").readFileSync(require("node:path").join(__dirname,"..","master-calendar-load.css"),"utf8"),/\.day\.workload-completed/);
  assert.match(require("node:fs").readFileSync(require("node:path").join(__dirname,"..","order-availability.css"),"utf8"),/\.oa-week-completed/);
});

test("unfiltered calendar checks availability for each master independently",()=>{
  const date="2026-11-16",orders=[{date,time:"11:00",radiators:15,status:"Записан",master:"Рауль"}];
  const app=build({date,unified:true,orders,bookingMasters:["Рауль","Анна"]});
  app.module.renderCalendar();
  const tile=app.elements.weekDays.children.find(x=>x.dataset.date===date);
  assert.match(tile.className,/workload-light/);
  app.setBookingMasters(["Рауль"]);
  app.module.renderCalendar();
  assert.match(tile.className,/workload-full/);
});

test("unassigned bookings are visible without occupying a master's day",()=>{
  const date="2026-11-16",orders=[{date,time:"11:00",radiators:25,status:"Записан"}];
  const app=build({date,unified:true,orders,bookingMasters:["Рауль"],countAllOrders:true});
  app.module.renderCalendar();
  const tile=app.elements.weekDays.children.find(x=>x.dataset.date===date);
  assert.match(tile.className,/workload-light/);
  assert.match(tile.attrs["aria-label"],/11:00/);
});


for(const role of ["owner","manager","master"]){
  test(role+" Orders uses the same native strip across months and years",()=>{
    const app=build({role,unified:true,date:"2026-12-01",orders:[
      {date:"2027-01-02",radiators:5,time:"11:00",status:"Записан"}
    ]});
    const bar=app.elements.weekDays;bar.clientWidth=350;
    app.module.bindNavigation();app.module.renderCalendar();
    assert.equal(bar.scrollLeft,28*50);
    assert.equal(app.elements.calendarDate.value,"2026-12-01","initial week may start in previous month");
    assert.ok(bar.children.length>7);
    const target=bar.children.find(x=>x.dataset.date==="2027-01-01");
    bar.scrollLeft=target.offsetLeft-bar.firstElementChild.offsetLeft;bar.fire("scroll");
    assert.equal(app.buttons.masterCalendarDateText.textContent,"Январь 2027");
    assert.equal(app.getSelected(),"2026-12-01");
    assert.equal(app.getRenders(),0,"browsing does not rerender or select");
    const tile=bar.children.find(x=>x.dataset.date==="2027-01-02");
    assert.match(tile.className,/workload-light/);
    tile.fire("click");app.module.renderCalendar();
    assert.equal(app.getSelected(),"2027-01-02");
    assert.equal(tile.attrs["aria-pressed"],"true");
    app.buttons.goToday.fire("click");app.module.renderCalendar();
    assert.equal(app.getSelected(),"2026-11-14");
    assert.equal(bar.children.find(x=>x.dataset.date==="2026-11-14").attrs["aria-pressed"],"true");
  });
  test(role+" distant browsing survives background data refresh and returns with Today",()=>{
    const app=build({role,unified:true,date:"2026-12-01"}),bar=app.elements.weekDays;
    bar.clientWidth=350;app.module.bindNavigation();app.module.renderCalendar();
    for(let i=0;i<8;i++){
      bar.scrollLeft=bar.scrollWidth-bar.clientWidth-5;bar.fire("scroll");
      assert.ok(bar.children.length<=140);
    }
    assert.ok(!bar.children.some(x=>x.dataset.date==="2026-12-01"),"original date may leave bounded buffer");
    const left=bar.scrollLeft,first=bar.children[0],month=app.buttons.masterCalendarDateText.textContent;
    app.setOrders([{date:first.dataset.date,radiators:5,time:"10:00",status:"Записан"}]);
    app.module.renderCalendar();
    assert.equal(bar.children[0],first);
    assert.equal(bar.scrollLeft,left);
    assert.equal(app.buttons.masterCalendarDateText.textContent,month);
    assert.equal(app.getSelected(),"2026-12-01");
    app.buttons.goToday.fire("click");app.module.renderCalendar();
    assert.equal(app.getSelected(),"2026-11-14");
    assert.ok(bar.children.some(x=>x.dataset.date==="2026-11-14"));
  });
}


test("fractional CSS tile widths do not leave the visible month one day behind",()=>{
  const app=build({role:"owner",unified:true,date:"2026-12-01"}),bar=app.elements.weekDays;
  bar.clientWidth=350;bar.tilePitch=50.6;
  app.module.bindNavigation();app.module.renderCalendar();
  const first=bar.children[0],jan=bar.children.find(x=>x.dataset.date==="2027-01-01");
  bar.scrollLeft=jan.offsetLeft-first.offsetLeft;bar.fire("scroll");
  assert.equal(app.buttons.masterCalendarDateText.textContent,"Январь 2027");
  assert.equal(app.getSelected(),"2026-12-01");
});
