/* Работа · Лиды: shared Supabase queue with protected editor and local preview import. */
"use strict";
(()=>{
  const $=id=>document.getElementById(id);
  const node=(tag,cls="",value)=>{const n=document.createElement(tag);n.className=cls;if(value!==undefined)n.textContent=String(value);return n};
  const group=(cls,...children)=>{const n=node("div",cls);n.append(...children);return n};
  const btn=(label,cls,action)=>{const n=node("button",cls,label);n.type="button";n.addEventListener("click",action);return n};
  const text=(v)=>String(v??"").trim(),cap=(s,max=500)=>text(s).slice(0,max);
  const currencyFormat=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2});
  const dayFormat=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"});
  const clockFormat=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Moscow",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const money=value=>currencyFormat.format(Number(value)||0)+" ₽";
  const today=(date=new Date())=>dayFormat.format(date);
  const shifted=(iso,days)=>{const d=new Date(iso+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10)};
  const nextMonth=iso=>{const d=new Date(iso.slice(0,7)+"-01T12:00:00Z");d.setUTCMonth(d.getUTCMonth()+1);return d.toISOString().slice(0,10)};
  function monthAfter(iso,months){
    const month=new Date(iso.slice(0,7)+"-01T12:00:00Z");
    month.setUTCMonth(month.getUTCMonth()+months);
    const lastDay=new Date(month.getTime());
    lastDay.setUTCMonth(lastDay.getUTCMonth()+1,0);
    month.setUTCDate(Math.min(Number(iso.slice(-2)),lastDay.getUTCDate()));
    return month.toISOString().slice(0,10);
  }
  const weekday=(iso,target)=>{const d=new Date(iso+"T12:00:00Z").getUTCDay();return shifted(iso,((target-d+7)%7)||7)};
  const nowClock=(date=new Date())=>clockFormat.format(date);
  const humanDate=iso=>iso?new Date(iso+"T12:00:00Z").toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}):"не назначена";
  const number=x=>x===null||x===undefined||x===""?null:Number(x);
  const {defaults:{pricing:basePricing},estimatePrice}=window.__rdBusinessSettingsModel;
  const pricing=()=>window.__rdBusinessSettings?.value("pricing")??basePricing;
  function calc(r,c,prices=pricing()){
    if(number(r)>999||number(c)>999)return null;
    return estimatePrice(r,c,prices);
  }
  function quote(lead,prices=pricing(),revision=window.__rdBusinessSettings?.revision("pricing")??1){
    if(lead.material==="Чугунные"||number(lead.radiators)===null||number(lead.loops)===null)return null;
    const amount=calc(lead.radiators,lead.loops,prices);
    return amount===null?null:{amount,revision,terms:quoteTerms(lead)};
  }
  const quoteTerms=lead=>JSON.stringify([number(lead.radiators),number(lead.loops),lead.material]);
  function readAgreement(lead){
    if(!lead.priceAgreed)return null;
    const record=lead.history.findLast(item=>item&&Object.hasOwn(item,"pricingAgreement"));
    // Legacy price-agreed rows without a historical amount were agreed under
    // the previous minimum-on-total formula. Never silently reprice those rows.
    if(!record){
      const r=number(lead.radiators),l=number(lead.loops);
      if(lead.material==="Чугунные"||r===null||l===null||![r,l].every(n=>Number.isInteger(n)&&n>=0&&n<=999)||r+l===0)return null;
      return {amount:Math.max(basePricing.minimumPrice,(r*Math.round(basePricing.radiatorPrice*100)+l*Math.round(basePricing.loopPrice*100))/100),revision:1,terms:quoteTerms(lead)};
    }
    const saved=record.pricingAgreement;
    return saved?.terms===quoteTerms(lead)&&Number.isFinite(saved.amount)&&saved.amount>=0?saved:null;
  }
  function priceLabel(lead){
    if(lead.pricingAgreement)return money(lead.pricingAgreement.amount);
    const {radiators,loops}=lead,amount=calc(radiators,loops);
    return amount===null?null:(number(radiators)===null||number(loops)===null?"от ":"")+money(amount);
  }
  function pricingDescription(){
    const prices=pricing();
    return "По текущим тарифам минимум "+money(prices.minimumPrice)+", радиатор — "+money(prices.radiatorPrice)+
      ", контур — "+money(prices.loopPrice)+". Если известно только одно количество, показана нижняя оценка.";
  }
  const statuses={new:"Новый",hot:"Горячий",waiting:"Думает / ждём",callback:"Перезвонить",ready:"Согласился",booked:"Записан",lost:"Отказался"};
  const leadFilters={all:"Все лиды",due:"Требуют внимания",new:"Новые",hot:"Горячие",waiting:"Ожидают решения",callback:"Перезвонить",
    ready:"Согласились",booked:"Записаны",lost:"Отказались"};
  const reminderFilters={all:"Все",due:"Пора связаться",scheduled:"Предстоящие"};
  const reasons={none:"Не выбрано",salary:"После зарплаты",price:"Дорого",time:"Нет времени",family:"Посоветуется",other:"Другая причина"};
  const blank=()=>({id:null,name:"",phone:"",address:"",radiators:"",material:"",loops:"",notes:"",status:"new",reason:"none",followUpDate:"",followUpTime:"18:00",dateApprox:false,clientWillCall:false,consent:false,priceAgreed:false,pricingAgreement:null,updatedAt:"",history:[]});
  const phoneKey=value=>window.__rdNormalizeRussianPhone(value)||"";
  function dueFromText(value,base=today()){
    const s=text(value).toLocaleLowerCase("ru");
    const after=s.match(/через\s+(\d{1,3})\s*(день|дня|дней|сут)/);
    if(after)return {date:shifted(base,Number(after[1])),approx:false,source:"через "+after[1]+" дней"};
    if(/послезавтра/.test(s))return {date:shifted(base,2),approx:false,source:"послезавтра"};
    if(/завтра/.test(s))return {date:shifted(base,1),approx:false,source:"завтра"};
    const dayMap={"понедельник":1,"вторник":2,"среду":3,"среда":3,"четверг":4,"пятницу":5,"пятница":5,"субботу":6,"суббота":6,"воскресенье":0};
    for(const [w,d] of Object.entries(dayMap))if(s.includes(w))return {date:weekday(base,d),approx:true,source:"ближайший "+w};
    const months=s.match(/через\s+(\d{1,2})\s*месяц/);
    if(months)return {date:monthAfter(base,Number(months[1])),approx:true,source:"через "+months[1]+" мес."};
    if(/следующ[а-яё]*\s+месяц|нов[а-яё]*\s+месяц/.test(s))return {date:nextMonth(base),approx:true,source:"начало следующего месяца"};
    return null;
  }
  function parseNotes(value,base=today()){
    const s=text(value),lower=s.toLocaleLowerCase("ru"),o={};
    const radiator=lower.match(/(\d{1,3})\s*(?:шт\.?\s*)?(?:радиатор[а-яё]*|батаре[а-яё]*|бат(?![а-яё])|алюм[а-яё]*|биметал[а-яё]*)/)||
      lower.match(/(?:радиатор[а-яё]*|батаре[а-яё]*|бат(?![а-яё])|алюм[а-яё]*|биметал[а-яё]*)\s*(\d{1,3})/);
    if(radiator)o.radiators=radiator[1];
    const loops=lower.match(/(\d{1,3})\s*(?:контур[а-яё]*|тп(?![а-яё])|тепл[а-яё]*\s*пол[а-яё]*)/)||
      lower.match(/(?:тп(?![а-яё])|контур[а-яё]*)\s*(\d{1,3})/);
    if(loops)o.loops=loops[1];
    if(/алюм|алюмин|алюмини/.test(lower))o.material="Алюминиевые";
    else if(/биметалл/.test(lower))o.material="Биметаллические";
    else if(/чугун/.test(lower))o.material="Чугунные";
    else if(/стальн/.test(lower))o.material="Стальные";
    const name=s.match(/(?:зовут|имя|клиент)\s*[:—-]?\s*([А-ЯЁ][а-яё]{2,})/)||s.match(/^\s*([А-ЯЁ][а-яё]{2,})(?:\s|,|$)/);
    if(name)o.name=name[1];
    const phone=s.match(/(?:\+7|8)\s*[\d\s\-()]{10,}/);
    if(phone)o.phone=cap(phone[0],30);
    const address=s.match(/(?:адрес|улица|ул\.?|село|с\.|город|г\.)\s*[:—-]?\s*([^,;\n]{3,75})/i);
    if(address)o.address=cap(address[0],120);
    const follow=dueFromText(s,base);
    if(follow){o.followUpDate=follow.date;o.dateApprox=follow.approx;o.followSource=follow.source}
    if(/без\s+т[её]плого\s+пола|т[её]плого\s+пола\s+нет/.test(lower))o.loops="0";
    if(/зарплат|получ[а-яё]*\s+деньг|денег\s+нет/.test(lower))o.reason="salary";
    else if(/дорог|цена\s+высок/.test(lower))o.reason="price";
    else if(/нет\s+врем|некогда/.test(lower))o.reason="time";
    else if(/посовет|мужем|женой/.test(lower))o.reason="family";
    if(/сам\s+(?:вам\s+)?(?:позвон|перезвон|набер)|(?:вам\s+)?наберу|обещал\s+(?:набрать|перезвонить)/.test(lower))o.clientWillCall=true;
    if(follow||o.clientWillCall||o.reason)o.status="waiting";
    return o;
  }
  const PAGE_SIZE=100;
  let draft=blank(),activeFilter="all",activeView="leads",leadSurface="directory",page=0,openId=null,notice="",leadCache=[];
  let editing=false,cloudReady=false,read=null,write=null,loadError="",lastFetch=0,searchTerm="",filtersOpen=false;
  let cachedUserId=null,accountVersion=0,cacheVersion=0,lastDueKey="",listScroll=0;
  const usesScreenHeader=()=>typeof window.__rdSetScreenHeader==="function";
  let consultationStep=null,consultationCalendarView=null,consultationBookingCheck=null,anonymousActive=false;
  const editorTitle=()=>consultationStep!==null?"Консультация":openId?"Карточка лида":"Новый лид";
  const notified=new Set();
  const context=()=>window.__rdLeadContext?.()||{};
  const canOpenOrders=()=>window.__rdCanShowModule?.("orders")!==false;
  function accountId(){
    const {role,userId}=context();
    return ["owner","manager"].includes(role)&&window.__rdCanShowModule?.("leads")!==false?userId||null:null;
  }
  const ownsAccount=version=>version===accountVersion&&Boolean(cachedUserId)&&accountId()===cachedUserId;
  const storeKey=()=>{const id=context().userId;return id?"rabota-preview-leads-v1:"+id:null};
  const notificationKey=()=>{const id=context().userId;return id?"rabota-lead-notifications:"+id:null};
  function remindersEnabled(){
    try {const key=notificationKey();return Boolean(key&&localStorage.getItem(key)==="1");}
    catch {return false;}
  }
  function localPreviews(){
    const key=storeKey();if(!key)return [];
    try{const value=JSON.parse(localStorage.getItem(key)||"[]");return Array.isArray(value)?value.filter(x=>x&&typeof x==="object"):[]}catch{return []}
  }
  // Reuse the existing search control across renders and account changes.
  function parkSearch(){
    const search=$("rdLeadSearch"),mount=$("rdLeadsMount");
    if(search&&mount?.contains(search))mount.parentNode.insertBefore(search,mount);
    return search;
  }
  function resetForAccount(force=false){
    const id=force?null:accountId();
    if(!force&&id===cachedUserId)return;
    accountVersion++;cacheVersion++;cachedUserId=id;leadCache=[];cloudReady=false;read=null;write=null;loadError="";
    leadSurface=window.__rdLeadSurface?.()||"directory";
    lastFetch=0;searchTerm="";activeFilter="all";activeView=leadSurface==="consultation"?"home":"leads";page=0;lastDueKey="";listScroll=0;
    editing=false;openId=null;notice="";draft=blank();consultationStep=null;anonymousActive=false;notified.clear();filtersOpen=false;
    const search=parkSearch();if(search)search.value="";
    consultationCalendarView?.destroy();consultationCalendarView=null;consultationBookingCheck=null;
    $("rdLeadsMount")?.replaceChildren();
  }
  const load=()=>leadCache;
  function fromRow(row){
    const lead={...blank(),id:row.id,name:row.name||"",phone:row.phone||"",address:row.address||"",
      radiators:row.radiators??"",material:row.material||"",loops:row.loops??"",notes:row.notes||"",
      status:row.status||"new",reason:row.reason||"none",followUpDate:row.follow_up_date||"",
      followUpTime:row.follow_up_time?String(row.follow_up_time).slice(0,5):"18:00",
      dateApprox:Boolean(row.date_approx),clientWillCall:Boolean(row.client_will_call),
      consent:Boolean(row.consent),priceAgreed:Boolean(row.price_agreed),updatedAt:row.updated_at||"",
      history:Array.isArray(row.history)?row.history:[]};
    lead.pricingAgreement=readAgreement(lead);
    return lead;
  }
  function toRow(lead){
    return {name:cap(lead.name,100),phone:cap(lead.phone,30),phone_normalized:phoneKey(lead.phone),
      address:cap(lead.address,240),radiators:lead.radiators===""?null:Number(lead.radiators),
      material:cap(lead.material,40),loops:lead.loops===""?null:Number(lead.loops),
      notes:cap(lead.notes,4000),status:lead.status,reason:lead.reason||"none",
      follow_up_date:lead.followUpDate||null,follow_up_time:lead.followUpTime||"18:00",
      date_approx:Boolean(lead.dateApprox),client_will_call:Boolean(lead.clientWillCall),
      consent:Boolean(lead.consent),price_agreed:Boolean(lead.priceAgreed),
      history:lead.history||[]};
  }
  // Persist follow-up outcomes in the existing lead history. No new lead table.
  function contactState(history=[]){
    let calls=0,messages=0,stopped="",checkReply=false,unavailable=false;
    for(const entry of history||[]){
      switch(entry?.contactAction){
        case "received": calls=0;messages=0;stopped="";checkReply=false;unavailable=false;break;
        case "missed": calls++;checkReply=calls>=2||messages>=1;break;
        case "message": messages++;checkReply=true;break;
        case "noResponse": stopped="noResponse";checkReply=false;break;
        case "optOut": stopped="optOut";checkReply=false;break;
        case "unavailable": unavailable=true;checkReply=true;break;
      }
    }
    return {calls,messages,stopped,checkReply,unavailable};
  }
  function contactTransition(lead,action,options={}){
    const state=contactState(lead.history),date=options.date||today();
    const fail=error=>({error});
    if(lead.status==="booked")return fail("Заказ уже оформлен. Общайтесь через карточку заказа.");
    if(state.stopped==="optOut"&&action!=="received")return fail("Клиент попросил не связываться.");
    if(state.stopped==="noResponse"&&action!=="received"&&action!=="optOut")return fail("Дождитесь нового обращения клиента.");
    if(lead.status==="lost"&&!state.stopped&&action!=="optOut")return fail("Обращение закрыто.");
    const patch={followUpDate:"",dateApprox:false};
    let event="",note="";
    if(action==="received"){
      if(state.stopped==="optOut"&&!options.confirmed)return fail("Нужно новое обращение клиента и подтверждение возобновления общения.");
      Object.assign(patch,{status:"hot",clientWillCall:false,consent:state.stopped?false:lead.consent});
      event="Клиент вышел на связь";
    }else if(action==="optOut"||action==="noResponse"){
      Object.assign(patch,{status:"lost",consent:false,clientWillCall:false,reason:"other"});
      event=action==="optOut"?"Клиент просит не связываться":"Обращение закрыто: нет ответа";
    }else if(action==="missed"){
      if(!lead.consent||lead.clientWillCall)return fail("Нет согласия на повторный звонок.");
      if(state.calls>=2)return fail("Лимит двух повторных звонков достигнут.");
      Object.assign(patch,{status:state.calls+1<2?"callback":"waiting",followUpDate:shifted(date,1),followUpTime:"12:00"});
      event="Повторный звонок без ответа";
    }else if(action==="message"){
      if(!options.confirmed||!text(options.message))return fail("Подтвердите фактическую отправку и разрешение клиента на сообщение.");
      if(state.messages>=1||state.unavailable)return fail("Повторное сообщение уже отправлено или WhatsApp недоступен. Дождитесь ответа.");
      Object.assign(patch,{status:"waiting",followUpDate:shifted(date,1),followUpTime:"12:00"});
      event="Сообщение отправлено (отмечено менеджером)";note=cap(options.message,1000);
    }else if(action==="unavailable"){
      if(state.unavailable||state.messages>=1)return fail("Результат по WhatsApp уже зафиксирован.");
      Object.assign(patch,{status:"waiting",followUpDate:shifted(date,1),followUpTime:"12:00"});
      event="WhatsApp недоступен";
    }else return fail("Неизвестный результат контакта.");
    return {patch,record:{at:new Date().toISOString(),event,status:patch.status,contactAction:action,...(note?{note}:{})}};
  }
  const isOpen=lead=>!["ready","booked","lost"].includes(lead.status);
  const hasReminder=lead=>{
    const state=contactState(lead.history);
    return isOpen(lead)&&!state.stopped&&!!lead.followUpDate&&
      (state.checkReply||(lead.consent===true&&!lead.clientWillCall&&state.calls<2));
  };
  const needsCall=(lead,day=today(),clock=nowClock())=>hasReminder(lead)&&
    (lead.followUpDate<day||(lead.followUpDate===day&&clock>=(lead.followUpTime||"18:00")));
  window.__rdLeadLogic={today,shifted,nextMonth,weekday,dueFromText,parseNotes,calc,phoneKey,needsCall,contactState,contactTransition};
  function dueLeads(leads=load()){
    const instant=new Date();
    const day=today(instant),clock=nowClock(instant);
    return leads.filter(lead=>needsCall(lead,day,clock));
  }
  const countDue=()=>dueLeads().length;
  function syncNav(){
    resetForAccount();
    const count=countDue();
    document.querySelectorAll(".rd-nav-btn[data-page=leads]").forEach(b=>{
      const spans=b.querySelectorAll("span"),label=spans[spans.length-1];
      const caption="Консультация";
      if(label&&label.textContent!==caption)label.textContent=caption;
      b.dataset.dueCount=count?String(count):"";
      const accessibleLabel=count?"Консультация, нужно связаться: "+count:"Консультация";
      if(b.getAttribute("aria-label")!==accessibleLabel)b.setAttribute("aria-label",accessibleLabel);
    });
  }
  function refresh(force=false){
    resetForAccount();
    if(!cachedUserId)return;
    if(read?.version===cacheVersion)return read.promise;
    if(!force&&cloudReady&&Date.now()-lastFetch<30000)return;
    const account=accountVersion,version=cacheVersion;
    const request={version};
    request.promise=(async()=>{
      const rows=[],pageSize=1000;
      let cursor="";
      while(true){
        const page=await dbRequest("rabota_leads?select=*&order=id.asc&limit="+pageSize+
          (cursor?"&id=gt."+encodeURIComponent(cursor):""),"GET");
        if(!ownsAccount(account)||version!==cacheVersion)return;
        if(!Array.isArray(page))throw new Error("Не удалось получить список лидов.");
        rows.push(...page);
        if(page.length<pageSize)break;
        const last=page.at(-1)?.id;
        if(!last||last===cursor)throw new Error("Не удалось подтвердить полный список лидов.");
        cursor=last;
      }
      rows.sort((a,b)=>String(b.updated_at||"").localeCompare(String(a.updated_at||""))||String(a.id).localeCompare(String(b.id)));
      const firstCloudLoad=!cloudReady;
      const changed=rows.length!==leadCache.length||rows.some((row,index)=>
        row.id!==leadCache[index].id||(row.updated_at||"")!==leadCache[index].updatedAt);
      const recovered=Boolean(loadError);
      if(changed)leadCache=rows.map(fromRow);
      cloudReady=true;loadError="";lastFetch=Date.now();
      if(firstCloudLoad||!editing&&(changed||recovered)&&!$("rdLeads")?.hidden)render();
      else syncNav();
      maybeNotify();
    })().catch(error=>{
      if(!ownsAccount(account)||version!==cacheVersion)return;
      if([401,403].includes(error.status)||error.code==="42501"){
        leadCache=[];cloudReady=false;draft=blank();openId=null;editing=false;consultationStep=null;
      }
      const message=error.message||String(error);
      if(loadError!==message){
        loadError=message;
        if((!editing||!cloudReady)&&!$("rdLeads")?.hidden)render();
      }
    }).finally(()=>{if(read===request)read=null;});
    read=request;
    return request.promise;
  }
  function cacheChanged(){
    cacheVersion++;
    lastFetch=0;
  }
  async function mutate(action){
    resetForAccount();
    if(!cachedUserId||write||!cloudReady)return;
    if(consultationPreview()){notice="Тестовая версия: запись в рабочую базу отключена.";render();return false;}
    const account=accountVersion;
    const ticket={isCurrent:()=>ownsAccount(account)};
    write=ticket;
    try{await action(ticket.isCurrent);}
    catch(error){
      if(!ticket.isCurrent())return;
      notice=error.code==="23505"?"Этот телефон уже есть в базе. Найдите существующего лида.":error.message||String(error);
      cacheChanged();
    }finally{
      if(write===ticket){
        write=null;
        if(ticket.isCurrent())render();
      }
    }
  }
  function selectLead(id,consult=false,seed=null){
    if(write||!cachedUserId||!accountId())return false;
    const match=load().find(l=>l.id===id);
    if(id&&!match)return false;
    draft=match?{...blank(),...match}:blank();
    consultationStep=null;
    if(!match&&seed){draft.name=cap(seed.name,100);draft.phone=cap(seed.phone,30);draft.address=cap(seed.address,240);}
    listScroll=window.__rdViewportScroll?.position()??0;
    openId=match?.id||null;editing=true;notice="";anonymousActive=Boolean(consult&&!match&&!seed);
    if(consult){
      if(canConsult(draft))beginConsultation();
      else notice="Обращение уже завершено. Для повторного визита оформите новый заказ обычным способом.";
    }
    render();
    if(usesScreenHeader()){
      window.__rdViewportScroll?.restore(0);
      $("rdScreenBack")?.focus({preventScroll:true});
    }
    return true;
  }
  function listView(){
    if(write)return;
    editing=false;openId=null;draft=blank();consultationStep=null;anonymousActive=false;render();
    if(usesScreenHeader()){
      window.__rdViewportScroll?.restore(listScroll);
      ($("rdLeadsMount")?.querySelector(".la-compact-heading button")||$("rdLeadsMount")?.querySelector(".la-views .is-active"))?.focus({preventScroll:true});
    }
    refresh();
  }
  async function save(openOrder=false,checkpoint=null,contact=null,dialogue=null){
    if(write)return false;
    if(consultationPreview()){notice="Тестовая версия: запись в рабочую базу отключена.";render();return false;}
    const clean={...blank(),...draft};
    if(contact)Object.assign(clean,contact.patch);
    const contactStatus=contactState(contact?[...draft.history,contact.record]:draft.history);
    if(contactStatus.stopped){
      clean.followUpDate="";clean.consent=false;clean.clientWillCall=false;clean.status="lost";
    }
    if(["callback","waiting"].includes(clean.status)&&contactStatus.calls>=2&&clean.consent){
      clean.consent=false;clean.status="waiting";
    }
    const booking=openOrder===true;
    const consulting=consultationStep!==null;
    const question=dialogue?.question||draft.consultationQuestion||"greeting";
    const trail=dialogue?.trail||draft.consultationTrail||[];
    const step=consulting?dialogStage(question):checkpoint??consultationStep;
    const bookingOptions=booking?{preferredSlot:draft.consultationSlot||null,zone:draft.consultationZone||""}:null;
    if(consulting){
      clean.notes=consultationNotes();
      if(clean.notes.length>4000){notice="Сократите заметку: вместе с данными консультации она должна содержать не более 4000 символов.";render();return;}
    }
    if(booking&&(!canOpenOrders()||consultationStep===null||clean.status!=="ready"||!text(clean.address)||!consultationPricing().agreement||!clean.priceAgreed||!clean.pricingAgreement||clean.pricingAgreement.terms!==quoteTerms(clean))){
      notice="Для перехода к заказу укажите адрес, проверьте расчёт, отметьте согласованную стоимость и выберите «Согласился». Нестандартные работы согласуйте отдельно.";render();return;
    }
    if(!text(clean.name)||!phoneKey(clean.phone)){notice="Укажите имя и правильный телефон (10–11 цифр).";render();return}
    if([clean.radiators,clean.loops].some(value=>{
      const count=number(value);
      return count!==null&&(!Number.isInteger(count)||count<0||count>999);
    })){
      notice="Введите целое количество радиаторов и контуров от 0 до 999.";render();return;
    }
    if(["callback","waiting"].includes(clean.status)&&!clean.followUpDate){
      notice="Укажите дату повторного контакта, чтобы не потерять клиента.";render();return
    }
    if(clean.status==="callback"&&!clean.consent){
      notice="Перед перезвоном нужно согласие клиента. Отметьте галочку или выберите «Думает / ждём».";render();return;
    }
    if(clean.followUpDate&&!/^\d{4}-\d{2}-\d{2}$/.test(clean.followUpDate)){
      notice="Проверьте дату повторного контакта.";render();return
    }
    const dupe=load().find(l=>l.id!==clean.id&&phoneKey(l.phone)===phoneKey(clean.phone));
    if(dupe){notice="Телефон уже принадлежит лиду «"+dupe.name+"». Откройте его карточку.";render();return}
    const previous=load().find(lead=>lead.id===clean.id&&lead.updatedAt===clean.updatedAt);
    const note=cap(clean.notes,4000);
    clean.history=[...draft.history,...(contact?[{...contact.record,actorId:context().userId}]:[]),{at:new Date().toISOString(),
      event:clean.id?"Карточка обновлена":"Лид создан",status:clean.status,
      pricingAgreement:clean.pricingAgreement,
      ...(consulting?{consultationStep:step,consultation:true,consultationSlot:draft.consultationSlot||null,consultationBudget:validBudget(draft.consultationBudget),consultationQuestion:question,consultationTrail:trail.slice(-24),consultationContactNext:draft.consultationContactNext||"object",consultationResume:draft.consultationResume||"",consultationPending:cap(draft.consultationPending,500),consultationFloorState:draft.consultationFloorState||"",consultationDirection:draft.consultationDirection||"",consultationIntake:cleanIntake(draft.consultationIntake),consultationIntakePending:!!draft.consultationIntakePending,consultationActorId:context().userId}:{}),
      ...(note&&note!==previous?.notes?{note}:{})}];
    if(clean.id&&!clean.updatedAt){notice="Этот лид не найден в общей базе. Обновите список.";render();return}
    if(!cloudReady){notice="Нет соединения с общей базой. Обновите список лидов.";render();return}
    const account=accountVersion;
    let savedRecord=null;
    await mutate(async isCurrent=>{
      notice="Сохранение в общей базе…";render();
      const data=toRow(clean);
      const rows=await dbRequest(clean.id?versionedLeadPath(clean):"rabota_leads",clean.id?"PATCH":"POST",data);
      if(!isCurrent())return;
      if(!Array.isArray(rows)||rows.length!==1)throw new Error("Карточка изменилась на другом устройстве. Вернитесь к списку и обновите данные.");
      cacheChanged();
      const record=fromRow(rows[0]);leadCache=[record,...leadCache.filter(l=>l.id!==record.id)];
      if(!clean.id){activeView=leadSurface==="consultation"?"home":"leads";activeFilter="all";page=0;}
      savedRecord=record;
      if(!clean.id&&anonymousActive){clearAnonymous();anonymousActive=false;}
      if(checkpoint!==null&&consulting&&canConsult(record)){
        draft={...blank(),...record};openId=record.id;editing=true;
        beginConsultation();consultationStep=checkpoint;
        notice="Шаг сохранён в общей базе.";
      }else{
        notice="Лид сохранён в общей базе.";editing=false;openId=null;draft=blank();consultationStep=null;
      }
    });
    if(booking&&savedRecord&&ownsAccount(account)&&window.__rdCurrentPage==="leads"&&canOpenOrders())convertToOrder(savedRecord,bookingOptions);
    return Boolean(savedRecord);
  }
  function versionedLeadPath(lead){
    return "rabota_leads?id=eq."+encodeURIComponent(lead.id)+"&updated_at=eq."+encodeURIComponent(lead.updatedAt);
  }
  async function deleteLead(lead){
    if(write||!window.confirm("Удалить лид «"+lead.name+"» из общей базы без возможности восстановления?"))return;
    return mutate(async isCurrent=>{
      const rows=await dbRequest(versionedLeadPath(lead),"DELETE");
      if(!isCurrent())return;
      if(!Array.isArray(rows)||rows.length!==1)throw new Error("Карточка изменилась. Вернитесь к списку и обновите данные.");
      cacheChanged();
      leadCache=leadCache.filter(l=>l.id!==lead.id);notice="Лид удалён из общей базы.";
      editing=false;openId=null;consultationStep=null;
    });
  }
  async function contacted(lead){
    if(consultationPreview()||write||contactState(lead.history).stopped||!window.confirm("Отметить успешный повторный контакт? Напоминание будет снято."))return;
    return mutate(async isCurrent=>{
      const updated={...lead,followUpDate:"",dateApprox:false,status:"hot"};
      updated.history=[...lead.history,{at:new Date().toISOString(),event:"Связались повторно",status:"hot",contactAction:"received",actorId:context().userId,
        pricingAgreement:lead.pricingAgreement}];
      const rows=await dbRequest(versionedLeadPath(lead),"PATCH",toRow(updated));
      if(!isCurrent())return;
      if(!Array.isArray(rows)||rows.length!==1)throw new Error("Карточка изменилась. Обновите данные.");
      cacheChanged();
      const record=fromRow(rows[0]);leadCache=leadCache.map(l=>l.id===record.id?record:l);
      notice="Контакт отмечен. При необходимости назначьте следующую дату.";
    });
  }
  async function importLocal(){
    const source=localPreviews().filter(x=>phoneKey(x.phone));
    if(!source.length){notice="На устройстве нет подходящих старых лидов.";render();return}
    if(write||!window.confirm("Перенести до "+source.length+" старых лидов из этого браузера в общую базу? Уже существующие телефоны будут пропущены."))return;
    return mutate(async isCurrent=>{
      let added=0,skipped=0;
      const phones=new Set(load().map(lead=>phoneKey(lead.phone)));
      for(const item of source){
        if(!isCurrent())return;
        const key=phoneKey(item.phone);
        if(phones.has(key)){skipped++;continue}
        try{
          const prepared={...blank(),...item,id:null,followUpDate:item.followUpDate||"",
            status:Object.hasOwn(statuses,item.status)?item.status:"new"};
          if(["callback","waiting"].includes(prepared.status)&&!prepared.followUpDate)prepared.status="new";
          const rows=await dbRequest("rabota_leads","POST",toRow(prepared));
          if(!isCurrent())return;
          if(Array.isArray(rows)&&rows.length===1){
            cacheChanged();leadCache.push(fromRow(rows[0]));phones.add(key);added++;
          }else skipped++;
        }catch(error){if(!isCurrent())return;skipped++;if(error.code!=="23505")loadError=error.message||String(error)}
      }
      notice="Из браузера перенесено: "+added+". Пропущено: "+skipped+
        ". Исходные записи оставлены на устройстве как резервная копия.";
    });
  }
  // Conversion is atomic in the database trigger on rabota_orders.
  // No separate client write to change the lead status.
  async function enableReminders(){
    if(remindersEnabled()){
      try {localStorage.removeItem(notificationKey());notice="Уведомления отключены в этом браузере.";}
      catch {notice="Не удалось изменить настройку уведомлений.";}
      render();return;
    }
    if(!("Notification" in window)){notice="Системные уведомления недоступны в этом браузере. Внутренние напоминания работают.";render();return}
    const account=accountVersion;
    try{
      const granted=await Notification.requestPermission();
      if(!ownsAccount(account))return;
      if(granted==="granted"){localStorage.setItem(notificationKey(),"1");notice="Напоминания работают при открытом приложении. Фоновые push пока не подключены.";maybeNotify()}
      else notice="Браузер не разрешил системные уведомления. Внутренние напоминания работают.";
    }catch(error){if(!ownsAccount(account))return;notice="Не удалось включить уведомления: "+(error.message||String(error))}
    render();
  }
  async function maybeNotify(){
    if(!cloudReady||!("Notification" in window)||Notification.permission!=="granted")return;
    const account=accountVersion;
    if(!remindersEnabled())return;
    for(const lead of dueLeads()){
      if(!ownsAccount(account)||!remindersEnabled())return;
      const marker=lead.id+":"+(lead.followUpDate||"")+":"+(lead.followUpTime||"");
      if(notified.has(marker))continue;
      notified.add(marker);
      try{
        const title=contactState(lead.history).checkReply?"Проверьте ответ клиента":"Пора связаться с клиентом";
        const options={body:humanDate(lead.followUpDate)+" · "+lead.followUpTime+" МСК",tag:"lead-"+lead.id,
          data:{url:"/?view=leads"}};
        const registration=await navigator.serviceWorker?.getRegistration?.();
        if(!ownsAccount(account)||!remindersEnabled())return;
        if(registration&&registration.showNotification)await registration.showNotification(title,options);
        else new Notification(title,options);
      }catch(error){if(ownsAccount(account))notified.delete(marker);}
    }
  }
  function setField(key,value){
    const priceInputsChanged=key==="material"?text(draft[key])!==text(value):
      (key==="radiators"||key==="loops")&&number(draft[key])!==number(value);
    const consultationChange=consultationStep!==null&&draft[key]!==value;
    if(priceInputsChanged||(consultationChange&&["consultationHeating","consultationNeed"].includes(key))){draft.priceAgreed=false;draft.pricingAgreement=null;}
    if(priceInputsChanged||(consultationChange&&["address","consultationHeating","consultationNeed","consultationZone"].includes(key)))draft.consultationSlot=null;
    draft[key]=value;
    if(consultationStep!==null&&draft.consultationQuestion==="quickQuote"&&key==="loops")draft.consultationFloorState=number(value)===0?"no":number(value)>0?"yes":"";
    persistAnonymous();
  }
  function field(label,key,type="text",placeholder="",opts={}){
    const wrap=node("label","la-field");
    wrap.append(node("span","",label));
    const input=type==="select"?node("select","la-input"):type==="textarea"?node("textarea","la-input"):node("input","la-input");
    if(type==="select"){
      for(const [value,title] of Object.entries(opts)){const option=node("option","",title);option.value=value;input.append(option)}
    }else if(type==="textarea"){input.rows=4;input.maxLength=4000;input.placeholder=placeholder}
    else{input.type=type;input.placeholder=placeholder;input.maxLength=type==="number"?undefined:240;if(type==="number"){input.min="0";input.max="999";input.step="1"}}
    input.value=draft[key]??"";
    input.addEventListener("input",()=>{setField(key,input.value);if(key==="followUpDate")draft.dateApprox=false;updatePreview()});
    input.addEventListener("change",()=>{setField(key,input.value);if(key==="followUpDate")draft.dateApprox=false;if(key==="status"){render();return}updatePreview()});
    wrap.append(input);return wrap;
  }
  function tick(label,key){
    const wrap=node("label","la-check"),input=node("input");input.type="checkbox";input.checked=!!draft[key];
    if(key==="priceAgreed")input.id="laPriceAgreed";
    input.addEventListener("change",()=>{
      if(key==="priceAgreed"){
        draft.pricingAgreement=input.checked?(consultationStep===null?quote(draft):consultationPricing().agreement):null;
        draft.priceAgreed=Boolean(draft.pricingAgreement);
      }else draft[key]=input.checked;
      updatePreview();
    });
    wrap.append(input,node("span","",label));return wrap;
  }
  function quickDay(n,label){
    return btn(label,"la-chip",()=>{draft.followUpDate=shifted(today(),n);draft.dateApprox=false;draft.status="callback";render()})
  }
  function updatePreview(){
    const agreement=$("laPriceAgreed");if(agreement){
      agreement.checked=draft.priceAgreed;
      agreement.disabled=!draft.priceAgreed&&!(consultationStep===null?quote(draft):consultationPricing().agreement);
    }
    const container=$("laAdvisor");if(container)fillAdvisor(container);
    const preview=$("laPrice");if(preview){
      preview.textContent=draft.material==="Чугунные"?"Нужна консультация мастера":priceLabel(draft)||"Укажите радиаторы или контуры";
    }
    const rate=$("laPriceCaption");if(rate)rate.textContent=draft.pricingAgreement?"Согласованная стоимость":"Предварительная стоимость";
    const details=$("laPriceDetails");if(details)details.textContent=pricingDescription();
    updateConsultationPrice();
    updateConsultationAdvice();
    updateBudgetPreview();
    updateDialogueEstimate();
  }
  function missing(){
    return [{key:"radiators",label:"число радиаторов"},{key:"material",label:"тип радиаторов"},{key:"loops",label:"контуры тёплого пола"},
      {key:"address",label:"населённый пункт / адрес"},{key:"name",label:"имя"},{key:"phone",label:"телефон"}]
      .filter(item=>text(draft[item.key])==="").map(x=>x.label);
  }
  function fillAdvisor(root){
    root.replaceChildren();
    root.append(node("strong","la-advisor-title","Что сказать клиенту"));
    const m=missing(),cost=priceLabel(draft),chugun=draft.material==="Чугунные";
    let script="";
    if(chugun)script="У вас чугунные радиаторы. Для такой системы сначала нужно уточнить возможность подключения оборудования. Стоимость и результат пока не обещайте.";
    else if(draft.status==="waiting"||draft.status==="callback")
      script=draft.reason==="salary"?"Понимаю. Подскажите, примерно какого числа будет зарплата? Можно один раз напомнить вам после этой даты, если сами не позвоните?":
      "Хорошо. Когда вам будет удобно вернуться к вопросу? Можем согласовать один повторный звонок?";
    else if(draft.status==="ready")
      script="Давайте уточним точный адрес и телефон, затем предложим время по календарю. Запишем только после вашего подтверждения.";
    else if(draft.status==="lost")
      script="Спасибо за обращение. Если услуга снова понадобится, будем рады помочь.";
    else if(text(draft.radiators)==="")
      script="Подскажите, пожалуйста, сколько у вас радиаторов отопления?";
    else if(!text(draft.material))
      script="Из какого материала радиаторы: алюминиевые, биметаллические или чугунные?";
    else if(text(draft.loops)==="")
      script="Есть ли тёплый пол? Если да, сколько контуров?";
    else if(cost!==null)
      script="Стоимость промывки вашей системы — "+cost+". Мы промываем каждый радиатор отдельно, а котёл и трубы входят в эту сумму. Подскажите, когда вам удобно принять мастера?";
    else script="Давайте уточним состав системы, чтобы правильно рассчитать стоимость.";
    root.append(node("p","",script));
    if(m.length)root.append(node("small","la-muted","Уточнить: "+m.slice(0,4).join(" · ")));
    if(draft.followUpDate)root.append(node("small","la-muted","Контроль: "+humanDate(draft.followUpDate)+" после "+(draft.followUpTime||"18:00")+(draft.dateApprox?" (ориентир — спросить точную дату)":"")));
    if(draft.followUpDate&&!draft.consent)root.append(node("small","la-warn","Разрешение на повторный звонок не отмечено. Контроль внутренний — не звонить без согласия."));
  }
  function parse(){
    const original=text(draft.notes);
    if(!original){notice="Сначала впишите заметки со слов клиента.";render();return}
    const derived=parseNotes(original);
    for(const [key,value] of Object.entries(derived)){
      if(["followSource"].includes(key))continue;
      if(key==="followUpDate"){if(!draft.followUpDate)draft.followUpDate=value;continue}
      if(key==="dateApprox"){if(derived.followUpDate&&draft.followUpDate===derived.followUpDate)draft.dateApprox=value;continue}
      if(key==="clientWillCall"){if(value)draft.clientWillCall=true;continue}
      if(key==="status"&&draft.status==="new"){draft.status=value;continue}
      if(!text(draft[key])||draft[key]==="none")setField(key,value);
    }
    notice="Информация разобрана по правилам. Проверьте данные и дату перед сохранением.";render();
  }
  function previewSlots(){
    const wrap=node("section","la-box la-slots"),head=node("strong","","Возможные окна мастера");
    const out=node("div","la-slot-list");
    const masters=window.__rdQuickSlotsSnapshot?.()?.masters??[];
    const slots=window.__rdQuickSlots?.core.candidateSlots({masters,horizon:3,limit:9,
      checkTime:(time,date,master)=>window.__rdOrderAvailability?.checkTime(time,date,master)})??[];
    wrap.append(head,node("p","la-muted","Уточните вариант с клиентом. Доступность проверяется повторно при записи заказа."));
    for(const {date,time,master,tight} of slots)out.append(btn(humanDate(date)+" · "+time+" · "+master+(tight?" · Плотная запись":""),"la-slot",()=>{
      notice="Вариант визита добавлен в заметку.";
      draft.notes=cap(draft.notes+"\nЖелаемый визит: "+date+" "+time+"; мастер: "+master,4000);render();
    }));
    if(!slots.length)out.append(node("small","la-muted","Нет подтверждённых вариантов на ближайшие три дня. Проверьте расписание в разделе «Заказы»."));
    wrap.append(out);return wrap;
  }
  function convertToOrder(lead,consultationBooking=null){
    window.__rdLeadOpenOrder?.({...lead,price:lead.pricingAgreement?.amount??null,
      ...(consultationBooking?{consultationBooking}:{})});
  }
  function communicationHistory(lead){
    const history=node("details","la-extra");
    history.append(node("summary","","История общения"));
    const list=node("ol","la-history");
    const records=lead.history.filter(item=>item&&typeof item.event==="string").slice().reverse();
    for(const item of records){
      const when=new Date(item.at);
      const row=node("li","la-history-entry");
      row.append(node("strong","",item.event));
      const details=[statuses[item.status],Number.isFinite(when.getTime())?humanDate(today(when))+" · "+nowClock(when)+" МСК":""].filter(Boolean);
      if(details.length)row.append(node("small","",details.join(" · ")));
      if(typeof item.note==="string"&&item.note)row.append(node("p","",item.note));
      if(item.consultationQuestion==="pending"&&typeof item.consultationPending==="string"&&item.consultationPending)row.append(node("p","",item.consultationPending));
      if(item.consultation===true){const facts=intakeFacts(item.consultationIntake);if(facts.length)row.append(node("p","",facts.join(" · ")));}
      list.append(row);
    }
    history.append(records.length?list:node("p","la-extra-body la-muted","Событий пока нет."));
    return history;
  }

  // A consultation is a different view of the existing lead draft, not a second
  // record or a separate order form. Only the established save path writes data.
  const consultationObjects={"":"Не уточнено","Частный дом":"Частный дом","Квартира":"Квартира","Коммерческий объект":"Коммерческий объект"};
  const consultationHeating={"":"Не уточнено","Индивидуальное":"Индивидуальное (свой котёл)","Центральное":"Центральное"};
  const consultationZones={"":"Уточнить","Город":"Владикавказ","За городом":"За пределами города"};
  const consultationNeeds={"":"Не уточнено","Цена":"Хочет узнать стоимость","Все радиаторы":"Все батареи плохо греют","Несколько радиаторов":"Плохо греют несколько батарей","Одна батарея":"Плохо греет одна батарея","Тёплый пол":"Плохо греет тёплый пол","Профилактика":"Профилактическая промывка","Диагностика":"Причина неясна / нужна диагностика"};
  const consultationSteps=["Потребность","Отопление","Расчёт","Запись"];
  const dialogQuestions={
    callType:0,greeting:0,need:0,needAll:0,needSeveral:0,needOne:0,needFloor:0,needFloorScope:0,needPrevention:0,needOther:0,needNext:0,radiators:1,countHelp:1,material:1,floor:1,loops:1,loopHelp:1,heating:1,zone:1,quickQuote:1,
    price:2,budget:2,budgetProblem:2,budgetFloor:2,partialOffer:2,objections:2,guarantee:2,discount:2,
    pending:3,followup:3,stop:3,contact:3,object:3,address:3,slots:3,review:3,done:3
  };
  const validQuestion=q=>typeof q==="string"&&Object.hasOwn(dialogQuestions,q);
  const dialogStage=q=>validQuestion(q)?dialogQuestions[q]:0;
  const dialogDisplayStage=q=>q==="greeting"?1:q==="need"?2:dialogStage(q)+2;
  // The preview uses the same project connection. Do not write real lead
  // records during a preview consultation, including automatic checkpoints.
  const consultationPreview=()=>/^rabota-.+-sonkort19-6069s-projects\.vercel\.app$/i.test(window.location?.hostname||"");
  const canConsult=lead=>!["booked","lost"].includes(lead.status);
  const knownOption=(options,value)=>Object.hasOwn(options,value)?value:"";
  // Intake observations are separate from the billable scope of work.
  // Only enumerated, non-contact facts may reach the anonymous draft.
  const intakeRoutes={"Все радиаторы":"needAll","Несколько радиаторов":"needSeveral","Одна батарея":"needOne","Тёплый пол":"needFloor","Цена":"radiators","Профилактика":"needPrevention","Диагностика":"needOther"};
  const intakeQuestions=new Set(["needAll","needSeveral","needOne","needFloor","needFloorScope","needPrevention","needOther","needNext"]);
  const intakeOptions={
    all:{cold:"Полностью холодные",bottom:"Сверху горячие, снизу холодные",weak:"Слабо греют",unknown:"Не знает"},
    several:{normal:"Остальные греют нормально",poor:"Остальные тоже плохо греют",unknown:"Не знает"},
    one:{normal:"Остальные греют нормально",poor:"Остальные тоже плохо греют",unknown:"Не знает"},
    floor:{all:"Весь тёплый пол",rooms:"Отдельные комнаты",unknown:"Не знает"},
    scope:{floor:"Только тёплый пол",both:"Радиаторы и тёплый пол",unknown:"Объём не уточнён"},
    maintenance:{never:"Никогда не промывали",year:"Больше года назад",recent:"Недавно",unknown:"Не помнит"}
  };
  function cleanIntake(value){
    const out={};
    if(!value||typeof value!=="object")return out;
    for(const [key,options] of Object.entries(intakeOptions)){
      if(typeof value[key]==="string"&&Object.hasOwn(options,value[key]))out[key]=value[key];
    }
    const affected=["string","number"].includes(typeof value.affected)?number(value.affected):null;
    if(affected!==null&&Number.isInteger(affected)&&affected>=1&&affected<=999)out.affected=String(affected);
    return out;
  }
  function intakeFacts(value){
    const v=cleanIntake(value),labels={all:"Радиаторы",several:"Остальные батареи",one:"Остальные батареи",floor:"Тёплый пол",scope:"Объём промывки",maintenance:"Последняя промывка"};
    const facts=[];
    if(v.affected)facts.push("Плохо греют: "+v.affected+" шт. (со слов клиента, не объём работ)");
    for(const key of Object.keys(intakeOptions)){
      if(v[key]&&(key!=="one"||!v.several))facts.push(labels[key]+": "+intakeOptions[key][v[key]]);
    }
    return facts;
  }
  function setIntake(key,value){
    const old=cleanIntake(draft.consultationIntake);
    const next=cleanIntake({...old,[key]:value});
    if(JSON.stringify(old)!==JSON.stringify(next)){
      draft.consultationIntake=next;draft.priceAgreed=false;draft.pricingAgreement=null;draft.consultationSlot=null;
      if(draft.status==="ready")draft.status="hot";
    }
    persistAnonymous();
  }
  function intakePendingText(need,value){
    const v=cleanIntake(value);
    if(need==="Одна батарея"||need==="Диагностика")return diagnosticText(need);
    if(v.all==="cold")return "Все радиаторы полностью холодные. Сначала уточните у мастера причину и необходимость промывки; не обещайте результат.";
    if(need==="Тёплый пол")return "Уточните у мастера причину плохого нагрева тёплого пола, число контуров и возможность работ. Не обещайте промывку до согласования.";
    if(v.maintenance==="recent")return "Систему недавно обслуживали. Уточните у мастера, нужна ли повторная промывка.";
    return "Уточните у мастера причину проблемы и необходимость промывки. Не обещайте результат до проверки.";
  }
  function openIntakePending(){return openPending(intakePendingText(draft.consultationNeed,draft.consultationIntake),true);}
  // A single short-lived, account-scoped anonymous draft. Never store contact,
  // address, notes, budget, price agreement, server IDs or booking selections.
  const anonymousQuestions=new Set(["greeting","need",...intakeQuestions,"radiators","countHelp","material","floor","loops","loopHelp","heating","zone","quickQuote","price","pending"]);
  const anonymousKey=()=>accountId()&&accountId()===cachedUserId?"rabota-consultation-anonymous-v1:"+cachedUserId:null;
  function anonymousCount(value){
    const n=number(value);return n!==null&&Number.isInteger(n)&&n>=0&&n<=999?String(n):"";
  }
  function cleanAnonymous(value){
    if(!value||!anonymousQuestions.has(value.question)||!Number.isFinite(value.savedAt)||Date.now()-value.savedAt>86400000||value.savedAt>Date.now()+60000)return null;
    const need=knownOption(consultationNeeds,value.need);
    const intakePending=value.question==="pending"&&value.intakePending===true&&Boolean(need);
    return {savedAt:value.savedAt,question:value.question==="pending"&&!intakePending&&!["Одна батарея","Диагностика"].includes(need)?"price":value.question,
      intake:cleanIntake(value.intake),intakePending,
      direction:["incoming","outgoing"].includes(value.direction)?value.direction:"",
      need,radiators:anonymousCount(value.radiators),loops:anonymousCount(value.loops),
      material:["Алюминиевые","Биметаллические","Чугунные","Стальные","Другие"].includes(value.material)?value.material:"",
      heating:knownOption(consultationHeating,value.heating),zone:knownOption(consultationZones,value.zone),
      floor:["yes","no","excluded","unknown"].includes(value.floor)?value.floor:"",
      trail:Array.isArray(value.trail)?value.trail.filter(q=>q==="callType"||anonymousQuestions.has(q)).slice(-24):[]};
  }
  function readAnonymous(){
    try{const key=anonymousKey();return key?cleanAnonymous(JSON.parse(localStorage.getItem(key)||"null")):null;}catch{return null;}
  }
  function clearAnonymous(){
    try{const key=anonymousKey();if(key)localStorage.removeItem(key);}catch{}
  }
  function persistAnonymous(){
    if(!anonymousActive||!editing||openId||consultationStep===null||write||!anonymousKey())return;
    const q=draft.consultationQuestion;
    if(!anonymousQuestions.has(q))return;
    const value=cleanAnonymous({savedAt:Date.now(),question:q,direction:draft.consultationDirection,need:draft.consultationNeed,
      radiators:draft.radiators,loops:draft.loops,material:draft.material,heating:draft.consultationHeating,
      zone:draft.consultationZone,floor:draft.consultationFloorState,trail:draft.consultationTrail,
      intake:cleanIntake(draft.consultationIntake),intakePending:!!draft.consultationIntakePending});
    try{if(value)localStorage.setItem(anonymousKey(),JSON.stringify(value));}catch{}
  }
  function diagnosticText(need){
    return need==="Одна батарея"?"Начните с диагностики: остальные батареи греют нормально? Проблема может быть в циркуляции, подключении или локальном загрязнении. Не обещайте полную промывку.":"Начните с диагностики: уточните, что именно не работает, когда появилась проблема и есть ли свой котёл. Не обещайте полную промывку.";
  }
  function startAnonymous(quick=false){
    if(readAnonymous()&&!window.confirm("Начать новый разговор вместо сохранённого черновика?"))return false;
    clearAnonymous();
    if(!selectLead(null,true))return false;
    if(quick){draft.consultationNeed="Цена";return goQuestion("quickQuote");}
    return true;
  }
  function restoreAnonymous(){
    const saved=readAnonymous();if(!saved||!selectLead(null,true))return false;
    Object.assign(draft,{radiators:saved.radiators,loops:saved.loops,material:saved.material,
      consultationNeed:saved.need,consultationHeating:saved.heating,consultationZone:saved.zone,
      consultationFloorState:saved.floor,consultationDirection:saved.direction,consultationTrail:saved.trail,
      consultationQuestion:saved.question,consultationIntake:cleanIntake(saved.intake),consultationIntakePending:saved.intakePending,
      consultationPending:saved.question==="pending"?(saved.intakePending?intakePendingText(saved.need,saved.intake):diagnosticText(saved.need)):""});
    consultationStep=dialogStage(saved.question);notice="Черновик восстановлен. Проверьте параметры; контакты и согласование цены не сохранены.";
    render();focusQuestion();return true;
  }
  function beginConsultation(){
    // Optional structured context is encoded in the existing lead note. Unknown
    // old notes are retained verbatim; nothing is written until explicit save.
    const previous=/^\[Консультация\]\nОбъект: ([^\n]*)\nОтопление: ([^\n]*)\nВыезд: ([^\n]*)(?:\nПотребность: ([^\n]*))?\n\[\/Консультация\](?:\n|$)/.exec(String(draft.notes||""));
    draft.consultationObject=knownOption(consultationObjects,previous?.[1]||"");
    draft.consultationHeating=knownOption(consultationHeating,previous?.[2]||"");
    draft.consultationZone=knownOption(consultationZones,previous?.[3]||"");
    draft.consultationNeed=knownOption(consultationNeeds,previous?.[4]||"");
    if(previous)draft.notes=String(draft.notes).slice(previous[0].length);
    const progress=draft.history.findLast(item=>item?.consultation===true);
    consultationStep=Number.isInteger(progress?.consultationStep)&&progress.consultationStep>=0&&progress.consultationStep<consultationSteps.length?progress.consultationStep:0;
    draft.consultationSlot=validConsultationSlot(progress?.consultationSlot)?progress.consultationSlot:null;
    draft.consultationBudget=validBudget(progress?.consultationBudget)??"";
    const legacyQuestion=["greeting","radiators","price",draft.status==="waiting"||draft.status==="callback"?"followup":"contact"][consultationStep];
    draft.consultationQuestion=!progress?"callType":validQuestion(progress.consultationQuestion)&&progress.consultationQuestion!=="done"?progress.consultationQuestion:legacyQuestion;
    draft.consultationDirection=["incoming","outgoing"].includes(progress?.consultationDirection)?progress.consultationDirection:
      draft.consultationQuestion==="greeting"?"outgoing":"";
    consultationStep=dialogStage(draft.consultationQuestion);
    draft.consultationTrail=Array.isArray(progress?.consultationTrail)?progress.consultationTrail.filter(q=>validQuestion(q)&&q!=="done").slice(-24):[];
    draft.consultationContactNext=["object","followup","save","lost","review"].includes(progress?.consultationContactNext)?progress.consultationContactNext:"object";
    draft.consultationResume=validQuestion(progress?.consultationResume)?progress.consultationResume:"";
    draft.consultationPending=cap(progress?.consultationPending,500);
    draft.consultationIntake=cleanIntake(progress?.consultationIntake);
    draft.consultationIntakePending=progress?.consultationIntakePending===true;
    draft.consultationFloorState=["yes","no","excluded","unknown"].includes(progress?.consultationFloorState)?progress.consultationFloorState:"";
  }
  function consultationNotes(){
    const extra=[draft.consultationObject,draft.consultationHeating,draft.consultationZone,draft.consultationNeed].some(Boolean);
    return (extra?"[Консультация]\nОбъект: "+(draft.consultationObject||"")+"\nОтопление: "+(draft.consultationHeating||"")+
      "\nВыезд: "+(draft.consultationZone||"")+(draft.consultationNeed?"\nПотребность: "+draft.consultationNeed:"")+"\n[/Консультация]\n":"")+String(draft.notes||"");
  }
  function exitConsultation(){
    const notes=consultationNotes();
    if(notes.length>4000){notice="Сократите заметку перед выходом из консультации.";render();return;}
    draft.notes=notes;consultationStep=null;notice="";render();
  }
  function validBudget(value){const n=number(value);return n!==null&&Number.isFinite(n)&&n>=0&&n<=10000000?Math.round(n*100)/100:null;}
  function consultationPricing(){
    const r=number(draft.radiators),l=number(draft.loops);
    const store=window.__rdBusinessSettings;
    const pending=warning=>({agreement:null,warning});
    if(!store?.ready?.("pricing"))return pending("Актуальный прайс ещё не загружен. Не подтверждайте цену.");
    if(r===null||l===null||![r,l].every(n=>Number.isInteger(n)&&n>=0&&n<=999)||r+l===0)
      return pending("Укажите фактическое количество радиаторов и контуров. Если их нет, укажите 0.");
    if(r>0&&!["Алюминиевые","Биметаллические"].includes(draft.material))
      return pending("Тип радиаторов или способ подключения требует согласования с мастером. Цену не обещайте.");
    if(draft.consultationHeating!=="Индивидуальное")return pending("Уточните тип отопления. Центральное отопление согласуйте с мастером.");
    // A fully cold system is an explicit new red flag, not a confirmed need
    // for a flush. The price remains a technical-review case.
    if(draft.consultationNeed==="Все радиаторы"&&cleanIntake(draft.consultationIntake).all==="cold")return pending(intakePendingText(draft.consultationNeed,draft.consultationIntake));
    if(["Одна батарея","Диагностика"].includes(draft.consultationNeed))return pending("Начните с диагностики. Не согласовывайте полную промывку, пока не установлена необходимость работ.");
    if(r===0)return pending("Только тёплый пол: подтвердите минимальную стоимость у руководителя. Автоматическое согласование отключено.");
    const prices=pricing(),agreement=quote(draft,prices,store.revision("pricing"));
    if(!agreement)return pending("Уточните объём работ.");

    const saved=draft.priceAgreed&&draft.pricingAgreement?.terms===quoteTerms(draft)?draft.pricingAgreement:null;
    const amount=saved?.amount??agreement.amount;
    const {freeTravelThreshold,estimateTravel}=window.__rdBusinessSettingsModel;
    const threshold=freeTravelThreshold(prices),free=amount>=threshold;
    const travel=free?0:draft.consultationZone?estimateTravel(amount,draft.consultationZone==="За городом",prices):null;
    return {agreement,amount,saved,travel,free,threshold};
  }
  function updateConsultationPrice(){
    const out=$("laConsultationAmount");if(!out)return;
    const p=consultationPricing();
    out.textContent=p.agreement?money(p.amount):"Требуется уточнение";
    const caption=$("laConsultationCaption");
    if(caption)caption.textContent=p.saved?"Согласованная стоимость работ":"Предварительная стоимость работ";
    const travel=$("laConsultationTravel");
    if(travel)travel.textContent=!p.agreement?p.warning:
      (p.free?"Выезд бесплатный.":p.travel!==null?"Дорога: "+money(p.travel)+". Итого: "+money(p.amount+p.travel)+".":"Стоимость дороги уточнить до записи.")+
      " Бесплатный выезд от "+money(p.threshold)+".";
    const duration=$("laConsultationDuration"),store=window.__rdBusinessSettings;
    if(duration){
      const r=number(draft.radiators),l=number(draft.loops);
      if(store?.ready?.("schedule")&&r!==null&&l!==null&&[r,l].every(n=>Number.isInteger(n)&&n>=0&&n<=999)&&r+l>0){
        const s=store.value("schedule"),m=r*s.radiatorMinutes+l*s.loopMinutes;
        duration.textContent="Ориентир промывки: "+Math.floor(m/60)+" ч "+m%60+" мин. Без дороги, подключения и проверки.";
      }else duration.textContent="Время уточняется после загрузки расписания и ввода объёма.";
    }
  }

  function consultationAdvice(){
    if(draft.consultationHeating==="Центральное")return "Сначала уточните разрешённый способ работ и возможность отключения радиаторов у мастера. Не обещайте выезд на промывку.";
    if(draft.material==="Чугунные")return "Попросите фото труб и кранов. Не обещайте поштучную промывку: возможность и результат зависят от подключения.";
    switch(draft.consultationNeed){
      case "Одна батарея":return "Остальные батареи хорошо греют? Причина может быть в циркуляции, а не загрязнении всей системы. Предложите сначала диагностику.";
      case "Диагностика":return "Предложите диагностику по Владикавказу за 1 000 ₽. За городом уточните стоимость выезда у руководителя. Не обещайте устранение причины.";
      case "Все радиаторы":return "Уточните, как работает тёплый пол, есть ли проблема с циркуляцией и когда она появилась. Не гарантируйте результат до проверки причины.";
       case "Цена":return "Уточните количество и материал радиаторов, контуры и населённый пункт, затем рассчитайте цену.";
       case "Несколько радиаторов":return "Все батареи греют одинаково или только сверху? Когда отопление стало хуже? Промывка может помочь, если причина в загрязнении.";
      case "Тёплый пол":return "Уточните число контуров и есть ли коллектор. Если клиент не знает, попросите фотографию коллектора. Проверьте, все ли контуры греют.";
      case "Профилактика":return "Уточните, когда последний раз обслуживали отопление. Объясните, что промывка удаляет загрязнения, но не нужна без показаний.";
      default:return "Выслушайте клиента. Уточните, что именно плохо греет, прежде чем рекомендовать промывку.";
    }
  }
  function updateConsultationAdvice(){
    const out=$("laConsultationAdvice");if(out)out.textContent=consultationAdvice();
  }
  function validConsultationSlot(slot){
    return Boolean(slot&&typeof slot.master==="string"&&slot.master.trim()&&slot.master.length<=100&&
      /^\d{4}-\d{2}-\d{2}$/.test(slot.date||"")&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot.time||""));
  }
  // Planning only. The existing order form and server recheck the booking.
  // Reuse the authoritative schedule model and overlap estimator, including
  // existing jobs crossing midnight. No separate calendar or writes.
  function consultationSlotPlanner(lead,zone,suppliedSnapshot=null){
    const store=window.__rdBusinessSettings,calendar=window.__rdCalendarLoad,timeline=window.__rdBookingTimeline;
    const quick=window.__rdQuickSlots?.core,snapshot=suppliedSnapshot??window.__rdConsultationSchedule?.();
    const r=number(lead.radiators),l=number(lead.loops);
    if(!accountId()||!canOpenOrders()||!snapshot?.ready||!store?.ready?.("schedule")||
      !quick||!timeline||!calendar||!Array.isArray(snapshot.orders)||!Array.isArray(snapshot.masters)||
      !["Город","За городом"].includes(zone)||!text(lead.address)||r===null||l===null||
      ![r,l].every(n=>Number.isInteger(n)&&n>=0&&n<=500)||r+l===0)return null;
    const rules=store.value("schedule"),clock=quick.moscowClock(new Date());
    const start=timeline.minute(rules.start),end=timeline.minute(rules.end);
    if(start===null||end===null)return null;
    const work=r*rules.radiatorMinutes+l*rules.loopMinutes;
    const duration=work+(zone==="За городом"?rules.outsideTravelMinutes:rules.cityTravelMinutes);
    const names=quick.normalizeMasterNames(snapshot.masters);
    const now=timeline.appointmentMinute(clock.today,Math.floor(clock.minutes/60).toString().padStart(2,"0")+":"+String(clock.minutes%60).padStart(2,"0"));
    const checkers=new Map(names.map(master=>[master,timeline.rescheduleCheck(snapshot.orders,
      {id:"__new_consultation__",master,radiators:r,floorLoops:l,address:zone==="За городом"?"за городом":"город"},
      address=>calendar.travelMinutes(address,rules))]));
    const check=slot=>{
      if(!validConsultationSlot(slot)||!checkers.has(slot.master))return false;
      const minute=timeline.minute(slot.time),absolute=timeline.appointmentMinute(slot.date,slot.time);
      return minute!==null&&absolute!==null&&absolute>now+20&&minute>=start&&minute+duration<=end&&
        checkers.get(slot.master)(slot.date,slot.time)==="available";
    };
    const forDate=(date,master)=>{
      if(!names.includes(master)||date<clock.today||!validConsultationSlot({date,time:"10:00",master}))return [];
      const slots=[];
      let last=-Infinity;
      for(let min=start;min+duration<=end;min+=30){
        if(min-last<60)continue;
        const time=String(Math.floor(min/60)).padStart(2,"0")+":"+String(min%60).padStart(2,"0");
        const slot={date,time,master};
        if(check(slot)){slots.push(slot);last=min;}
      }
      return slots;
    };
    return {check,forDate,duration,work,names,clock};
  }
  window.__rdConsultationSlotAvailable=(lead,slot,zone)=>consultationSlotPlanner(lead,zone)?.check(slot)===true;
  // The preview calendar uses only fabricated orders. It runs the same load and
  // availability models as production; never reads a real schedule for its tiles.
  function demoConsultationSchedule(){
    const base=today(),master="Рауль (тест)";
    const row=(d,r,loops,time,status="Записан")=>({id:"demo-"+d+"-"+time,date:shifted(base,d),time,master,radiators:r,floorLoops:loops,address:"город",status});
    return {ready:true,masters:[master],orders:[
      row(0,7,0,"10:00"),row(2,7,0,"10:00"),row(3,14,0,"10:00"),row(3,7,0,"15:30"),
      row(4,2,0,"10:00"),row(5,5,0,"10:00","Выполнен"),row(6,7,0,"10:00"),row(7,5,2,"10:00")
    ]};
  }
  function consultationSlots(){
    const preview=consultationPreview(),calendar=window.__rdCalendarLoad,utils=window.__rdCalendarUtils;
    const wrap=node("section","la-consultation-calendar");wrap.id="laConsultationCalendar";
    const source=()=>preview?demoConsultationSchedule():window.__rdConsultationSchedule?.();
    let snapshot=source(),planner=consultationPricing().agreement?consultationSlotPlanner(draft,draft.consultationZone,snapshot):null;
    let selected=draft.consultationSlot?.date||draft.consultationCalendarDate||(preview?shifted(today(),1):today());
    let selectedMaster=draft.consultationSlot?.master||draft.consultationCalendarMaster||planner?.names[0]||"";
    if(!planner?.names.includes(selectedMaster))selectedMaster=planner?.names[0]||"";
    const month=node("div","oa-week-month"),strip=node("div","oa-week-strip");
    strip.setAttribute("role","group");strip.setAttribute("aria-label","Загруженность мастера по датам");
    const detail=node("div","la-calendar-detail"),times=node("div","la-calendar-times"),duration=node("div","la-calendar-duration");
    const feedback=node("p","la-muted");feedback.setAttribute("role","status");
    let byDay=new Map(),native=null,active=true,refreshing=false;
    const owner=accountVersion,original=draft;
    const current=()=>active&&ownsAccount(owner)&&draft===original&&draft.consultationQuestion==="slots";
    const monthText=date=>{
      const value=new Date(date+"T12:00:00Z").toLocaleDateString("ru-RU",{month:"long",year:"numeric",timeZone:"UTC"}).replace(/\s*г\.?$/i,"").trim();
      return value.charAt(0).toUpperCase()+value.slice(1);
    };
    const masterKey=value=>text(value).toLocaleLowerCase("ru");
    function indexOrders(){
      byDay=new Map();
      for(const row of snapshot?.orders||[]){
        if(masterKey(row.master)!==masterKey(selectedMaster)||!row.date)continue;
        if(!byDay.has(row.date))byDay.set(row.date,[]);
        byDay.get(row.date).push(row);
      }
    }
    function loadFor(date){
      if(!snapshot?.ready||!selectedMaster||!calendar||!window.__rdBusinessSettings?.ready?.("schedule"))return null;
      return calendar.estimateDay(byDay.get(date)||[],date,window.__rdBusinessSettings.value("schedule"));
    }
    function paint(button,date,chosen){
      const load=loadFor(date);
      button.className="oa-week-day oa-week-"+(load?.level||"unknown")+(date===chosen?" is-selected":"");
      button.setAttribute("aria-pressed",String(date===chosen));
      button.setAttribute("aria-label",humanDate(date)+". "+(load?.label||"Загрузка не определена"));
      button.disabled=Boolean(write)||refreshing;
    }
    function tile(date,chosen){
      const day=new Date(date+"T12:00:00Z"),button=btn("","oa-week-day",()=>selectDay(date));
      button.dataset.date=date;
      button.append(node("span","oa-week-name",["Вс","Пн","Вт","Ср","Чт","Пт","Сб"][day.getUTCDay()]),node("strong","oa-week-number",day.getUTCDate()));
      paint(button,date,chosen);return button;
    }
    function selectDay(date){
      if(!current()||refreshing||write)return;
      selected=date;draft.consultationCalendarDate=date;draft.consultationSlot=null;
      native?.render(selected);
      paintTimes();
    }
    function displayDuration(min){
      return [(Math.floor(min/60)?Math.floor(min/60)+" ч":""),(min%60?min%60+" мин":"")].filter(Boolean).join(" ")||"0 мин";
    }
    function pick(slot){
      if(!current()||refreshing||write)return false;
      const latest=consultationSlotPlanner(draft,draft.consultationZone,source());
      if(!latest?.check(slot)){
        draft.consultationSlot=null;feedback.textContent="Окно больше не доступно. Обновите расписание.";paintTimes();return false;
      }
      draft.consultationSlot=slot;return goQuestion("review");
    }
    function paintTimes(){
      const dayText=new Date(selected+"T12:00:00Z").toLocaleDateString("ru-RU",{day:"numeric",month:"long",timeZone:"UTC"});
      detail.replaceChildren(node("strong","",dayText),node("span","la-muted",selectedMaster||"Мастер не выбран"));
      const load=loadFor(selected);
      if(load){
        detail.setAttribute("title",load.label);
        const loadText={free:"Свободно",light:"Небольшая загрузка",busy:"Средняя загрузка",full:"Высокая загрузка",completed:"Все заказы выполнены"}[load.level];
        if(loadText)detail.append(node("small","la-muted",loadText+(load.incomplete?" · данные неполные":"")));
      }else detail.removeAttribute?.("title");
      duration.replaceChildren();
      if(planner)duration.append(node("span","la-muted","Промывка: "+displayDuration(planner.work)),node("strong","","С дорогой: "+displayDuration(planner.duration)));
      times.replaceChildren();
      if(refreshing){times.append(node("p","la-muted","Проверяем расписание…"));return;}
      if(!planner){times.append(node("p","la-warn","Расписание пока недоступно. Уточните адрес, объём работ или обновите данные."));return;}
      const slots=planner.forDate(selected,selectedMaster);
      if(!slots.length){
        times.append(node("p","la-calendar-empty",selected<planner.clock.today?"Эта дата уже прошла. Выберите другой день.":"Нет подходящего свободного окна для этого заказа. Выберите другую дату."));
        return;
      }
      times.append(node("p","la-dialog-eyebrow","Свободное время"));
      const buttons=node("div","la-calendar-time-grid");
      for(const slot of slots){
        const time=btn(slot.time,"la-dialog-choice la-dialog-answer la-calendar-time",()=>pick(slot));
        time.setAttribute("aria-label",slot.time+" · "+slot.master);
        time.disabled=Boolean(write);
        buttons.append(time);
      }
      times.append(buttons);
    }
    function repaint(dataChanged=false){
      if(!current())return;
      month.textContent=monthText(selected);
      native?.render(selected,dataChanged);
      paintTimes();
    }
    function refresh(){
      if(preview||refreshing||!current()||write||typeof window.__rdQuickSlotsRead!=="function")return;
      refreshing=true;feedback.textContent="";repaint(true);
      return (async()=>{
        try{
          await window.__rdQuickSlotsRead();
          if(!current())return;
          snapshot=source();planner=consultationPricing().agreement?consultationSlotPlanner(draft,draft.consultationZone,snapshot):null;
          if(!planner?.names.includes(selectedMaster))selectedMaster=planner?.names[0]||"";
          indexOrders();feedback.textContent="Расписание обновлено.";
        }catch{
          if(!current())return;
          planner=null;snapshot=null;indexOrders();feedback.textContent="Не удалось обновить расписание. Не подтверждайте время.";
        }finally{if(current()){refreshing=false;repaint(true);}}
      })();
    }
    indexOrders();
    if(planner?.names.length>1){
      const label=node("label","la-field"),select=node("select","la-input");
      label.append(node("span","","Мастер"));
      for(const master of planner.names){const option=node("option","",master);option.value=master;select.append(option);}
      select.value=selectedMaster;
      select.addEventListener("change",()=>{
        if(!current()||refreshing||write)return;
        selectedMaster=select.value;draft.consultationCalendarMaster=selectedMaster;draft.consultationSlot=null;indexOrders();repaint(true);
      });
      label.append(select);wrap.append(label);
    }
    wrap.append(duration);
    if(utils?.createNativeDateStrip){
      native=utils.createNativeDateStrip({element:strip,createTile:tile,paintTile:paint,getSelectedDate:()=>selected,
        isEnabled:current,isActive:current,onViewport:date=>{if(date){month.textContent=monthText(date);draft.consultationViewportDate=date;}}});
      wrap.append(group("la-calendar-month-row",month,node("span","la-muted","Листайте пальцем")),strip);
    }else wrap.append(node("p","la-warn","Лента дат недоступна. Обновите страницу."));
    wrap.append(detail,times,feedback);
    if(!preview&&typeof window.__rdQuickSlotsRead==="function")wrap.append(btn("Обновить расписание","la-neutral la-dialog-answer",refresh));
    if(preview)wrap.append(node("p","la-muted","Тестовое расписание, без реальной записи."));
    else wrap.append(node("p","la-muted","Цвет — загрузка дня. Окно предварительное."));
    consultationCalendarView={mount(){
      if(!current())return;
      native?.bind();
      const anchor=draft.consultationViewportDate;
      if(anchor)native?.requestDate(anchor);
      repaint(true);
    },destroy(){active=false;native?.destroy();}};
    return wrap;
  }
  const knownContact=()=>Boolean(text(draft.name)&&phoneKey(draft.phone));
  function focusQuestion(){
    window.__rdViewportScroll?.restore(0);
    $("laQuestionHeading")?.focus?.({preventScroll:true});
  }
  async function goQuestion(next,back=false){
    if(write||!validQuestion(next)||consultationStep===null)return false;
    const current=draft.consultationQuestion||"greeting";
    const trail=back?(draft.consultationTrail||[]).slice(0,-1):[...(draft.consultationTrail||[]),current].slice(-24);
    if(consultationPreview()||!knownContact()||!cloudReady||next==="done"){
      draft.consultationQuestion=next;draft.consultationTrail=trail;consultationStep=dialogStage(next);
      notice=consultationPreview()?"":!knownContact()?"":!cloudReady?"Нет соединения: изменения пока только на экране.":"";
      render();focusQuestion();return true;
    }
    // Keep the existing optimistic-concurrency and one-lead save contract.
    const ok=await save(false,dialogStage(next),null,{question:next,trail});
    if(ok)focusQuestion();
    return ok;
  }
  function backQuestion(){
    const trail=draft.consultationTrail||[];
    const fallback={needAll:"need",needSeveral:"need",needOne:"need",needFloor:"need",needFloorScope:"needFloor",needPrevention:"need",needOther:"need",needNext:intakeRoutes[draft.consultationNeed]||"need",quickQuote:"need",greeting:"callType",need:draft.consultationDirection==="incoming"?"callType":"greeting",radiators:"need",countHelp:"radiators",material:"radiators",floor:"material",loops:"floor",loopHelp:"loops",heating:"floor",zone:"heating",price:"zone",budget:"price",budgetProblem:"budget",budgetFloor:"budgetProblem",partialOffer:"budgetFloor",objections:"price",guarantee:"price",discount:"price",pending:"price",followup:"price",stop:"greeting",contact:"price",object:"contact",address:"object",slots:"address",review:"slots"};
    const previous=trail.at(-1)||fallback[draft.consultationQuestion];
    if(previous)return goQuestion(previous,true);
  }
  function startContact(next,resume=""){
    draft.consultationContactNext=next;draft.consultationResume=resume;
    return goQuestion("contact");
  }
  function saveDialogue(resume=draft.consultationQuestion){
    if(consultationPreview()){notice="Тестовая версия: данные остаются только на экране, запись в общую базу отключена.";render();return false;}
    if(!knownContact())return startContact("save",resume);
    return save(false,null,null,{question:validQuestion(resume)?resume:"greeting",trail:(draft.consultationTrail||[]).filter(q=>q!=="contact")});
  }
  function acceptQuote(){
    const p=consultationPricing();
    if(!p.agreement){notice=p.warning;render();return false;}
    draft.pricingAgreement=p.saved||p.agreement;draft.priceAgreed=true;
    if(draft.status!=="hot")draft.status="hot";
    draft.followUpDate="";draft.clientWillCall=false;
    if(!knownContact())return startContact("object");
    return goQuestion(draft.consultationObject?"address":"object");
  }
  function followUp(){
    if(!draft.followUpDate){draft.followUpDate=shifted(today(),1);draft.followUpTime="12:00";draft.dateApprox=true;}
    return goQuestion("followup");
  }
  function finishFollowUp(){
    if(!draft.followUpDate||draft.followUpDate<today()){notice="Укажите дату не раньше сегодняшней.";render();return false;}
    if(!knownContact())return startContact("followup","followup");
    draft.status=draft.consent&&!draft.clientWillCall?"callback":"waiting";
    if(consultationPreview())return goQuestion("done");
    return save(false,null,null,{question:"followup",trail:draft.consultationTrail||[]});
  }
  function finishLost(){
    if(!knownContact())return startContact("lost","stop");
    draft.status="lost";draft.followUpDate="";draft.consent=false;draft.clientWillCall=false;
    if(consultationPreview())return goQuestion("done");
    return save(false,null,null,{question:"stop",trail:draft.consultationTrail||[]});
  }
  function openPending(reason,intake=false){
    draft.consultationPending=reason;draft.consultationIntakePending=intake===true;
    return goQuestion("pending");
  }
  async function finishBooking(){
    const p=consultationPricing();
    if(!p.agreement||!draft.priceAgreed||!draft.pricingAgreement||!knownContact()||!text(draft.address)||
       !["Город","За городом"].includes(draft.consultationZone)){
      notice="Проверьте контакт, адрес, зону выезда и согласованную цену.";render();return false;
    }
    if(!consultationPreview()&&draft.consultationSlot){
      if(consultationBookingCheck)return false;
      const original=draft,account=accountVersion,ticket={};consultationBookingCheck=ticket;
      try{
        if(typeof window.__rdQuickSlotsRead!=="function")throw Error("Расписание недоступно.");
        await window.__rdQuickSlotsRead();
        if(!ownsAccount(account)||draft!==original||draft.consultationQuestion!=="review")return false;
        if(!consultationSlotPlanner(draft,draft.consultationZone)?.check(draft.consultationSlot)){
          draft.consultationSlot=null;notice="Время больше не доступно. Выберите другое.";render();return false;
        }
      }catch{
        if(ownsAccount(account)&&draft===original){notice="Не удалось проверить расписание. Повторите проверку перед записью.";render();}
        return false;
      }finally{if(consultationBookingCheck===ticket)consultationBookingCheck=null;}
    }
    draft.status="ready";
    if(consultationPreview())return goQuestion("done");
    return save(true);
  }

  const consultationObjections=[
    ["Дорого","Понимаю вас. На какую стоимость вы рассчитывали? Давайте уточним объём работ: возможно, полная промывка не нужна."],
    ["У других дешевле","Сравните, какие именно работы входят в цену, какое оборудование используют и проверяют ли систему после работ."],
    ["Я подумаю","Конечно. Остались вопросы по стоимости или эффективности? Когда будет удобно вернуться к разговору? Повторный звонок — только с согласия."],
    ["А если не поможет?","Если причина в загрязнении, промывка может помочь. При сомнениях лучше начать с диагностики: причина может быть в циркуляции, насосе или подключении."],
    ["Почему так стоит при небольшом числе батарей?","Есть минимальная стоимость комплексной промывки с выездом оборудования. При локальной проблеме можно начать с диагностики."],
    ["Скидка","Могу уточнить возможность индивидуального предложения у руководителя."],
    ["Не дозвонились","Здравствуйте! Это Амалия, компания «МоБаТеК». Вы оставляли номер для консультации. Подскажите, когда будет удобно поговорить?"]
  ];
  function contactPanel(){
    const state=contactState(draft.history);
    const panel=node("details","la-extra");
    panel.append(node("summary","","Повторный контакт · "+state.calls+"/2 звонка · "+state.messages+"/1 сообщение"));
    const body=node("div","la-extra-body");
    body.append(node("p","la-muted","Две попытки повторного звонка с согласия клиента и одно сообщение. Если клиент просит не связываться, обращения прекращаются."));
    const record=async(action,options={})=>{
      const result=contactTransition(draft,action,options);
      if(result.error){notice=result.error;render();return false;}
      if(consultationPreview()){notice="Тестовая версия: запись результата контакта в рабочую базу отключена.";render();return false;}
      return save(false,consultationStep,result);
    };
    if(state.stopped){
      body.append(node("p","la-warn",state.stopped==="optOut"?"Клиент просит не связываться.":"Попытки связи завершены: нет ответа."),
        btn("Клиент сам обратился снова","la-neutral la-wide",()=>{if(window.confirm("Клиент действительно сам обратился и хочет продолжить консультацию?"))return record("received",{confirmed:true});}));
    }else if(draft.status!=="booked"&&draft.status!=="lost"){
      if(state.checkReply)body.append(node("p","la-muted","Следующее напоминание — проверить ответ, а не обязательно звонить. Если клиент не ответил и больше связываться нельзя, завершите обращение."));
      const received=btn("Клиент вышел на связь","la-neutral la-wide",()=>record("received"));
      const missed=btn("Не дозвонились","la-neutral la-wide",()=>record("missed"));
      missed.disabled=state.calls>=2||!draft.consent||draft.clientWillCall;
      // The checkbox is explicit consent; it does not place the call.
      const consent=tick("Клиент разрешил повторный звонок","consent");
      consent.querySelector("input").addEventListener("change",()=>{missed.disabled=state.calls>=2||!draft.consent||draft.clientWillCall;});
      body.append(consent,received,missed);
      const message=node("textarea","la-input");message.rows=4;message.maxLength=1000;
      message.value=(draft.name?draft.name+", добрый день! ":"Добрый день! ")+"Компания «МоБаТеК». Ранее мы обсуждали промывку отопления. Подскажите, вопрос ещё актуален?";
      const permission=node("input");permission.type="checkbox";
      const permissionLabel=node("label","la-check");permissionLabel.append(permission,node("span","","Клиент разрешил связаться в WhatsApp или сам запросил сообщение"));
      const phone=phoneKey(draft.phone);
      const open=btn("Открыть черновик WhatsApp","la-neutral la-wide",()=>{
        if(consultationPreview()||!permission.checked||!text(message.value)||!phone)return;
        window.open?.("https://wa.me/"+phone+"?text="+encodeURIComponent(message.value),"_blank","noopener,noreferrer");
      });
      const sent=btn("Подтвердить отправку сообщения","la-primary la-wide",()=>{
        if(!permission.checked||!phone||!text(message.value))return;
        if(window.confirm("Сообщение действительно отправлено?"))return record("message",{confirmed:true,message:message.value});
      });
      if(state.messages<1&&!state.unavailable){
        open.disabled=sent.disabled=true;
        const enable=()=>{open.disabled=sent.disabled=!permission.checked||!phone||!text(message.value);};
        permission.addEventListener("change",enable);message.addEventListener("input",enable);
        body.append(node("p","la-muted","Подготовить текст. Отправка выполняется в WhatsApp вручную."),message,permissionLabel,open,sent,
          btn("WhatsApp недоступен","la-neutral la-wide",()=>record("unavailable")));
      }
      body.append(btn("Закрыть: нет ответа","la-neutral la-wide",()=>{if(window.confirm("Завершить попытки связи? История останется."))return record("noResponse");}),
        btn("Клиент просит не связываться","la-text-danger",()=>{if(window.confirm("Отменить повторные обращения к клиенту?"))return record("optOut");}));
    }
    panel.append(body);return panel;
  }
  function updateBudgetPreview(){
    const out=$("laBudgetPreview");if(!out)return;
    const budget=validBudget(draft.consultationBudget),p=consultationPricing();
    out.replaceChildren();
    if(budget===null){out.append(node("p","la-muted","Укажите сумму, на которую рассчитывал клиент."));return;}
    if(!p.agreement){out.append(node("p","la-warn","Сначала уточните параметры и техническую возможность работ. Не обещайте цену."));return;}
    const diff=Math.round((p.amount-budget)*100)/100;
    out.append(node("p","", "Работы: "+money(p.amount)+" · бюджет: "+money(budget)+". "+(diff>0?"Разница: "+money(diff)+".":"Стоимость работ укладывается в бюджет.")));
    if(diff>0&&number(draft.radiators)>0&&number(draft.loops)>0){
      const partial=calc(draft.radiators,0);
      if(partial!==null)out.append(node("p","","Только радиаторы: "+money(partial)+". Без тёплого пола, стоимость дороги уточнить заново."),
        node("p","la-warn","Альтернатива допустима только если тёплый пол не требует промывки и мастер подтвердил техническую возможность. Расчёт предложения и количество контуров не изменены."));
    }
    out.append(node("p","la-muted","Спросите, что именно беспокоит клиента: бюджет, результат или стоимость у других исполнителей. Скидка — только с разрешения владельца. Суммы указаны без отдельной стоимости дороги."));
  }
  function budgetPanel(){
    const panel=node("details","la-extra");
    panel.append(node("summary","","Возражение «Дорого» — сравнить варианты"));
    const body=node("div","la-extra-body"),label=node("label","la-field");
    label.append(node("span","","Бюджет клиента, ₽"));
    const input=node("input","la-input");input.type="number";input.min="0";input.max="10000000";input.step="1";input.placeholder="15000";input.value=draft.consultationBudget??"";
    input.addEventListener("input",()=>{draft.consultationBudget=input.value;updateBudgetPreview();});
    input.addEventListener("change",()=>{draft.consultationBudget=input.value;updateBudgetPreview();});
    label.append(input);
    const preview=node("div","la-extra-body");preview.id="laBudgetPreview";
    body.append(label,preview);
    panel.append(body);return panel;
  }
  function consultationHelp(){
    const box=node("details","la-extra");
    box.append(node("summary","","Ответы на возражения"));
    const body=node("div","la-extra-body");
    for(const [title,answer] of consultationObjections){
      const item=node("details","la-extra");
      item.append(node("summary","",title),node("p","la-extra-body",answer));
      body.append(item);
    }
    box.append(body);return box;
  }
  function dialogSummary(final=false){
    const summary=node("div","la-dialog-summary");
    const rows=[];
    if(text(draft.name))rows.push(["Клиент",draft.name]);
    if(final&&text(draft.phone))rows.push(["Телефон",draft.phone]);
    if(number(draft.radiators)!==null)rows.push(["Радиаторы",String(draft.radiators)+" шт."+(draft.material?" · "+draft.material.toLowerCase():"")]);
    if(number(draft.loops)!==null)rows.push(["Тёплый пол",draft.consultationFloorState==="excluded"?"Не промываем":Number(draft.loops)===0?"Нет в объёме работ":draft.loops+" контур(ов)"]);
    if(draft.consultationHeating)rows.push(["Отопление",draft.consultationHeating]);
    if(draft.consultationObject)rows.push(["Объект",draft.consultationObject]);
    if(draft.consultationZone)rows.push(["Выезд",consultationZones[draft.consultationZone]]);
    if(!final){const facts=intakeFacts(draft.consultationIntake);if(facts.length)rows.push(["Со слов клиента",facts.join(" · ")]);}
    if(final&&text(draft.address))rows.push(["Адрес",draft.address]);
    if(final&&draft.consultationSlot){
      rows.push(["Время",humanDate(draft.consultationSlot.date)+" · "+draft.consultationSlot.time],["Мастер",draft.consultationSlot.master]);
    }else if(final&&draft.consultationQuestion==="review")rows.push(["Время и мастер","Уточнить в форме заказа"]);
    const review=final&&draft.consultationQuestion==="review";
    const edits={
      "Клиент":["Изменить имя",()=>startContact("review","review")],
      "Телефон":["Изменить телефон",()=>startContact("review","review")],
      "Радиаторы":["Изменить радиаторы",()=>goQuestion("quickQuote")],
      "Тёплый пол":["Изменить тёплый пол",()=>goQuestion("quickQuote")],
      "Отопление":["Изменить отопление",()=>goQuestion("quickQuote")],
      "Выезд":["Изменить зону выезда",()=>goQuestion("quickQuote")],
      "Объект":["Изменить тип объекта",()=>goQuestion("object")],
      "Адрес":["Изменить адрес",()=>goQuestion("address")],
      "Время":["Изменить время",()=>goQuestion("slots")],
      "Мастер":["Изменить мастера",()=>goQuestion("slots")],
      "Время и мастер":["Изменить время и мастера",()=>goQuestion("slots")]
    };
    for(const [label,value] of rows){
      const edit=review&&edits[label];
      if(edit){
        const control=btn("","la-dialog-summary-row la-review-edit",edit[1]);
        control.setAttribute("aria-label",edit[0]+": "+value);
        control.append(node("span","",label),node("strong","",value),node("span","la-review-chevron","›"));
        summary.append(control);
      }else summary.append(group("la-dialog-summary-row",node("span","",label),node("strong","",value)));
    }
    return rows.length?summary:null;
  }
  // One quote and one compact context disclosure; the original pricing model
  // remains the source of truth. No business or persistence rules in this view.
  function dialogueContext(q){
    const final=q==="review"||q==="done";
    const quoteView=node("div","la-dialog-estimate");quoteView.id="laDialogEstimate";
    if(final)return group("la-dialog-context la-dialog-final-price",quoteView);
    const details=node("details","la-dialog-context");
    const trigger=node("summary","la-dialog-context-trigger");
    const detailsLabel=node("span","la-dialog-details-label","Детали");
    if(q==="radiators"||q==="loops"){
      details.className+=" la-count-quote";
      trigger.append(quoteView,group("la-count-quote-action",workspaceIcon("calculator","la-need-icon"),detailsLabel));
    }else trigger.append(quoteView,detailsLabel);
    details.append(trigger);
    const body=node("div","la-dialog-details-body");body.id="laDialogDetails";
    details.append(body);return details;
  }
  function updateDialogueEstimate(){
    const out=$("laDialogEstimate");if(!out)return;
    const r=number(draft.radiators),l=number(draft.loops),p=consultationPricing(),q=draft.consultationQuestion;
    const counts=[r,l].every(n=>n===null||Number.isInteger(n)&&n>=0&&n<=999);
    const provisional=counts&&r>0&&draft.material!=="Чугунные"&&window.__rdBusinessSettings?.ready?.("pricing")?calc(r,l??0):null;
    const brief=[r===null?"":r+" рад.",l===null?"":l+" конт."].filter(Boolean).join(" · ");
    const counter=q==="radiators"||q==="loops";
    const caption=counter?(p.saved?"Согласованная стоимость":"Предварительная стоимость"):p.saved?"Согласовано":"Предварительно";
    // At the actual price decision, never substitute a rough estimate for a
    // blocked quote (technical approval / diagnosis / floor-only).
    const allowProvisional=q!=="price"&&q!=="review"&&q!=="done"&&q!=="quickQuote";
    const amount=p.agreement?money(p.amount):allowProvisional&&provisional!==null?(l===null?"от ":"")+money(provisional):"Уточняется";
    const currentCount=q==="radiators"?r:l;
    const emptyCounter=counter&&(currentCount===null||currentCount===0)&&provisional===null&&!p.agreement;
    const total=node("strong","la-dialog-total"+(emptyCounter?" la-count-placeholder":""),emptyCounter?"Укажите количество":amount);
    out.replaceChildren(node("span","la-dialog-eyebrow",counter?caption:[brief,caption].filter(Boolean).join(" · ")),total);
    if(p.agreement)out.append(node("small","la-dialog-meta"+(p.free?" la-dialog-free":""),p.free?"Выезд бесплатный":p.travel!==null?"Дорога: "+money(p.travel)+" · итого: "+money(p.amount+p.travel):"Дорогу уточнить"));
    else if(allowProvisional&&provisional!==null)out.append(node("small","la-dialog-meta","Ориентир, не согласован"));
    else if(q==="quickQuote"&&p.warning)out.append(node("small","la-dialog-meta",p.warning));
    const body=$("laDialogDetails");if(!body)return;
    body.replaceChildren();
    const summary=dialogSummary();if(summary)body.append(summary);
    if(p.agreement)body.append(node("p","la-muted","Бесплатный выезд от "+money(p.threshold)+"."));
    else if(p.warning)body.append(node("p","la-muted",p.warning));
    const store=window.__rdBusinessSettings;
    if(store?.ready?.("schedule")&&r!==null&&l!==null&&counts&&r+l>0){
      const rules=store.value("schedule"),m=r*rules.radiatorMinutes+l*rules.loopMinutes;
      body.append(node("p","la-muted","Ориентир промывки: "+Math.floor(m/60)+" ч "+m%60+" мин. Без дороги, подключения и проверки."));
    }
  }
  // All answer tiles use one renderer. Labels and icons are presentation only;
  // the existing handlers, values, order and accessibility names are preserved.
  const choicePresentation={
    "Да, удобно":["Да, удобно","check"],"Сейчас неудобно":["Сейчас неудобно","clock"],
    "Я просто хотел узнать цену":["Узнать цену","calculator"],"Уже не актуально":["Не актуально","close"],
    "Алюминиевые":["Алюминиевые","radiator"],"Биметаллические":["Биметаллические","radiator"],
    "Чугунные":["Чугунные","radiator"],"Стальные":["Стальные","radiator"],
    "Разные типы радиаторов":["Разные типы","layers"],"Не знаю":["Не знаю","circleHelp"],
    "Да, есть тёплый пол":["Да, есть","floorHeat"],"Нет, только радиаторы":["Только радиаторы","radiator"],
    "Есть, но промывать не нужно":["Не промывать","floorSkip"],"Тёплый пол промывать не нужно":["Не промывать пол","floorSkip"],
    "Индивидуальное — свой котёл":["Свой котёл","heat"],"Центральное отопление":["Центральное","building"],
    "Во Владикавказе":["Владикавказ","pin"],"За городом":["За городом","location"],"Адрес пока не знаю":["Адрес не знаю","circleHelp"],
    "Дорого":["Дорого","wallet"],"Я подумаю":["Я подумаю","clock"],"А если промывка не поможет?":["Не поможет?","circleHelp"],
    "У других дешевле":["У других дешевле","chart"],"Сделайте скидку":["Хочу скидку","percent"],"Отказ от услуги":["Отказ","close"],
    "Клиент просит скидку":["Просит скидку","percent"],"Клиент согласен с полной стоимостью":["Согласен с ценой","check"],
    "Мне нужно подумать":["Я подумаю","clock"],"Хочу подумать":["Я подумаю","clock"],
    "Клиент согласен":["Клиент согласен","check"],"Согласен на промывку":["Согласен","check"],
    "Согласен с ценой":["Согласен с ценой","check"],"Хочу начать с диагностики":["Диагностика","search"],
    "Промыть только радиаторы":["Только радиаторы","radiator"],"Промыть всю систему":["Промыть всю систему","check"],
    "Все батареи плохо греют":["Все батареи","thermometerSnow"],"Только несколько батарей плохо греют":["Несколько батарей","thermometer"],
    "Только тёплый пол плохо греет":["Тёплый пол","floorHeat"],"Хочу промыть для профилактики":["Профилактика","shieldCheck"],
    "Да, тёплый пол нормально работает":["Пол греет","check"],"Тёплый пол тоже плохо греет":["Пол не греет","floorHeat"],
    "Не могу точно сказать":["Не знаю","circleHelp"],"А вы гарантируете результат?":["Есть гарантия?","shieldCheck"],
    "Да, сейчас посчитаю":["Да, сейчас посчитаю","calculator"],"Я сейчас не дома":["Не дома","home"],
    "Перезвоните мне позже":["Перезвонить позже","phone"],"Перезвоните позже":["Перезвонить позже","phone"],
    "Перезвонить позже":["Перезвонить позже","phone"],"Не удалось посчитать":["Не удалось посчитать","circleHelp"],
    "Пришлю фото позже":["Пришлю фото позже","message"],"Уточнить данные":["Уточнить данные","pencil"],
    "Сохранить для согласования":["Сохранить для согласования","save"],"Сохранить запрос на скидку":["Запросить скидку","save"],
    "Назначить повторный контакт":["Назначить повторный контакт","phone"],"Вернуться к расчёту":["К расчёту","calculator"],
    "Полностью холодные":["Полностью холодные","thermometerSnow"],"Сверху горячие, снизу холодные":["Сверху горячие, снизу холодные","thermometer"],"Слабо греют":["Слабо греют","thermometerSun"],
    "Остальные греют нормально":["Остальные греют","check"],"Остальные тоже плохо греют":["Остальные не греют","thermometerSnow"],
    "Да":["Да","check"],"Нет":["Нет","close"],"Весь пол":["Весь пол","floorHeat"],"Отдельные комнаты":["Отдельные комнаты","home"],
    "Только тёплый пол":["Только тёплый пол","floorHeat"],"Радиаторы и тёплый пол":["Радиаторы и пол","radiator"],"Не знаю, нужна консультация мастера":["Уточнить у мастера","circleHelp"],
    "Никогда":["Никогда","calendar"],"Больше года назад":["Больше года назад","calendar"],"Недавно":["Недавно","clock"],"Не помню":["Не помню","circleHelp"],
    "Уточнить у мастера":["Уточнить у мастера","phone"],"Клиент хочет узнать стоимость":["Узнать цену","calculator"],"Обсудить диагностику":["Диагностика","search"],
    "Продолжить разговор":["Продолжить разговор","message"],"Частный дом":["Частный дом","home"],"Квартира":["Квартира","building"],
    "Коммерческий объект":["Коммерческий объект","store"],"Изменить время":["Изменить время","calendar"],"Изменить адрес":["Изменить адрес","pin"]
  };
  function choiceTile({label,description=label,icon="",action,primary=false,wide=false,extra=""}){
    if(primary){
      const choice=btn(description,"la-primary la-dialog-answer la-choice-wide",action);
      return choice;
    }
    const choice=btn("","la-need-choice"+(wide?" la-choice-wide":"")+(extra?" "+extra:""),action);
    choice.setAttribute("aria-label",description);choice.setAttribute("title",description);
    if(icon)choice.append(workspaceIcon(icon,"la-need-icon"));
    choice.append(node("span","la-need-label",label));return choice;
  }
  function choiceGrid(items,{label="Ответ клиента",extra=""}={}){
    const out=node("div","la-need-grid"+(extra?" "+extra:""));
    out.setAttribute("role","group");out.setAttribute("aria-label",label);
    for(const item of items)out.append(choiceTile(item));
    return out;
  }
  function dialogChoices(items){
    return choiceGrid(items.map(([description,action,primary=false])=>{
      const [label,icon]=choicePresentation[description]||[description,""];
      return {label,description,icon,action,primary,wide:primary||items.length===1||label.length>27||!icon};
    }),{extra:"la-dialog-choices"});
  }
  function dialogueFooter(){
    const nav=group("la-dialog-footer");
    nav.append(btn("Назад","la-dialog-back la-neutral",backQuestion));
    const saveButton=btn("Сохранить","la-dialog-save la-neutral",()=>saveDialogue());
    saveButton.setAttribute("aria-label","Сохранить консультацию");
    saveButton.replaceChildren(workspaceIcon("save","la-need-save-icon"),node("span","","Сохранить"));
    nav.append(saveButton);return nav;
  }
  function dialogCounter(key,label,placeholder,values,next){
    const box=node("div","la-dialog-counter");
    const inputLabel=field(label,key,"number",placeholder);
    const input=inputLabel.querySelector("input");
    inputLabel.className+=" la-count-field";
    input.setAttribute("aria-label",label);
    inputLabel.querySelector("span").textContent=key==="radiators"?"Радиаторов":"Контуров";
    input.setAttribute("inputmode","numeric");
    const row=group("la-dialog-counter-row",
      btn("−","la-neutral",()=>change(Math.max(0,(number(draft[key])||0)-1))),
      inputLabel,
      btn("+","la-neutral",()=>change(Math.min(999,(number(draft[key])||0)+1))));
    const valid=()=>number(draft[key])!==null&&Number.isInteger(number(draft[key]))&&number(draft[key])>=1&&number(draft[key])<=999;
    const advance=btn("Далее","la-primary la-dialog-answer",()=>{if(valid())return next();});
    function change(n){setField(key,String(n));input.value=String(n);refreshCounter();updatePreview();}
    const quick=group("la-dialog-quick",...values.map(n=>btn(String(n),"la-neutral",()=>change(n))));
    function refreshCounter(){advance.disabled=!valid();for(const b of quick.children)b.setAttribute("aria-pressed",String(number(draft[key])===Number(b.textContent)));}
    input.addEventListener("input",refreshCounter);input.addEventListener("change",refreshCounter);refreshCounter();
    box.append(row,quick,dialogueContext(key==="radiators"?"radiators":"loops"),advance);return box;
  }
  function counterAlternatives(items){
    return choiceGrid(items.map(([label,description,icon,action])=>({label,description,icon,action})),{label:"Другие варианты ответа",extra:"la-count-alternatives"});
  }
  function callTypeScreen(wrap){
    wrap.className+=" la-call-type";
    const title=node("h2","la-dialog-heading","Начало разговора");
    title.id="laQuestionHeading";title.setAttribute("tabindex","-1");
    wrap.append(title,node("p","la-muted","Выберите тип звонка"));
    if(notice&&notice!=="Шаг сохранён в общей базе."){const message=node("p","la-message",notice);message.setAttribute("role","status");wrap.append(message);}
    const options=node("div","la-call-options");
    for(const [direction,icon,label,description,next] of [
      ["incoming","phoneIncoming","Клиент звонит сам","Входящий звонок","need"],
      ["outgoing","phoneOutgoing","Я звоню клиенту","Исходящий звонок","greeting"]
    ]){
      const choice=btn("","la-call-choice",()=>{
        if(write)return false;
        draft.consultationDirection=direction;
        return goQuestion(next);
      });
      choice.setAttribute("aria-label",label);
      choice.append(workspaceIcon(icon,"la-call-icon"),
        group("la-call-copy",node("strong","",label),node("small","",description)),node("span","la-call-chevron","›"));
      choice.disabled=Boolean(write);options.append(choice);
    }
    wrap.append(options);
    if(knownContact())wrap.append(node("p","la-muted","Клиент: "+draft.name));
    if(!cloudReady&&!consultationPreview())appendLoadStatus(wrap);
    return wrap;
  }
  function quickQuotePanel(){
    const wrap=node("div","la-quick-quote");
    const counts=group("la-field-grid",
      field("Радиаторы (0 — нет)","radiators","number","Радиаторы"),
      field("Контуры (0 — нет)","loops","number","Контуры"));
    wrap.append(counts,
      field("Тип радиаторов","material","select","",{"":"Не знаю / нет","Алюминиевые":"Алюминиевые","Биметаллические":"Биметаллические","Чугунные":"Чугунные","Стальные":"Стальные","Другие":"Разные типы"}),
      field("Отопление","consultationHeating","select","",{"":"Не знаю","Индивидуальное":"Свой котёл","Центральное":"Центральное"}),
      field("Выезд","consultationZone","select","",{"":"Уточнить адрес","Город":"Владикавказ","За городом":"За городом"}));
    const feedback=node("p","la-muted","Укажите оба количества. Если радиаторов или контуров нет, введите 0. Цена подтверждается на следующем экране.");
    const advance=btn("Проверить расчёт","la-primary la-dialog-answer",()=>goQuestion("price"));
    const valid=()=>{const r=number(draft.radiators),l=number(draft.loops);return [r,l].every(n=>n!==null&&Number.isInteger(n)&&n>=0&&n<=999)&&r+l>0;};
    const update=()=>{advance.disabled=Boolean(write)||!valid();};
    for(const input of wrap.querySelectorAll("input,select")){input.addEventListener("input",update);input.addEventListener("change",update);}
    wrap.append(feedback,advance);update();return wrap;
  }
  function technicalHandoff(){
    const box=node("details","la-extra la-technical-handoff");
    box.append(node("summary","","Подготовить вопрос мастеру"));
    const r=number(draft.radiators),l=number(draft.loops);
    const safeText=["Нужно техническое согласование по отоплению.",
      "Потребность: "+(knownOption(consultationNeeds,draft.consultationNeed)||"Не уточнена"),
      "Радиаторы: "+(r===null?"не уточнено":r)+"; материал: "+(["Алюминиевые","Биметаллические","Чугунные","Стальные","Другие"].includes(draft.material)?draft.material:"не уточнён"),
      "Контуры: "+(l===null?"не уточнено":l)+"; отопление: "+(knownOption(consultationHeating,draft.consultationHeating)||"не уточнено"),
      ...intakeFacts(draft.consultationIntake),
      "Подскажите, какие работы технически возможны и какие параметры нужно уточнить."].join("\n");
    const input=node("textarea","la-input");input.readOnly=true;input.rows=5;input.value=safeText;
    input.setAttribute("aria-label","Текст вопроса мастеру");
    const feedback=node("p","la-muted","Без имени, телефона, адреса и заметок клиента. Отправьте выбранному мастеру самостоятельно.");
    feedback.setAttribute("role","status");
    const copy=btn("Скопировать вопрос мастеру","la-neutral la-dialog-answer",async()=>{
      try{if(!window.navigator?.clipboard?.writeText)throw Error("clipboard");await window.navigator.clipboard.writeText(safeText);feedback.textContent="Текст скопирован. Отправьте мастеру вручную.";}
      catch{input.focus?.();input.select?.();feedback.textContent="Выделите и скопируйте текст вручную.";}
    });
    box.append(group("la-extra-body",input,copy,feedback));return box;
  }
  function consultationEditor(){
    const wrap=node("section","la-box la-editor la-consultation la-dialogue la-dialog-compact");
    wrap.setAttribute("aria-label","Пошаговая консультация");
    const q=draft.consultationQuestion||"callType",stage=dialogDisplayStage(q);
    wrap.dataset.consultationState=q;
    if(q==="callType")return callTypeScreen(wrap);
    if(q==="need")wrap.className+=" la-need-screen";
    const counterScreen=q==="radiators"||q==="loops";
    if(counterScreen)wrap.className+=" la-counter-screen";
    const titles={needAll:"Как греют батареи?",needSeveral:"Сколько батарей плохо греют?",needOne:"Как греют остальные батареи?",needFloor:"Где плохо греет пол?",needFloorScope:"Объём работ",needPrevention:"Последняя промывка",needOther:"Описание проблемы",needNext:"Следующий шаг",quickQuote:"Быстрый расчёт стоимости",greeting:"Начало разговора",need:"Что беспокоит клиента?",radiators:"Количество радиаторов",countHelp:"Клиент не знает количество",material:"Тип радиаторов",floor:"Тёплый пол",loops:"Количество контуров",loopHelp:"Уточнение контуров",heating:"Тип отопления",zone:"Где находится клиент?",price:"Согласование стоимости",budget:"Возражение: дорого",budgetProblem:"Уточнение проблемы",budgetFloor:"Как работает тёплый пол?",partialOffer:"Варианты решения",objections:"Ответы на возражения",guarantee:"Если промывка не поможет?",discount:"Клиент просит скидку",pending:"Нужно уточнение",followup:"Повторный контакт",stop:"Завершение консультации",contact:"Данные клиента",object:"Тип объекта",address:"Адрес клиента",slots:"Подбор времени",review:"Подтверждение заказа",done:"Тест завершён"};
    const heading=node("h2","la-dialog-heading",titles[q]||"Консультация");heading.id="laQuestionHeading";heading.setAttribute("tabindex","-1");
    const progress=node("progress","la-consultation-progress");progress.max=5;progress.value=stage;progress.setAttribute("aria-label","Этап консультации");
    const stageLabel=["Звонок","Потребность","Отопление","Цена","Запись"][stage-1];
    wrap.append(group("la-dialog-top",node("span","la-dialog-eyebrow",stage+" из 5 · "+stageLabel),node("span","la-dialog-eyebrow",consultationPreview()?"Тест · без записи":openId?"Лид сохранён":"")),progress,heading);
    // Keep headings available to assistive technology and focus, but avoid
    // repeating a question visually when the spoken prompt already says it.
    if(!["greeting","budget","partialOffer","pending","followup","stop","review","done"].includes(q))heading.className+=" la-dialog-heading-sr";
    if((!counterScreen&&!intakeQuestions.has(q)&&!["greeting","need","budget","partialOffer","stop","followup","pending","done"].includes(q))||q==="done"&&draft.status==="ready")wrap.append(dialogueContext(q));
    if(notice&&notice!=="Шаг сохранён в общей базе."){const message=node("p","la-message",notice);message.setAttribute("role","status");wrap.append(message);}
    const script=content=>group("la-advisor la-dialog-script",node("strong","la-advisor-title","Что сказать клиенту"),node("p","",content));
    const ask=(content,items)=>{wrap.append(script(content),node("p","la-dialog-eyebrow","Что ответил клиент?"),dialogChoices(items));};
    const choose=(key,value,next)=>()=>{setField(key,value);return goQuestion(next);};
    const pickNeed=value=>()=>{if(write)return false;if(draft.consultationNeed!==value){
      draft.consultationIntake={};draft.consultationIntakePending=false;
      if(draft.status==="ready")draft.status="hot";
    }setField("consultationNeed",value);return goQuestion(intakeRoutes[value]||"need");};
    const intakeChoice=(key,value,next)=>()=>{if(write)return false;setIntake(key,value);return typeof next==="function"?next():goQuestion(next);};
    const onlyFloor=()=>{setField("radiators","0");setField("material","");draft.consultationFloorState="yes";return goQuestion("loops");};
    const pickMaterial=value=>choose("material",value,"floor");
    const setFloor=(value,count,next)=>()=>{draft.consultationFloorState=value;setField("loops",count);return goQuestion(next);};
    const prices=pricing();
    const ready=window.__rdBusinessSettings?.ready?.("pricing");
    const included=prices.radiatorPrice>0?prices.minimumPrice/prices.radiatorPrice:0;
    const tariff=ready?(Number.isInteger(included)&&included>0?
      "До "+included+" батарей — "+money(prices.minimumPrice)+", каждая дополнительная — "+money(prices.radiatorPrice)+". ":
      "Минимум за радиаторы — "+money(prices.minimumPrice)+", тариф за батарею — "+money(prices.radiatorPrice)+". "):"";
    if(q==="review"||q==="done"){const summary=dialogSummary(true);if(summary)wrap.append(summary);}
    if(q==="greeting"){
      ask("Здравствуйте! Компания «МоБаТеК». Вы интересовались промывкой отопления. Удобно сейчас говорить?",[
        ["Да, удобно",()=>goQuestion("need"),true],
        ["Сейчас неудобно",followUp],
        ["Я просто хотел узнать цену",pickNeed("Цена")],
        ["Уже не актуально",()=>goQuestion("stop")]
      ]);
      if(knownContact())wrap.append(node("p","la-muted",draft.name+" · "+draft.phone));
      else wrap.append(btn("Указать данные клиента","la-neutral la-dialog-answer",()=>startContact("save","greeting")));
    }else if(q==="need"){
      wrap.append(script((draft.consultationDirection==="incoming"?"Здравствуйте! Компания «МоБаТеК». ":"")+"Подскажите, что вас беспокоит в работе отопления?"),node("p","la-dialog-eyebrow la-need-answer-label","Ответ клиента"));
      wrap.append(choiceGrid([
        ["Все батареи","thermometerSnow","Все радиаторы"],
        ["Несколько батарей","thermometer","Несколько радиаторов"],
        ["Одна батарея","thermometerSun","Одна батарея"],
        ["Тёплый пол","floorHeat","Тёплый пол"],
        ["Узнать цену","calculator","Цена"],
        ["Профилактика","shieldCheck","Профилактика"],
        ["Другая проблема","","Диагностика"]
      ].map(([label,icon,value])=>({label,icon,action:pickNeed(value),wide:!icon,extra:icon?"":"la-need-other"}))));
    }else if(q==="needAll"){
      ask("Батареи совсем холодные, сверху горячие, а снизу холодные, или просто слабо греют?",[
        ["Полностью холодные",intakeChoice("all","cold",openIntakePending)],
        ["Сверху горячие, снизу холодные",intakeChoice("all","bottom","needNext")],
        ["Слабо греют",intakeChoice("all","weak","needNext")],
        ["Не знаю",intakeChoice("all","unknown",openIntakePending)]
      ]);
    }else if(q==="needSeveral"){
      const affected=field("Сколько батарей плохо греют? (если известно)","consultationAffectedInput","number","Количество плохо греющих");
      const input=affected.querySelector("input");
      input.min="1";input.setAttribute("inputmode","numeric");input.value=cleanIntake(draft.consultationIntake).affected||"";
      const remember=()=>{const n=number(input.value);if(!input.value||Number.isInteger(n)&&n>=1&&n<=999)setIntake("affected",input.value);};
      input.addEventListener("input",remember);input.addEventListener("change",remember);
      function answerSeveral(value){
        const n=number(input.value);
        if(input.value&&!(Number.isInteger(n)&&n>=1&&n<=999)){notice="Укажите целое число от 1 до 999 или оставьте поле пустым.";render();return false;}
        setIntake("affected",input.value);setIntake("several",value);
        if(value==="unknown")return openIntakePending();
        if(value==="poor"){setField("consultationNeed","Все радиаторы");return goQuestion("needAll");}
        if(n===1){setField("consultationNeed","Одна батарея");setIntake("one","normal");return openIntakePending();}
        return goQuestion("needNext");
      }
      wrap.append(script("Сколько батарей плохо греют? Остальные греют нормально?"),affected,
        node("p","la-muted","Это количество проблемных батарей, не количество для расчёта промывки."),
        dialogChoices([["Остальные греют нормально",()=>answerSeveral("normal")],["Остальные тоже плохо греют",()=>answerSeveral("poor")],["Не знаю",()=>answerSeveral("unknown")]]));
    }else if(q==="needOne"){
      ask("Остальные батареи хорошо греют?",[
        ["Да",intakeChoice("one","normal",openIntakePending)],
        ["Нет",intakeChoice("one","poor",()=>{setField("consultationNeed","Несколько радиаторов");return goQuestion("needSeveral");})],
        ["Не знаю",intakeChoice("one","unknown",openIntakePending)]
      ]);
    }else if(q==="needFloor"){
      ask("Весь тёплый пол плохо греет или только отдельные комнаты?",[
        ["Весь пол",intakeChoice("floor","all","needFloorScope")],
        ["Отдельные комнаты",intakeChoice("floor","rooms","needFloorScope")],
        ["Не знаю",intakeChoice("floor","unknown","needFloorScope")]
      ]);
    }else if(q==="needFloorScope"){
      ask("Хотите проверить только тёплый пол или радиаторы тоже нуждаются в промывке?",[
        ["Только тёплый пол",intakeChoice("scope","floor",onlyFloor)],
        ["Радиаторы и тёплый пол",intakeChoice("scope","both","radiators")],
        ["Не знаю, нужна консультация мастера",intakeChoice("scope","unknown",openIntakePending)]
      ]);
    }else if(q==="needPrevention"){
      ask("Когда в последний раз промывали систему отопления?",[
        ["Никогда",intakeChoice("maintenance","never","needNext")],
        ["Больше года назад",intakeChoice("maintenance","year","needNext")],
        ["Недавно",intakeChoice("maintenance","recent","needNext")],
        ["Не помню",intakeChoice("maintenance","unknown","needNext")]
      ]);
    }else if(q==="needOther"){
      wrap.append(script("Расскажите подробнее, что происходит с отоплением и когда появилась проблема?"),
        field("Описание проблемы","notes","textarea","Со слов клиента"),
        node("p","la-muted","Описание сохранится в общей базе после указания контакта. В анонимный черновик текст не попадает."),
        dialogChoices([["Записать описание",openIntakePending,true],["Обсудить диагностику",openIntakePending]]));
    }else if(q==="needNext"){
      const v=cleanIntake(draft.consultationIntake),prevent=draft.consultationNeed==="Профилактика";
      const recent=prevent&&v.maintenance==="recent";
      const phrase=prevent?(recent?"Если систему недавно обслуживали, сначала стоит уточнить, нужна ли повторная промывка.":"Уточним состояние системы. Если обслуживание действительно нужно, можем предварительно рассчитать стоимость."):
        "По этому признаку нельзя точно определить причину. Можем предварительно рассчитать промывку или уточнить необходимость работ у мастера.";
      ask(phrase,recent?[
        ["Уточнить у мастера",openIntakePending,true],["Клиент хочет узнать стоимость",()=>goQuestion("radiators")],["Перезвонить позже",followUp]
      ]:[
        ["Рассчитать промывку",()=>goQuestion("radiators"),true],["Уточнить у мастера",openIntakePending],["Перезвонить позже",followUp]
      ]);
    }else if(q==="quickQuote"){
      wrap.append(script("Уточните количество радиаторов и контуров, материал, тип отопления и зону выезда."),quickQuotePanel());
    }else if(q==="radiators"){
      wrap.append(script(tariff+"Сколько батарей необходимо промыть?"),
        dialogCounter("radiators","Количество радиаторов","Количество",[3,5,8,10,15],()=>goQuestion("material")),
        counterAlternatives([["Только тёплый пол","У клиента только тёплый пол","floorHeat",onlyFloor],["Не знает количество","Клиент не знает количество радиаторов","circleHelp",()=>goQuestion("countHelp")]]),btn("Все параметры на одном экране","la-neutral la-dialog-answer",()=>goQuestion("quickQuote")));
    }else if(q==="countHelp"){
      ask("Ничего страшного. Сможете примерно посчитать все батареи, подключённые к системе? Секции считать не нужно.",[
        ["Да, сейчас посчитаю",()=>goQuestion("radiators"),true],["Я сейчас не дома",followUp],["Перезвоните мне позже",followUp],["Не удалось посчитать",()=>openPending("Нужно уточнить количество радиаторов.")]
      ]);
    }else if(q==="material"){
      ask("Какие у вас батареи — алюминиевые, биметаллические или чугунные?",[
        ["Алюминиевые",pickMaterial("Алюминиевые")],["Биметаллические",pickMaterial("Биметаллические")],
        ["Чугунные",pickMaterial("Чугунные")],["Стальные",pickMaterial("Стальные")],["Разные типы радиаторов",pickMaterial("Другие")],["Не знаю",pickMaterial("")]
      ]);
      if(draft.material==="Чугунные")wrap.append(node("p","la-warn","Чугунные радиаторы не подтверждаем к промывке по стандартному сценарию."));
    }else if(q==="floor"){
      ask("У вас есть тёплый пол?",[
        ["Да, есть тёплый пол",()=>{draft.consultationFloorState="yes";if(Number(draft.loops)===0)setField("loops","");return goQuestion("loops");}],
        ["Нет, только радиаторы",setFloor("no","0","heating")],
        ["Есть, но промывать не нужно",setFloor("excluded","0","heating")],
        ["Не знаю",setFloor("unknown","","loopHelp")]
      ]);
    }else if(q==="loops"){
      wrap.append(script((ready?"Один контур тёплого пола — "+money(prices.loopPrice)+". ":"")+"Сколько у вас контуров?"),
        dialogCounter("loops","Количество контуров","Количество",[2,3,4,5,10],()=>{draft.consultationFloorState="yes";return goQuestion("heating");}),
        counterAlternatives([["Не промывать пол","Тёплый пол промывать не нужно","floorSkip",setFloor("excluded","0","heating")],["Не знает количество","Клиент не знает количество контуров","circleHelp",()=>goQuestion("loopHelp")]]));
    }else if(q==="loopHelp"){
      ask("Сможете посмотреть, сколько выходов на коллекторе, или прислать фотографию коллектора?",[
        ["Да, сейчас посчитаю",()=>goQuestion("loops"),true],["Пришлю фото позже",()=>openPending("Нужно получить фото коллектора и уточнить количество контуров.")],["Перезвоните позже",followUp],["Тёплый пол промывать не нужно",setFloor("excluded","0","heating")]
      ]);
    }else if(q==="heating"){
      ask("У вас отопление от собственного котла или центральное?",[
        ["Индивидуальное — свой котёл",choose("consultationHeating","Индивидуальное","zone")],
        ["Центральное отопление",choose("consultationHeating","Центральное","zone")],
        ["Не знаю",choose("consultationHeating","","zone")]
      ]);
    }else if(q==="zone"){
      ask("Вы находитесь во Владикавказе или за городом?",[
        ["Во Владикавказе",choose("consultationZone","Город","price")],["За городом",choose("consultationZone","За городом","price")],["Адрес пока не знаю",choose("consultationZone","","price")]
      ]);
    }else if(q==="price"){
      const p=consultationPricing();
      // The compact quote is rendered once above the prompt.
      if(p.agreement){
        const travelText=p.free?" Выезд бесплатный.":p.travel!==null?" Стоимость дороги — "+money(p.travel)+".":" Стоимость дороги уточним отдельно.";
        ask("Промывка будет стоить "+money(p.amount)+"."+travelText+" Подберём удобное время?",[
          ["Да, давайте запишемся",acceptQuote,true],["Дорого",()=>goQuestion("budget")],["Я подумаю",followUp],["А если промывка не поможет?",()=>goQuestion("guarantee")],["У других дешевле",()=>goQuestion("objections")],["Сделайте скидку",()=>goQuestion("discount")],["Отказ от услуги",()=>goQuestion("stop")]
        ]);
      }else{
        ask(p.warning||"Нужно уточнить параметры системы перед согласованием цены.",[
          ["Уточнить данные",()=>goQuestion("quickQuote")],["Сохранить для согласования",()=>openPending(p.warning)],["Перезвонить позже",followUp],["Отказ от услуги",()=>goQuestion("stop")]
        ]);
      }
      wrap.append(btn("Изменить параметры отопления","la-neutral la-dialog-answer",()=>goQuestion("quickQuote")));
    }else if(q==="budget"){
      wrap.append(script("Понимаю вас. Подскажите, на какую стоимость вы рассчитывали?"));
      const panel=budgetPanel();panel.open=true;panel.className+=" la-dialog-budget";wrap.append(panel);
      wrap.append(dialogChoices([["Уточнить объём работ",()=>goQuestion("budgetProblem"),true],["Клиент согласен с полной стоимостью",acceptQuote],["Мне нужно подумать",followUp],["Клиент просит скидку",()=>goQuestion("discount")]]));
    }else if(q==="budgetProblem"){
      ask("У вас всё отопление плохо работает или проблема только с отдельными батареями либо тёплым полом?",[
        ["Все батареи плохо греют",()=>{setField("consultationNeed","Все радиаторы");return goQuestion("budgetFloor");}],
        ["Только несколько батарей плохо греют",()=>{setField("consultationNeed","Несколько радиаторов");return goQuestion("budgetFloor");}],
        ["Только тёплый пол плохо греет",()=>{setField("consultationNeed","Тёплый пол");return openPending("Уточнить необходимость и тариф промывки только тёплого пола.");}],
        ["Хочу промыть для профилактики",()=>{setField("consultationNeed","Профилактика");return goQuestion("budgetFloor");}],
        ["Хочу подумать",followUp]
      ]);
    }else if(q==="budgetFloor"){
      ask("Подскажите, тёплый пол у вас нормально работает?",[
        ["Да, тёплый пол нормально работает",()=>goQuestion("partialOffer")],
        ["Тёплый пол тоже плохо греет",()=>goQuestion("price")],
        ["Не могу точно сказать",()=>openPending("Уточнить причину плохого нагрева и объём промывки.")],
        ["А вы гарантируете результат?",()=>goQuestion("guarantee")]
      ]);
    }else if(q==="partialOffer"){
      const full=consultationPricing(),partial=number(draft.radiators)>0&&ready?calc(draft.radiators,0):null;
      const comparison=node("div","la-dialog-comparison");
      if(full.agreement)comparison.append(group("la-price",node("span","","Комплексная промывка"),node("strong","",money(full.amount))));
      if(partial!==null)comparison.append(group("la-price",node("span","","Только радиаторы · предварительно"),node("strong","",money(partial)),node("small","","Дорогу и возможность отдельной промывки уточнить.")));
      if(comparison.children.length)wrap.append(comparison);
      ask("Можем рассмотреть меньший объём работ, но сначала нужно подтвердить его техническую возможность у мастера. Какой вариант вам подходит?",[
        ["Промыть только радиаторы",()=>openPending("Клиент выбирает только радиаторы"+(partial!==null?" за "+money(partial):"")+". Не менять заказ до технического согласования.")],
        ["Промыть всю систему",acceptQuote,true],["Я подумаю",followUp],["Сделайте скидку",()=>goQuestion("discount")]
      ]);
    }else if(q==="objections"){
      wrap.append(script("Сравните, какие работы входят в предложение, каким способом выполняется промывка и как проверяется результат. Без точного объёма сравнение цен некорректно."),dialogChoices([["Клиент согласен",acceptQuote,true],["Дорого",()=>goQuestion("budget")],["Я подумаю",followUp],["Отказ от услуги",()=>goQuestion("stop")]]));
    }else if(q==="guarantee"){
      ask("Если причина в загрязнении, промывка может улучшить циркуляцию. Но причину неисправности необходимо уточнить. При сомнениях можем сначала обсудить диагностику.",[
        ["Хочу начать с диагностики",()=>openPending("Клиент хочет предварительную диагностику.")],["Согласен на промывку",acceptQuote,true],["Я подумаю",followUp]
      ]);
    }else if(q==="discount"){
      ask("Я могу уточнить возможность индивидуального предложения у руководителя. Самостоятельно менять установленную стоимость не могу.",[
        ["Сохранить запрос на скидку",()=>openPending("Клиент просит скидку. Не менять цену без разрешения владельца.")],["Согласен с ценой",acceptQuote,true],["Я подумаю",followUp],["Отказ от услуги",()=>goQuestion("stop")]
      ]);
    }else if(q==="pending"){
      wrap.append(script(draft.consultationIntakePending?"Чтобы не предлагать ненужные работы, сначала уточним причину у мастера. Можно будет вернуться к разговору после уточнения.":draft.consultationPending||"Нужно уточнить возможность работ."),
        ...(draft.consultationIntakePending?[node("p","la-warn",draft.consultationPending||intakePendingText(draft.consultationNeed,draft.consultationIntake))]:[]),
        node("p","la-warn","Согласование пока выполняется вне этого интерфейса. Запрос не отправляется мастеру автоматически; заказ не создаётся."),
        field("Комментарий для согласования","notes","textarea","Что необходимо уточнить"),technicalHandoff(),dialogChoices([["Назначить повторный контакт",followUp,true],["Уточнить параметры",()=>goQuestion("quickQuote")]]));
    }else if(q==="followup"){
      wrap.append(script("Когда вам будет удобно вернуться к разговору? Можно ли вам перезвонить?"),
        group("la-field-grid",field("Дата","followUpDate","date"),field("Время (МСК)","followUpTime","time")),
        group("la-dialog-quick",...[[0,"Сегодня"],[1,"Завтра"],[7,"Через неделю"]].map(([d,label])=>btn(label,"la-neutral",()=>{draft.followUpDate=shifted(today(),d);draft.dateApprox=true;render();}))),
        tick("Клиент разрешил повторный звонок","consent"),tick("Клиент сам обещал позвонить","clientWillCall"),
        node("p","la-muted","Без согласия повторный звонок не назначается. Можно сохранить сведения для внутреннего контроля."),
        dialogChoices([["Сохранить и завершить",finishFollowUp,true]]));
    }else if(q==="stop"){
      ask("Спасибо за обращение. Если услуга снова понадобится, будем рады помочь.",[
        ["Закрыть заявку",finishLost,true],["Продолжить разговор",()=>goQuestion("need")]
      ]);
    }else if(q==="contact"){
      const nameField=field("Имя клиента *","name","text","Имя клиента"),phoneField=field("Телефон *","phone","tel","+7...");
      const phoneInput=phoneField.querySelector("input");
      const feedback=node("p","la-contact-feedback la-muted");feedback.setAttribute("role","status");
      const nextButton=btn("Далее","la-primary la-dialog-answer",()=>{
        if(!knownContact()){notice="Укажите имя и корректный номер телефона.";render();return false;}
        const next=draft.consultationContactNext;
        if(next==="save")return saveDialogue(draft.consultationResume||"greeting");
        if(next==="lost")return finishLost();
        if(next==="followup")return finishFollowUp();
        if(next==="review")return goQuestion("review");
        return goQuestion(draft.consultationObject?"address":"object");
      });
      function validateContact(){
        const invalid=Boolean(text(draft.phone))&&!phoneKey(draft.phone);
        phoneInput.setAttribute("aria-invalid",String(invalid));
        feedback.textContent=invalid?"Введите полный номер: 10 цифр или +7 и 10 цифр.":"";
        nextButton.disabled=Boolean(write)||!knownContact();
      }
      for(const input of [nameField.querySelector("input"),phoneInput]){
        input.addEventListener("input",validateContact);input.addEventListener("change",validateContact);
      }
      wrap.append(script("Как к вам обращаться и по какому номеру связаться?"),nameField,phoneField,feedback,nextButton);
      validateContact();
    }else if(q==="object"){
      ask("Это частный дом, квартира или коммерческий объект?",[
        ["Частный дом",choose("consultationObject","Частный дом","address")],["Квартира",choose("consultationObject","Квартира","address")],["Коммерческий объект",choose("consultationObject","Коммерческий объект","address")]
      ]);
    }else if(q==="address"){
      wrap.append(script("По какому адресу необходимо приехать?"),
        field("Адрес","address","text","Населённый пункт, улица, дом, квартира, этаж"),
        field("Комментарий (необязательно)","notes","textarea","Особенности подъезда или системы"),
        dialogChoices([["Подобрать свободное время",()=>{
          if(!text(draft.address)){notice="Укажите адрес.";render();return false;}
          if(!["Город","За городом"].includes(draft.consultationZone)){notice="Уточните зону выезда перед записью.";return goQuestion("zone");}
          return goQuestion("slots");
        },true]]));
    }else if(q==="slots"){
      wrap.append(script("Какой день вам удобнее?"),consultationSlots());
      if(!consultationPreview())wrap.append(btn("Выбрать время в форме заказа","la-neutral la-dialog-answer",()=>{draft.consultationSlot=null;return goQuestion("review");}));
    }else if(q==="review"){
      const p=consultationPricing();
      wrap.append(script(draft.consultationSlot?"Проверьте адрес, выбранное время и согласованную стоимость"+(p.agreement?" "+money(p.amount):"")+". Всё верно?":"Проверьте адрес и согласованную стоимость"+(p.agreement?" "+money(p.amount):"")+". Время и мастер будут выбраны в форме заказа."),
        node("p","la-muted","Нажмите на параметр выше, чтобы изменить его. После изменения объёма цену потребуется согласовать снова."),
        dialogChoices([["Подтвердить и перейти к заказу",finishBooking,true],["Изменить время",()=>goQuestion("slots")],["Изменить адрес",()=>goQuestion("address")]]),
        node("p","la-muted",consultationPreview()?"Это демонстрация. Реальный заказ не создаётся.":"Откроется действующая форма заказа. Запись создаётся только после её подтверждения."));
    }else if(q==="done"){
      wrap.append(node("p","la-message",draft.status==="ready"?"Тестовый заказ подтверждён. Реальная запись, отправка и начисление зарплаты не выполнялись.":"Тестовый результат консультации зафиксирован только на экране."),
        btn("Вернуться к консультациям","la-primary la-dialog-answer",listView));
    }
    if(!cloudReady&&!consultationPreview())appendLoadStatus(wrap);
    if(q!=="done"){
      if(openId)wrap.append(contactPanel(),communicationHistory(draft));
      if(!knownContact()&&!consultationPreview())wrap.append(node("p","la-muted","Для сохранения нужен контакт клиента."));
      wrap.append(dialogueFooter());
    }
    if(write)for(const control of wrap.querySelectorAll("button,input,select,textarea"))control.disabled=true;
    return wrap;
  }

  function editor(){
    if(consultationStep!==null)return consultationEditor();
    const wrap=node("section","la-box la-editor");
    if(!usesScreenHeader()){
      const back=btn("← К списку","la-neutral",listView);
      wrap.append(group("la-title",node("h2","",editorTitle()),back));
    }else wrap.setAttribute("aria-label",editorTitle());
    if(notice){const message=node("p","la-message",notice);message.setAttribute("role","status");wrap.append(message)}
    if(canConsult(draft))wrap.append(btn("Начать консультацию","la-primary la-wide",()=>{
      if(window.__rdGoToLeads&&window.__rdGoToLeads(true)!==true)return;
      beginConsultation();notice="";render();
    }));
    const contact=node("div","la-field-grid");
    contact.append(field("Имя клиента *","name","text","Имя клиента"),
      field("Номер телефона *","phone","tel","+7..."));
    wrap.append(contact,field("Заметка о разговоре","notes","textarea",
      "Например: Андрей, 5 батарей, позвонить после зарплаты"));
    const parseRow=group("la-quiet-actions",btn("Разобрать заметку","la-neutral",parse));
    wrap.append(parseRow);
    wrap.append(node("h3","la-subhead","Что дальше?"));
    wrap.append(field("Статус клиента","status","select","",statuses));
    if(["waiting","callback"].includes(draft.status)||draft.followUpDate){
      const callRow=node("div","la-field-grid");
      callRow.append(field("Дата перезвона","followUpDate","date"),
        field("После какого времени (МСК)","followUpTime","time"));
      wrap.append(callRow);
      const shortcuts=node("div","la-shortcuts");
      shortcuts.append(quickDay(1,"Завтра"),quickDay(7,"Через 7 дней"),
        quickDay(20,"Через 20 дней"),
        btn("Следующий месяц","la-chip",()=>{draft.followUpDate=nextMonth(today());draft.dateApprox=true;draft.status="waiting";render()}));
      wrap.append(shortcuts);
      wrap.append(tick("Клиент разрешил повторный звонок","consent"));
      if(draft.dateApprox&&draft.followUpDate)wrap.append(node("p","la-warn","Дата приблизительная — её нужно уточнить."));
    }else if(!["ready","booked","lost"].includes(draft.status)){
      wrap.append(btn("Назначить перезвон","la-neutral",()=>{draft.status="callback";render()}));
    }
    const extras=node("details","la-extra");
    const extraHeading=node("summary","","Отопление, расчёт и другие подробности");
    extras.append(extraHeading);
    const extraBody=node("div","la-extra-body");
    const grid=node("div","la-field-grid");
    grid.append(field("Адрес / населённый пункт","address","text","Гизель, улица..."),
      field("Радиаторов","radiators","number","5"),
      field("Материал","material","select","",{"":"Неизвестно","Алюминиевые":"Алюминиевые",
        "Биметаллические":"Биметаллические","Чугунные":"Чугунные","Стальные":"Стальные","Другие":"Другие"}),
      field("Контуров тёплого пола","loops","number","1"),
      field("Причина переноса","reason","select","",reasons));
    extraBody.append(grid);
    const priceCaption=node("span","",draft.pricingAgreement?"Согласованная стоимость":"Предварительная стоимость");
    priceCaption.id="laPriceCaption";
    const priceDetails=node("small","",pricingDescription());priceDetails.id="laPriceDetails";
    const amount=group("la-price",priceCaption,
      node("strong","",draft.material==="Чугунные"?"Нужна консультация мастера":priceLabel(draft)||"Укажите радиаторы или контуры"),
      priceDetails);
    amount.querySelector("strong").id="laPrice";
    const agreement=tick("Стоимость согласована","priceAgreed");
    agreement.querySelector("input").disabled=!draft.priceAgreed&&!quote(draft);
    extraBody.append(amount,tick("Клиент сам обещал позвонить","clientWillCall"),agreement);
    const adviser=node("details","la-extra");
    adviser.append(node("summary","","Подсказка для разговора"));
    const advice=node("div","la-advisor");advice.id="laAdvisor";fillAdvisor(advice);adviser.append(advice);
    extraBody.append(adviser);
    if(openId&&draft.status==="ready"&&canOpenOrders()){
      extraBody.append(previewSlots());
    }
    extras.append(extraBody);wrap.append(extras);
    if(openId)wrap.append(contactPanel(),communicationHistory(draft));
    const action=btn(write?"Сохраняем…":openId?"Сохранить изменения":"Сохранить лид",
      "la-primary la-wide",save);action.disabled=Boolean(write)||!cloudReady;wrap.append(action);
    if(!cloudReady)appendLoadStatus(wrap);
    if(openId&&draft.status==="ready"&&canOpenOrders()){
      wrap.append(btn("Перевести в заказ","la-neutral la-wide",()=>{
        if(!draft.name||!phoneKey(draft.phone)){notice="Сначала укажите имя и номер телефона.";render();return}
        convertToOrder(draft);
      }));
      wrap.append(node("p","la-muted","Откроется форма заказа. Запись создаётся только после сохранения подтверждённого заказа."));
    }
    if(openId)wrap.append(btn("Удалить лид","la-text-danger",()=>deleteLead(draft)));
    if(write)for(const control of wrap.querySelectorAll("button,input,select,textarea"))control.disabled=true;
    return wrap;
  }
  const link=(label,cls,href)=>{const a=node("a",cls,label);a.href=href;return a};
  const isDraftConsultation=lead=>canConsult(lead)&&lead.history.some(entry=>entry?.consultation===true);
  function openLeadConsultation(lead){
    if(!cachedUserId||write||!canConsult(lead))return false;
    if(window.__rdGoToLeads&&window.__rdGoToLeads()!==true)return false;
    return selectLead(lead.id,true);
  }
  function leadCard(lead,overdue){
    const card=node("article","la-lead"+(overdue?" la-overdue":""));
    card.dataset.leadStatus=lead.status;
    const name=lead.name||"Без имени",status=statuses[lead.status]||"Лид";
    const open=btn("","la-lead-open",()=>activeView==="drafts"?openLeadConsultation(lead):selectLead(lead.id));
    open.setAttribute("aria-label","Открыть лид: "+name+", "+status);
    const header=node("span","la-lead-head"),avatar=node("span","la-avatar",Array.from(name)[0]?.toLocaleUpperCase("ru")||"?");
    avatar.setAttribute("aria-hidden","true");
    const copy=node("span","la-lead-copy"),badge=node("span","la-status",status);
    badge.dataset.leadStatus=lead.status;copy.append(node("strong","",name),badge);
    const arrow=node("span","la-lead-chevron","›");arrow.setAttribute("aria-hidden","true");
    header.append(avatar,copy,arrow);open.append(header);
    const brief=[];
    if(lead.radiators!==""&&lead.radiators!=null)brief.push(lead.radiators+" радиаторов");
    if(lead.loops!==""&&lead.loops!=null&&Number(lead.loops)>0)brief.push(lead.loops+" контур(ов)");
    const price=priceLabel(lead);
    if(price&&lead.material!=="Чугунные")brief.push(price);
    if(brief.length)open.append(node("span","la-lead-meta",brief.join(" · ")));
    if(lead.followUpDate){
      const late=overdue&&(lead.followUpDate<today()||lead.followUpTime<nowClock());
      const prefix=late?"Просрочено · ":contactState(lead.history).checkReply?"Проверить ответ · ":overdue?"Пора связаться · ":hasReminder(lead)?"Перезвон · ":"Контроль · ";
      open.append(node("span","la-follow"+(overdue?" la-alert":""),prefix+humanDate(lead.followUpDate)+", "+(lead.followUpTime||"18:00")));
    }
    if(lead.reason&&lead.reason!=="none")open.append(node("span","la-reason",reasons[lead.reason]||lead.reason));
    card.append(open);
    const actions=node("div","la-actions");
    const phone=phoneKey(lead.phone);
    const contact=contactState(lead.history);
    if(phone&&!contact.stopped&&lead.status!=="lost"&&!consultationPreview()){
      if(contact.calls<2)actions.append(link("Позвонить","la-link-call","tel:+"+phone));
      if(contact.messages<1&&!contact.unavailable){
        const wa=link("WhatsApp","la-link-wa","https://wa.me/"+phone);wa.target="_blank";wa.rel="noopener noreferrer";actions.append(wa);
      }
    }
     if(overdue)actions.append(btn("Связались","la-chip",()=>contacted(lead)),btn("Результат контакта","la-chip",()=>selectLead(lead.id)));
    if(lead.status==="ready"&&canOpenOrders())actions.append(btn("В заказ","la-chip",()=>convertToOrder(lead)));
    if(canConsult(lead))actions.append(btn(activeView==="drafts"?"Продолжить консультацию":"Начать консультацию","la-chip la-consult-link",()=>openLeadConsultation(lead)));
    if(actions.children.length)card.append(actions);return card;
  }
  function filterVisible(){
    const container=$("laLeadList");if(!container)return;
    const query=searchTerm.toLocaleLowerCase("ru").trim();
    const digits=/^[\d+()\s-]+$/.test(query)?phoneKey(query)||query.replace(/\D/g,""):"";
    const due=new Set(dueLeads().map(lead=>lead.id));
    const items=load().filter(lead=>{
      const matchesFilter=activeView==="leads"?activeFilter==="all"||(activeFilter==="due"?due.has(lead.id):lead.status===activeFilter):
        activeView==="drafts"?isDraftConsultation(lead):
        hasReminder(lead)&&(activeFilter==="all"||due.has(lead.id)===(activeFilter==="due"));
      const searchText=(lead.name+" "+lead.phone+" "+lead.address).toLocaleLowerCase("ru");
      return matchesFilter&&(searchText.includes(query)||digits&&phoneKey(lead.phone).includes(digits));
    }).sort((a,b)=>{
      const dueOrder=Number(due.has(b.id))-Number(due.has(a.id));if(dueOrder)return dueOrder;
      if(activeView==="leads"&&!due.has(a.id)){
        const rank={hot:0,ready:1,new:2,callback:3,waiting:4,booked:5,lost:6};
        const priority=(rank[a.status]??7)-(rank[b.status]??7);if(priority)return priority;
      }
      return (a.followUpDate||"9999").localeCompare(b.followUpDate||"9999")||
        (a.followUpTime||"18:00").localeCompare(b.followUpTime||"18:00")||
        String(b.updatedAt||"").localeCompare(String(a.updatedAt||""));
    });
    const pages=Math.max(1,Math.ceil(items.length/PAGE_SIZE));
    page=Math.min(page,pages-1);
    const offset=page*PAGE_SIZE;
    const cards=[],anyDue=items.some(item=>due.has(item.id));
    let lastGroup=null;
    for(const lead of items.slice(offset,offset+PAGE_SIZE)){
      const urgent=due.has(lead.id);
      if(urgent!==lastGroup){
        if(urgent||anyDue)cards.push(node("h3","la-priority-heading"+(urgent?" la-priority-due":""),urgent?"Требуют внимания":"Остальные "+(activeView==="leads"?"лиды":activeView==="drafts"?"консультации":"напоминания")));
        lastGroup=urgent;
      }
      cards.push(leadCard(lead,urgent));
    }
    container.replaceChildren(...cards);
    if(!items.length&&cloudReady)container.append(node("div","la-empty",query?"По этому запросу лиды не найдены.":activeFilter==="all"?
      activeView==="leads"?"Пока нет лидов. Нажмите «+ Новый лид», чтобы сохранить обращение.":activeView==="drafts"?"Нет незавершённых консультаций.":"Нет согласованных напоминаний.":"В этой категории пока нет записей."));
    if(pages>1){
      const changePage=step=>{
        page+=step;filterVisible();
        window.__rdViewportScroll?.restore(0);
        $("laLeadList")?.focus?.({preventScroll:true});
      };
      const previous=btn("Предыдущая","la-neutral",()=>changePage(-1));previous.disabled=page===0;
      const next=btn("Следующая","la-neutral",()=>changePage(1));next.disabled=page===pages-1;
      const pager=group("la-pager",previous,node("span","la-muted","Страница "+(page+1)+" из "+pages),next);
      pager.setAttribute("role","group");pager.setAttribute("aria-label","Страницы списка");
      container.append(pager);
    }
    const count=$("laListCount");
    if(count)count.textContent=pages>1?(page===0?"Показаны первые "+PAGE_SIZE:
      "Показаны "+(offset+1)+"–"+Math.min(offset+PAGE_SIZE,items.length))+" из "+items.length+" лидов.":
      query?"Найдено: "+items.length:cloudReady?(activeView==="leads"?leadFilters[activeFilter]:activeView==="drafts"?"Незавершённые":reminderFilters[activeFilter])+" · "+items.length:"";
  }
  function appendLoadStatus(wrap){
    if(loadError){
      const message=node("p","la-warn",cloudReady?"Не удалось обновить лиды. Показаны сохранённые данные.":"Не удалось загрузить лиды. Проверьте подключение.");
      message.setAttribute("role","status");
      wrap.append(message,btn("Повторить загрузку","la-neutral",()=>refresh(true)));
    }else if(!cloudReady){
      const message=node("p","la-muted","Загружаем лиды из общей CRM…");
      message.setAttribute("role","status");wrap.append(message);
    }
  }
  function consultationSummary(leads){
    const consulted=leads.filter(lead=>lead.history.some(item=>item?.consultation===true));
    const booked=consulted.filter(lead=>lead.status==="booked").length;
    const orders=window.__rdConsultationOwnerOrders?.();
    const ids=new Set(consulted.map(lead=>lead.id));
    const paid=Array.isArray(orders)?new Set(orders.filter(o=>ids.has(o.leadId)&&o.status==="Выполнен"&&o.paid).map(o=>o.leadId)).size:null;
    const wrap=node("details","la-extra");
    wrap.append(node("summary","","Консультации · "+consulted.length));
    const body=node("div","la-extra-body");
    body.append(node("p","","Начаты: "+consulted.length+" · записаны: "+booked+" · выполнены и оплачены: "+(paid??"—")),
      node("p","la-muted","Снимок текущих лидов, а не историческая конверсия конкретного сотрудника. Оплата учитывается только по связанному заказу."));
    wrap.append(body);return wrap;
  }
  function setLeadView(view){
    if(!cachedUserId||write||editing)return false;
    activeView=view;activeFilter="all";page=0;filtersOpen=false;searchTerm="";
    const search=$("rdLeadSearch");if(search)search.value="";
    render();window.__rdViewportScroll?.restore(0);return true;
  }
  function workspaceIcon(name,cls){
    const box=node("span",cls);
    box.setAttribute("aria-hidden","true");
    const icon=window.__rdLeadWorkspaceIcon?.(name);if(icon)box.append(icon);
    return box;
  }
  function consultationHome(){
    const wrap=node("section","la-consultation-home");
    wrap.setAttribute("aria-label","Рабочее место консультации");
    if(notice){const message=node("p","la-message",notice);message.setAttribute("role","status");wrap.append(message);}
    const hero=btn("","la-consult-hero",()=>startAnonymous());
    hero.setAttribute("aria-label","Начать консультацию");
    hero.append(workspaceIcon("leads","la-hero-icon"),node("strong","","Начать консультацию"),
      node("span","","Общение с клиентом и расчёт стоимости"));
    wrap.append(hero);
    if(readAnonymous())wrap.append(btn("Продолжить черновик","la-primary la-dialog-answer",restoreAnonymous));
    wrap.append(btn("Быстрый расчёт стоимости","la-neutral la-dialog-answer",()=>startAnonymous(true)));
    appendLoadStatus(wrap);
    const all=load(),drafts=all.filter(isDraftConsultation),reminders=all.filter(hasReminder),due=dueLeads(all);
    lastDueKey=due.map(lead=>lead.id).join("|");
    function shortcut(icon,title,description,count,view,urgent=false){
      const button=btn("","la-workspace-shortcut",()=>setLeadView(view));
      button.setAttribute("aria-label",title+(cloudReady?", "+count:""));
      button.append(workspaceIcon(icon,"la-workspace-icon"),group("la-workspace-copy",node("strong","",title),node("small","",description)),
        node("strong","la-workspace-count"+(urgent?" la-alert":""),cloudReady?count:"—"),node("span","la-workspace-chevron","›"));
      return button;
    }
    wrap.append(shortcut("orders","Незавершённые","Продолжить консультацию",drafts.length,"drafts"),
      shortcut("phone","Повторные звонки","Запланированные контакты",reminders.length,"reminders",due.length>0));
    // Employees whose Clients module was already hidden keep access to leads.
    if(window.__rdLeadDirectoryAvailable?.()===false)wrap.append(shortcut("clients","Лиды","Все обращения",all.length,"leads"));
    if(context().role==="owner"&&cloudReady)wrap.append(consultationSummary(all));
    return wrap;
  }
  function leadsList(){
    if(activeView==="home")return consultationHome();
    const wrap=node("section","la-box la-list");
    if(leadSurface==="consultation"){
      wrap.className+=" la-consultation-list";
      wrap.append(btn("← К консультациям","la-neutral la-wide",()=>setLeadView("home")));
    }
    if(activeView==="drafts")wrap.append(node("h2","la-workspace-heading","Незавершённые консультации"));
    if(activeView==="reminders")wrap.append(node("h2","la-workspace-heading","Повторные звонки"));
    if(activeView==="leads")wrap.append(group("la-title la-compact-heading",btn("+ Новый лид","la-primary",()=>selectLead(null))));
    if(notice){const message=node("p","la-message",notice);message.setAttribute("role","status");wrap.append(message)}
    appendLoadStatus(wrap);
    const all=load(),due=dueLeads(all);
    lastDueKey=due.map(lead=>lead.id).join("|");
    const searchRow=node("div","la-search-row"),search=$("rdLeadSearch");
    if(search)searchRow.append(search);else searchRow.className+=" la-search-row-no-input";
    const filters=node("div","la-filter-panel");filters.id="laFilterPanel";filters.hidden=!filtersOpen;
    const label=node("label","la-filter-label",activeView==="leads"?"Статус лида":"Срок напоминания");
    const select=node("select","la-input");select.id="laStatusFilter";
    select.setAttribute("aria-label",activeView==="leads"?"Статус лида":"Срок напоминания");
    for(const [key,title] of Object.entries(activeView==="leads"?leadFilters:reminderFilters)){
      const option=node("option","",title);option.value=key;select.append(option);
    }
    select.value=activeFilter;label.append(select);filters.append(label);
    const toggle=btn("","la-filter-toggle",()=>setFilterOpen(!filtersOpen));
    toggle.setAttribute("aria-label","Фильтры");toggle.setAttribute("aria-controls",filters.id);
    const symbol=node("span","la-filter-symbol");symbol.setAttribute("aria-hidden","true");
    symbol.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" focusable="false"><path d="M4 6h7m4 0h5M4 12h3m4 0h9M4 18h11m4 0h1M11 3v6M7 9v6M15 15v6"/></svg>';
    toggle.append(symbol);
    function setFilterOpen(open){
      filtersOpen=open;filters.hidden=!open;toggle.setAttribute("aria-expanded",String(open));
      toggle.className="la-filter-toggle"+(activeFilter!=="all"?" is-active":"");
      toggle.title="Фильтры · "+(activeView==="leads"?leadFilters[activeFilter]:reminderFilters[activeFilter]);
    }
    function applyFilter(value){
      activeFilter=value;page=0;select.value=value;setFilterOpen(false);
      filterVisible();toggle.focus?.({preventScroll:true});
    }
    select.addEventListener("change",()=>applyFilter(select.value));
    filters.append(btn("Сбросить фильтр","la-neutral",()=>applyFilter("all")));
    filters.addEventListener("keydown",event=>{if(event.key==="Escape"){setFilterOpen(false);toggle.focus?.();event.preventDefault();}});
    toggle.addEventListener("keydown",event=>{if(event.key==="Escape"&&filtersOpen){setFilterOpen(false);event.preventDefault();}});
    setFilterOpen(filtersOpen);
    if(activeView!=="drafts")searchRow.append(toggle);
    wrap.append(searchRow);if(activeView!=="drafts")wrap.append(filters);
    const list=node("div","la-lead-list");list.id="laLeadList";
    list.tabIndex=-1;
    const count=node("small","la-muted la-list-count");count.id="laListCount";wrap.append(count,list);
    const phones=new Set(all.map(lead=>phoneKey(lead.phone)));
    const old=localPreviews().filter(x=>phoneKey(x.phone)&&!phones.has(phoneKey(x.phone)));
    if(activeView==="leads"&&old.length)wrap.append(btn("Перенести старые лиды с этого устройства ("+old.length+")","la-neutral la-import",importLocal));
    if(activeView==="reminders")wrap.append(btn(remindersEnabled()?"Выключить уведомления CRM":"Включить уведомления при открытой CRM",
      "la-notify",enableReminders));
    return wrap;
  }
  function render(){
    resetForAccount();
    const root=$("rdLeadsMount");if(!root||!cachedUserId)return;
    const search=parkSearch();if(search)search.hidden=editing||activeView==="home";
    if(usesScreenHeader()&&!$("rdLeads")?.hidden&&!$("appScreen")?.hidden&&
       (window.__rdCurrentPage==="leads"||window.__rdCurrentPage==="clients")){
      if(editing)window.__rdSetScreenHeader(editorTitle(),()=>{if(consultationStep!==null&&!window.confirm("Выйти из консультации? Несохранённые изменения могут быть потеряны."))return;listView();},"Назад");
      else window.__rdSetScreenHeader(window.__rdCurrentPage==="clients"?"Клиенты":"Консультация");
    }
    consultationCalendarView?.destroy();consultationCalendarView=null;
    root.replaceChildren();
    root.append(editing?editor():leadsList());
    consultationCalendarView?.mount();
    if(editing&&consultationStep!==null){updateConsultationPrice();updateConsultationAdvice();updateBudgetPreview();updateDialogueEstimate();}
    if(!editing)filterVisible();
    persistAnonymous();
    syncNav();
  }
  window.__rdLeadsCanSwitch=surface=>{
    resetForAccount();
    return !write&&(surface===leadSurface||!editing||window.confirm("Перейти в другой раздел? Несохранённые изменения могут быть потеряны."));
  };
  window.__rdLeadsEnter=(surface,preserveEditor=false)=>{
    resetForAccount();
    if(!cachedUserId||!["consultation","directory"].includes(surface))return false;
    if(surface===leadSurface)return true;
    if(write)return false;
    leadSurface=surface;activeView=surface==="consultation"?"home":"leads";
    activeFilter="all";page=0;filtersOpen=false;searchTerm="";notice="";
    const search=$("rdLeadSearch");if(search)search.value="";
    if(!preserveEditor){editing=false;openId=null;draft=blank();consultationStep=null;}
    render();return true;
  };
  window.__rdLeadsShowDirectory=()=>{
    resetForAccount();
    if(!cachedUserId||write)return false;
    if(editing&&!window.confirm("Выйти из карточки? Несохранённые изменения могут быть потеряны."))return false;
    editing=false;openId=null;draft=blank();consultationStep=null;
    return setLeadView("leads");
  };
  window.__rdLeadsRender=()=>{resetForAccount();render();return refresh()};
  window.__rdLeadsRefresh=async()=>{
    // The linked order is already stored atomically; close the stale lead editor.
    resetForAccount();
    editing=false;openId=null;draft=blank();consultationStep=null;
    cacheChanged();
    if(!$("rdLeads")?.hidden)render();
    return refresh(true);
  };
  window.__rdLeadsSearch=value=>{
    const next=String(value||"");if(searchTerm!==next)page=0;
    searchTerm=next;filterVisible();
  };
  window.__rdLeadsRefreshPricing=()=>{
    resetForAccount();
    if(!cachedUserId||$("rdLeads")?.hidden||$("appScreen")?.hidden)return;
    if(editing&&!write)updatePreview();
    else if(!editing)filterVisible();
  };
  window.__rdOpenNewLead=()=>{
    resetForAccount();
    if(!cachedUserId||write||!(window.__rdGoToLeadDirectory||window.__rdGoToLeads)?.())return false;
    activeView="leads";activeFilter="all";page=0;return selectLead(null);
  };
  window.__rdOpenConsultation=async contact=>{
    resetForAccount();
    if(!cachedUserId||write)return false;
    const account=accountVersion,from=window.__rdCurrentPage;
    let match=null;
    if(contact){
      const phone=phoneKey(contact.phone);
      if(!phone)return false;
      await refresh(true);
      if(!ownsAccount(account)||write||!cloudReady||loadError||window.__rdCurrentPage!==from)return false;
      match=load().find(lead=>phoneKey(lead.phone)===phone)||null;
      // A shared household number must not automatically attach to another name.
      const normalizeName=value=>text(value).replace(/\s+/g," ").toLocaleLowerCase("ru");
      if(match&&normalizeName(match.name)!==normalizeName(contact.name))return false;
    }
    if(!ownsAccount(account)||write||window.__rdGoToLeads?.()!==true)return false;
    activeView=leadSurface==="consultation"?"home":"leads";activeFilter="all";page=0;
    return contact?selectLead(match?.id||null,true,match?null:contact):startAnonymous();
  };
  window.__rdOpenLinkedLead=async id=>{
    resetForAccount();
    if(!id||!cachedUserId||write)return false;
    const account=accountVersion,from=window.__rdCurrentPage;
    if(!load().some(lead=>lead.id===id))await refresh(true);
    if(!ownsAccount(account)||write||window.__rdCurrentPage!==from||!load().some(lead=>lead.id===id))return false;
    return (window.__rdGoToLeadDirectory||window.__rdGoToLeads)?.()===true&&selectLead(id);
  };
  window.__rdLeadsSyncNav=syncNav;
  window.__rdLeadDueCount=()=>{resetForAccount();return countDue()};
  window.__rdResetLeads=()=>resetForAccount(true);
  function refreshVisible(){
    if(document.hidden||$("appScreen")?.hidden||$("rdLeads")?.hidden)return;
    if(!editing&&lastDueKey!==dueLeads().map(lead=>lead.id).join("|"))render();
    refresh();
  }
  window.setInterval?.(()=>{
    if(!document.hidden&&!$("appScreen")?.hidden&&accountId()){
      syncNav();maybeNotify();
      refreshVisible();
    }
  },60000);
  window.addEventListener("focus",refreshVisible);
  window.addEventListener("online",()=>{if(!$("appScreen")?.hidden&&!$("rdLeads")?.hidden)refresh(true)});

})();
