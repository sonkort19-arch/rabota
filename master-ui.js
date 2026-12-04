/* CRM «Работа», stage 6: master (Raul) schedule UI.
 * Extracted with the same rendering, order filtering and event semantics.
 * Modal, payment actions, Supabase RPC and master CSS remain in index.html.
 */
"use strict";
(function(root){
  // Existing owner date heading, also used by the master's grouped schedule.
  const dayFormatter=new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",timeZone:"UTC"});
  function formatDay(value,today){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return "Без даты";
    const d=new Date(value+"T12:00:00Z");
    if(!Number.isFinite(+d))return "Без даты";
    const day=dayFormatter.format(d);
    return value===today?"Сегодня · "+day:day.charAt(0).toLocaleUpperCase("ru-RU")+day.slice(1);
  }
  function makeOrderDayHeading(make,date,today,countText){
    const group=make("div","owner-day-heading");
    group.append(make("strong","owner-day-label",formatDay(date,today)),
      make("small","owner-day-count",countText));
    return group;
  }
  if(root)root.__rdMakeOrderDayHeading=makeOrderDayHeading;
  // The existing owner's collapsed order group, used for both status groups.
  function makeOrderGroup(make,{label,rows,id,open,onToggle,createCard,ariaLabel="",eager=false,cancelled=false}){
    const section=make("section","ow-order-group"+(cancelled?" ow-cancelled":""));
    if(ariaLabel)section.setAttribute("aria-label",ariaLabel);
    const toggle=make("button","ow-order-group-toggle"+(cancelled?" ow-cancelled-toggle":""),label+" · "+rows.length);
    toggle.type="button";
    const list=make("div","ow-order-group-body"+(cancelled?" ow-cancelled-body":""));
    list.id=id;list.hidden=!open;
    toggle.setAttribute("aria-controls",id);
    toggle.setAttribute("aria-expanded",String(!list.hidden));
    const fill=()=>{if(!list.children.length)rows.forEach(order=>list.append(createCard(order)));};
    if(eager||open)fill();
    toggle.addEventListener("click",()=>{
      if(list.hidden)fill();
      list.hidden=!list.hidden;
      toggle.setAttribute("aria-expanded",String(!list.hidden));
      onToggle(!list.hidden);
    });
    section.append(toggle,list);return section;
  }
  if(root)root.__rdMakeOrderGroup=makeOrderGroup;
  function createMasterUI(deps){
    if(!deps||typeof deps.make!=="function"||
      typeof deps.getOrders!=="function"||
      typeof deps.getCurrentRole!=="function"||
      typeof deps.getCurrentTab!=="function"||
      typeof deps.openMasterOrderDialog!=="function"||
      typeof deps.makeOrderCard!=="function"||
      !deps.doc||!deps.ordersNode)throw new TypeError("Нет зависимостей интерфейса мастера");
    const DateImpl=deps.DateImpl||Date; // deterministic tests; production uses native Date
    const {make,parseDate,formatDate,getOrders,
      getCurrentRole,getCurrentTab,doc,ordersNode,
      openMasterOrderDialog,makeOrderCard}=deps;

function masterDayLabel(day) {
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return "Без даты";
      const label=parseDate(day).toLocaleDateString("ru-RU",{weekday:"long",day:"numeric",month:"long"});
      return label.charAt(0).toUpperCase()+label.slice(1);
    }

    // Сравниваем даты и время записей по часовому поясу Владикавказа (Москва).
    function masterClock() {
      const parts=new Intl.DateTimeFormat("en-GB",{
        timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit",
        hour:"2-digit",minute:"2-digit",hourCycle:"h23"
      }).formatToParts(new DateImpl());
      const part=type=>parts.find(item=>item.type===type)?.value||"00";
      return {date:part("year")+"-"+part("month")+"-"+part("day"),
        minutes:Number(part("hour"))*60+Number(part("minute"))};
    }
    function masterTimeMinutes(value) {
      const match=/^([01]\d|2[0-3]):([0-5]\d)/.exec(String(value||""));
      return match?Number(match[1])*60+Number(match[2]):-1;
    }
    function masterWorkingOrders() {
      return getOrders().filter(o=>o.status!=="Выполнен"&&o.status!=="Отменён");
    }
    function masterScheduleSort(a,b,today,minutes=-1) {
      // Ближайшие предстоящие выезды первыми; прошедшие и закрытые — ниже.
      const orderRank=o=>{
        if(!o.date)return 4;
        if(o.status==="Выполнен"||o.status==="Отменён")return 3;
        if(o.date<today)return 2;
        const start=masterTimeMinutes(o.time);
        if(o.date===today&&minutes>=0&&start>=0&&start<minutes)return 1;
        return 0;
      };
      const rankA=orderRank(a),rankB=orderRank(b);
      const dateDiff=String(a.date||"").localeCompare(String(b.date||""));
      const timeValue=o=>{
        const time=masterTimeMinutes(o.time);
        return time<0?1440:time;
      };
      const direction=rankA===0?1:-1;
      return rankA-rankB||direction*dateDiff||
        direction*(timeValue(a)-timeValue(b));
    }
    function masterOrderCount(n) {
      const ending=n%10,group=n%100;
      return n+" "+(group>=11&&group<=14?"заказов":ending===1?"заказ":ending>=2&&ending<=4?"заказа":"заказов");
    }
    // Completed orders are visible by default on each selected day.
    // A manual collapse survives refreshes, but changing the day opens its history.
    let completedDayDate=null,completedOpenDate=null;
    let masterOverviewSignature="";
    function masterOrdersToReview(rows=masterWorkingOrders()){
      const now=masterClock();
      return rows.filter(o=>o.status==="Записан"&&
        (o.date<now.date||(o.date===now.date&&masterTimeMinutes(o.time)>=0&&
          masterTimeMinutes(o.time)<now.minutes)));
    }
    function renderMasterOverview(rows) {
      const root=doc.getElementById("masterTodaySummary");
      if(getCurrentRole()!=="master"||getCurrentTab()!=="calendar"){
        root.hidden=true;masterOverviewSignature="";return;
      }
      const now=masterClock();
      const schedule=rows.filter(o=>o.status==="Записан"&&
        (o.date>now.date||(o.date===now.date&&masterTimeMinutes(o.time)>=now.minutes)))
        .sort((a,b)=>masterScheduleSort(a,b,now.date));
      const next=schedule[0];
      if(!next){
        root.hidden=true;root.replaceChildren();masterOverviewSignature="";
        return;
      }
      // Include today's Moscow date so "Сегодня" refreshes across midnight,
      // even if the next booking itself has not changed.
      const signature=JSON.stringify([next.id,next.date,next.time,next.name,now.date,next.updatedAt||""]);
      if(!root.hidden&&signature===masterOverviewSignature)return;
      masterOverviewSignature=signature;
      root.hidden=false;root.replaceChildren();
      const when=(next.date===now.date?"Сегодня":formatDate(next.date))+
        " · "+(next.time||"Без времени")+" · "+(next.name||"Клиент");
      const jump=make("button","master-next-jump master-next-compact");
      jump.type="button";
      jump.setAttribute("aria-label","Ближайший выезд: "+when+". Открыть заказ");
      jump.append(make("span","master-next-caption","Ближайший"),
        make("strong","master-next-value",when));
      jump.addEventListener("click",()=>openMasterOrderDialog(next));
      root.append(jump);
    }

    function makeMasterScheduleRow(order,isNext=false) {
      // Render the actual existing owner card. Only schedule metadata differs.
      const card=makeOrderCard(order);
      card.dataset.orderId=String(order.id);
      if(isNext)card.className+=" is-next";
      return card;
    }
    function renderMasterSchedule(rows,{compactEmpty=false,allRows=rows,dayCounts=null}={}) {
      const grouped=new Map(),{date:today,minutes}=masterClock();
      rows.forEach(order=>{
        const date=order.date||"";
        if(!grouped.has(date)) grouped.set(date,[]);
        grouped.get(date).push(order);
      });
      const next=allRows.filter(o=>o.status==="Записан"&&
        (o.date>today||(o.date===today&&masterTimeMinutes(o.time)>=minutes)))
        .sort((a,b)=>masterScheduleSort(a,b,today))[0];
      grouped.forEach((items,date)=>{
        if(getCurrentTab()!=="calendar"){
          const heading=makeOrderDayHeading(make,date,today,masterOrderCount(dayCounts?.get(date)??items.length));
          ordersNode.append(heading);
        }
        items.forEach(order=>ordersNode.append(makeMasterScheduleRow(order,String(order.id)===String(next?.id))));
      });
      if(!rows.length&&!compactEmpty)ordersNode.append(make("div","empty",
        getCurrentTab()==="history"?"Выполненных заказов нет":"Рабочих заказов нет"));
    }

    function renderMasterCompletedDay(rows,date){
      if(getCurrentRole()!=="master"||getCurrentTab()!=="calendar")return;
      if(completedDayDate!==date){
        completedDayDate=date;completedOpenDate=date;
      }
      const items=(Array.isArray(rows)?rows:[]).filter(order=>
        order?.date===date&&order.status==="Выполнен")
        .sort((a,b)=>String(a.time||"").localeCompare(String(b.time||"")));
      if(!items.length)return;
      const section=makeOrderGroup(make,{
        label:"Выполненные",rows:items,id:"masterCompletedOrders",
        open:completedOpenDate===date,ariaLabel:"Выполненные заказы за "+formatDate(date),
        createCard:makeMasterScheduleRow,onToggle:open=>{completedOpenDate=open?date:null;}
      });
      ordersNode.append(section);
    }

    function resetReviewOpen(){completedOpenDate=null;completedDayDate=null;}
    return {masterDayLabel,masterClock,masterTimeMinutes,masterWorkingOrders,
      masterScheduleSort,masterOrderCount,
      renderMasterOverview,masterOrdersToReview,makeMasterScheduleRow,renderMasterSchedule,renderMasterCompletedDay,resetReviewOpen};
  }
  if(root)root.__rdCreateMasterUI=createMasterUI;
  if(typeof module!=="undefined"&&module.exports)module.exports={createMasterUI};
})(typeof window!=="undefined"?window:null);
