/* CRM «Работа»: booking availability in the order editor.
   Suggestions use the current order cache. The database remains authoritative. */
(() => {
  "use strict";
  const $=id=>document.getElementById(id);
  const grid=$("oaMonthGrid"), dayInput=$("orderDate"), timeInput=$("orderTime");
  const masterInput=$("master"), message=$("oaAvailabilityMessage");
  const toggle=$("oaToggle"), calendarBody=$("oaCalendarBody"), dayLoad=$("oaDayLoad");
  const weekStrip=$("oaWeekStrip");
  if(!grid||!dayInput||!timeInput||!masterInput||!message||!toggle||!calendarBody||!dayLoad)return;

  const rules=()=>window.__rdBusinessSettings?.value("schedule");
  let orders=[],editingId=null,visible=false,viewYear=null,viewMonth=null;
  let bookingsByDate=new Map(),renderedDate=null,weekViewport=null,weekSource=null;
  let capacitySource=null,capacityPlanner=null;
  function prepareCapacity(){
    const api=window.__rdCalendarLoad;
    if(!api?.createCapacityPlanner)return false;
    const now=api.planningClock();
    const ready=typeof navigator==="undefined"||navigator.onLine!==false;
    const source=[orders,masterKey(masterInput.value),rules(),editingId,now.date,now.minutes,ready];
    if(capacitySource&&source.every((value,i)=>value===capacitySource[i]))return false;
    capacitySource=source;
    capacityPlanner=api.createCapacityPlanner(orders,{masters:[masterInput.value],now,schedule:rules(),ready,excludeId:editingId});
    return true;
  }
  const capacityFor=date=>masterKey(masterInput.value)&&capacityPlanner?capacityPlanner(date):null;
  function renderCapacityHint(){
    const hint=$("oaCapacityHint");
    if(!hint)return;
    const label=capacityFor(dayInput.value)?.label||"Выберите мастера для оценки свободных окон";
    if(hint.textContent!==label)hint.textContent=label;
  }

  const masterKey=value=>String(value||"").trim().toLocaleLowerCase("ru");
  const moscowDateFormatter=new Intl.DateTimeFormat("en-GB",{
    timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"
  });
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
    return date?date.toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"}):"Выберите дату";
  };
  const mins=value=>{
    const match=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value||""));
    return match?Number(match[1])*60+Number(match[2]):null;
  };
  const isOwn=order=>editingId!==null&&String(order.id)===String(editingId);
  function setOrders(rows){
    if(rows===orders)return;
    orders=rows;
    bookingsByDate=new Map();
    for(const order of rows){
      if(order.status==="Отменён"||!order.date)continue;
      const key=masterKey(order.master);
      if(!key)continue;
      if(!bookingsByDate.has(order.date))bookingsByDate.set(order.date,new Map());
      const bookings=bookingsByDate.get(order.date);
      if(!bookings.has(key))bookings.set(key,[]);
      bookings.get(key).push(order);
    }
    for(const bookings of bookingsByDate.values()){
      for(const group of bookings.values())
        group.sort((a,b)=>String(a.time||"").localeCompare(String(b.time||"")));
    }
  }
  function bookingsFor(date,master){
    const key=masterKey(master);
    if(!key)return null;
    return bookingsByDate.get(date)?.get(key)??[];
  }
  function availability(date,master){
    const all=bookingsFor(date,master);
    if(!all)return null;
    return {all,count:all.length};
  }
  function setExpanded(expanded){
    calendarBody.hidden=!expanded;
    toggle.setAttribute("aria-expanded",String(expanded));
    $("oaCalendar").classList.toggle("is-expanded",expanded);
    updateHeader();
  }
  function updateHeader(){
    const stats=availability(dayInput.value,masterInput.value);
    $("oaSelectedDate").textContent=dateText(dayInput.value);
    const count=stats?stats.count:null;
    const state=count===null?"unknown":count>0?"partial":"free";
    dayLoad.className="oa-load oa-load-"+state;
    dayLoad.textContent=count===null?"Выберите мастера":count+" "+(count===1?"заказ":count>=2&&count<=4?"заказа":"заказов");
    toggle.setAttribute("aria-label","Дата: "+dateText(dayInput.value)+". "+
      (stats?stats.count+" записей":"Мастер не выбран")+
      (calendarBody.hidden?". Открыть календарь":". Свернуть календарь"));
  }
  function timeState(time,date,master){
    const bookings=bookingsFor(date,master),start=mins(time);
    if(!bookings||start===null)return "unknown";
    // Check ALL existing starts before warning about near-time bookings:
    // otherwise the earlier 10:00 booking can hide an exact 13:00 collision.
    const estimatedGap=window.__rdBusinessSettingsModel?.bookingGapMinutes(rules())??200;
    let unknown=false,tight=false;
    for(const order of bookings){
      if(isOwn(order))continue;
      const booked=mins(order.time);
      if(booked===start)return "busy";
      if(booked===null)unknown=true;
      else if(Math.abs(start-booked)<estimatedGap)tight=true;
    }
    return unknown?"unknown":tight?"tight":"available";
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
  function paintWeekTile(button,date,selectedDate){
    const load=capacityFor(date);
    const level=load?.level||"unknown";
    button.className="oa-week-day oa-week-"+level+(date===selectedDate?" is-selected":"");
    button.setAttribute("aria-pressed",String(date===selectedDate));
    button.setAttribute("aria-label",dateText(date)+": "+
      (load?.label||"Выберите мастера для оценки загруженности"));
    button.setAttribute("title",load?.label||"Выберите мастера");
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
  function renderWeek(){
    if(!nativeWeek)return;
    const selected=dayInput.value;
    if(!parseDay(selected)){nativeWeek.reset();weekViewport=null;weekSource=null;if(weekMonth)weekMonth.textContent="";return;}
    const source=[orders,masterKey(masterInput.value),rules(),capacityPlanner];
    const dataChanged=!weekSource||source.some((value,i)=>value!==weekSource[i]);
    weekSource=source;
    nativeWeek.render(selected,dataChanged);
  }
  function renderMonth(){
    const first=new Date(viewYear,viewMonth,1,12);
    const monthName=first.toLocaleDateString("ru-RU",{month:"long",year:"numeric"});
    $("oaMonthTitle").textContent=monthName.charAt(0).toUpperCase()+monthName.slice(1);
    $("oaSelectedDate").textContent=dateText(dayInput.value);
    const firstColumn=(first.getDay()+6)%7;
    const days=new Date(viewYear,viewMonth+1,0).getDate();
    const frag=document.createDocumentFragment();
    for(let i=0;i<firstColumn;i++)frag.append(el("span","oa-empty-day"));
    const chosen=dayInput.value;
    const today=moscowToday();
    for(let day=1;day<=days;day++){
      const date=iso(viewYear,viewMonth+1,day);
      const stats=availability(date,masterInput.value);
      const load=capacityFor(date);
      const severity=load?"capacity-"+load.level:"unknown";
      const button=el("button","oa-day oa-"+severity+(date===chosen?" is-selected":"")+(date===today?" is-today":""));
      button.type="button";
      button.dataset.date=date;
      button.setAttribute("aria-pressed",String(date===chosen));
      button.setAttribute("aria-label",dateText(date)+": "+(load?.label||"Выберите мастера"));
      button.append(el("span","oa-day-number",day));
      button.append(el("span","oa-day-count",load?.capacity!=null&&load.level!=="completed"?String(load.capacity):"—"));
      button.addEventListener("click",()=>selectDate(date));
      frag.append(button);
    }
    grid.replaceChildren(frag);
  }
  // Compact occupancy note inside the *single* time-selection group.
  // Finish times remain estimated from scope and travel; do not imply certainty.
  function renderBusySummary(blocks,date){
    const helper=window.__rdBookingTimeline;
    if(!blocks.length)return null;
    const summary=el("div","oa-busy-summary");
    summary.setAttribute("aria-label","Занятость мастера. Время окончания примерное.");
    summary.append(el("strong","oa-busy-prefix","Занято:"));
    for(const block of blocks){
      const entry=el("span","oa-busy-entry");
      const time=block.end===null?
        "с "+helper.format(block.start)+" · конец уточняется":
        "≈ "+(block.date===date?"":dateText(block.date)+", ")+
        helper.format(block.start)+"–"+helper.format(block.end);
      entry.append(el("span","oa-busy-person",block.name+" ·"),
        el("span","oa-busy-time",time));
      summary.append(entry);
    }
    return summary;
  }
  function renderDay(){
    const date=dayInput.value;
    const master=masterInput.value;
    const stats=availability(date,master);
    const existing=$("oaExistingBookings"),slots=$("oaSlotSuggestions");
    existing.replaceChildren();slots.replaceChildren();
    message.className="oa-message";
    if(!parseDay(date)){
      message.textContent="Выберите день в календаре.";
      return;
    }
    if(!masterKey(master)){
      message.textContent="Укажите мастера, чтобы увидеть его занятость.";
      return;
    }
    if(!stats)return;
    const raulQuick=document.getElementById("orderOverlay")?.classList.contains("master-quick");
    const timeline=window.__rdBookingTimeline;
    const blocks=raulQuick&&timeline?timeline.forDay(orders,date,master,editingId,
      window.__rdCalendarLoad?.travelMinutes):[];
    if(stats.count>0){
      message.classList.add("oa-message-partial");
      message.textContent="На день уже назначено "+stats.count+" заказ(ов). Дополнительная запись допускается, но проверьте время работы и дорогу.";
    }else if(blocks.length){
      message.classList.add("oa-message-partial");
      message.textContent="Работа с предыдущей даты может закончиться в этот день.";
    }else{
      message.classList.add("oa-message-free");
      message.textContent="Записей пока нет. Выберите удобное время.";
    }
    if(stats.all.length&&!raulQuick){
      existing.append(el("div","oa-subtitle","Занято:"));
      for(const order of stats.all){
        const row=el("div","oa-booking-row");
        row.append(el("strong","",order.time||"Время не указано"));
        row.append(el("span","",order.name||"Клиент"));
        if(isOwn(order))row.append(el("small","","Этот заказ"));
        existing.append(row);
      }
    }
    slots.append(el("div","oa-subtitle",raulQuick?"Время":"Выберите время"));
    if(raulQuick){
      const summary=renderBusySummary(blocks,date);
      if(summary)slots.append(summary);
    }
    let available=0;
    // The four compact suggestions are exclusive to Raul's quick form.
    // Each time still goes through the same busy/tight/available checks.
    const times=window.__rdBusinessSettingsModel?.suggestedTimes(rules(),raulQuick)??
      (raulQuick?["10:00","12:30","15:00","18:00"]:["10:00","15:00","18:00"]);
    for(const time of times){
      const state=timeState(time,date,master);
      const estimatedBusy=raulQuick?timeline?.findInDay(blocks,time):null;
      const displayState=estimatedBusy?"busy":state;
      const label=estimatedBusy?(raulQuick?"Занято":"≈ Занят"):
        displayState==="busy"?"Занято":displayState==="tight"?(raulQuick?"Рядом":"Рядом с заказом"):
        displayState==="unknown"?"Уточнить":"Свободно";
      const selectable=!estimatedBusy&&(state==="available"||state==="tight");
      const button=el("button","oa-slot oa-slot-"+displayState+(selectable&&timeInput.value===time?" is-selected":""));
      button.type="button";
      button.disabled=!selectable;
      button.setAttribute("aria-label",time+": "+(raulQuick&&displayState==="tight"?
        "Рядом с заказом, уточните время перед записью":
        raulQuick&&estimatedBusy?"Занято по расчёту, окончание примерное":label));
      button.setAttribute("aria-pressed",String(timeInput.value===time));
      button.dataset.baseLabel=label;
      button.append(el("strong","",time),el("small","",timeInput.value===time&&selectable?(state==="tight"?(raulQuick?"Выбрано":"Выбрано · плотно"):"Выбрано"):label));
      if(!button.disabled){
        available++;
        button.addEventListener("click",()=>{
          timeInput.value=time;
          timeInput.dispatchEvent(new Event("change",{bubbles:true}));
          renderSlots();
        });
      }
      slots.append(button);
    }
    if(!available)
      slots.append(el("p","oa-no-slots","На стандартных часах есть совпадения или неизвестная занятость. Уточните время вручную."));
    slots.append(el("p","oa-slot-note",raulQuick?
      "Окончание примерное (работа + дорога). Жёлтый — запись рядом, проверьте время.":
      "Точное совпадение времени запрещено. Плотная запись допускается после подтверждения; проверка повторится при сохранении."));
  }
  function renderSlots(){
    for(const button of $("oaSlotSuggestions").querySelectorAll(".oa-slot")){
      const selected=button.querySelector("strong")?.textContent===timeInput.value&&!button.disabled;
      button.classList.toggle("is-selected",selected);
      button.setAttribute("aria-pressed",String(selected));
      const caption=button.querySelector("small");
      if(caption)caption.textContent=selected?(button.classList.contains("oa-slot-tight")&&
        !document.getElementById("orderOverlay")?.classList.contains("master-quick")?
        "Выбрано · плотно":"Выбрано"):button.dataset.baseLabel||"";
    }
  }
  function render(){
    if(!visible)return;
    if(viewYear===null)setMonthFromDate(dayInput.value);
    renderedDate=dayInput.value;
    updateHeader();
    prepareCapacity();
    if(!calendarBody.hidden)renderMonth();
    renderWeek();
    renderDay();
    renderCapacityHint();
  }
  toggle.addEventListener("click",()=>{
    if(calendarBody.hidden){
      setMonthFromDate(weekViewport||dayInput.value);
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
  masterInput.addEventListener("input",render);
  masterInput.addEventListener("change",render);
  timeInput.addEventListener("input",renderSlots);
  timeInput.addEventListener("change",renderSlots);
  window.__rdOrderAvailability={
    open(rows,id){
      setOrders(Array.isArray(rows)?rows:[]);
      editingId=id==null?null:String(id);
      nativeWeek?.reset();weekViewport=null;weekSource=null;capacitySource=null;capacityPlanner=null;
      visible=true;
      setMonthFromDate(dayInput.value);
      setExpanded(false);
      render();
    },
    refresh(rows){
      if(Array.isArray(rows))setOrders(rows);
      if(!visible)return;
      if(renderedDate!==dayInput.value){
        setMonthFromDate(dayInput.value);
        if(parseDay(dayInput.value))nativeWeek?.requestDate(window.__rdCalendarUtils.weekDates(dayInput.value).monday);
      }
      render();
    },
    refreshCapacity(){
      if(!visible||!prepareCapacity())return;
      renderWeek();renderCapacityHint();
      if(!calendarBody.hidden)renderMonth();
    },
    close(){
      visible=false;
      capacitySource=null;capacityPlanner=null;
      nativeWeek?.reset();weekViewport=null;weekSource=null;
      if(weekMonth)weekMonth.textContent="";
      editingId=null;
      setExpanded(false);
    },
    inspect(date,master){
      const stats=availability(date,master);
      return stats?{...stats,all:stats.all.slice()}:null;
    },
    checkTime(time,date,master){return timeState(time,date,master)}
  };
})();
