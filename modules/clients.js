"use strict";
(function(root){
 function createClientsView({section,title,makeNode,getOrders,isActive,getSearch,normalizePhone,
   canOpenOrder,openForm,setHeader,focusHeaderBack,verticalScrollPosition,restoreVerticalScroll,
   customerAmount,dateLong,cash}){
  const textNode=(tag,text,className)=>makeNode(tag,className||"",text);
  const clientsToolbar=makeNode("div","rd-toolbar");
  const clientsInput=makeNode("input","rd-inline-search");clientsInput.id="rdClientSearch";clientsInput.type="search";clientsInput.placeholder="Найти клиента или телефон";clientsInput.setAttribute("aria-label","Поиск клиентов");
  clientsInput.addEventListener("input",()=>{selectedClientKey=null;draw()});
  clientsToolbar.id="rdClientToolbar";clientsToolbar.append(clientsInput);section.append(clientsToolbar);
  const clientsList=makeNode("div","rd-client-list");clientsList.id="rdClientsList";
  clientsList.tabIndex=-1;
  section.append(clientsList);
  const clientHistory=makeNode("section","rd-panel rd-client-history");clientHistory.id="rdClientHistory";clientHistory.hidden=true;section.append(clientHistory);
  let clientOrders=null,clientGroups=null,lastClientRender=null,clientListScroll=0,selectedClientKey=null;
  function indexClients(){
   const orders=getOrders();
   if(orders===clientOrders&&clientGroups)return clientGroups;
   const groups=new Map();
   for(const o of orders){
    const clientName=String(o.name||"").trim().toLocaleLowerCase("ru");
    const phoneKey=normalizePhone(o.phone);
    // A phone can be shared by family members: do not merge different names by phone alone.
    const key=(phoneKey?"phone:"+phoneKey+"|":"")+"name:"+clientName;
    if(!groups.has(key))groups.set(key,{
     key,name:o.name,phone:o.phone,items:[],last:"",
     search:(o.name+" "+o.phone).toLocaleLowerCase("ru"),phoneKey:phoneKey||String(o.phone||"").replace(/\D/g,"")
    });
    const item=groups.get(key);item.items.push(o);if((o.date||"")>item.last)item.last=o.date;
   }
   clientOrders=orders;
   clientGroups={groups,suggested:[...groups.values()].sort((a,b)=>b.last.localeCompare(a.last)||a.name.localeCompare(b.name,"ru"))};
   return clientGroups;
  }
  function reset(){
   clientOrders=null;clientGroups=null;lastClientRender=null;selectedClientKey=null;clientListScroll=0;
   clientsInput.value="";
   clientsList.replaceChildren();
   clientHistory.replaceChildren();
  }
  function closeClientHistory(){
   selectedClientKey=null;
   draw();
   restoreVerticalScroll(clientListScroll);
   clientsList.focus({preventScroll:true});
  }
  function draw(){
   if(!isActive())return;
   const list=clientsList,history=clientHistory,toolbar=clientsToolbar;
   const index=indexClients(),selected=index.groups.get(selectedClientKey);
   if(selected)setHeader(selected.name||"История клиента",closeClientHistory,"Назад к клиентам");
   else setHeader(title);
   const local=clientsInput.value.toLocaleLowerCase("ru").trim(),global=getSearch();
   const showOrderActions=canOpenOrder();
   if(lastClientRender?.index===index&&lastClientRender.selected===selected&&
      lastClientRender.local===local&&lastClientRender.global===global&&
      lastClientRender.showOrderActions===showOrderActions)return;
   lastClientRender={index,selected,local,global,showOrderActions};
   list.replaceChildren();history.replaceChildren();
   if(selected){
    list.hidden=true;toolbar.hidden=true;history.hidden=false;
    history.setAttribute("aria-label","История заказов клиента");
    history.append(textNode("p",(selected.phone||"Телефон не указан")+" · "+selected.items.length+" заказ(ов)","rd-muted"));
    const entries=[...selected.items].sort((a,b)=>String(b.date||b.createdAt||"").localeCompare(String(a.date||a.createdAt||""))||
      String(b.time||"").localeCompare(String(a.time||"")));
    for(const o of entries){
     const card=makeNode("article","rd-history-row");
     const total=customerAmount(o);
     card.append(textNode("strong",(o.date?dateLong(o.date):"Без даты")+(o.time?" · "+o.time:"")),
       textNode("span",(o.status||"Записан")+(o.master?" · "+o.master:"")),
       textNode("span",o.address||"Адрес не указан"),
       textNode("span",(total===null?"Стоимость не указана":cash(total))+" · "+(o.paid?"Оплачено":"Не оплачено")));
     if(showOrderActions){
      const btn=makeNode("button","secondary","Открыть заявку");btn.type="button";btn.addEventListener("click",()=>openForm(o.id));card.append(btn);
     }
     history.append(card);
    }
    return;
   }
   history.hidden=true;toolbar.hidden=false;list.hidden=false;
   const digits=/^[\d+()\s-]+$/.test(local)?normalizePhone(local)||local.replace(/\D/g,""):"";
   const values=index.suggested.filter(item=>
    (item.search.includes(local)||digits&&item.phoneKey.includes(digits))&&item.search.includes(global));
   if(!values.length){list.append(textNode("div","Клиенты не найдены","rd-empty"));return}
   for(const g of values.slice(0,150)){
    const card=makeNode("article","rd-client");
    card.append(textNode("strong",g.name||"Без имени"),textNode("span",g.phone||"Телефон не указан"),
     textNode("span","Заказов: "+g.items.length+" · Последняя запись: "+(g.last?dateLong(g.last):"—")));
    const btn=makeNode("button","","Вся история клиента");btn.type="button";
    btn.addEventListener("click",()=>{
     clientListScroll=verticalScrollPosition();
     selectedClientKey=g.key;
     draw();
     restoreVerticalScroll(0);
     focusHeaderBack();
    });card.append(btn);list.append(card);
   }
   if(values.length>150)list.append(textNode("div","Показаны первые 150 клиентов. Уточните поиск.","rd-note"));
  }
  return {draw,reset};
 }
 root.__rdCreateClientsView=createClientsView;
})(window);
