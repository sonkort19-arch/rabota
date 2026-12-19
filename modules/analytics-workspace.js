"use strict";
((root)=>{
  function mount(panel,{
    makeNode,icon,owner,financialData,orderData,isActive,setHeader,getHeaderBack,scrollToTop,
    getCompanyStatus,onLoadCompany,refreshFinance,refreshProfit,openOrder,updateReportLocation
  }){
    const reportTitle="Аналитика и отчёты";
    let marketing,orders,profit,prospects;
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
    marketingEntry.addEventListener("click",()=>marketing.open());
    const marketingEntries=[["Откуда узнали","chart",marketingEntry]];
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
      marketing.render();
    }
    function activate(section){
      if(section==="marketing"||(owner&&["finance","orders","prospects"].includes(section))){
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
      marketing.reset();menu.hidden=false;
    }
    return {activate,render,reset,profitOpen:()=>owner&&profit.isOpen()};
  }
  root.__rdCreateAnalyticsWorkspace=mount;
})(window);
