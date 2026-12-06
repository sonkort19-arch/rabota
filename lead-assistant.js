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
  let draft=blank(),activeFilter="all",activeView="leads",page=0,openId=null,notice="",leadCache=[];
  let editing=false,cloudReady=false,read=null,write=null,loadError="",lastFetch=0,searchTerm="",filtersOpen=false;
  let cachedUserId=null,accountVersion=0,cacheVersion=0,lastDueKey="",listScroll=0;
  const usesScreenHeader=()=>typeof window.__rdSetScreenHeader==="function";
  let consultationStep=null;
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
    lastFetch=0;searchTerm="";activeFilter="all";activeView="leads";page=0;lastDueKey="";listScroll=0;
    editing=false;openId=null;notice="";draft=blank();consultationStep=null;notified.clear();filtersOpen=false;
    const search=parkSearch();if(search)search.value="";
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
      const caption="Продажи"+(count?" · "+count:"");
      if(label&&label.textContent!==caption)label.textContent=caption;
      const accessibleLabel=count?"Продажи, нужно связаться: "+count:"Продажи";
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
    openId=match?.id||null;editing=true;notice="";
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
    editing=false;openId=null;draft=blank();consultationStep=null;render();
    if(usesScreenHeader()){
      window.__rdViewportScroll?.restore(listScroll);
      ($("rdLeadsMount")?.querySelector(".la-compact-heading button")||$("rdLeadsMount")?.querySelector(".la-views .is-active"))?.focus({preventScroll:true});
    }
    refresh();
  }
  async function save(openOrder=false,checkpoint=null,contact=null){
    if(write)return false;
    if(consultationStep!==null&&consultationPreview()){notice="Тестовая версия: запись в рабочую базу отключена.";render();return false;}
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
    const consulting=consultationStep!==null,step=checkpoint??consultationStep;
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
      ...(consulting?{consultationStep:step,consultation:true,consultationSlot:draft.consultationSlot||null,consultationBudget:validBudget(draft.consultationBudget),consultationActorId:context().userId}:{}),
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
      if(!clean.id){activeView="leads";activeFilter="all";page=0;}
      savedRecord=record;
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
  // The preview uses the same project connection. Do not write real lead
  // records during a preview consultation, including automatic checkpoints.
  const consultationPreview=()=>/^rabota-.+-sonkort19-6069s-projects\.vercel\.app$/i.test(window.location?.hostname||"");
  const canConsult=lead=>!["booked","lost"].includes(lead.status);
  const knownOption=(options,value)=>Object.hasOwn(options,value)?value:"";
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
  function consultationSlotPlanner(lead,zone){
    const store=window.__rdBusinessSettings,calendar=window.__rdCalendarLoad,timeline=window.__rdBookingTimeline;
    const quick=window.__rdQuickSlots?.core,snapshot=window.__rdConsultationSchedule?.();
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
    const suggest=()=>{
      const slots=[];
      for(let d=0;d<14&&slots.length<6;d++){
        const date=quick.addDay(clock.today,d);
        let last=-Infinity;
        for(let min=start;min+duration<=end&&slots.length<6;min+=30){
          if(min-last<60)continue;
          const time=String(Math.floor(min/60)).padStart(2,"0")+":"+String(min%60).padStart(2,"0");
          const master=names.find(master=>check({date,time,master}));
          if(master){slots.push({date,time,master});last=min;}
        }
      }
      return slots;
    };
    return {check,suggest,duration};
  }
  window.__rdConsultationSlotAvailable=(lead,slot,zone)=>consultationSlotPlanner(lead,zone)?.check(slot)===true;
  function consultationSlots(){
    const wrap=node("section","la-box la-slots");
    wrap.append(node("strong","","Подбор времени по длительности заказа"),
      node("p","la-muted","Учитываются существующие записи, объём работ, дорога и рабочие часы. Свободное окно — предварительное, не бронь."));
    const p=consultationPricing(),planner=p.agreement?consultationSlotPlanner(draft,draft.consultationZone):null;
    const choices=planner?.suggest()||[];
    if(draft.consultationSlot&&!planner?.check(draft.consultationSlot))draft.consultationSlot=null;
    if(draft.consultationSlot)wrap.append(node("p","la-message","Выбрано: "+humanDate(draft.consultationSlot.date)+" · "+draft.consultationSlot.time+" · "+draft.consultationSlot.master));
    const out=node("div","la-slot-list");
    for(const slot of choices){
      const selected=draft.consultationSlot?.date===slot.date&&draft.consultationSlot?.time===slot.time&&draft.consultationSlot?.master===slot.master;
      const b=btn(humanDate(slot.date)+" · "+slot.time+" · "+slot.master,selected?"la-primary":"la-slot",()=>{
        if(!consultationSlotPlanner(draft,draft.consultationZone)?.check(slot)){notice="Окно больше не доступно. Выберите другое.";render();return;}
        draft.consultationSlot=slot;notice="Время выбрано предварительно.";render();
      });
      b.setAttribute("aria-pressed",String(selected));out.append(b);
    }
    if(!choices.length)wrap.append(node("p","la-muted","Нет подходящих подтверждённых вариантов в расчётном графике. Уточните адрес, объём, зону выезда или проверьте календарь вручную."));
    wrap.append(out);
    if(draft.consultationSlot)wrap.append(btn("Снять выбор","la-neutral",()=>{draft.consultationSlot=null;render();}));
    if(typeof window.__rdQuickSlotsRead==="function")wrap.append(btn("Обновить расписание","la-neutral la-wide",async()=>{
      const account=accountVersion,original=draft,step=consultationStep;
      try{await window.__rdQuickSlotsRead();if(ownsAccount(account)&&draft===original&&consultationStep===step&&!write){notice="Расписание обновлено.";render();}}
      catch{if(ownsAccount(account)&&draft===original&&consultationStep===step&&!write){notice="Не удалось обновить расписание. Не подтверждайте время.";render();}}
    }));
    return wrap;
  }
  async function moveConsultation(delta){
    const next=consultationStep+delta;if(next<0||next>=consultationSteps.length||write)return;
    if(consultationPreview()){
      consultationStep=next;notice="Тестовый режим: изменения не сохраняются.";render();return;
    }
    // A checkpoint is a normal versioned lead save, not local PII storage.
    // Do not leave a step until its valid data are confirmed by the server.
    await save(false,next);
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
  function consultationEditor(){
    const wrap=node("section","la-box la-editor la-consultation");
    wrap.setAttribute("aria-label","Пошаговая консультация");
    const heading=node("h2","la-consultation-heading",consultationSteps[consultationStep]);
    const progress=node("progress","la-consultation-progress");progress.max=consultationSteps.length;progress.value=consultationStep+1;
    progress.setAttribute("aria-label","Шаг консультации");
    wrap.append(node("p","la-muted","Шаг "+(consultationStep+1)+" из "+consultationSteps.length),heading,progress);
    const stepNav=group("la-shortcuts");
    consultationSteps.forEach((label,index)=>{
      const step=btn(label,"la-chip",()=>moveConsultation(index-consultationStep));
      step.disabled=index===consultationStep;step.setAttribute("aria-current",index===consultationStep?"step":"false");
      stepNav.append(step);
    });
    wrap.append(stepNav);
    if(notice){const message=node("p","la-message",notice);message.setAttribute("role","status");wrap.append(message);}
    const script=content=>group("la-advisor",node("strong","la-advisor-title","Что сказать клиенту"),node("p","",content));
    const hint=node("p","la-muted",consultationAdvice());hint.id="laConsultationAdvice";
    if(consultationStep===0){
      wrap.append(script("Здравствуйте! Меня зовут Амалия, компания «МоБаТеК». Вы интересовались промывкой отопления. Удобно сейчас говорить? Расскажите, что вас беспокоит."),
        group("la-field-grid",field("Имя клиента *","name","text","Имя клиента"),field("Телефон *","phone","tel","+7...")),
        group("la-field-grid",field("Тип объекта","consultationObject","select","",consultationObjects),field("Тип отопления","consultationHeating","select","",consultationHeating)),
        field("Причина обращения","consultationNeed","select","",consultationNeeds),
        field("Проблема клиента и заметки","notes","textarea","Что греет плохо? Когда возникла проблема?"),hint);
      if(phoneKey(draft.phone)&&contactState(draft.history).calls<2&&!contactState(draft.history).stopped)wrap.append(link("Позвонить клиенту","la-link-call","tel:+"+phoneKey(draft.phone)));
    }else if(consultationStep===1){
      wrap.append(script("Чтобы правильно рассчитать стоимость, уточню количество и материал батарей, наличие тёплого пола и адрес."),
        group("la-field-grid",field("Радиаторов","radiators","number","5"),
          field("Материал","material","select","",{"":"Неизвестно","Алюминиевые":"Алюминиевые","Биметаллические":"Биметаллические","Чугунные":"Чугунные","Стальные":"Стальные","Другие":"Другие"}),
          field("Контуров тёплого пола","loops","number","0"),field("Выезд","consultationZone","select","",consultationZones)),
        field("Адрес / населённый пункт","address","text","Улица, дом, квартира, этаж"),
        node("p","la-muted","Если тёплого пола нет, укажите 0. Если клиент не знает число контуров — попросите фото коллектора. Чугун, центральное отопление и нестандартное подключение согласуйте с мастером."),hint);
    }else if(consultationStep===2){
      wrap.append(script("По вашим данным стоимость работ составляет указанную сумму. Если причина плохого нагрева в загрязнениях, промывка может улучшить циркуляцию. При сомнениях сначала разберёмся в причине."));
      const caption=node("span");caption.id="laConsultationCaption";
      const amount=node("strong");amount.id="laConsultationAmount";
      const travel=node("small");travel.id="laConsultationTravel";
      const duration=node("small");duration.id="laConsultationDuration";
      wrap.append(group("la-price",caption,amount,travel,duration),hint,tick("Клиент согласовал стоимость работ","priceAgreed"),budgetPanel(),consultationHelp());
      const p=consultationPricing();
      if(!p.agreement&&!draft.priceAgreed)wrap.querySelector("#laPriceAgreed").disabled=true;
      caption.textContent=p.saved?"Согласованная стоимость работ":"Предварительная стоимость работ";
      amount.textContent=p.agreement?money(p.amount):"Требуется уточнение";
      travel.textContent=p.agreement?"Расчёт дороги обновится по действующим настройкам.":p.warning;
    }else{
      wrap.append(script("Если стоимость устраивает, давайте подберём удобное время. Предложите два проверенных окна и подтвердите запись только после создания заказа."),
        field("Полный адрес","address","text","Улица, дом, квартира, этаж"),
        field("Результат разговора","status","select","",Object.fromEntries(Object.entries(statuses).filter(([key])=>key!=="booked"))));
      if(["waiting","callback"].includes(draft.status)){
        wrap.append(field("Причина","reason","select","",reasons),
          group("la-field-grid",field("Дата перезвона","followUpDate","date"),field("Время (МСК)","followUpTime","time")),
          tick("Клиент разрешил повторный звонок","consent"),tick("Клиент сам обещал позвонить","clientWillCall"));
      }
      if(draft.status==="ready"&&canOpenOrders()){
        wrap.append(consultationSlots());
        const open=btn("Сохранить и перейти к заказу","la-primary la-wide",()=>save(true));
        open.disabled=Boolean(write)||!cloudReady;wrap.append(open,
          node("p","la-muted","После сохранения лида откроется действующая форма заказа. В ней подтвердите мастера, время и стоимость дороги. До сохранения заказа запись не подтверждена."));
      }
      wrap.append(consultationHelp());
    }
    const nav=group("la-consultation-nav");
    if(openId)wrap.append(contactPanel(),communicationHistory(draft));
    if(consultationStep>0)nav.append(btn("Назад","la-neutral",()=>moveConsultation(-1)));
    if(consultationStep<consultationSteps.length-1)nav.append(btn("Далее","la-primary",()=>moveConsultation(1)));
    wrap.append(nav);
    const saveButton=btn(write?"Сохраняем…":"Сохранить консультацию","la-neutral la-wide",()=>save());
    saveButton.disabled=Boolean(write)||!cloudReady;
    wrap.append(saveButton,btn("Обычная карточка лида","la-neutral la-wide",exitConsultation),
      node("p","la-muted",consultationPreview()?"Тестовая версия: переходы доступны, запись в общую базу отключена.":"Данные сохраняются при переходе между шагами и по кнопке сохранения. Введённые после последнего сохранения изменения могут быть потеряны при закрытии приложения."));
    if(!cloudReady)appendLoadStatus(wrap);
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
    if(canConsult(draft))wrap.append(btn("Начать консультацию","la-primary la-wide",()=>{beginConsultation();notice="";render();}));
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
  function leadCard(lead,overdue){
    const card=node("article","la-lead"+(overdue?" la-overdue":""));
    card.dataset.leadStatus=lead.status;
    const name=lead.name||"Без имени",status=statuses[lead.status]||"Лид";
    const open=btn("","la-lead-open",()=>selectLead(lead.id));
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
    if(phone&&!contact.stopped&&lead.status!=="lost"){
      if(contact.calls<2)actions.append(link("Позвонить","la-link-call","tel:+"+phone));
      if(contact.messages<1&&!contact.unavailable){
        const wa=link("WhatsApp","la-link-wa","https://wa.me/"+phone);wa.target="_blank";wa.rel="noopener noreferrer";actions.append(wa);
      }
    }
     if(overdue)actions.append(btn("Связались","la-chip",()=>contacted(lead)),btn("Результат контакта","la-chip",()=>selectLead(lead.id)));
    if(lead.status==="ready"&&canOpenOrders())actions.append(btn("В заказ","la-chip",()=>convertToOrder(lead)));
    if(actions.children.length)card.append(actions);return card;
  }
  function filterVisible(){
    const container=$("laLeadList");if(!container)return;
    const query=searchTerm.toLocaleLowerCase("ru").trim();
    const digits=/^[\d+()\s-]+$/.test(query)?phoneKey(query)||query.replace(/\D/g,""):"";
    const due=new Set(dueLeads().map(lead=>lead.id));
    const items=load().filter(lead=>{
      const matchesFilter=activeView==="leads"?activeFilter==="all"||(activeFilter==="due"?due.has(lead.id):lead.status===activeFilter):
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
        if(urgent||anyDue)cards.push(node("h3","la-priority-heading"+(urgent?" la-priority-due":""),urgent?"Требуют внимания":"Остальные "+(activeView==="leads"?"лиды":"напоминания")));
        lastGroup=urgent;
      }
      cards.push(leadCard(lead,urgent));
    }
    container.replaceChildren(...cards);
    if(!items.length&&cloudReady)container.append(node("div","la-empty",query?"По этому запросу лиды не найдены.":activeFilter==="all"?
      activeView==="leads"?"Пока нет лидов. Нажмите «+ Новый лид», чтобы сохранить обращение.":"Нет согласованных напоминаний.":"В этой категории пока нет записей."));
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
      query?"Найдено: "+items.length:cloudReady?(activeView==="leads"?leadFilters[activeFilter]:reminderFilters[activeFilter])+" · "+items.length:"";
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
  function leadsList(){
    const wrap=node("section","la-box la-list");
    if(activeView==="leads")wrap.append(group("la-title la-compact-heading",btn("Новая консультация","la-neutral",()=>selectLead(null,true)),btn("+ Новый лид","la-primary",()=>selectLead(null))));
    if(notice){const message=node("p","la-message",notice);message.setAttribute("role","status");wrap.append(message)}
    appendLoadStatus(wrap);
    const all=load(),due=dueLeads(all);
    if(activeView==="leads"&&context().role==="owner"&&cloudReady)wrap.append(consultationSummary(all));
    lastDueKey=due.map(lead=>lead.id).join("|");
    const views=node("div","la-views");views.setAttribute("role","group");views.setAttribute("aria-label","Разделы продаж");
    for(const [key,label] of [["leads","Лиды"],["reminders","Напоминания"+(due.length?" · "+due.length:"")]]){
      const b=btn(label,"la-chip"+(activeView===key?" is-active":""),()=>{
        activeView=key;activeFilter="all";page=0;filtersOpen=false;render();
        $("rdLeadsMount")?.querySelector(".la-views .is-active")?.focus?.({preventScroll:true});
      });
      b.setAttribute("aria-pressed",String(activeView===key));
      views.append(b);
    }
    wrap.append(views);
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
    setFilterOpen(filtersOpen);searchRow.append(toggle);wrap.append(searchRow,filters);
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
    const search=parkSearch();if(search)search.hidden=editing;
    if(usesScreenHeader()&&window.__rdCurrentPage==="leads"&&!$("appScreen")?.hidden){
      if(editing)window.__rdSetScreenHeader(editorTitle(),listView,"Назад к списку лидов");
      else window.__rdSetScreenHeader("Продажи");
    }
    root.replaceChildren();
    root.append(editing?editor():leadsList());
    if(editing&&consultationStep!==null){updateConsultationPrice();updateConsultationAdvice();updateBudgetPreview();}
    if(!editing)filterVisible();
    syncNav();
  }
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
    if(!cachedUserId||write||!window.__rdGoToLeads?.())return false;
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
    activeView="leads";activeFilter="all";page=0;
    return selectLead(match?.id||null,true,match?null:contact);
  };
  window.__rdOpenLinkedLead=async id=>{
    resetForAccount();
    if(!id||!cachedUserId||write)return false;
    const account=accountVersion,from=window.__rdCurrentPage;
    if(!load().some(lead=>lead.id===id))await refresh(true);
    if(!ownsAccount(account)||write||window.__rdCurrentPage!==from||!load().some(lead=>lead.id===id))return false;
    return window.__rdGoToLeads?.()===true&&selectLead(id);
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
