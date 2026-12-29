"use strict";
(function(root){
 const clean=value=>String(value??"").trim().replace(/\s+/gu," ");
 // Russian uses the default Unicode lowercase mapping. Avoid resolving a
 // locale three times per order and once again for every typed character.
 const normalize=value=>clean(value).toLowerCase();
 const orderKey=order=>String(order.date||order.createdAt||"")+" "+String(order.time||"");
 const compareOrders=(a,b)=>orderKey(b).localeCompare(orderKey(a));
 const compareClients=(a,b)=>b.last.localeCompare(a.last)||a.name.localeCompare(b.name,"ru");
 const pageSize=60;

 // One projection for foreground reads and idle preparation. Yield after
 // bounded batches so a large archive need not block an incoming gesture.
 function* projectClients(orders,normalizePhone){
  const groups=new Map(),seenOrders=new Set();
  let batch=0;
  for(const order of orders){
   if(++batch%128===0)yield;
   if(seenOrders.has(order.id))continue;
   seenOrders.add(order.id);
   const name=normalize(order.name),address=normalize(order.address),phone=normalizePhone(order.phone);
   // Names and addresses distinguish households sharing a phone. An order with
   // insufficient identity stays separate so its history is never misattributed.
   const identity=phone&&name?["phone",phone,name]:phone&&address?["phone-address",phone,address]:
     name&&address?["address",name,address]:["order",order.id];
   const key=JSON.stringify(identity);
   if(!groups.has(key))groups.set(key,{key,items:[],last:"",hasPhone:Boolean(phone),phones:[],search:[]});
   const group=groups.get(key);
   group.items.push(order);
   const digits=String(order.phone||"").replace(/\D/g,"");
   if(phone)group.phones.push(phone);
   if(digits&&digits!==phone)group.phones.push(digits);
   group.search.push([name,normalize(order.phone),address].filter(Boolean).join(" "));
   if((order.date||"")>group.last)group.last=order.date;
  }
  for(const group of groups.values()){
   if(++batch%128===0)yield;
   if(group.items.length===1){
    const [order]=group.items;
    group.name=clean(order.name);
    group.phone=clean(order.phone);
    group.address=clean(order.address);
    continue;
   }
   group.items.sort(compareOrders);
   group.name=clean(group.items.find(order=>clean(order.name))?.name);
   group.phone=clean(group.items.find(order=>clean(order.phone))?.phone);
   group.address=clean(group.items.find(order=>clean(order.address))?.address);
   group.phones=[...new Set(group.phones)];
   group.search=[...new Set(group.search)];
  }
  return {groups,suggested:[...groups.values()].sort(compareClients)};
 }
 function buildClientIndex(orders,normalizePhone){
  const projection=projectClients(orders,normalizePhone);
  let result;
  do{result=projection.next();}while(!result.done);
  return result.value;
 }
 // Immutable snapshots share unchanged rows. Rebuild only one customer's
 // visits for an ordinary edit. Membership changes use the full projection.
 function updateClientIndex(orders,previous,index,normalizePhone){
  const rebuild=()=>buildClientIndex(orders,normalizePhone);
  if(!index||previous?.length!==orders.length)return rebuild();
  let edited;
  for(let i=0;i<orders.length;i++){
   if(orders[i]===previous[i])continue;
   if(edited||orders[i].id!==previous[i].id)return rebuild();
   edited=previous[i];
  }
  if(!edited)return index;
  const key=buildClientIndex([edited],normalizePhone).suggested[0].key;
  const old=index.groups.get(key);
  if(!old?.items.includes(edited))return rebuild();
  // Read in original order so duplicate IDs and visits tied on time retain
  // the same precedence as in a fresh build.
  const ids=new Set(old.items.map(item=>item.id));
  const changed=buildClientIndex(orders.filter(item=>ids.has(item.id)),normalizePhone);
  const current=changed.groups.get(key);
  if(!current||changed.groups.size!==1)return rebuild();
  const groups=new Map(index.groups).set(key,current);
  const suggested=current.last===old.last&&current.name===old.name?
    index.suggested.map(item=>item===old?current:item):[...groups.values()].sort(compareClients);
  return {groups,suggested};
 }
 function clientMatcher(query,normalizePhone){
  const term=normalize(query);
  if(!term)return null;
  const containsText=contact=>contact.includes(term);
  const digits=/^[+\d\s()-]+$/.test(term)?term.replace(/\D/g,""):"";
  if(!digits)return group=>group.search.some(containsText);
  const phone=normalizePhone(digits);
  const containsPhone=number=>number.includes(digits)||phone===number;
  return group=>group.search.some(containsText)||group.phones.some(containsPhone);
 }
 function matchClient(group,query,normalizePhone){
  return clientMatcher(query,normalizePhone)?.(group)??true;
 }
 function filterClients(groups,{local,global,today,...filters},normalizePhone){
  const localMatch=clientMatcher(local,normalizePhone),globalMatch=clientMatcher(global,normalizePhone);
  const filtered=filters.quick!=="all"||filters.withPhone||filters.count!=="any";
  if(!filtered&&!localMatch&&!globalMatch)return groups;
  const since=today&&recentStart(today);
  return groups.filter(group=>(!filtered||matchesFilters(group,filters,today,since))&&
    (!localMatch||localMatch(group))&&(!globalMatch||globalMatch(group)));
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

 // Appointment dates are ISO calendar days. Include today and the preceding
 // 29 Moscow days, even if a later visit is already booked.
 function recentStart(today){
  const day=new Date(today+"T00:00:00Z");
  day.setUTCDate(day.getUTCDate()-29);
  return day.toISOString().slice(0,10);
 }
 function matchesFilters(group,{quick,count,withPhone},today,since){
  if(withPhone&&!group.hasPhone)return false;
  if(count==="one"&&group.items.length!==1||count==="repeat"&&group.items.length<2)return false;
  if(quick==="address")return Boolean(group.address);
  if(quick==="recent")return group.items.some(order=>order.date>=since&&order.date<=today);
  return true;
 }

 function createClientsView({section,title,makeNode,uiIcon,todayMoscow,getOrders,hasLoadedOrders,isActive,getSearch,normalizePhone,
   canOpenOrder,openOrder,setHeader,focusHeaderBack,verticalScrollPosition,restoreVerticalScroll,
   customerAmount,dateLong,cash}){
  const textNode=(tag,content,className="")=>makeNode(tag,className,content);
  const button=(label,action,className="secondary")=>{
   const result=textNode("button",label,className);
   result.type="button";
   result.addEventListener("click",action);
   return result;
  };
  const clientsToolbar=makeNode("div");
  clientsToolbar.id="rdClientToolbar";
  const clientsInput=makeNode("input");
  clientsInput.id="rdClientSearch";clientsInput.type="search";
  clientsInput.placeholder="Имя, телефон или адрес";
  clientsInput.setAttribute("aria-label","Поиск клиентов");
  clientsInput.addEventListener("input",()=>{
   selectedClientKey=null;page=0;draw();
  });
  const search=makeNode("label","rd-client-search");
  search.append(uiIcon("search"),clientsInput);
  const filters=makeNode("div","rd-client-filters");
  filters.setAttribute("role","group");
  filters.setAttribute("aria-label","Фильтры клиентов");
  let quick="all";
  const choices=new Map();
  for(const [key,label,icon] of [["all","Все","tick"],["recent","Недавние","clock"],["address","С адресом","pin"]]){
   const choice=button(label,()=>{
    quick=key;
    if(key==="all")clearExtra();
    updateFilters();
   },"rd-client-filter");
   choice.prepend(uiIcon(icon));
   if(key==="recent")choice.title="Запись за последние 30 дней";
   choices.set(key,choice);
   filters.append(choice);
  }
  const extra=makeNode("div","rd-client-extra");
  extra.id="rdClientExtra";extra.hidden=true;
  const more=button("",()=>toggleExtra(extra.hidden),"rd-client-filter rd-client-more");
  more.append(uiIcon("sliders"));
  more.setAttribute("aria-label","Дополнительные фильтры");
  more.setAttribute("aria-controls",extra.id);
  more.setAttribute("aria-expanded","false");
  const count=makeNode("select");
  count.setAttribute("aria-label","Количество заказов");
  for(const [value,label] of [["any","Любое число заказов"],["one","Один заказ"],["repeat","Два заказа и больше"]]){
   const option=textNode("option",label);option.value=value;count.append(option);
  }
  const withPhone=makeNode("input");withPhone.type="checkbox";
  const phoneLabel=makeNode("label");
  phoneLabel.append(withPhone,"Есть телефон");
  for(const input of [count,withPhone])input.addEventListener("change",updateFilters);
  const resetExtra=button("Сбросить",()=>{clearExtra();updateFilters()});
  extra.append(count,phoneLabel,resetExtra);
  extra.addEventListener("keydown",event=>{
   if(event.key==="Escape"){toggleExtra(false);more.focus()}
  });
  const summary=makeNode("p","rd-client-summary");
  summary.setAttribute("role","status");
  function toggleExtra(open){
   extra.hidden=!open;
   more.setAttribute("aria-expanded",String(open));
  }
  function clearExtra(){count.value="any";withPhone.checked=false}
  function updateFilters(){page=0;draw()}
  clientsToolbar.append(search,more,filters,extra,summary);
  const clientsList=makeNode("div","rd-client-list");
  clientsList.id="rdClientsList";clientsList.tabIndex=-1;
  const pager=makeNode("nav","rd-toolbar rd-client-pages");
  pager.hidden=true;pager.setAttribute("aria-label","Страницы клиентов");
  const clientHistory=makeNode("section","rd-panel rd-client-history");
  clientHistory.id="rdClientHistory";clientHistory.hidden=true;
  section.append(clientsToolbar,clientsList,pager,clientHistory);
  let clientOrders=null,clientIndex=null,lastRender=null,clientListScroll=0,selectedClientKey=null,page=0;

  function reset(){
   clientOrders=null;clientIndex=null;lastRender=null;selectedClientKey=null;clientListScroll=0;page=0;
   clientsInput.value="";
   quick="all";clearExtra();toggleExtra(false);summary.textContent="";
   clientsList.replaceChildren();pager.replaceChildren();clientHistory.replaceChildren();
  }
  function closeClientHistory(){
   selectedClientKey=null;
   draw();
   restoreVerticalScroll(clientListScroll);
   clientsList.focus({preventScroll:true});
  }
  function renderHistory(client,showOrderActions){
   clientHistory.setAttribute("aria-label","История заказов клиента");
   clientHistory.append(textNode("p",client.phone||"Телефон не указан","rd-muted"),
     textNode("p",client.address||"Адрес не указан","rd-muted"));
   const summary=summarizeConfirmedOrders(client.items,customerAmount);
   const total=summary.count&&summary.missing===summary.count?"сумма не указана":cash(summary.sum);
   clientHistory.append(textNode("p","Выполненные и оплаченные заказы · "+total,"rd-client-total"));
   if(summary.missing)clientHistory.append(textNode("p","Стоимость указана в "+(summary.count-summary.missing)+" из "+summary.count+" заказов.","rd-muted"));
   clientHistory.append(textNode("h2","История заказов · "+client.items.length));
   for(const order of client.items){
    const card=makeNode("article","rd-history-row");
    const amount=customerAmount(order);
    const payment=root.__rdOrderServices.isFreeDiagnostic(order)?"Оплата не требуется":
      order.paid?(order.status==="Отменён"?"Оплата в истории":"Оплачено"):"Не оплачено";
    card.append(textNode("strong",[order.referenceCode,order.date?dateLong(order.date):"Без даты",order.time].filter(Boolean).join(" · ")),
      textNode("span",[root.__rdOrderServices.label(order),order.status||"Записан",order.master].filter(Boolean).join(" · ")),
      root.__rdOrderSource(textNode("span",order.address||"Адрес не указан"),order),
      textNode("span",(amount===null?"Стоимость не указана":cash(amount))+" · "+payment));
    if(showOrderActions)card.append(button("Открыть заявку",event=>{
     if(canOpenOrder())openOrder(order,event.currentTarget);
    }));
    root.__rdPortraits?.card(card,order.id);
    clientHistory.append(card);
   }
  }
  function detail(icon,label,value){
   const line=makeNode("span","rd-client-detail");
   line.append(uiIcon(icon),textNode("span",label));
   if(value!=null)line.lastChild.append(" ",textNode("b",value));
   return line;
  }
  function openHistory(key){
   return ()=>{
    clientListScroll=verticalScrollPosition();
    selectedClientKey=key;
    draw();
    restoreVerticalScroll(0);
    focusHeaderBack();
   };
  }
  function clientCard(group,showHistory){
    const card=makeNode("article","rd-client");
    const avatar=makeNode("span","rd-client-avatar");
    avatar.append(uiIcon("clients"));
    const history=button("История",openHistory(group.key),"rd-client-open");
    history.prepend(uiIcon("history"));history.append(uiIcon("chevron"));
    card.append(avatar,textNode("strong",group.name||"Без имени"),...(showHistory?[history]:[]),
      detail("phone",group.phone||"Телефон не указан"));
    if(group.address)card.append(detail("pin",group.address));
    const footer=makeNode("footer");
    footer.append(detail("bag","Заказов:",group.items.length),
      detail("calendar","Последняя запись:",group.last?dateLong(group.last):"—"));
    card.append(footer);
    return card;
  }
  function renderList(values,showHistory){
   // Keep at most one page. History handlers resolve the key against the
   // current index, never a captured order from a previous snapshot.
   const cards=new Map();
   const nodes=new Set();
   for(const group of values.slice(page*pageSize,(page+1)*pageSize)){
    const old=lastRender?.showHistory===showHistory&&lastRender.cards?.get(group.key);
    const same=old&&old.name===group.name&&old.phone===group.phone&&old.address===group.address&&
      old.last===group.last&&old.count===group.items.length;
    const row=same?old:{name:group.name,phone:group.phone,address:group.address,last:group.last,
      count:group.items.length,node:clientCard(group,showHistory)};
    cards.set(group.key,row);
    nodes.add(row.node);
   }
   for(const child of [...clientsList.children])if(!nodes.has(child))child.remove();
   let before=clientsList.firstElementChild;
   for(const node of nodes){
    if(node!==before)clientsList.insertBefore(node,before);
    else before=before.nextElementSibling;
   }
   const pages=Math.ceil(values.length/pageSize);
   if(pages<2)return cards;
   const change=offset=>{
    page+=offset;draw();
    clientsList.scrollIntoView({block:"start"});
    clientsList.focus({preventScroll:true});
   };
   const previous=button("Назад",()=>change(-1)),next=button("Далее",()=>change(1));
   previous.disabled=page===0;next.disabled=page===pages-1;
   pager.append(previous,textNode("span","Страница "+(page+1)+" из "+pages,"rd-muted"),next);
   pager.hidden=false;
   return cards;
  }
  function draw(){
   if(isActive())renderClients();
  }
  function getClientIndex(){
   const orders=getOrders();
   if(orders!==clientOrders||!clientIndex){
    clientIndex=updateClientIndex(orders,clientOrders,clientIndex,normalizePhone);
    clientOrders=orders;
   }
   return clientIndex;
  }
  const historyAllowed=()=>root?.__rdCan?.("clients.history",true)!==false;
  function canPreview(){
   return Boolean(lastRender?.index===clientIndex&&clientOrders===getOrders()&&lastRender.loaded===hasLoadedOrders()&&
    lastRender.showHistory===historyAllowed()&&lastRender.showOrderActions===canOpenOrder()&&
    !lastRender.global&&(quick!=="recent"||lastRender.today===todayMoscow()));
  }
  function* prepare(){
   if(!section.hidden||!hasLoadedOrders()||selectedClientKey||canPreview())return;
   const orders=getOrders();
   if(clientOrders!==orders){
    const index=yield* projectClients(orders,normalizePhone);
    if(orders!==getOrders()||!section.hidden)return;
    clientOrders=orders;
    clientIndex=index;
    yield;
   }
   if(section.hidden&&orders===getOrders())renderClients(true);
  }
  function renderClients(preview=false){
   const showHistory=historyAllowed();
   const selected=getClientIndex().groups.get(showHistory?selectedClientKey:null);
   if(!preview){
    if(selected)setHeader(selected.name||"Карточка клиента",closeClientHistory,"Назад к клиентам");
    else setHeader(title);
   }
   const local=clientsInput.value,global=preview?"":getSearch(),showOrderActions=canOpenOrder();
   const loaded=hasLoadedOrders();
   const filtersState={quick,count:count.value,withPhone:withPhone.checked};
   const today=quick==="recent"?todayMoscow():"";
   const hasExtra=count.value!=="any"||withPhone.checked;
   const sameFilter=lastRender?.index===clientIndex&&lastRender.local===local&&lastRender.global===global&&
     lastRender.today===today&&lastRender.quick===quick&&lastRender.count===count.value&&lastRender.withPhone===withPhone.checked;
   if(sameFilter&&lastRender.selected===selected&&lastRender.page===page&&lastRender.loaded===loaded&&
      lastRender.showOrderActions===showOrderActions&&lastRender.showHistory===showHistory)return;
   let values,cards;
   clientHistory.replaceChildren();pager.replaceChildren();pager.hidden=true;
   clientsList.hidden=clientsToolbar.hidden=Boolean(selected);clientHistory.hidden=!selected;
   for(const [key,choice] of choices)choice.setAttribute("aria-pressed",String(key===quick&&(key!=="all"||!hasExtra)));
   more.classList.toggle("is-filtered",hasExtra);
   summary.textContent="";
   if(selected){
    clientsList.replaceChildren();
    renderHistory(selected,showOrderActions);
   }else if(!loaded)clientsList.replaceChildren(textNode("p","Клиентская база пока недоступна.","rd-empty"));
   else{
    values=sameFilter&&lastRender.values||filterClients(clientIndex.suggested,{local,global,today,...filtersState},normalizePhone);
    const applied=[];
    if(today)applied.push("За 30 дней");
    if(count.value!=="any")applied.push(count.selectedOptions[0].textContent);
    if(withPhone.checked)applied.push("Есть телефон");
    if(local||global||applied.length)summary.append([...applied,"Найдено "+values.length].join(" · ")+" · ");
    const total=textNode("span","("+clientIndex.groups.size+")");
    total.id="rdClientCount";
    summary.append("Все клиенты ",total);
    page=Math.min(page,Math.max(0,Math.ceil(values.length/pageSize)-1));
    if(!values.length)clientsList.replaceChildren(textNode("div","Клиенты не найдены","rd-empty"));
    else cards=renderList(values,showHistory);
   }
   lastRender={index:clientIndex,selected,local,global,page,showOrderActions,showHistory,loaded,today,values,cards,...filtersState};
  }
  return {draw,canPreview,prepare,reset};
 }
 if(root)root.__rdCreateClientsView=createClientsView;
 if(typeof module!=="undefined"&&module.exports)module.exports={buildClientIndex,updateClientIndex,matchClient,filterClients,summarizeConfirmedOrders,recentStart,matchesFilters};
})(typeof window!=="undefined"?window:null);
