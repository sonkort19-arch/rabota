"use strict";
(function(global){
 function createDashboardView({root,makeNode,uiIcon,stats,isActive,getRole,getOrders,todayMoscow,
   parseDate,dateLong,cash,normalizePhone,customerAmount,getSlotSnapshot,findSlots,openSlots,
   bookSlot,openDashboardOrders,openAssignOrder,createOrder,createLead,openCalendar,
   isOrdersLoaded=()=>true,canOpenOrders=()=>true,canOpenLeads=()=>false,overdueOrders=()=>[],openControl}){
  const document=root.ownerDocument;
  const boxText=(tag,text,className)=>makeNode(tag,className||"",text);
  const smText=value=>String(value||"").trim();
  let analyticsOpen=false;
  function panel(icon,title,intro){
   const panel=makeNode("section","rd-panel");
   const heading=makeNode("div","rd-panel-heading");
   heading.append(uiIcon(icon),boxText("h2",title));
   panel.append(heading);
   if(intro)panel.append(boxText("div",intro,"rd-panel-intro"));
   return panel;
  }
  function rowEntry(parent,label,description,meta,action){
   const row=makeNode("div","rd-row");
   const text=makeNode("div","rd-row-main");
   text.append(boxText("strong",label),boxText("span",description));
   row.append(text,boxText("span",meta,"rd-row-meta"));
   if(canOpenOrders()){
    row.style.cursor="pointer";
    row.tabIndex=0;
    row.setAttribute("role","button");
    row.addEventListener("click",action);
    row.addEventListener("keydown",event=>{
     if(event.key!=="Enter"&&event.key!==" ")return;
     event.preventDefault();
     action();
    });
   }
   parent.append(row);
  }
  function drawChart(parent,values,month){
   // Draw the real month's orders. SVG is self-contained; no chart dependency,
   // network requests, hard-coded counts, or writes to customer/finance data.
   const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
   svg.setAttribute("viewBox","0 0 640 240");
   svg.setAttribute("role","img");
   svg.setAttribute("aria-label","Динамика заказов: количество заявок по дням выбранного месяца");
   svg.classList.add("rd-chart","rd-chart-v2");
   const mk=(tag,attrs={})=>{
    const node=document.createElementNS("http://www.w3.org/2000/svg",tag);
    for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));
    return node;
   };
   const data=values.map(n=>n===null?null:Math.max(0,Number(n)||0));
   const left=45,right=620,top=24,bottom=195;
   const step=Math.max(1,Math.ceil(Math.max(0,...data.filter(value=>value!==null))/4));
   const ceiling=step*4;
   const dx=(right-left)/Math.max(1,data.length-1);
   const points=data.flatMap((value,i)=>value===null?[]:[{
    x:left+i*dx,y:bottom-value/ceiling*(bottom-top),value,day:i+1
   }]);
   const defs=mk("defs"),grad=mk("linearGradient",{id:"rdChartGradient",x1:"0",y1:"0",x2:"0",y2:"1"});
   grad.append(
    mk("stop",{offset:"0%","stop-color":"#5976ff","stop-opacity":".32"}),
    mk("stop",{offset:"55%","stop-color":"#7da8ff","stop-opacity":".15"}),
    mk("stop",{offset:"100%","stop-color":"#b5d7ff","stop-opacity":".015"})
   );
   defs.append(grad);svg.append(defs);
   for(let i=0;i<=4;i++){
    const y=bottom-(bottom-top)*i/4;
    svg.append(mk("line",{x1:left,x2:right,y1:y,y2:y,class:"rd-chart-grid"}));
    const label=mk("text",{x:left-12,y:y+4,"text-anchor":"end",class:"rd-chart-axis rd-chart-y"});
    label.textContent=String(step*i);svg.append(label);
   }
   const shownDays=new Set([0,data.length-1]);
   for(let i=0;i<data.length;i+=Math.max(1,Math.round(data.length/6)))shownDays.add(i);
   for(const i of [...shownDays].sort((a,b)=>a-b)){
    if(i<0||i>=data.length)continue;
    const x=left+i*dx;
    if(i>0&&i<data.length-1)svg.append(mk("line",{x1:x,x2:x,y1:top,y2:bottom,class:"rd-chart-grid rd-chart-vertical"}));
    const label=mk("text",{x,y:bottom+23,"text-anchor":"middle",class:"rd-chart-axis rd-chart-x"});
    label.textContent=String(i+1);svg.append(label);
   }
   // Monotone cubic interpolation: smooth transitions without inventing negative
   // orders or overshooting the actual maximum on a sharp daily spike.
   const slope=[];
   for(let i=0;i<points.length-1;i++)slope.push((points[i+1].y-points[i].y)/dx);
   const tangent=points.map((p,i)=>{
    if(i===0)return slope[0]||0;
    if(i===points.length-1)return slope[i-1]||0;
    const a=slope[i-1],b=slope[i];
    return a*b<=0?0:2*a*b/(a+b);
   });
   let curve=points.length?"M "+points[0].x.toFixed(2)+" "+points[0].y.toFixed(2):"";
   for(let i=0;i<points.length-1;i++){
    const p=points[i],q=points[i+1],d=(q.x-p.x)/3;
    curve+=" C "+(p.x+d).toFixed(2)+" "+(p.y+tangent[i]*d).toFixed(2)+
     " "+(q.x-d).toFixed(2)+" "+(q.y-tangent[i+1]*d).toFixed(2)+
     " "+q.x.toFixed(2)+" "+q.y.toFixed(2);
   }
   if(points.length){
    svg.append(mk("path",{d:curve+" L "+points[points.length-1].x+" "+bottom+" L "+left+" "+bottom+" Z",class:"rd-chart-area"}));
    svg.append(mk("path",{d:curve,class:"rd-chart-line"}));
    if(points.length<data.length){
     const cutX=Math.min(right,points[points.length-1].x+dx/2);
     svg.append(mk("line",{x1:cutX,x2:cutX,y1:top,y2:bottom,class:"rd-chart-future-separator"}));
     const label=mk("text",{x:Math.min(right-4,cutX+8),y:top+12,class:"rd-chart-future-label","text-anchor":"start"});
     label.textContent="Будущие дни";svg.append(label);
    }
   }
   const hoverLine=mk("line",{x1:left,x2:left,y1:top,y2:bottom,class:"rd-chart-hover-line"});
   const hoverDot=mk("circle",{cx:left,cy:bottom,r:6,class:"rd-chart-hover-dot"});
   const tooltip=mk("g",{class:"rd-chart-tooltip"});
   const tipRect=mk("rect",{width:118,height:49,rx:11,ry:11,class:"rd-chart-tooltip-bg"});
   const tipDay=mk("text",{x:12,y:19,class:"rd-chart-tooltip-day"});
   const tipCount=mk("text",{x:12,y:37,class:"rd-chart-tooltip-count"});
   tooltip.append(tipRect,tipDay,tipCount);
   svg.append(hoverLine,hoverDot,tooltip);
   const showDay=index=>{
    const p=points[index];if(!p)return;
    hoverLine.setAttribute("x1",p.x);hoverLine.setAttribute("x2",p.x);
    hoverDot.setAttribute("cx",p.x);hoverDot.setAttribute("cy",p.y);
    const count=p.value;
    tipDay.textContent=p.day+" "+parseDate(month+"-01").toLocaleDateString("ru-RU",{month:"short"});
    tipCount.textContent=count+" "+(count%10===1&&count%100!==11?"заказ":count%10>=2&&count%10<=4&&(count%100<12||count%100>14)?"заказа":"заказов");
    const bx=Math.max(left,Math.min(right-118,p.x-59));
    const by=p.y<top+67?p.y+13:p.y-61;
    tooltip.setAttribute("transform","translate("+bx.toFixed(1)+" "+by.toFixed(1)+")");
   };
   // Do not leave a tooltip floating over the chart on first render.
   // It becomes visible only when the user hovers, taps or focuses a point.
   const hideChartTip=()=>{
    hoverLine.style.display="none";hoverDot.style.display="none";tooltip.style.display="none";
   };
   hideChartTip();
   svg.addEventListener("mouseleave",hideChartTip);
   svg.addEventListener("focusout",event=>{
    if(!event.relatedTarget||!svg.contains(event.relatedTarget))hideChartTip();
   });
   // Show exact daily counts on hover, focus or tap. No data is sent or saved.
   for(let i=0;i<points.length;i++){
    const p=points[i];
    if(p.value>0 || i===0 || i===points.length-1)
     svg.append(mk("circle",{cx:p.x,cy:p.y,r:p.value?3.1:2.1,class:"rd-chart-point"}));
    const hit=mk("rect",{
     x:p.x-dx/2,y:top,width:Math.max(10,dx),height:bottom-top+7,
     fill:"transparent",class:"rd-chart-hit",
     "aria-label":p.day+" число — "+p.value+" заказов"
    });
    if(p.value>0)hit.setAttribute("tabindex","0");
    const activate=()=>{
     hoverLine.style.display="";hoverDot.style.display="";tooltip.style.display="";
     showDay(i);
    };
    hit.addEventListener("mouseenter",activate);
    hit.addEventListener("focus",activate);
    hit.addEventListener("click",activate);
    svg.append(hit);
   }
   parent.append(svg);
  }
  function dashboardMetric(label,value,filter){
   const interactive=canOpenOrders();
   const metric=makeNode(interactive?"button":"div","rd-home-metric");
   if(interactive){
    metric.type="button";
    metric.setAttribute("aria-label",label+": "+value+". Показать заказы");
    metric.addEventListener("click",()=>openDashboardOrders(filter));
   }
   metric.append(boxText("strong",String(value)),boxText("span",label));
   return metric;
  }
  function dashboardAction(icon,label,action){
   const btn=makeNode("button","rd-home-action");
   btn.type="button";
   btn.append(uiIcon(icon),boxText("span",label));
   btn.addEventListener("click",action);
   return btn;
  }
  function homeSlotOptions(){
   const data=getSlotSnapshot()||{masters:[]};
   const masters=Array.isArray(data.masters)?data.masters:[];
   const primary=masters.find(name=>smText(name).toLocaleLowerCase("ru")==="рауль")||masters[0];
   const spots=primary?findSlots({masters:[primary],now:new Date(),horizon:14,limit:3}):[];
   return {primary,spots,key:JSON.stringify([primary,spots])};
  }
  function homeSlotPicker({primary,spots,key}=homeSlotOptions()){
   const section=makeNode("section","rd-home-slot-picker");
   section.dataset.options=key;
   const header=makeNode("div","rd-home-slot-heading");
   const heading=boxText("h3","Ближайшие окна");
   const all=makeNode("button","rd-home-slots-all","Подобрать свободное время");
   all.type="button";all.addEventListener("click",openSlots);
   header.append(heading,all);section.append(header);
   const note=makeNode("p","rd-home-slots-note",
     primary?"Мастер: "+primary:"Уточните исполнителя, чтобы подобрать время");
   note.setAttribute("role","status");
   section.append(note);
   if(spots.length){
     const grid=makeNode("div","rd-home-slot-grid");
     for(const spot of spots){
       const button=makeNode("button","rd-home-slot-choice");
       button.type="button";
       button.classList.add(spot.tight?"is-tight":"is-free");
       button.setAttribute("aria-label",dateLong(spot.date)+" "+spot.time+", мастер "+spot.master+
         (spot.tight?". Плотно, уточните дорогу и длительность":". Свободно по типовой оценке")+". Открыть запись");
       button.append(boxText("strong",spot.time),boxText("span",dateLong(spot.date)+(spot.tight?" · плотно":"")));
       button.addEventListener("click",async()=>{
         button.disabled=true;note.textContent="Проверяем время в CRM…";
         try{
           const applied=await bookSlot(spot);
           if(!applied)note.textContent="Расписание изменилось. Выберите актуальное время.";
         }catch(error){note.textContent="Не удалось проверить время: "+(error?.message||"ошибка сети");}
         finally{button.disabled=false;}
       });
       grid.append(button);
     }
     section.append(grid);
   }else{
     section.append(makeNode("p","rd-home-slots-empty",
       primary?"Подходящих типовых окон не найдено. Откройте календарь для уточнения.":"Список мастеров пока недоступен."));
   }
   if(spots.length)section.append(boxText("small","Перед записью перепроверим время","rd-home-slots-disclaimer"));
   return section;
  }
  function refreshSlots(){
   if(!isActive())return;
   if(root.dataset.date!==todayMoscow()){draw();return;}
   const picker=root.querySelector(".rd-home-slot-picker");
   if(!picker||picker.querySelector(".rd-home-slot-choice:disabled"))return;
   const options=homeSlotOptions();
   if(picker.dataset.options!==options.key)picker.replaceWith(homeSlotPicker(options));
  }
  function draw(){
   if(!isActive())return;
   root.replaceChildren();
   const allOrders=getOrders(),role=getRole(),loaded=isOrdersLoaded();
   const orders=allOrders.filter(order=>order.status!=="Отменён");
   const today=todayMoscow(),month=today.slice(0,7);
   root.dataset.date=today;
   const showOrderActions=canOpenOrders();
   const inProgress=orders.filter(o=>o.status==="В работе");
    const noMaster=role==="master"?[]:orders.filter(o=>!smText(o.master)&&o.status!=="Выполнен");
   const overdue=overdueOrders(orders);
   const todayCount=orders.filter(o=>o.date===today).length;
   const summary=panel("home","Оперативная сводка");
   summary.classList.add("rd-home-primary-panel");
   const metrics=makeNode("div","rd-home-metrics");
   metrics.append(
    dashboardMetric("Заказы сегодня",loaded?todayCount:"—",{date:today}),
    dashboardMetric("В работе",loaded?inProgress.length:"—",{filter:"progress"})
   );
   summary.append(metrics);root.append(summary);
   let attention=null;
   if(loaded&&(overdue.length||noMaster.length)){
    attention=panel("alert","Требуют внимания");
    attention.classList.add("rd-home-attention","rd-home-primary-panel");
    if(overdue.length)rowEntry(attention,"Просроченные заказы","Проверьте статус или перенесите выезд",
     String(overdue.length),()=>openDashboardOrders({filter:"overdue"}));
     if(noMaster.length){
     const first=[...noMaster].sort((a,b)=>
      String(a.date||"9999-12-31").localeCompare(String(b.date||"9999-12-31"))||
      String(a.time||"").localeCompare(String(b.time||"")))[0];
     const when=(first.date?dateLong(first.date):"Без даты")+
      (first.time?" · "+first.time:"")+
      (first.name?" · "+first.name:"");
     const label=showOrderActions?"Назначить"+(noMaster.length>1?" · "+noMaster.length:""):String(noMaster.length);
     rowEntry(attention,"Не назначен мастер",when,label,()=>{
       if(!openAssignOrder(first.id))openDashboardOrders({filter:"unassigned"});
      });
    }
   }
   // The owner's home is a control center; all operational actions remain in their modules.
   if(role==="owner"){
    if(attention)root.append(attention);
    const control=panel("chart","Контроль бизнеса");
    control.classList.add("rd-home-control-panel","rd-home-primary-panel");
    const rows=makeNode("div","rd-home-control-rows");
    function item(icon,title,description,action){
     const button=makeNode("button","rd-home-control-row");button.type="button";
     button.setAttribute("aria-label",title);
     const iconBox=makeNode("span","rd-home-control-icon");iconBox.append(uiIcon(icon));
     const copy=makeNode("span","rd-home-control-copy");copy.append(boxText("strong",title),boxText("span",description));
     const arrow=boxText("span","›","rd-home-control-arrow");arrow.setAttribute("aria-hidden","true");
     button.append(iconBox,copy,arrow);button.addEventListener("click",action);rows.append(button);
    }
    if(showOrderActions)item("orders","Контроль заказов","Расписание, статусы и незавершённые работы",()=>openDashboardOrders({}));
    if(canOpenLeads()&&openControl)item("leads","Контроль продаж","Заявки и напоминания",()=>openControl("leads"));
    if(openControl){
     item("wallet","Финансы","Выручка, расходы и чистая прибыль",()=>openControl("finance"));
     item("clients","Сотрудники","Команда, права и рабочие показатели",()=>openControl("staff"));
    }
    if(rows.children.length){control.append(rows);root.append(control);}
    return;
   }
   const nowMoscow=new Date().toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",hour12:false,timeZone:"Europe/Moscow"});
   const future=orders.filter(o=>o.status!=="Выполнен"&&o.date&&
     (o.date>today||(o.date===today&&(o.time||"23:59")>=nowMoscow)))
     .sort((a,b)=>String(a.date+" "+(a.time||"")).localeCompare(String(b.date+" "+(b.time||""))));
   const upcoming=makeNode("div","rd-home-upcoming");
   upcoming.append(boxText("h3","Ближайший выезд"));
   if(future.length){
    const next=future[0];
    const shortDate=dateLong(next.date)+(next.master?" · "+next.master:"");
    rowEntry(upcoming,next.name||"Клиент",shortDate,next.time||"—",
     ()=>openDashboardOrders({orderId:next.id}));
   }else upcoming.append(boxText("p",loaded?"Ближайших выездов нет":"Расписание ещё загружается","rd-empty"));
   summary.append(upcoming);
   if(attention)root.append(attention);
   const showCreateOrder=showOrderActions&&typeof createOrder==="function";
   const showCreateLead=canOpenLeads()&&typeof createLead==="function";
   const showPicker=showOrderActions&&typeof openSlots==="function";
   const showCalendar=showOrderActions&&!showPicker&&typeof openCalendar==="function";
   if(showCreateOrder||showCreateLead||showPicker||showCalendar){
    const shortcuts=panel("plus","Быстрые действия");
    shortcuts.classList.add("rd-home-shortcuts","rd-home-primary-panel");
    const actions=makeNode("div","rd-home-actions");
    if(showCreateOrder)actions.append(dashboardAction("orders","Создать заказ",createOrder));
    if(showCreateLead)actions.append(dashboardAction("leads","Создать лид",createLead));
    if(showCalendar)actions.append(dashboardAction("calendar","Календарь",openCalendar));
    if(actions.children.length)shortcuts.append(actions);
    if(showPicker)shortcuts.append(homeSlotPicker());
    root.append(shortcuts);
   }
   // Managers retain their existing operational history without gaining access to owner reports.
   if(!loaded||role!=="manager"||!showOrderActions)return;
   const thisMonth=orders.filter(o=>o.date?.startsWith(month));
   const paid=thisMonth.filter(o=>o.paid).map(customerAmount).filter(amount=>amount!==null);
   const paidTotal=paid.reduce((cents,amount)=>cents+Math.round(amount*100),0)/100;
   const paidSummary=makeNode("div","rd-home-paid-summary");
   paidSummary.append(
    boxText("span","Стоимость оплаченных заказов за месяц","rd-home-paid-label"),
    boxText("strong",cash(paidTotal),"rd-home-paid-total"),
    boxText("small","По дате визита","rd-home-paid-hint")
   );
   root.append(paidSummary);
   const details=document.createElement("details");
   details.className="rd-home-analytics";
   details.open=analyticsOpen;
   const toggle=makeNode("summary","rd-home-analytics-toggle","Аналитика и история");
   details.append(toggle);
   let rendered=false;
   const renderWhenOpen=()=>{
    if(!details.open||rendered)return;
    rendered=true;
    drawAnalytics(details,allOrders,thisMonth,today,month);
   };
   renderWhenOpen();
   details.addEventListener("toggle",()=>{
    if(details.parentNode!==root)return;
    analyticsOpen=details.open;
    renderWhenOpen();
   });
   root.append(details);
  }
  function latestOrders(orders){
   const latest=[];
   for(const order of orders){
    const createdAt=String(order.createdAt||"");
    // Keep the input order for equal timestamps, as the original stable sort did.
    const earlier=latest.findIndex(item=>createdAt.localeCompare(item.createdAt)>0);
    if(earlier===-1){
     if(latest.length<5)latest.push({order,createdAt});
    }else{
     latest.splice(earlier,0,{order,createdAt});
     if(latest.length>5)latest.pop();
    }
   }
   return latest.map(item=>item.order);
  }
  function drawAnalytics(details,allOrders,thisMonth,today,month){
   const customers=new Set(thisMonth.map(o=>normalizePhone(o.phone)||String(o.name||"").toLocaleLowerCase("ru")).filter(Boolean));
   const completed=thisMonth.filter(o=>o.status==="Выполнен");
   const analytics=makeNode("div","rd-home-analytics-content");
   stats(analytics,[
    {label:"Клиенты за месяц",value:String(customers.size),hint:"Уникальные контакты"},
    {label:"Выполнено за месяц",value:String(completed.length),hint:"По дате визита"}
   ]);
   const chart=panel("chart","Динамика заказов","Записи по дням месяца (МСК), будущие дни не учитываются");
   const badge=boxText("span",parseDate(month+"-01").toLocaleDateString("ru-RU",{month:"long",year:"numeric"}),"rd-chart-month");
   chart.querySelector(".rd-panel-heading").append(badge);
   const start=parseDate(month+"-01");
   const days=new Date(start.getFullYear(),start.getMonth()+1,0).getDate();
   const countByDay=new Map();
   for(const order of thisMonth)countByDay.set(order.date,(countByDay.get(order.date)||0)+1);
   const series=Array.from({length:days},(_,i)=>{
    const date=month+"-"+String(i+1).padStart(2,"0");
    return date>today?null:countByDay.get(date)||0;
   });
   drawChart(chart,series,month);
   analytics.append(chart);
   const latest=panel("orders","Последние заказы");
   const recent=latestOrders(allOrders);
   if(!recent.length)latest.append(boxText("div","Заказов пока нет","rd-empty"));
   recent.forEach(o=>{
    const amount=customerAmount(o);
    rowEntry(latest,o.name||"Клиент",(o.date?dateLong(o.date):"Без даты")+(o.master?" · "+o.master:""),
     amount===null?"—":cash(amount),()=>openDashboardOrders({orderId:o.id}));
   });
   analytics.append(latest);
   details.append(analytics);
  }

  function reset(){
   analyticsOpen=false;
   root.replaceChildren();
   delete root.dataset.date;
  }
  return {draw,refreshSlots,reset};
 }
 if(global)global.__rdCreateDashboardView=createDashboardView;
 if(typeof module!=="undefined"&&module.exports)module.exports={createDashboardView};
})(typeof window!=="undefined"?window:null);
