/* One view for all three roles. Only IDs returned by the scoped RPC can appear here. */
"use strict";
(function(root){
  const model=root.__rdOrderFieldReportModel;
  const money=new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",minimumFractionDigits:0});
  const amount=value=>value==null?"—":money.format(value);
  const date=new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
  const plural=new Intl.PluralRules("ru-RU");
  const node=(tag,cls="",text)=>{
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  };
  function button(cls,text,click){
    const el=node("button",cls,text);
    el.type="button";el.addEventListener("click",click);
    return el;
  }
  function mount(panel,{owner,getCards,getOrders,getPayroll,getOperations,getRaulMasterId,getFinanceStatus,
    onRetry,onViewChange,onOpenOrder}){
    let period,selected,cancelled,reviewing,tab,limit,records,revision,failed,report,lastRender;
    let generation=0;
    panel.classList.add("of-report");
    panel.classList.toggle("of-owner",owner);
    const periods=node("div","pr-tabs of-switch"),dates=node("div","of-dates");
    const caption=node("p","of-caption"),body=node("div","of-content");
    const omissions=node("details","of-omissions");
    const listPositions=[];
    periods.setAttribute("role","group");
    periods.setAttribute("aria-label","Период отчёта");
    function calendar(label){
      const field=node("label","",label),input=node("input");
      input.type="date";
      input.addEventListener("change",()=>{limit=50;render(true);});
      field.append(input);dates.append(field);
      return input;
    }
    const from=calendar("С"),to=calendar("По");
    for(const [key,text] of model.PERIODS){
      const entry=button("",text,()=>{
        if(key==="custom"&&!from.value&&!to.value){
          [from.value,to.value]=period==="all"?model.bounds("week"):model.bounds(period);
        }
        period=key;limit=50;render(true);
      });
      entry.dataset.period=key;
      periods.append(entry);
    }
    panel.replaceChildren(periods,dates,caption,body);
    function syncReport(){
      // The Moscow date can change even when no order has been edited.
      if(panel.offsetWidth)render();
    }
    function reset(){
      root.removeEventListener("rd:orders-synced",syncReport);
      generation++;panel.hidden=true;period="week";from.value=to.value="";
      selected=null;cancelled=false;reviewing=false;tab="received";limit=50;
      listPositions.length=0;omissions.open=false;omissions.replaceChildren();
      failed=false;records=report=lastRender=null;body.replaceChildren();
    }
    function open(){
      if(!panel.hidden){render();return;}
      panel.hidden=false;
      root.addEventListener("rd:orders-synced",syncReport);
      load();
      onViewChange();
    }
    async function load(){
      const request=++generation;
      revision=root.__rdOrdersRevision;
      failed=false;records=report=null;
      if(owner)onRetry();
      render(true);
      try{
        const data=await root.__rdReadOrderSources();
        if(request!==generation)return;
        records=data;
      }catch{
        if(request!==generation)return;
        failed=true;
      }
      render(true);
    }
    function close(){
      if(panel.hidden)return;
      reset();onViewChange();
    }
    function showView(scroll){
      limit=50;
      render(true);onViewChange();
      root.__rdViewportScroll?.restore(scroll);
    }
    function drillDown(item){
      listPositions.push(root.__rdViewportScroll?.position()??0);
      selected=item?.key??null;
      tab=item&&!cancelled&&!item.count&&item.paid.length?"paid":"received";
      if(!item)cancelled=true;
      showView(0);
    }
    function back(){
      if(selected===null&&!cancelled&&!reviewing){close();return;}
      const previous=selected;
      const fromReview=reviewing;
      if(fromReview)reviewing=false;
      else{
        selected=null;
        if(previous===null)cancelled=false;
      }
      showView(listPositions.pop()??0);
      const target=fromReview?body.querySelector(".of-review")??body.querySelector('.of-tabs [aria-pressed="true"]'):
        previous===null?body.querySelector(".of-cancel"):
        [...body.querySelectorAll(".of-row")].find(el=>el.dataset.source===previous);
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:"nearest"});
    }
    const group=()=>report?.groups.find(item=>item.key===selected);
    function title(){
      if(reviewing)return "Заказы на сверке";
      if(selected!==null)return group()?.label||"Источник";
      return cancelled?"Отменённые заказы":"Откуда узнали";
    }
    function backLabel(){
      if(reviewing)return selected===null?"Назад к отчёту":"Назад к заказам источника";
      return selected!==null?"Назад к источникам":cancelled?"Назад к отчёту":"Назад к отчётам";
    }
    function notice(text,retry=false){
      const box=node("div","of-notice",text);
      box.setAttribute("role","status");
      if(retry)box.append(button("secondary","Повторить",load));
      body.append(box);
    }
    function missingDates(){
      const entries=[];
      function add(count,forms){
        if(count)entries.push(count+"\u00a0"+forms[plural.select(count)]);
      }
      if(!cancelled)add(report.missingPaymentDates,{one:"оплата",few:"оплаты",many:"оплат"});
      add(report.missingCancellationDates,{one:"отмена",few:"отмены",many:"отмен"});
      if(!entries.length)return;
      const toggle=node("summary");
      toggle.append(node("span","","Без даты за всё время"),node("strong","",entries.join(" · ")));
      omissions.replaceChildren(toggle,node("p","","Эти события не учтены в отчёте даже за всё время. Дата создания заказа не заменяет дату оплаты или отмены."));
      body.append(omissions);
    }
    function reviewLink(item){
      const count=item.review.length;
      const word={one:"заказ",few:"заказа",many:"заказов"}[plural.select(count)];
      const link=button("of-review","",()=>{
        listPositions.push(root.__rdViewportScroll?.position()??0);
        reviewing=true;
        showView(0);
      });
      const paid=item===report?report.groups.reduce((n,g)=>n+g.paid.length,0):item.paid.length;
      const arrow=node("span","","›");arrow.setAttribute("aria-hidden","true");
      const basis=paid===count?"Прибыль уточняется":
        "Прибыль по "+(paid-count)+" из "+paid+(plural.select(paid)==="one"?" оплаты":" оплат");
      link.append(node("span","",basis),
        node("strong","",count+" "+word+" на сверке"),arrow);
      return link;
    }
    function render(force=false){
      if(panel.hidden)return;
      if(revision!==root.__rdOrdersRevision){load();return;}
      const status=owner?getFinanceStatus():null;
      const today=model.moscowDay(new Date());
      const state=[today,status?.revision,status?.ready,status?.stale,Boolean(status?.refreshError||status?.error),
        Boolean(!status?.ready&&(status?.loading||status?.refreshing))];
      if(!force&&lastRender&&state.every((value,i)=>value===lastRender[i]))return;
      lastRender=state;
      body.replaceChildren();
      for(const entry of periods.children)
        entry.setAttribute("aria-pressed",String(entry.dataset.period===period));
      dates.hidden=period!=="custom";
      caption.hidden=period==="custom"||period==="all";
      const range={period,today,from:from.value,to:to.value};
      if(period==="custom"&&(!from.value||!to.value||from.value>to.value)){
        notice("Выберите обе даты. Дата начала должна быть не позже даты окончания.");return;
      }
      if(!caption.hidden){
        const [start,end]=model.bounds(period,today);
        caption.textContent=date.formatRange?date.formatRange(new Date(start),new Date(end)):
          date.format(new Date(start))+" – "+date.format(new Date(end));
      }
      if(failed){notice("Не удалось получить отчёт. Проверьте подключение и доступ.",true);return;}
      if(!records){notice("Загружаем заказы…");return;}
      const payroll=owner&&status?.ready&&!status.stale&&!status.refreshError&&!status.error?getPayroll():null;
      const ready=Array.isArray(payroll?.accounting?.receipts);
      report=model.build(records,{...range,owner,...(ready?{
        orders:getOrders(),payroll,operations:getOperations(),masterId:getRaulMasterId()
      }:{})});
      if(reviewing){
        if(!ready){financeNotice(status);return;}
        orderList(selected===null?report:group());return;
      }
      if(selected!==null){orderList(group());return;}
      if(!cancelled){
        summary(report.totals);
        if(owner&&!ready&&report.totals.profit===null)financeNotice(status);
      }
      missingDates();
      const list=node("div","of-list");
      const header=node("div","of-grid of-head");
      header.append(node("span","","Канал"),node("span","",cancelled?"Отмены":"Заказы"));
      if(!cancelled){
        header.append(node("span","","Выручка"));
        if(owner)header.append(node("span","","Чистая прибыль"));
      }
      list.classList.toggle("of-cancelled",cancelled);
      list.append(header);
      const groups=cancelled?[...report.groups].sort((a,b)=>b.cancelled.length-a.cancelled.length):report.groups;
      for(const item of groups){
        const row=button("of-grid of-row","",()=>drillDown(item));
        row.dataset.source=item.key;row.title=item.label;
        const logo=node("span","of-logo");
        root.__rdOrderSource(logo,{clientSource:item.key});
        if(!logo.firstChild){
          logo.textContent=item.key==="unknown"?"?":item.key?item.label.slice(0,2):item.label;
          logo.classList.add(item.key?"of-fallback":"of-unspecified");
        }
        logo.setAttribute("aria-hidden","true");
        const count=cancelled?item.cancelled.length:item.count;
        row.classList.toggle("of-empty",!count&&(cancelled||!item.paid.length));
        let name=item.label+", "+(cancelled?"отмены":"заказы")+" "+count;
        row.append(logo,node("span","of-count",count));
        if(!cancelled){
          row.append(node("span","",amount(item.revenue)));
          name+=", выручка "+amount(item.revenue);
          if(owner){
            const cell=node("span",item.profit<0?"of-loss":"",amount(item.profit));
            row.append(cell);
            name+=", чистая прибыль "+amount(item.profit);
            if(item.review?.length){
              const label=item.review.length+" на сверке";
              cell.append(node("small","of-pending",label));
              name+=", "+label;
            }
          }
        }
        row.setAttribute("aria-label",name);
        list.append(row);
      }
      body.append(list);
      if(!cancelled){
        const link=button("of-cancel","",()=>drillDown());
        const icon=node("span","","×");icon.setAttribute("aria-hidden","true");
        link.append(icon,node("span","","Отменённые заказы"),node("strong","",report.totals.cancelledCount));
        body.append(link);
      }
    }
    function financeNotice(status){
      if(status?.loading||status?.refreshing)notice("Загружаем финансы…");
      else notice("Не удалось обновить прибыль.",true);
    }
    function summary(values){
      const totals=node("dl","of-summary");
      totals.setAttribute("aria-label","Итоги за период");
      for(const [key,label] of [["count","Заказы"],["revenue","Выручка"],["profit","Чистая прибыль"]]){
        if(!owner&&key==="profit")continue;
        const cell=node("div");
        cell.dataset.metric=key;
        cell.append(node("dt","",label),node("dd",values[key]<0?"of-loss":"",
          key==="count"?values.count:amount(values[key])));
        totals.append(cell);
      }
      if(owner&&report.review?.length){
        const overview=node("div","of-overview");
        overview.append(totals,reviewLink(report));body.append(overview);
      }else body.append(totals);
    }
    function orderList(item){
      if(!item){notice("Источник больше не доступен.");return;}
      if(reviewing){
        if(!item.review.length){notice("За выбранный период нет заказов на сверке.");return;}
        body.append(node("p","of-review-note","Оплаты включены в выручку. Прибыль по этим заказам пока не учтена."));
      }else if(!cancelled){
        const tabs=node("div","pr-tabs of-tabs");
        for(const [key,label] of [["received","Поступившие"],["paid","Оплаченные"]]){
          const entry=button("",label+" · "+item[key].length,()=>{
            tab=key;limit=50;
            body.replaceChildren();orderList(item);
            body.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
          });
          entry.setAttribute("aria-pressed",String(tab===key));tabs.append(entry);
        }
        body.append(tabs);
        if(owner&&item.review?.length)body.append(reviewLink(item));
      }else body.append(node("h2","of-subtitle","Отменённые заказы"));
      const cards=new Map(getCards().map(order=>[order.id,order]));
      const rows=item[reviewing?"review":cancelled?"cancelled":tab];
      if(!rows.length){notice("Нет заказов за выбранный период.");return;}
      const list=node("div","of-list");
      for(const row of rows.slice(0,limit)){
        const card=cards.get(row.id);
        const openOrder=button("of-order","",()=>onOpenOrder(row.id,()=>{
          const target=[...body.querySelectorAll(".of-order")].find(el=>el.dataset.id===row.id);
          target?.focus();
        }));
        openOrder.dataset.id=row.id;
        openOrder.disabled=!card;
        const name=card?[card.referenceCode,card.name].filter(Boolean).join(" ")||"Заказ":"Карточка недоступна";
        const paid=reviewing||(!cancelled&&tab==="paid");
        const stamp=cancelled?row.cancelled_at:paid?row.paid_at:row.created_at;
        const day=date.format(new Date(model.moscowDay(stamp)));
        openOrder.append(node("strong","",name),node("span","",reviewing?row.label+" · "+day:day),
          node("span","",paid?amount(row.amount):row.status));
        if(reviewing)openOrder.append(node("small","of-reason",row.reason));
        list.append(openOrder);
      }
      body.append(list);
      if(rows.length>limit)body.append(button("secondary","Показать ещё",()=>{
        const offset=limit;limit+=50;
        body.replaceChildren();orderList(item);
        body.querySelectorAll(".of-order")[offset]?.focus();
      }));
    }
    reset();
    return {open,close,reset,render,back,title,backLabel,isOpen:()=>!panel.hidden};
  }
  root.__rdCreateOrderFieldReport=mount;
})(window);
