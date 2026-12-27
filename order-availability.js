/* CRM «Работа»: booking availability in the order editor.
   Suggestions use the current order cache. The database remains authoritative. */
(() => {
  "use strict";
  const $=id=>document.getElementById(id);
  const grid=$("oaMonthGrid"), dayInput=$("orderDate"), timeInput=$("orderTime");
  const masterInput=$("master"), message=$("oaAvailabilityMessage");
  const toggle=$("oaToggle"), calendarBody=$("oaCalendarBody"), dayLoad=$("oaDayLoad");
  const weekStrip=$("oaWeekStrip");
  const addressInput=$("clientAddress"),radiatorsInput=$("radiators"),loopsInput=$("floorLoops");
  const travelInput=$("orderTravelAmount"),travelTime=$("orderTravelTime");
  const timingSummary=$("oaTimingSummary"),timeWarning=$("oaTimeWarning");
  const timeline=window.__rdBookingTimeline;
  if(!grid||!dayInput||!timeInput||!masterInput||!message||!toggle||!calendarBody||!dayLoad)return;

  let orders=[],editingId=null,visible=false,viewYear=null,viewMonth=null;
  let getAssigneeId=()=>null,isReady=()=>true,getService=()=>({});
  let plan=null,planSource=null,prepare=null,visitSource=null,canPlan=false;
  let renderedDate=null,renderedMonth=null,weekViewport=null;

  const masterKey=value=>String(value||"").trim().toLocaleLowerCase("ru");
  const loadLabels={free:"Свободно",light:"Есть окно",full:"Нет окна",completed:"Все выполнены"};
  const moscowDateFormatter=new Intl.DateTimeFormat("en-GB",{
    timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"
  });
  const dateFormatter=new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",year:"numeric"});
  const iso=(year,month,day)=>[String(year).padStart(4,"0"),String(month).padStart(2,"0"),String(day).padStart(2,"0")].join("-");
  function parseDay(value){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||"")))return null;
    const [year,month,day]=value.split("-").map(Number);
    const date=new Date(year,month-1,day,12);
    return date.getFullYear()===year&&date.getMonth()===month-1&&date.getDate()===day?date:null;
  }
  function moscowToday(){
    const fields=Object.fromEntries(moscowDateFormatter.formatToParts(new Date()).map(part=>[part.type,part.value]));
    return iso(fields.year,fields.month,fields.day);
  }
  const dateText=value=>{
    const date=parseDay(value);
    return date?dateFormatter.format(date):"Выберите дату";
  };
  function readDraft(){
    const master=masterInput.value.trim(),assignedUserId=master?getAssigneeId(master):null;
    return {...getService(),master,assignedUserId,address:addressInput.value,travelAmount:travelInput.value,
      radiators:radiatorsInput.value,floorLoops:loopsInput.value};
  }
  function updatePlan(){
    const draft=readDraft(),{master,assignedUserId}=draft;
    const rules=timeline.schedule(),ready=isReady();
    const visitKey=[orders,window.__rdOrdersRevision,editingId,masterKey(master),assignedUserId,rules,ready,
      window.__rdBusinessSettings?.value("diagnostic")?.durationMinutes];
    canPlan=Boolean(master)&&ready;
    if(!visitSource||!visitKey.every((value,i)=>value===visitSource[i])){
      prepare=timeline.prepareDraft(canPlan?orders:[],draft,{rules,excludeId:editingId});
      visitSource=visitKey;
    }
    // A changed street does not affect timing until the route crosses the town
    // boundary. Keep the actual address in the form for saving, not in this key.
    const source=[prepare,timeline.isOutOfTown(draft.address),draft.travelAmount,
      draft.radiators,draft.floorLoops,draft.serviceType,timeline.workMinutes(draft,rules)];
    if(planSource&&source.every((value,i)=>value===planSource[i]))return false;
    planSource=source;
    plan=prepare(draft);
    setLiveText(travelTime,"Поездка · "+durationLabel(timeline.tripMinutes(draft,rules)));
    return true;
  }
  const dayPlan=date=>canPlan&&parseDay(date)?plan.day(date):null;
  const unavailableLabel=()=>masterKey(masterInput.value)?"Расписание недоступно":"Выберите мастера";
  function setExpanded(expanded){
    calendarBody.hidden=!expanded;
    toggle.setAttribute("aria-expanded",String(expanded));
    $("oaCalendar").classList.toggle("is-expanded",expanded);
    updateHeader();
  }
  function updateHeader(){
    const stats=dayPlan(dayInput.value);
    $("oaSelectedDate").textContent=dateText(dayInput.value);
    const state=stats?.level||"unknown";
    dayLoad.className="oa-load oa-load-"+state;
    dayLoad.textContent=stats?.existingOverrun?"Вне графика":loadLabels[state]||unavailableLabel();
    toggle.setAttribute("aria-label",dateText(dayInput.value)+". "+(stats?.label||unavailableLabel())+
      (calendarBody.hidden?". Открыть календарь":". Свернуть календарь"));
  }
  function el(tag,cls,value){
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(value!==undefined)node.textContent=String(value);
    return node;
  }
  function setMonthFromDate(date){
    const actual=parseDay(date)||parseDay(moscowToday());
    viewYear=actual.getFullYear();viewMonth=actual.getMonth();
  }
  function changeMonth(delta){
    const d=new Date(viewYear,viewMonth+delta,1,12);
    viewYear=d.getFullYear();viewMonth=d.getMonth();
    renderMonth();
  }
  function selectDate(date,fromStrip=false){
    if(dayInput.value!==date){
      dayInput.value=date;
      timeInput.value=""; // A time from a different date must never carry over.
      setMonthFromDate(date); // Week selection can cross into another month.
    }
    if(!fromStrip)nativeWeek?.requestDate(window.__rdCalendarUtils.weekDates(date).monday);
    render();
    setExpanded(false);
    if(document.activeElement && calendarBody.contains(document.activeElement))
      toggle.focus({preventScroll:true});
  }
  // Reuse the same native scrolling controller as the Orders calendar.
  // Browsing changes only the visible month label, never the draft's date or time.
  const weekMonth=$("oaWeekMonthLabel");
  function paintDateTile(button,date,selectedDate,base,prefix){
    const stats=dayPlan(date),level=stats?.level||"unknown";
    button.className=base+" "+prefix+level+(date===selectedDate?" is-selected":"");
    button.dataset.available=String(Boolean(stats?.available));
    button.setAttribute("aria-pressed",String(date===selectedDate));
    button.setAttribute("aria-label",dateText(date)+". "+(stats?.label||unavailableLabel()));
    return stats;
  }
  function paintWeekTile(button,date,selectedDate){
    paintDateTile(button,date,selectedDate,"oa-week-day","oa-week-");
  }
  function createWeekTile(date,selectedDate){
    const day=parseDay(date),names=["Пн","Вт","Ср","Чт","Пт","Сб","Вс"];
    const button=el("button","oa-week-day");
    button.type="button";button.dataset.date=date;
    button.append(el("span","oa-week-name",names[(day.getDay()+6)%7]),
      el("strong","oa-week-number",day.getDate()));
    button.addEventListener("click",()=>selectDate(date,true));
    paintWeekTile(button,date,selectedDate);
    return button;
  }
  const nativeWeek=weekStrip&&window.__rdCalendarUtils.createNativeDateStrip({
    element:weekStrip,createTile:createWeekTile,paintTile:paintWeekTile,
    getSelectedDate:()=>dayInput.value,isEnabled:()=>visible,isActive:()=>visible,
    onViewport(date){
      if(!date)return;
      const monthChanged=weekViewport?.slice(0,7)!==date.slice(0,7);
      weekViewport=date;
      // The expanded month grid follows a swipe across months without selecting
      // any date or clearing the draft time. Desktop month buttons still work.
      if(monthChanged&&!calendarBody.hidden){
        setMonthFromDate(date);
        renderMonth();
      }
      if(weekMonth){
        const label=parseDay(date).toLocaleDateString("ru-RU",{month:"long",year:"numeric"}).replace(/\s*г\.?$/i,"").trim();
        const value=label.charAt(0).toUpperCase()+label.slice(1);
        if(weekMonth.textContent!==value)weekMonth.textContent=value;
      }
    }
  });
  nativeWeek?.bind();
  function renderWeek(dataChanged){
    if(!nativeWeek)return;
    const selected=dayInput.value;
    if(!parseDay(selected)){nativeWeek.reset();weekViewport=null;if(weekMonth)weekMonth.textContent="";return;}
    nativeWeek.render(selected,dataChanged);
  }
  function renderMonth(){
    const first=new Date(viewYear,viewMonth,1,12);
    const month=iso(viewYear,viewMonth+1,1);
    if(renderedMonth!==month){
      renderedMonth=month;
      const monthName=first.toLocaleDateString("ru-RU",{month:"long",year:"numeric"});
      $("oaMonthTitle").textContent=monthName.charAt(0).toUpperCase()+monthName.slice(1);
      const firstColumn=(first.getDay()+6)%7;
      const days=new Date(viewYear,viewMonth+1,0).getDate();
      const frag=document.createDocumentFragment();
      for(let i=0;i<firstColumn;i++)frag.append(el("span","oa-empty-day"));
      for(let day=1;day<=days;day++){
        const date=iso(viewYear,viewMonth+1,day),button=el("button","oa-day");
        button.type="button";
        button.dataset.date=date;
        button.append(el("span","oa-day-number",day),el("span","oa-day-count"));
        button.addEventListener("click",()=>selectDate(date));
        frag.append(button);
      }
      grid.replaceChildren(frag);
    }
    const today=moscowToday();
    for(const button of grid.querySelectorAll(".oa-day")){
      const date=button.dataset.date;
      const stats=paintDateTile(button,date,dayInput.value,"oa-day","oa-");
      button.classList.toggle("is-today",date===today);
      button.lastElementChild.textContent=stats?String(stats.count):"—";
    }
  }
  function renderDay(){
    const date=dayInput.value;
    const stats=dayPlan(date);
    const existing=$("oaExistingBookings"),slots=$("oaSlotSuggestions");
    existing.replaceChildren();slots.replaceChildren();
    message.className="oa-message";
    if(!parseDay(date)){
      message.textContent="Выберите день в календаре.";
      return;
    }
    if(!stats){
      message.textContent=unavailableLabel();
      return;
    }
    if(!stats.incomplete||stats.level==="full")message.classList.add("oa-message-"+stats.level);
    message.textContent=stats.existingOverrun?"Запланированные работы выходят за рабочее время.":
      stats.incomplete?"Уточните время и объём действующих заказов.":
      stats.level==="completed"?"Все заказы выполнены. "+(stats.available?"Запись доступна.":"Подходящего окна нет."):
      stats.available?"Есть подходящее окно.":"Подходящего окна нет.";
    if(stats.blocks.length){
      existing.append(el("div","oa-subtitle","Назначенные заказы"));
      for(const block of stats.blocks){
        const row=el("div","oa-booking-row");
        const start=timeline.format(block.start);
        const caption=block.date===date?start:
          dateText(block.date)+" · ≈ "+start+"–"+timeline.format(block.end);
        row.append(el("strong","",caption),el("span","",block.name));
        existing.append(row);
      }
    }
    if(stats.available)slots.append(el("div","oa-subtitle",stats.general?"Ориентировочное время":
      stats.diagnostic?"Свободное время":"Ближайшее время"));
    const starts=stats.windows.slice(0,3).map(window=>window.start);
    const last=stats.windows.at(-1)?.end;
    if(stats.diagnostic&&starts.length<3&&last>starts.at(-1))starts.push(last);
    for(const start of starts){
      const time=timeline.format(start);
      const button=el("button","oa-slot "+(stats.general?"oa-slot-general":"oa-slot-available"));
      button.type="button";
      button.dataset.time=time;
      button.dataset.baseLabel=stats.general?"По тестовому объёму":"Свободно";
      button.setAttribute("aria-label",time+" · "+button.dataset.baseLabel);
      button.append(el("strong","",time),el("small","",button.dataset.baseLabel));
      button.addEventListener("click",()=>{
        timeInput.value=time;
        timeInput.dispatchEvent(new Event("change",{bubbles:true}));
      });
      slots.append(button);
    }
    if(stats.general){
      const emptyVolume=radiatorsInput.value!==""&&loopsInput.value!=="";
      slots.append(el("p","oa-slot-note",emptyVolume?"Укажите количество радиаторов или контуров.":
        "Укажите оба количества. Для отсутствующей услуги введите 0."));
    }
  }
  function setLiveText(node,text){
    if(!node)return;
    if(node.textContent!==text)node.textContent=text;
    node.hidden=!text;
  }
  function durationLabel(duration){
    const hours=Math.floor(duration/60),minutes=duration%60;
    return [hours&&hours+" ч",minutes&&minutes+" мин"].filter(Boolean).join(" ")||"0 мин";
  }
  function renderTiming(){
    const date=dayInput.value;
    if(!visible||!plan||!parseDay(date)){
      setLiveText(timingSummary,"");
      setLiveText(timeWarning,"");
      timeInput.removeAttribute("aria-invalid");
      return;
    }
    const stats=plan.day(date),manualTime=timeInput.value;
    const time=manualTime||(canPlan?stats.earliest:null);
    const check=time?stats.check(time):null;
    const timing=[];
    if(time&&!manualTime)timing.push("При записи на "+time);
    timing.push("Работы "+durationLabel(stats.duration));
    if(check)timing.push("Окончание "+timeline.format(check.end));
    if(canPlan&&check?.available)timing.push("Следующая запись "+(check.next||"недоступна"));
    setLiveText(timingSummary,stats.general?"":timing.join(" · "));
    const warnings=[];
    if(manualTime&&check){
      const rules=timeline.schedule();
      if(canPlan&&check.conflict)warnings.push(check.exactConflict?"На это время уже есть заказ.":
        stats.general?"Возможно пересечение по тестовому объёму.":"Пересечение заказов с учётом дороги.");
      if(check.arrivalOutsideHours)warnings.push(check.arrivalHint);
      if(check.afterClosing&&!stats.general)warnings.push("Работы закончатся после "+rules.end+".");
      if(!warnings.length&&canPlan&&!check.available&&!stats.general)
        warnings.push(stats.incomplete?"Проверьте занятость мастера.":"Выбранное время недоступно.");
      if(warnings.length&&canPlan&&check.alternative&&check.alternative!==manualTime)
        warnings.push("Ближайшее окно "+check.alternative+".");
    }
    setLiveText(timeWarning,warnings.join(" "));
    if(warnings.length)timeInput.setAttribute("aria-invalid","true");
    else timeInput.removeAttribute("aria-invalid");
  }
  function renderSlots(){
    for(const button of $("oaSlotSuggestions").querySelectorAll(".oa-slot")){
      const selected=button.dataset.time===timeInput.value;
      button.classList.toggle("is-selected",selected);
      button.setAttribute("aria-pressed",String(selected));
      const caption=button.querySelector("small");
      caption.textContent=selected?"Выбрано":button.dataset.baseLabel;
    }
    renderTiming();
  }
  function render(){
    if(!visible)return;
    const dataChanged=updatePlan();
    if(viewYear===null)setMonthFromDate(dayInput.value);
    const dateChanged=renderedDate!==dayInput.value;
    renderedDate=dayInput.value;
    updateHeader();
    if(!calendarBody.hidden)renderMonth();
    renderWeek(dataChanged);
    if(dataChanged||dateChanged)renderDay();
    renderSlots();
  }
  toggle.addEventListener("click",()=>{
    if(calendarBody.hidden){
      const selected=dayInput.value;
      const inView=weekViewport&&selected>=weekViewport&&
        selected<=window.__rdCalendarUtils.addDays(weekViewport,6);
      setMonthFromDate(inView?selected:weekViewport||selected);
      setExpanded(true);
      renderMonth();
    }else setExpanded(false);
  });
  $("oaPrevMonth").addEventListener("click",()=>changeMonth(-1));
  $("oaNextMonth").addEventListener("click",()=>changeMonth(1));
  $("oaToday").addEventListener("click",()=>{
    const today=moscowToday();
    setMonthFromDate(today);
    selectDate(today);
  });
  for(const input of [masterInput,addressInput,radiatorsInput,loopsInput,travelInput]){
    input.addEventListener("input",render);
    input.addEventListener("change",render);
  }
  timeInput.addEventListener("input",renderSlots);
  timeInput.addEventListener("change",renderSlots);
  window.__rdOrderAvailability={
    open(rows,id,options={}){
      getAssigneeId=options.getAssigneeId||(()=>null);
      isReady=options.isReady||(()=>true);
      getService=options.getService||(()=>({}));
      orders=Array.isArray(rows)?rows:[];
      editingId=id==null?null:String(id);
      nativeWeek?.reset();weekViewport=null;planSource=null;visitSource=null;
      visible=true;
      setMonthFromDate(dayInput.value);
      setExpanded(false);
      render();
    },
    refresh(rows){
      if(Array.isArray(rows))orders=rows;
      if(!visible)return;
      if(renderedDate!==dayInput.value){
        setMonthFromDate(dayInput.value);
        if(parseDay(dayInput.value))nativeWeek?.requestDate(window.__rdCalendarUtils.weekDates(dayInput.value).monday);
      }
      render();
    },
    close(){
      visible=false;
      getService=()=>({});getAssigneeId=()=>null;
      nativeWeek?.reset();weekViewport=null;plan=null;planSource=null;prepare=null;visitSource=null;canPlan=false;
      if(weekMonth)weekMonth.textContent="";
      editingId=null;
      setLiveText(travelTime,"");
      renderTiming();
      setExpanded(false);
    },
    inspect(date,master){
      if(!masterKey(master)||!parseDay(date)||!isReady())return null;
      const draft={master,assignedUserId:getAssigneeId(master)};
      const all=timeline.forMaster(orders,draft).filter(order=>order.date===date&&order.status!=="Отменён");
      return {...timeline.analyzeDay(orders,date,draft),all};
    },
    checkSelection(){
      if(!visible||!parseDay(dayInput.value))return null;
      render();
      const day=plan.day(dayInput.value);
      // An unfinished quote uses a test volume for suggestions. Validate a save
      // with the actual duration of a stored order, including unknown volume.
      const actual=day.general&&canPlan?timeline.analyzeDay(orders,dayInput.value,readDraft(),
        {excludeId:editingId,existingOrder:true}):day;
      return actual.check(timeInput.value);
    },
    checkTime(time,date,master,draft={}){
      if(!masterKey(master)||!parseDay(date)||timeline.minute(time)===null||!isReady())return "unknown";
      const stats=timeline.analyzeDay(orders,date,{assignedUserId:getAssigneeId(master),...draft,master});
      const check=stats.check(time);
      return check.available?"available":stats.incomplete&&!check.conflict&&!check.outsideHours?"unknown":"busy";
    }
  };
})();
