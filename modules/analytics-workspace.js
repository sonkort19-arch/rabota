"use strict";
((root)=>{
  function mount(panel,{
    makeNode,icon,owner,financialData,orderData,isActive,setHeader,getHeaderBack,scrollToTop,
    getCompanyStatus,onLoadCompany,refreshFinance,refreshProfit,openOrder,updateReportLocation
  }){
    const reportTitle="Аналитика и отчёты";
    let marketing,orders,profit,prospects,delegated;
    const canReadSources=()=>owner||root.__rdCan?.("reports.sources",true)!==false;
    if(owner)profit=root.__rdCreateProfitReport(panel,{
      ...financialData,embedded:true,getCompanyStatus,onLoadCompany,onRetry:refreshProfit,
      onViewChange:updateHeader,
      onOpenChange(open){
        if(open)refreshFinance();
        updateReportLocation("finance",open);
        updateHeader();
      }
    });
    const menu=owner?panel.querySelector(".pr-menu"):makeNode("div","pr-menu");
    if(!owner)panel.append(menu);
    menu.querySelector(".pr-description")?.remove();
    const marketingEntry=makeNode("button","pr-report-link rd-order-field-report-entry");
    marketingEntry.type="button";
    const marketingPanel=makeNode("section");
    marketingPanel.id="rdOrderFieldReport";
    panel.append(marketingPanel);
    marketing=root.__rdCreateOrderFieldReport(marketingPanel,{
      ...financialData,owner,getCards:orderData.getOrders,onRetry:refreshFinance,onOpenOrder:openOrder,
      onViewChange:()=>viewChanged("marketing",marketing.isOpen(),marketingEntry)
    });
    marketingEntry.addEventListener("click",()=>{if(canReadSources())marketing.open();});
    const moved=owner&&root.__rdRights?.paymentsEnabled?.();
    const marketingEntries=moved?[]:[["Откуда узнали","chart",marketingEntry]];
    function openProspects(){
      if(!owner)return;
      if(!prospects){
        const view=makeNode("section");
        view.id="rdProspectReport";
        panel.append(view);
        prospects=root.__rdCreateProspectReport(view,{
          ...financialData,getCards:orderData.getOrders,isActive,
          onRetry:refreshFinance,onOpenOrder:openOrder,
          onOpenProspect:id=>root.__rdProspects.open(id),
          onViewChange:()=>viewChanged("prospects",prospects.isOpen(),prospectEntry)
        });
      }
      prospects.open();
    }
    let prospectEntry;
    if(owner){
      const profitEntry=menu.querySelector(".pr-report-link");
      const reviewEntry=makeNode("button","pr-report-link rd-finance-review-entry");
      const ordersEntry=makeNode("button","pr-report-link rd-order-analytics-entry");
      ordersEntry.type=reviewEntry.type="button";
      const ordersPanel=makeNode("section");
      ordersPanel.id="rdOrderAnalytics";ordersPanel.hidden=true;
      panel.append(ordersPanel);
      orders=root.__rdCreateOrderAnalytics(ordersPanel,{
        ...orderData,onOpenOrder:openOrder,
        onViewChange:open=>viewChanged("orders",open,ordersEntry)
      });
      ordersEntry.addEventListener("click",()=>orders.open());
      reviewEntry.addEventListener("click",()=>profit.openReview());
      addGroup("Финансовая аналитика",[
        ["Прибыль по заказам","wallet",profitEntry],["Финансовая сверка","check",reviewEntry]
      ]);
      addGroup("Аналитика заказов",[["Динамика заказов","orders",ordersEntry]]);
      prospectEntry=makeNode("button","pr-report-link rd-prospect-report-entry");
      prospectEntry.type="button";
      prospectEntry.addEventListener("click",openProspects);
      marketingEntries.push(["Потенциальные клиенты","prospects",prospectEntry]);
    }
    addGroup("Маркетинговая аналитика",marketingEntries);
    if(!owner&&root.__rdRights?.ready()){
      delegated=root.__rdEmployeeReports({panel,menu,makeNode,isActive,setHeader,getHeaderBack,
        orderData,openOrder,scrollToTop,resetHeader:updateHeader,icon});
    }

    function addGroup(title,entries){
      const section=makeNode("section","rd-report-section");
      const heading=makeNode("h2","rd-report-section-title",title);
      const items=makeNode("div","rd-report-section-items");
      for(const [label,iconName,entry] of entries){
        const arrow=entry.querySelector(".pr-report-arrow")||makeNode("span","pr-report-arrow","›");
        arrow.setAttribute("aria-hidden","true");
        entry.classList.add("rd-report-item");
        entry.replaceChildren(icon(iconName,"rd-report-item-icon"),makeNode("span","rd-report-item-label",label),arrow);
        items.append(entry);
      }
      section.append(heading,items);menu.append(section);
    }
    function viewChanged(key,open,entry){
      menu.hidden=open;
      updateReportLocation(key,open);
      updateHeader();
      if(!isActive())return;
      scrollToTop();
      (open?getHeaderBack():entry)?.focus({preventScroll:true});
    }
    function updateHeader(){
      if(!isActive())return;
      if(delegated?.updateHeader())return;
      if(profit?.isOpen())setHeader(profit.title(),profit.back,profit.backLabel());
      else if(marketing?.isOpen())setHeader(marketing.title(),marketing.back,
        marketing.backLabel());
      else if(orders?.isOpen())setHeader("Аналитика заказов",orders.back,"Назад к отчётам");
      else if(prospects?.isOpen())setHeader(prospects.title(),prospects.back,prospects.backLabel());
      else setHeader(reportTitle);
    }
    function render(){
      if(!isActive())return;
      if(owner){profit.render();orders.render();prospects?.render();}
      delegated?.render();
      if(canReadSources())marketing.render();
    }
    function syncMenu(){
      if(!moved)marketingEntry.closest(".rd-report-section").hidden=!canReadSources();
      delegated?.sync();
    }
    function previewMenu(){
      if(menu.hidden)return false;
      syncMenu();
      return true;
    }
    function activate(section){
      if(moved&&section==="marketing")return root.__rdNavigate("payments",true,null,"sources");
      syncMenu();
      if(section==="marketing"&&canReadSources()||(owner&&["finance","orders","prospects"].includes(section))){
        delegated?.close();
        if(owner&&section!=="finance")profit.close();
        if(section!=="marketing")marketing.close();
        if(owner&&section!=="orders"&&orders.isOpen())orders.back();
        if(section!=="prospects")prospects?.close();
        if(section==="finance")profit.open();
        if(section==="marketing")marketing.open();
        if(section==="orders")orders.open();
        if(section==="prospects")openProspects();
      }
      updateHeader();render();
      if(profit?.isOpen()){refreshFinance();profit.refreshCompany();}
    }
    function reset(){
      if(owner){profit.reset();orders.reset();prospects?.reset();}
      delegated?.reset();marketing.reset();menu.hidden=false;
    }
    return {activate,previewMenu,render,reset,profitOpen:()=>owner&&profit.isOpen()};
  }
  root.__rdCreateAnalyticsWorkspace=mount;
})(window);

// Shared entry points for employees. Report RPCs return only the permitted
// facts. These views never read the owner's company ledger.
((root)=>{
  const labels={orders:"Динамика заказов",prospects:"Потенциальные клиенты",
    profit:"Прибыль по заказам",review:"Финансовая сверка"};
  const money=new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",minimumFractionDigits:2});
  root.__rdEmployeeReports=({panel,menu,makeNode,isActive,setHeader,getHeaderBack,
    orderData,openOrder,scrollToTop,resetHeader,icon})=>{
    const granted=key=>root.__rdCan("reports."+key);
    const entries=new Map();
    const group=makeNode("section","rd-report-section");
    const rows=makeNode("div","rd-report-section-items");
    group.append(makeNode("h2","rd-report-section-title","По сотрудникам"),rows);
    menu.append(group);
    const view=makeNode("section");view.hidden=true;panel.append(view);
    let active,report,controller;
    function close(){
      if(!active)return;
      const key=active;
      reset();menu.hidden=false;
      if(isActive()){
        resetHeader();
        entries.get(key)?.focus({preventScroll:true});
      }
    }
    function reset(){
      active=null;controller?.abort();report?.reset();report=null;
      view.hidden=true;view.replaceChildren();
    }
    function updateHeader(){
      if(!active)return false;
      if(isActive()){
        const nested=active==="prospects"&&report;
        setHeader(nested?report.title():labels[active],nested?report.back:close,
          nested?report.backLabel():"Назад к отчётам");
      }
      return true;
    }
    function render(){
      if(!active)return;
      if(!granted(active))return close();
      report?.render();
    }
    function sync(){
      for(const [key,entry] of entries)entry.hidden=!granted(key);
      group.hidden=![...entries.values()].some(entry=>!entry.hidden);
    }
    function renderProfit(records,status){
      // A company share alone cannot establish profit. Reject an outdated RPC
      // response instead of reporting that share (or a missing amount) as net.
      const details=granted("details");
      let total=0,pending=false,confirmed=false;
      const rows=[];
      for(const row of records){
        if(!row||typeof row.pending!=="boolean"||
           !details&&(row.order_id!=null||row.order_number!=null||row.pending&&pending||!row.pending&&confirmed))
          throw Error("Неверная детализация отчёта.");
        const amount=row.net_profit,units=Math.round(amount*100);
        if(row.pending){
          if(amount!==null)throw Error("Сумма требует сверки.");
          pending=true;
        }else{
          if(typeof amount!=="number"||!Number.isSafeInteger(units)||amount!==units/100||
             !Number.isSafeInteger(total+units))throw Error("Неверная сумма прибыли.");
          confirmed=true;
          total+=units;
        }
        if(details){
          const number=Number.isSafeInteger(row.order_number)&&row.order_number>0?row.order_number:null;
          rows.push([number?"Заказ № "+number:"Заказ",row.pending?null:units/100]);
        }
      }
      status.textContent=pending?"Есть заказы на сверке. Их прибыль пока не включена в итог.":"";
      const card=makeNode("section","settings-tool-card");
      const heading=makeNode("h2","settings-tools-title","Чистая прибыль по заказам");
      const result=makeNode("strong","",confirmed?money.format(total/100):"На сверке");
      result.dataset.profitTotal="";
      card.append(heading,result,makeNode("p","muted",
        "За всё время по доступным заказам. Учтены начисления, дорога, возвраты и расходы по заказам. Общие расходы компании сюда не входят."));
      if(granted("export")){
        const download=makeNode("button","secondary","Скачать CSV");
        download.type="button";
        download.addEventListener("click",()=>{
          if(active!=="profit"||!isActive()||!granted("profit")||!granted("export")||
             details!==granted("details")||!download.isConnected)return;
          const values=[["Заказ","Чистая прибыль, ₽","Состояние"],...rows.map(([title,value])=>
            [title,value??"",value===null?"На сверке":"Подтверждено"]),
            ["Итого",confirmed?total/100:"",pending?"Без заказов на сверке":"Подтверждено"]];
          const csv="\uFEFF"+values.map(row=>row.map(root.__rdProfitReportModel.quoteCsv).join(";")).join("\r\n");
          const link=makeNode("a");
          const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
          link.href=url;link.download="rabota-order-profit.csv";
          document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
        });
        card.append(download);
      }
      view.append(card);
      for(const [title,value] of rows){
        const entry=makeNode("article","settings-tool-card");
        entry.dataset.profitRow="";
        entry.append(makeNode("strong","",title),makeNode("p","muted",value===null?"На сверке":money.format(value)));
        view.append(entry);
      }
    }
    async function readFinancial(key){
      const abort=new AbortController();controller=abort;
      const status=makeNode("p","pr-empty","Загружаем данные…");
      view.append(status);
      try{
        const data=await root.__rdEmployeeFinance.read(abort.signal);
        if(abort.signal.aborted||!granted(key))return;
        if(!Array.isArray(data[key]))throw Error("Некорректный отчёт.");
        if(!data[key].length){status.textContent="Нет доступных записей.";return;}
        if(key==="profit"){renderProfit(data.profit,status);return;}
        if(!granted("details")){
          status.textContent="Заказов на сверке — "+data.review.length;
          return;
        }
        status.textContent="";
        for(const row of data.review){
          const entry=makeNode("article","settings-tool-card");
          const title=row.order_number?"Заказ № "+row.order_number:"Заказ";
          entry.append(makeNode("strong","",title),makeNode("p","muted",row.reason));
          view.append(entry);
        }
      }catch{if(!abort.signal.aborted)status.textContent="Не удалось обновить отчёт.";}
    }
    function selectedOrders(){
      const orders=orderData.getOrders();
      const selected=root.__rdRights.selection("reports","staff");
      const actor=root.__rdManagerPayrollActor();
      return orders.filter(row=>selected?
        selected.includes(row.createdBy)||selected.includes(row.assignedUserId):
        currentRole==="manager"?row.createdBy===actor:currentRole==="master"?row.assignedUserId===actor:
          root.__rdRights.scope("orders")==="assigned"||row.createdBy===actor);
    }
    function open(key){
      if(!granted(key)||!isActive()||active)return;
      active=key;menu.hidden=true;view.hidden=false;
      if(key==="orders"||key==="prospects"){
        const node=makeNode("section");view.append(node);
        const shared={onOpenOrder:openOrder,onViewChange:()=>report?.isOpen()?updateHeader():close()};
        report=key==="orders"?root.__rdCreateOrderAnalytics(node,{...orderData,...shared,getOrders:selectedOrders}):
          root.__rdCreateProspectReport(node,{...shared,owner:false,isActive,getCards:orderData.getOrders,
            getFinanceStatus:()=>null,onRetry:()=>{},onOpenProspect:id=>root.__rdProspects.open(id)});
        report.open();
      }else void readFinancial(key);
      updateHeader();scrollToTop();getHeaderBack()?.focus({preventScroll:true});
    }
    for(const [key,label] of Object.entries(labels)){
      const button=makeNode("button","pr-report-link rd-report-item");
      button.type="button";button.dataset.report=key;
      button.append(icon(key==="orders"?"orders":key==="prospects"?"prospects":"wallet","rd-report-item-icon"),
        makeNode("span","rd-report-item-label",label),makeNode("span","pr-report-arrow","›"));
      button.addEventListener("click",()=>open(key));entries.set(key,button);rows.append(button);
    }
    sync();
    return {sync,reset,close,updateHeader,render};
  };
})(window);
