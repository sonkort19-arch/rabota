/* Fast phone-booking assistant. Reads current CRM orders, never writes business data. */
(function () {
  "use strict";
  const MIN_BOOKING_LEAD=20;
  const timeline=()=>typeof window==="undefined"?require("./booking-timeline.js"):window.__rdBookingTimeline;
  const moscowFormatter=new Intl.DateTimeFormat("en-GB",{
    timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",hourCycle:"h23"
  });
  const dayFormatter=new Intl.DateTimeFormat("ru-RU",{
    timeZone:"UTC",weekday:"short",day:"numeric",month:"long"
  });

  function moscowClock(now) {
    const parts=Object.fromEntries(moscowFormatter.formatToParts(now).map(part=>[part.type,part.value]));
    return {
      today:parts.year+"-"+parts.month+"-"+parts.day,
      minutes:(Number(parts.hour)%24)*60+Number(parts.minute)
    };
  }
  function addDay(iso,days) {
    const [year,month,day]=iso.split("-").map(Number);
    return new Date(Date.UTC(year,month-1,day+days,12)).toISOString().slice(0,10);
  }
  function earliestMinute(date,clock){
    if(date<clock.today)return 1440;
    const boundary=clock.minutes+MIN_BOOKING_LEAD+1;
    if(date===clock.today)return boundary;
    return date===addDay(clock.today,1)?Math.max(0,boundary-1440):0;
  }
  function normalizeMasterNames(masters){
    const names=[],seen=new Set();
    for(const raw of Array.isArray(masters)?masters:[]){
      const name=String(raw||"").trim(),key=name.toLocaleLowerCase("ru");
      if(!name||seen.has(key))continue;
      seen.add(key);names.push(name);
    }
    return names;
  }
  function starts(windows,skip=new Set()){
    return windows.flatMap(({start,end})=>{
      let minute=start;
      while(minute<=end&&skip.has(minute))minute++;
      return minute<=end?[minute]:[];
    });
  }
  function createPlanner({masters,masterRefs=[],orders,draft={},rules,now=new Date()}){
    const engine=timeline(),clock=moscowClock(now),names=normalizeMasterNames(masters);
    const refs=new Map(masterRefs.map(ref=>[ref.master,ref.assignedUserId]));
    const drafts=names.map(master=>({...draft,master,assignedUserId:refs.get(master)}));
    const schedules=engine.createSchedules(orders,drafts,{rules});
    const plans=new Map(names.map((master,i)=>[master,schedules[i]]));
    function day(date,master){
      if(engine.appointmentMinute(date,"00:00")===null)return null;
      return plans.get(master)?.day(date,{earliestMinute:earliestMinute(date,clock)})??null;
    }
    function forDate(date,master){
      const result=day(date,master);
      if(!result?.available)return [];
      return starts(result.windows).map(minute=>({date,time:engine.format(minute),master}));
    }
    function check({date,time,master}){
      if(!/^\d{2}:\d{2}$/.test(time||""))return false;
      const minute=engine.minute(time);
      return minute!==null&&minute>=earliestMinute(date,clock)&&day(date,master)?.check(time).available===true;
    }
    return {day,forDate,check,clock,names};
  }
  const byTime=(a,b)=>a.time.localeCompare(b.time)||a.master.localeCompare(b.master,"ru");
  function candidateSlots({horizon=14,limit=14,...options}){
    const max=Math.max(0,Math.trunc(Number(limit))||0);
    if(!max)return [];
    const planner=createPlanner(options),slots=[];
    for(let offset=0;offset<horizon;offset++){
      const date=addDay(planner.clock.today,offset);
      slots.push(...planner.names.flatMap(master=>planner.forDate(date,master)).sort(byTime));
      if(slots.length>=max)break;
    }
    return slots.slice(0,max);
  }
  function inspectDay({date,...options}){
    const planner=createPlanner(options);
    return planner.names.flatMap(master=>planner.forDate(date,master)).sort(byTime);
  }
  function rescheduleSlots({order,orders,now=new Date(),date,unavailable=[]}){
    const master=String(order?.master??"").trim()||order?.assignedUserId;
    if(!master)return [];
    const engine=timeline(),clock=moscowClock(now);
    const plan=engine.createSchedule(orders,order,{existingOrder:true,excludeId:order.id});
    function forDate(day){
      if(day<clock.today||engine.appointmentMinute(day,"00:00")===null)return [];
      const result=plan.day(day,{earliestMinute:earliestMinute(day,clock)});
      if(!result.available)return [];
      const skip=new Set(unavailable.filter(slot=>slot.date===day).map(slot=>engine.minute(slot.time)));
      if(order.date===day)skip.add(engine.minute(order.time));
      return starts(result.windows,skip).map(minute=>({date:day,time:engine.format(minute),master}));
    }
    const slots=date?forDate(date):[];
    if(!date){
      for(let offset=0;offset<14&&slots.length<3;offset++)slots.push(...forDate(addDay(clock.today,offset)));
    }
    return (date?slots:slots.slice(0,3)).map((slot,index)=>({...slot,recommended:index===0}));
  }
  function rescheduleTimeCheck({order,orders,date,time,now=new Date(),unavailable=[]}){
    const engine=timeline(),absolute=engine.appointmentMinute(date,time);
    if(!order?.id||!/^\d{2}:\d{2}$/.test(time||"")||absolute===null)return {state:"unknown"};
    if(engine.minute(time)<earliestMinute(date,moscowClock(now)))return {state:"past"};
    if(absolute===engine.appointmentMinute(order.date,order.time))return {state:"same"};
    if(unavailable.some(slot=>slot.date===date&&slot.time===time))return {state:"rejected"};
    const check=engine.analyzeDay(orders,date,order,{existingOrder:true,excludeId:order.id}).check(time);
    return {...check,state:check.available?"available":check.conflict?"busy":check.outsideHours?"outside":"unknown"};
  }
  const rescheduleTimeState=options=>rescheduleTimeCheck(options).state;
  const core={candidateSlots,inspectDay,moscowClock,addDay,normalizeMasterNames,createPlanner,
    rescheduleSlots,rescheduleTimeState,rescheduleTimeCheck};
  if(typeof module!=="undefined"&&module.exports)module.exports=core;
  if(typeof document==="undefined")return;

  const make=(tag,cls,text)=>{
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!==undefined)el.textContent=text;
    return el;
  };
  const host=make("div","qs-backdrop");
  host.id="rdQuickSlots";
  host.hidden=true;
  const dialog=make("section","qs-dialog");
  dialog.setAttribute("role","dialog");
  dialog.setAttribute("aria-modal","true");
  dialog.setAttribute("aria-labelledby","qsTitle");
  dialog.tabIndex=-1;
  const heading=make("div","qs-heading");
  const label=make("div","qs-heading-copy");
  const title=make("h2","","Подбор времени");
  title.id="qsTitle";
  label.append(title,make("p","","Подберите время клиенту прямо во время звонка"));
  const closeButton=make("button","qs-close","×");
  closeButton.type="button";
  closeButton.setAttribute("aria-label","Закрыть подбор времени");
  heading.append(label,closeButton);
  const actions=make("div","qs-actions");
  const selectLabel=make("label","qs-filter-label","Мастер");
  const select=make("select","qs-select");
  select.id="qsMaster";
  select.setAttribute("aria-label","Выбрать мастера для поиска свободных окон");
  selectLabel.append(select);
  const refresh=make("button","qs-refresh","Обновить");
  refresh.type="button";
  actions.append(selectLabel,refresh);
  const dates=make("div","qs-date-controls");
  const modeControls=make("div","qs-mode-controls");
  const nearest=make("button","qs-date-chip is-active","Ближайшие свободные");
  nearest.type="button";
  modeControls.append(nearest);
  const dayControls=make("div","qs-day-controls");
  const today=make("button","qs-date-chip","Сегодня");
  const tomorrow=make("button","qs-date-chip","Завтра");
  const custom=make("button","qs-date-chip qs-custom-day","Выбрать дату");
  for(const button of [today,tomorrow,custom])button.type="button";
  dayControls.append(today,tomorrow,custom);
  const dateLabel=make("label","qs-date-label","Дата");
  const dateInput=make("input","qs-date-input");
  dateInput.type="date";dateInput.id="qsDate";dateLabel.hidden=true;
  dateInput.setAttribute("aria-label","Выбрать конкретную дату");
  dateLabel.append(dateInput);
  dates.append(modeControls,dayControls,dateLabel);
  const status=make("p","qs-status");
  status.setAttribute("role","status");
  status.setAttribute("aria-live","polite");
  const list=make("div","qs-list");
  const foot=make("p","qs-footnote",
    "Расчёт по тестовому объёму из настроек. Укажите фактический объём и адрес в заказе.");
  dialog.append(heading,actions,dates,status,list,foot);
  host.append(dialog);
  document.body.append(host);

  let visible=false,busy=false,booking=false,previousFocus=null,latest=null,choice="",runId=0;
  let mode="free",selectedDay="",customDateOpen=false;
  function updateDateControls(){
    const clock=moscowClock(new Date());
    dateInput.min=clock.today;
    dateLabel.hidden=!customDateOpen;
    nearest.classList.toggle("is-active",mode==="free");
    today.classList.toggle("is-active",mode==="day"&&selectedDay===clock.today);
    tomorrow.classList.toggle("is-active",mode==="day"&&selectedDay===addDay(clock.today,1));
    custom.classList.toggle("is-active",customDateOpen||
      mode==="day"&&selectedDay!==clock.today&&selectedDay!==addDay(clock.today,1));
  }
  function selectMode(next){
    mode=next;selectedDay="";customDateOpen=false;updateDateControls();paint();
  }
  function selectDay(date){
    mode="day";selectedDay=date;customDateOpen=false;updateDateControls();paint();
  }
  nearest.addEventListener("click",()=>selectMode("free"));
  today.addEventListener("click",()=>selectDay(moscowClock(new Date()).today));
  tomorrow.addEventListener("click",()=>selectDay(addDay(moscowClock(new Date()).today,1)));
  custom.addEventListener("click",()=>{
    customDateOpen=!customDateOpen;
    if(customDateOpen){
      dateInput.value=selectedDay||moscowClock(new Date()).today;
      dateLabel.hidden=false;dateInput.focus();
    }
    updateDateControls();
  });
  dateInput.addEventListener("change",()=>{
    if(!dateInput.value)return;
    mode="day";selectedDay=dateInput.value;customDateOpen=true;updateDateControls();paint();
  });
  const formatDay=date=>dayFormatter.format(new Date(date+"T12:00:00Z"));
  const namesFrom=data=>normalizeMasterNames(data?.masters);
  function showMasters(data) {
    const names=namesFrom(data);
    const previous=choice;
    select.replaceChildren();
    const all=make("option","","Все мастера");all.value="*";select.append(all);
    names.forEach(name=>{
      const option=make("option","",name);
      option.value=name;
      select.append(option);
    });
    if(previous==="*"||names.some(n=>n===previous))choice=previous;
    else if(typeof COMPANY_ORIGIN!=="undefined"&&COMPANY_ORIGIN)choice="*";
    else choice=names.find(n=>n.toLocaleLowerCase("ru")==="рауль")||names[0]||"*";
    select.value=choice;
  }
  function slotRow(slot){
    const row=make("button","qs-slot qs-slot-available");
    row.type="button";
    row.setAttribute("aria-label",formatDay(slot.date)+" "+slot.time+", "+slot.master+". Свободно");
    row.append(make("strong","",slot.time),
      make("span","qs-slot-meta",slot.master+" · "+formatDay(slot.date)),
      make("span","qs-action","Записать"));
    row.addEventListener("click",()=>chooseSlot(slot));
    return row;
  }
  function paint(message=""){
    if(!visible||!latest)return;
    const all=namesFrom(latest);
    const names=choice==="*"?all:all.filter(name=>name===choice);
    list.replaceChildren();
    list.scrollTop=0;
    updateDateControls();
    if(!names.length){
      status.textContent="Нет доступных мастеров. Проверьте сотрудников и заказы.";
      return;
    }
    if(!latest.ready){
      status.textContent="Расписание недоступно. Обновите заказы.";
      return;
    }
    const options={masters:names,orders:latest.orders,masterRefs:latest.masterRefs};
    const singleDay=mode==="day"&&selectedDay;
    const slots=singleDay?inspectDay({...options,date:selectedDay}):candidateSlots({...options,limit:8});
    status.textContent=message||(singleDay?"Свободное время на "+formatDay(selectedDay):"Ближайшие свободные окна · 14 дней");
    if(!slots.length){
      list.append(make("p","qs-empty",singleDay?"На выбранную дату свободных окон нет.":
        "В ближайшие 14 дней свободных окон нет."));
      return;
    }
    for(const slot of singleDay?slots:slots.slice(0,7))list.append(slotRow(slot));
    if(!singleDay&&slots.length>7)list.append(make("p","qs-more-note","Первые 7 вариантов по времени."));
  }
  function setBusy(value) {
    busy=value;
    refresh.disabled=value;
    select.disabled=value;
    dateInput.disabled=value;
    for(const button of [nearest,today,tomorrow,custom])button.disabled=value;
    for(const btn of list.querySelectorAll(".qs-slot"))
      btn.disabled=value;
  }
  async function readFresh(overrideChoice=false) {
    const token=++runId;
    setBusy(true);
    status.textContent="Обновляем заказы из CRM…";
    try {
      const data=await window.__rdQuickSlotsRead?.();
      if(!visible||token!==runId)return null;
      if(!data||!Array.isArray(data.masters))throw new Error("Не удалось получить доступные мастера.");
      latest=data;
      if(overrideChoice)choice="";
      showMasters(data);
      paint();
      return data;
    }catch(err){
      if(visible&&token===runId)status.textContent="Не удалось проверить актуальное расписание: "+(err?.message||"ошибка сети")+". Попробуйте обновить.";
      return null;
    }finally {
      if(visible&&token===runId)setBusy(false);
    }
  }
  async function chooseSlot(slot) {
    if(busy||!visible)return;
    const data=await readFresh();
    if(!data||!visible)return;
    if(!namesFrom(data).includes(slot.master)){
      paint("Мастер больше недоступен. Выберите другой вариант.");
      return;
    }
    if(!data.ready||!createPlanner(data).check(slot)){
      paint("Расписание изменилось. Время перепроверено — выберите актуальный вариант.");
      return;
    }
    close();
    const success=window.__rdQuickSlotFill?.(slot);
    if(!success)window.alert("Не удалось открыть запись. Обновите страницу CRM.");
  }
  // The dashboard is a read-only suggestion, never a reservation.
  // Re-fetch before pre-filling the existing unsaved order form.
  async function book(slot){
    if(!slot||visible||busy||booking||!window.__rdQuickSlotsRead)return false;
    booking=true;
    try{
      const data=await window.__rdQuickSlotsRead();
      const planner=createPlanner(data);
      if(!data.ready||slot.date>addDay(planner.clock.today,13)||!planner.check(slot)){
        open();
        return false;
      }
      return Boolean(window.__rdQuickSlotFill?.(slot));
    }finally{
      booking=false;
    }
  }
  function open({date=""}={}) {
    if(visible||!window.__rdQuickSlotsRead||!window.__rdQuickSlotFill)return;
    if(!document.getElementById("appScreen")||document.getElementById("appScreen").hidden)return;
    visible=true;
    const selectableDate=/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>=moscowClock(new Date()).today;
    mode=selectableDate?"day":"free";
    selectedDay=selectableDate?date:"";
    customDateOpen=false;dateInput.value=selectedDay;
    updateDateControls();
    previousFocus=document.activeElement;
    host.hidden=false;
    dialog.focus({preventScroll:true});
    readFresh(true);
  }
  function close() {
    if(!visible)return;
    visible=false;runId++;busy=false;
    host.hidden=true;list.replaceChildren();latest=null;
    if(previousFocus?.isConnected)previousFocus.focus?.({preventScroll:true});
  }
  closeButton.addEventListener("click",close);
  host.addEventListener("click",event=>{if(event.target===host)close()});
  document.addEventListener("keydown",event=>{
    if(!visible)return;
    if(event.key==="Escape"){event.preventDefault();close()}
    if(event.key==="Tab") {
      const focusables=[closeButton,select,refresh,nearest,today,tomorrow,custom,
        ...(!dateLabel.hidden?[dateInput]:[]),...list.querySelectorAll("button")]
        .filter(node=>!node.disabled);
      if(!focusables.length)return;
      const first=focusables[0],last=focusables[focusables.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
    }
  });
  select.addEventListener("change",()=>{choice=select.value;paint()});
  refresh.addEventListener("click",()=>readFresh());
  window.__rdQuickSlots={open,close,book,core};
})();
