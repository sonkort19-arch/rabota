"use strict";
(function(root){
 const clean=value=>String(value??"").trim().replace(/\s+/gu," ");
 const normalize=value=>clean(value).toLocaleLowerCase("ru");
 const orderKey=order=>String(order.date||order.createdAt||"")+" "+String(order.time||"");
 const compareOrders=(a,b)=>orderKey(b).localeCompare(orderKey(a));
 const pageSize=60;

 function buildClientIndex(orders,normalizePhone){
  const groups=new Map(),seenOrders=new Set();
  for(const order of orders){
   if(seenOrders.has(order.id))continue;
   seenOrders.add(order.id);
   const name=normalize(order.name),address=normalize(order.address),phone=normalizePhone(order.phone);
   // Names and addresses distinguish households sharing a phone. An order with
   // insufficient identity stays separate so its history is never misattributed.
   const identity=phone&&name?["phone",phone,name]:phone&&address?["phone-address",phone,address]:
     name&&address?["address",name,address]:["order",order.id];
   const key=JSON.stringify(identity);
   if(!groups.has(key))groups.set(key,{key,items:[],last:""});
   const group=groups.get(key);
   group.items.push(order);
   if((order.date||"")>group.last)group.last=order.date;
  }
  for(const group of groups.values()){
   group.items.sort(compareOrders);
   group.name=clean(group.items.find(order=>clean(order.name))?.name);
   group.phone=clean(group.items.find(order=>clean(order.phone))?.phone);
   group.address=clean(group.items.find(order=>clean(order.address))?.address);
   group.phones=[...new Set(group.items.flatMap(order=>
     [normalizePhone(order.phone),String(order.phone||"").replace(/\D/g,"")].filter(Boolean)))];
   group.search=[...new Set(group.items.map(order=>normalize([order.name,order.phone,order.address].join(" "))))];
   group.leads=new Map();
   for(const order of group.items){
    if(order.leadId&&!group.leads.has(order.leadId))group.leads.set(order.leadId,order);
   }
  }
  return {groups,suggested:[...groups.values()].sort((a,b)=>b.last.localeCompare(a.last)||a.name.localeCompare(b.name,"ru"))};
 }
 function matchClient(group,query,normalizePhone){
  const term=normalize(query);
  if(!term||group.search.some(contact=>contact.includes(term)))return true;
  if(!/^[+\d\s()-]+$/.test(term))return false;
  const digits=term.replace(/\D/g,"");
  if(!digits)return false;
  const phone=normalizePhone(digits);
  return group.phones.some(number=>number.includes(digits)||phone===number);
 }
 function summarizeConfirmedOrders(orders,customerAmount){
  let cents=0,missing=0,count=0;
  for(const order of orders){
   if(order.status!=="Выполнен"||!order.paid)continue;
   count++;
   const amount=customerAmount(order);
   if(amount===null)missing++;
   else cents+=Math.round(amount*100);
  }
  return {sum:cents/100,count,missing};
 }

 function createClientsView({section,title,makeNode,getOrders,hasLoadedOrders,isActive,getSearch,normalizePhone,
   canOpenOrder,openOrder,canOpenLead,openLead,setHeader,focusHeaderBack,verticalScrollPosition,restoreVerticalScroll,
   customerAmount,dateLong,cash,canOpenConsultation=()=>false,openConsultation=()=>false,canOpenNewClient=canOpenConsultation,openNewClient=()=>false}){
  const textNode=(tag,content,className="")=>makeNode(tag,className,content);
  const button=(label,action,className="secondary")=>{
   const result=textNode("button",label,className);
   result.type="button";
   result.addEventListener("click",action);
   return result;
  };
  const clientsToolbar=makeNode("div","rd-toolbar");
  clientsToolbar.id="rdClientToolbar";
  const clientsInput=makeNode("input","rd-inline-search");
  clientsInput.id="rdClientSearch";clientsInput.type="search";
  clientsInput.placeholder="Имя, телефон или адрес";
  clientsInput.setAttribute("aria-label","Поиск клиентов");
  clientsInput.addEventListener("input",()=>{
   selectedClientKey=null;page=0;draw();
  });
  const consultationNotice=textNode("p","","rd-muted");
  consultationNotice.hidden=true;consultationNotice.setAttribute("role","status");
  function consultationButton(contact,label){
   const action=button(label,async()=>{
    if(action.disabled||!canOpenConsultation())return;
    action.disabled=true;consultationNotice.hidden=true;
    try{
     if(!await openConsultation(contact)){
      consultationNotice.textContent="Не удалось открыть консультацию. Проверьте доступ, связь и совпадение имени с существующим лидом во вкладке «Лиды».";
      consultationNotice.hidden=false;
     }
    }catch(error){
     consultationNotice.textContent="Не удалось открыть консультацию. Повторите попытку.";
     consultationNotice.hidden=false;
    }finally{action.disabled=false;}
   });
   return action;
  }
  const newConsultation=button("+ Новый клиент",()=>{
   if(canOpenNewClient()&&!openNewClient()){
    consultationNotice.textContent="Не удалось открыть карточку нового контакта.";
    consultationNotice.hidden=false;
   }
  },"rd-client-new");
  // Clients remain order-derived; a new contact uses the existing lead editor.
  newConsultation.setAttribute("title","Новое обращение сохраняется в лидах до оформления заказа");
  const newClientNote=textNode("p","Новый контакт сохраняется в лидах до оформления заказа.","rd-muted rd-new-client-note");
  clientsToolbar.append(newConsultation,clientsInput,newClientNote);
  const clientsList=makeNode("div","rd-client-list");
  clientsList.id="rdClientsList";clientsList.tabIndex=-1;
  const pager=makeNode("nav","rd-toolbar rd-client-pages");
  pager.hidden=true;pager.setAttribute("aria-label","Страницы клиентов");
  const clientHistory=makeNode("section","rd-panel rd-client-history");
  clientHistory.id="rdClientHistory";clientHistory.hidden=true;
  section.append(clientsToolbar,consultationNotice,clientsList,pager,clientHistory);
  let clientOrders=null,clientIndex=null,lastRender=null,clientListScroll=0,selectedClientKey=null,page=0;

  function reset(){
   clientOrders=null;clientIndex=null;lastRender=null;selectedClientKey=null;clientListScroll=0;page=0;
   clientsInput.value="";consultationNotice.hidden=true;consultationNotice.textContent="";
   clientsList.replaceChildren();pager.replaceChildren();clientHistory.replaceChildren();
  }
  function closeClientHistory(){
   selectedClientKey=null;
   draw();
   restoreVerticalScroll(clientListScroll);
   clientsList.focus({preventScroll:true});
  }
  function renderHistory(client,showOrderActions,showLeadLinks,showConsultations){
   clientHistory.setAttribute("aria-label","История заказов клиента");
   clientHistory.append(textNode("p",client.phone||"Телефон не указан","rd-muted"),
     textNode("p",client.address||"Адрес не указан","rd-muted"));
   if(showConsultations&&normalizePhone(client.phone))clientHistory.append(consultationButton({name:client.name,phone:client.phone,address:client.address},"Начать консультацию"));
   const summary=summarizeConfirmedOrders(client.items,customerAmount);
   const total=summary.count&&summary.missing===summary.count?"сумма не указана":cash(summary.sum);
   clientHistory.append(textNode("p","Выполненные и оплаченные заказы · "+total,"rd-client-total"));
   if(summary.missing)clientHistory.append(textNode("p","Стоимость указана в "+(summary.count-summary.missing)+" из "+summary.count+" заказов.","rd-muted"));
   if(showLeadLinks&&client.leads.size){
    const leads=makeNode("section","rd-client-leads");
    const notice=makeNode("p","rd-muted");notice.setAttribute("role","status");
    leads.append(textNode("h2","Связанные обращения"));
    for(const [leadId,order] of client.leads){
     const reference=order.referenceCode||[order.date&&dateLong(order.date),order.time].filter(Boolean).join(" · ");
     leads.append(button(reference?"Обращение по заказу "+reference:"Открыть обращение",async event=>{
      const target=event.currentTarget;
      if(target.disabled||!canOpenLead())return;
      target.disabled=true;notice.textContent="";
      try{
       if(!await openLead(leadId))notice.textContent="Обращение недоступно.";
      }catch(error){
       notice.textContent="Не удалось открыть обращение. Повторите попытку.";
      }finally{target.disabled=false;}
     }));
    }
    leads.append(notice);clientHistory.append(leads);
   }
   clientHistory.append(textNode("h2","История заказов · "+client.items.length));
   for(const order of client.items){
    const card=makeNode("article","rd-history-row");
    const amount=customerAmount(order);
    const payment=order.paid?(order.status==="Отменён"?"Оплата в истории":"Оплачено"):"Не оплачено";
    card.append(textNode("strong",[order.referenceCode,order.date?dateLong(order.date):"Без даты",order.time].filter(Boolean).join(" · ")),
      textNode("span",(order.status||"Записан")+(order.master?" · "+order.master:"")),
      textNode("span",order.address||"Адрес не указан"),
      textNode("span",(amount===null?"Стоимость не указана":cash(amount))+" · "+payment));
    if(showOrderActions)card.append(button("Открыть заявку",event=>{
     if(canOpenOrder())openOrder(order,event.currentTarget);
    }));
    clientHistory.append(card);
   }
  }
  function renderList(values,showConsultations){
   for(const group of values.slice(page*pageSize,(page+1)*pageSize)){
    const card=makeNode("article","rd-client");
    card.append(textNode("strong",group.name||"Без имени"),textNode("span",group.phone||"Телефон не указан"));
    if(group.address)card.append(textNode("span",group.address));
    card.append(textNode("span","Заказов: "+group.items.length+" · Последняя запись: "+(group.last?dateLong(group.last):"—")),
      button("Вся история клиента",()=>{
       clientListScroll=verticalScrollPosition();
       selectedClientKey=group.key;
       draw();
       restoreVerticalScroll(0);
       focusHeaderBack();
      },""));
    if(showConsultations&&normalizePhone(group.phone))card.append(consultationButton({name:group.name,phone:group.phone,address:group.address},"Начать консультацию"));
    clientsList.append(card);
   }
   const pages=Math.ceil(values.length/pageSize);
   if(pages<2)return;
   const change=offset=>{
    page+=offset;draw();
    clientsList.scrollIntoView({block:"start"});
    clientsList.focus({preventScroll:true});
   };
   const previous=button("Назад",()=>change(-1)),next=button("Далее",()=>change(1));
   previous.disabled=page===0;next.disabled=page===pages-1;
   pager.append(previous,textNode("span","Страница "+(page+1)+" из "+pages,"rd-muted"),next);
   pager.hidden=false;
  }
  function draw(){
   if(isActive())renderClients(true);
  }
  function renderClients(active=false){
   const orders=getOrders();
   if(orders!==clientOrders||!clientIndex){
    clientOrders=orders;
    clientIndex=buildClientIndex(orders,normalizePhone);
   }
   const selected=clientIndex.groups.get(selectedClientKey);
   if(active){
    if(selected)setHeader(selected.name||"Карточка клиента",closeClientHistory,"Назад к клиентам");
    else setHeader(title);
   }
   const local=clientsInput.value,global=active?getSearch():"",showOrderActions=canOpenOrder(),showLeadLinks=canOpenLead();
   const loaded=hasLoadedOrders(),showConsultations=canOpenConsultation();
   const showNewClient=canOpenNewClient();
    newConsultation.hidden=!showNewClient;newClientNote.hidden=!showNewClient;
   if(lastRender?.index===clientIndex&&lastRender.selected===selected&&lastRender.page===page&&
      lastRender.local===local&&lastRender.global===global&&lastRender.showOrderActions===showOrderActions&&
      lastRender.showLeadLinks===showLeadLinks&&lastRender.showConsultations===showConsultations&&lastRender.loaded===loaded)return;
   clientsList.replaceChildren();clientHistory.replaceChildren();pager.replaceChildren();pager.hidden=true;
   clientsList.hidden=clientsToolbar.hidden=Boolean(selected);clientHistory.hidden=!selected;
   if(selected)renderHistory(selected,showOrderActions,showLeadLinks,showConsultations);
   else if(!loaded)clientsList.append(textNode("p","Клиентская база пока недоступна.","rd-empty"));
   else{
    const values=clientIndex.suggested.filter(group=>matchClient(group,local,normalizePhone)&&matchClient(group,global,normalizePhone));
    page=Math.min(page,Math.max(0,Math.ceil(values.length/pageSize)-1));
    if(!values.length)clientsList.append(textNode("div","Клиенты не найдены","rd-empty"));
    else renderList(values,showConsultations);
   }
   lastRender={index:clientIndex,selected,local,global,page,showOrderActions,showLeadLinks,showConsultations,loaded};
  }
  return {draw,preview:renderClients,reset};
 }
 if(root)root.__rdCreateClientsView=createClientsView;
 if(typeof module!=="undefined"&&module.exports)module.exports={buildClientIndex,matchClient,summarizeConfirmedOrders};
})(typeof window!=="undefined"?window:null);
