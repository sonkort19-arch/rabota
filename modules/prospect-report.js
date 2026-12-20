"use strict";
(function(root){
  const sources=root?.__rdOrderFieldReportModel??
    (typeof module==="object"&&module.exports?require("../order-field-report-model.js"):null);
  const periods=[
    ["today","Сегодня"],["yesterday","Вчера"],["week","Текущая неделя"],["lastWeek","Прошлая неделя"],
    ["month","Текущий месяц"],["previous","Прошлый месяц"],["custom","Произвольный период"],["all","За всё время"]
  ];
  const {moscowDay}=sources;
  function bounds(period="week",today=moscowDay(new Date()),from,to){
    if(period!=="lastWeek")return sources.bounds(period,today,from,to);
    const previous=new Date(today+"T12:00:00Z");
    previous.setUTCDate(previous.getUTCDate()-7);
    return sources.bounds("week",previous.toISOString().slice(0,10));
  }

  // Never apply creation-date or creator filters to later events. In particular,
  // conversion follows the original cohort for its entire life, including rebooking.
  function build(data,{period="week",today,from,to,employee,source,finance={},now=Date.now(),hiddenAmounts=false}={}){
    const [start,end]=bounds(period,today,from,to);
    function within(date){
      const day=moscowDay(date);
      return day&&(!start||day>=start)&&(!end||day<=end);
    }
    const mine=actor=>!employee||actor===employee;
    const inquiries=new Map();
    for(const row of data.inquiries){
      if(!source||row.source===source)inquiries.set(row.id,row);
    }
    const rows={
      clients:[],inquiries:[],repeated:[],active:[],waiting:[],overdue:[],converted:[],booked:[],
      attempts:[],declined:[],unreachable:[],orders:[],cancelled:[],paid:[],profit:[],review:[]
    };
    const seenOrders=new Set(),converted=new Set(),booked=new Set(),orders=[];
    for(const order of data.orders){
      const inquiry=inquiries.get(order.inquiry_id);
      if(!inquiry||seenOrders.has(order.id))continue;
      seenOrders.add(order.id);
      converted.add(inquiry.id);
      if(!mine(order.created_by))continue;
      const item={...order,client_source:inquiry.source,inquiry};
      orders.push(item);
      if(within(order.created_at)){
        rows.orders.push(item);
        if(!booked.has(inquiry.id)){
          rows.booked.push(item);
          booked.add(inquiry.id);
        }
      }
      if(within(order.cancelled_at))rows.cancelled.push(item);
    }
    const clients=new Set();
    for(const item of inquiries.values()){
      if(!mine(item.created_by)||!within(item.created_at))continue;
      rows.inquiries.push(item);
      if(!clients.has(item.prospect_id))rows.clients.push(item);
      clients.add(item.prospect_id);
      if(item.is_repeat)rows.repeated.push(item);
      if(converted.has(item.id))rows.converted.push(item);
      if(item.status!=="active")continue;
      rows.active.push(item);
      if(Date.parse(item.overdue_at)<now)rows.overdue.push(item);
      else if((item.mode==="client"||item.mode==="whatsapp")&&Date.parse(item.due_at)>now)
        rows.waiting.push(item);
    }
    const reasons=new Map(),seenEvents=new Set(),unreachable=new Set();
    for(const event of data.events){
      const inquiry=inquiries.get(event.inquiry_id);
      if(!inquiry||seenEvents.has(event.id)||!mine(event.actor_id)||!within(event.created_at))continue;
      seenEvents.add(event.id);
      const item={...event,inquiry};
      if(item.call_attempt)rows.attempts.push(item);
      if(item.action==="unreachable"&&!unreachable.has(inquiry.prospect_id)){
        rows.unreachable.push(item);
        unreachable.add(inquiry.prospect_id);
      }
      if(item.action==="decline"){
        rows.declined.push(item);
        if(!reasons.has(item.reason))reasons.set(item.reason,[]);
        reasons.get(item.reason).push(item);
      }
    }
    // Same confirmed receipts, payroll, travel, expenses and reconciliation
    // policy as «Откуда узнали». Keep the complete ledger for expense matching.
    const paidInRange=orders.some(row=>row.amount>0&&row.status==="Выполнен"&&within(row.paid_at));
    const financial=sources.build(orders,{...(paidInRange?finance:{}),owner:true,hiddenAmounts,
      period:start?"custom":"all",from:start,to:end});
    rows.paid=financial.groups.flatMap(group=>group.paid);
    rows.review=financial.review??[];
    const disputed=new Set(rows.review.map(item=>item.id));
    if(financial.review)rows.profit=rows.paid.filter(item=>!disputed.has(item.id));
    const {revenue,profit}=financial.totals;
    const conversion=rows.inquiries.length?100*rows.converted.length/rows.inquiries.length:null;
    return {rows,revenue,profit,conversion,missingPaymentDates:financial.missingPaymentDates,
      reasons:[...reasons].map(([key,items])=>({key,items,percent:100*items.length/rows.declined.length}))
        .sort((a,b)=>b.items.length-a.items.length)};
  }

  const model={build,periods,bounds};
  if(typeof module==="object"&&module.exports)module.exports=model;
  if(!root)return;

  const title="Потенциальные клиенты";
  const labels={
    clients:"Уникальные клиенты",inquiries:"Обращения",repeated:"Повторные обращения",
    active:"Активные обращения",waiting:"Ожидают решения",overdue:"Просроченные звонки",
    converted:"Конверсия в запись",booked:"Записались",attempts:"Попытки дозвона",
    declined:"Отказы",unreachable:"Не удалось связаться",orders:"Созданные заказы",
    cancelled:"Отменённые заказы",paid:"Выполнены и оплачены",revenue:"Выручка",
    profit:"Чистая прибыль",review:"Заказы на сверке"
  };
  const percentage=new Intl.NumberFormat("ru-RU",{style:"percent",maximumFractionDigits:1});
  const currency=new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",minimumFractionDigits:0});
  const date=new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",year:"numeric",timeZone:"Europe/Moscow"});
  const timestamp=new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",year:"numeric",hour:"2-digit",
    minute:"2-digit",timeZone:"Europe/Moscow"});
  const outcome={missed:"Не дозвонились",unreachable:"Не удалось связаться",reschedule:"Звонок перенесён",booked:"Оформлен заказ"};
  const percent=value=>value===null?"—":percentage.format(value/100);
  const money=value=>value===null?"—":currency.format(value);
  function node(tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  }
  function button(cls,text,onClick){
    const el=node("button",cls,text);
    el.type="button";el.addEventListener("click",onClick);
    return el;
  }
  function logo(source){
    const el=node("span","of-logo");
    root.__rdOrderSource(el,{clientSource:source});
    if(!el.firstChild){el.classList.add("of-fallback");el.textContent="?";}
    el.setAttribute("aria-hidden","true");
    return el;
  }
  function selector(label,defaultText,change,source=false){
    const field=node("label","psr-select"),select=node("select"),display=node("span");
    select.setAttribute("aria-label",label);
    display.setAttribute("aria-hidden","true");
    field.append(display,root.__rdWorkspaceIcon("chevron"),select);
    function paint(){
      display.textContent=select.selectedOptions[0].textContent;
      if(source&&select.value)display.prepend(logo(select.value));
    }
    function fill(options){
      const current=[...select.options].slice(1);
      if(select.length&&options.size===current.length&&current.every(item=>options.get(item.value)===item.textContent))return;
      const previous=select.value;
      select.replaceChildren(new Option(defaultText,""));
      for(const [id,name] of options)select.add(new Option(name,id));
      if(options.has(previous))select.value=previous;
      paint();
    }
    select.addEventListener("change",()=>{paint();change();});
    return {field,fill,value:()=>select.value};
  }

  function mount(panel,{owner=true,getCards,getOrders,getOperations,getPayroll,getFinanceStatus,getRaulMasterId,
    isActive,onRetry,onViewChange,onOpenOrder,onOpenProspect}){
    const filter=root.__rdReportPeriodPicker(changed,model);
    const employee=selector("Сотрудник","Все сотрудники",changed);
    const source=selector("Источник","Все источники",changed,true);
    const filters=node("div","psr-filters"),body=node("div","of-content");
    const can=key=>root.__rdCan?.("reports."+key,true)!==false;
    const profit=()=>!root.__rdRights?.ready()||owner;
    const rules=node("details","psr-rules");
    rules.append(node("summary","","Как считаются показатели"),
      node("p","","Обращения и их текущее состояние учитываются по дате добавления и автору. Клиент ожидает решения до срока обратного звонка или ответа в WhatsApp."),
      node("p","","В конверсии каждое обращение с заказом учитывается один раз, даже при более поздней записи, отмене или повторной записи."),
      node("p","","Попытки и отказы учитываются по дате и автору действия. «Записались» показывает, по скольким обращениям сотрудник создал заказ за период."),
      node("p","","Заказы, отмены и оплаты привязаны к сотруднику, оформившему заказ, и считаются по датам соответствующих событий. Прибыль берётся из подтверждённых расчётов по заказам."));
    const catalog=new Map(root.__rdClientWhatsApp.CLIENT_SOURCES.map(item=>[item.value,item.label]));
    filters.append(employee.field,source.field);
    panel.classList.add("of-report","psr");
    panel.replaceChildren(filter.picker,filters,body);
    let data,staff,report,lastRender,revision,selected,position,limit,failed,loading,lastLoad,dirty;
    let generation=0,clockOffset=0;
    const refusal=code=>root.__rdProspectLabels?.reasons?.[code]||code;
    const heading=()=>!selected?title:labels[selected]||refusal(selected);
    function reset(){
      root.removeEventListener("rd:prospects-changed",invalidate);
      root.removeEventListener("rd:orders-synced",sync);
      root.removeEventListener("online",invalidate);
      generation++;
      panel.hidden=true;filter.reset();
      data=report=selected=lastRender=null;
      clockOffset=lastLoad=position=0;limit=50;
      rules.open=false;
      failed=loading=dirty=false;
      staff=new Map();
      employee.fill(staff);source.fill(new Map());
      body.replaceChildren();
    }
    function open(){
      if(!panel.hidden){sync();return;}
      panel.hidden=false;
      root.addEventListener("rd:prospects-changed",invalidate);
      root.addEventListener("rd:orders-synced",sync);
      root.addEventListener("online",invalidate);
      load();
      onViewChange();
    }
    function close(){
      if(panel.hidden)return;
      reset();onViewChange();
    }
    function invalidate(){
      dirty=true;
      sync();
    }
    function sync(){
      if(!panel.hidden&&isActive()&&!document.hidden)render();
    }
    async function load(){
      if(loading||panel.hidden)return;
      const request=++generation;
      revision=root.__rdOrdersRevision;
      dirty=failed=false;loading=true;
      lastLoad=Date.now();
      onRetry();
      if(!data)render(true);
      try{
        const result=await root.__rdReadProspectReport();
        if(request!==generation)return;
        data=result;
        if(result.as_of)clockOffset=Date.parse(result.as_of)-Date.now();
        staff=new Map(data.staff.map(item=>[item.id,item.name]));
        employee.fill(staff);
        source.fill(catalog);
      }catch{
        if(request!==generation)return;
        failed=true;data=null;
        staff.clear();
        employee.fill(staff);
      }
      loading=false;lastRender=null;
      render(true);
    }
    function changed(){
      limit=50;render(true);
    }
    function drillDown(key){
      position=root.__rdViewportScroll?.position()??0;
      selected=key;
      changed();onViewChange();
    }
    function back(){
      if(!selected){close();return;}
      const key=selected;
      selected=null;changed();onViewChange();
      root.__rdViewportScroll?.restore(position);
      const child=[...body.querySelectorAll("[data-metric]")].find(el=>el.dataset.metric===key);
      child?.focus({preventScroll:true});
      child?.scrollIntoView({block:"nearest"});
    }
    function notice(text,retry=false){
      const box=node("div","of-notice",text);
      box.setAttribute("role","status");
      if(retry)box.append(button("secondary","Повторить",load));
      body.append(box);
    }
    function render(force=false){
      if(panel.hidden||!isActive())return;
      if(!loading&&(dirty||revision!==root.__rdOrdersRevision||Date.now()-lastLoad>=60000)){
        load();return;
      }
      const state=getFinanceStatus();
      const now=Date.now()+clockOffset,today=moscowDay(new Date(now));
      const key=[today,Math.floor(now/60000),state?.revision,state?.ready,state?.stale,
        Boolean(state?.error||state?.refreshError),Boolean(state?.loading||state?.refreshing)].join("|");
      if(!force&&key===lastRender)return;
      lastRender=key;
      body.replaceChildren();
      const range=filter.update(today);
      filters.hidden=!data;
      if(failed){notice("Не удалось загрузить отчёт. Проверьте подключение и доступ.",true);return;}
      if(!data){notice("Загружаем обращения…");return;}
      const payroll=state?.ready&&!state.stale&&!state.refreshError&&!state.error?getPayroll():null;
      const ready=Array.isArray(payroll?.accounting?.receipts);
      report=build(data,{...range,now,hiddenAmounts:!can("amounts"),employee:employee.value(),source:source.value(),
        finance:ready?{orders:getOrders(),payroll,operations:getOperations(),masterId:getRaulMasterId()}:{}});
      if(selected)list();
      else summary();
      if(profit()&&!ready&&report.rows.paid.length&&(!selected||["review","profit"].includes(selected))){
        if(state?.loading||state?.refreshing)notice("Загружаем финансы…");
        else notice("Не удалось проверить прибыль.",true);
      }
    }

    function metric(key,label=labels[key],value=report.rows[key]?.length,note){
      const el=button("psr-metric","",()=>drillDown(key));
      el.dataset.metric=key;el.disabled=!can("details");
      const text=node("span","",label);
      if(note)text.append(node("small","",note));
      el.append(text,node("strong","",value),root.__rdWorkspaceIcon("chevron"));
      return el;
    }
    function section(name,items){
      const box=node("div","of-list");
      for(const item of items)box.append(typeof item==="string"?metric(item):item);
      body.append(node("h2","of-subtitle",name),box);
    }
    function summary(){
      const {rows}=report;
      const count=rows.inquiries.length;
      const conversion=metric("converted",labels.converted,percent(report.conversion),
        count?rows.converted.length+" из "+count+(count%10===1&&count%100!==11?" обращения":" обращений"):"Нет обращений за период");
      body.append(conversion);
      section("Обращения за период",["clients","inquiries","repeated","active","waiting","overdue"]);
      section("Работа с клиентами",["attempts","booked","declined","unreachable"]);
      section("Заказы и оплата",["orders","cancelled","paid",
        ...(can("amounts")?[metric("revenue",labels.revenue,money(report.revenue))]:[]),
        ...(profit()?[
        metric("profit",labels.profit,money(report.profit),rows.review.length?
          "Учтено оплат "+rows.profit.length+" из "+rows.paid.length:null),
        ...(rows.review.length?["review"]:[])]:[])]);
      if(report.missingPaymentDates)notice("Оплат без даты за всё время — "+report.missingPaymentDates+". В итогах они не учтены.");
      if(rows.declined.length)section("Причины отказов",report.reasons.map(reason=>
        metric(reason.key,refusal(reason.key),reason.items.length+" · "+percent(reason.percent))));
      body.append(rules);
    }
    function list(){
      const {rows}=report;
      const key=selected==="revenue"?"paid":selected;
      const items=rows[key]??report.reasons.find(reason=>reason.key===key)?.items??[];
      const stamp=key==="cancelled"?"cancelled_at":["paid","profit","review"].includes(key)?"paid_at":"created_at";
      if(key==="converted")body.append(node("p","of-review-note","Показаны обращения, которые привели к записи, включая записи после выбранного периода."));
      if(key==="review")body.append(node("p","of-review-note","Оплаты учтены в выручке. Прибыль по этим заказам пока не подтверждена."));
      if(!items.length){notice("Нет записей по выбранным фильтрам.");return;}
      const cards=new Map(getCards().map(order=>[order.id,order]));
      const box=node("div","of-list");
      const sorted=[...items].sort((a,b)=>Date.parse(b[stamp])-Date.parse(a[stamp]));
      for(const item of sorted.slice(0,limit)){
        const inquiry=item.inquiry??item;
        const isOrder=Boolean(item.inquiry&&item.created_by);
        const card=isOrder?cards.get(item.id):null;
        const open=button("psr-item","",()=>{
          if(isOrder)onOpenOrder(item.id,()=>[...body.querySelectorAll(".psr-item")].find(el=>el.dataset.id===item.id)?.focus());
          else onOpenProspect(inquiry.prospect_id);
        });
        open.dataset.id=item.id;
        open.disabled=isOrder&&!card;
        const title=[card?.referenceCode,inquiry.client].filter(Boolean).join(" ");
        const hint=[(item.action?timestamp:date).format(new Date(item[stamp])),staff.get(item.actor_id||item.created_by)].filter(Boolean);
        const status=root.__rdProspectLabels?.statuses?.[inquiry.status];
        if(isOrder)hint.push(card?(stamp==="paid_at"&&can("amounts")?"Оплата "+money(item.amount):item.status):"Карточка недоступна");
        else if(item.action==="decline")hint.push(refusal(item.reason));
        else if(item.action)hint.push(outcome[item.action]);
        else if(status)hint.push(status);
        const copy=node("span");
        copy.append(node("strong","",title),node("small","",hint.join(" · ")));
        if(key==="review")copy.append(node("small","",item.reason));
        open.append(logo(inquiry.source),copy,root.__rdWorkspaceIcon("chevron"));
        box.append(open);
      }
      body.append(box);
      if(items.length>limit)body.append(button("secondary","Показать ещё",()=>{
        const offset=limit;limit+=50;
        render(true);
        body.querySelectorAll(".psr-item")[offset]?.focus();
      }));
    }
    reset();
    return {render,reset,open,close,back,isOpen:()=>!panel.hidden,title:heading,
      backLabel:()=>selected?"Назад к отчёту":"Назад к отчётам"};
  }
  root.__rdCreateProspectReport=mount;
})(typeof window==="undefined"?null:window);
