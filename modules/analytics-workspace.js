"use strict";
((root)=>{
  function addReportGroup(menu,title,entries,{makeNode,icon}){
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
      section.append(heading,items);menu.append(section);return section;
    }
  root.__rdAddReportGroup=addReportGroup;
  function mount(panel,{
    makeNode,icon,financialData,orderData,isActive,setHeader,getHeaderBack,scrollToTop,
    getCompanyStatus,onLoadCompany,refreshFinance,refreshProfit,openOrder,updateReportLocation
  }){
    const reportTitle="Аналитика и отчёты";
    let marketing,orders,menu;
    const profit=root.__rdCreateProfitReport(panel,{
      ...financialData,embedded:true,getCompanyStatus,onLoadCompany,onRetry:refreshProfit,
      onViewChange:updateHeader,
      onOpenChange(open){
        if(open)refreshFinance();
        updateReportLocation("finance",open);
        updateHeader();
      }
    });
    menu=panel.querySelector(".pr-menu");
    menu.querySelector(".pr-description")?.remove();
    const profitEntry=menu.querySelector(".pr-report-link");
    const reviewEntry=makeNode("button","pr-report-link rd-finance-review-entry");
    const marketingEntry=makeNode("button","pr-report-link rd-order-field-report-entry");
    const ordersEntry=makeNode("button","pr-report-link rd-order-analytics-entry");
    const marketingPanel=makeNode("section"),ordersPanel=makeNode("section");
    marketingPanel.id="rdOrderFieldReport";marketingPanel.hidden=true;
    ordersPanel.id="rdOrderAnalytics";ordersPanel.hidden=true;
    panel.append(marketingPanel,ordersPanel);
    marketing=root.__rdCreateOrderFieldReport(marketingPanel,{
      ...financialData,onRetry:refreshFinance,onOpenOrder:openOrder,
      onViewChange:()=>viewChanged("marketing",marketing.isOpen(),marketingEntry)
    });
    orders=root.__rdCreateOrderAnalytics(ordersPanel,{
      ...orderData,onOpenOrder:openOrder,
      onViewChange:open=>viewChanged("orders",open,ordersEntry)
    });
    marketingEntry.type=ordersEntry.type=reviewEntry.type="button";
    marketingEntry.addEventListener("click",()=>marketing.open());
    ordersEntry.addEventListener("click",()=>orders.open());
    reviewEntry.addEventListener("click",()=>profit.openReview());
    addGroup("Финансовая аналитика",[
      ["Прибыль по заказам","wallet",profitEntry],["Финансовая сверка","check",reviewEntry]
    ]);
    addGroup("Аналитика заказов",[["Динамика заказов","orders",ordersEntry]]);
    addGroup("Маркетинговая аналитика",[["Источники заказов","chart",marketingEntry]]);

    function addGroup(title,entries){return addReportGroup(menu,title,entries,{makeNode,icon});}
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
      if(profit.isOpen())setHeader(profit.title(),profit.back,profit.backLabel());
      else if(marketing?.isOpen())setHeader(marketing.title(),marketing.back,
        marketing.isDrilldown()?"Назад к источникам":"Назад к отчётам");
      else if(orders?.isOpen())setHeader("Аналитика заказов",orders.back,"Назад к отчётам");
      else setHeader(reportTitle);
    }
    function render(){
      if(!isActive())return;
      profit.render();marketing.render();orders.render();
    }
    function activate(section){
      if(section&&["finance","marketing","orders"].includes(section)){
        if(section!=="finance")profit.close();
        if(section!=="marketing")marketing.close();
        if(section!=="orders"&&orders.isOpen())orders.back();
        if(section==="finance")profit.open();
        if(section==="marketing")marketing.open();
        if(section==="orders")orders.open();
      }
      updateHeader();render();
      if(profit.isOpen()){refreshFinance();profit.refreshCompany();}
    }
    function reset(){
      profit.reset();marketing.reset();orders.reset();menu.hidden=false;
    }
    return {activate,render,reset,profitOpen:()=>profit.isOpen()};
  }
  root.__rdCreateAnalyticsWorkspace=mount;
})(window);
