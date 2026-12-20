"use strict";
((root)=>{
  const dates=root?.__rdProfitReportModel??
    (typeof module==="object"&&module.exports?require("../profit-report.js"):null);
  const statuses=[
    ["scheduled","Записан","Записаны"],
    ["inProgress","В работе","В работе"],
    ["completed","Выполнен","Выполнены"],
    ["cancelled","Отменён","Отменены"],
    ["other",null,"Другие статусы"]
  ];
  const statusKeys=new Map(statuses.filter(([,status])=>status).map(([key,status])=>[status,key]));
  const periods=[
    ["week","Текущая неделя"],["month","Текущий месяц"],
    ["previous","Прошлый месяц"],["all","За всё время"]
  ];
  const dateBases=[["appointment","По дате выезда"],["created","По дате создания"]];
  const emptyCounts=()=>({total:0,scheduled:0,inProgress:0,completed:0,cancelled:0,other:0});
  const dayMilliseconds=86400000;

  function appointmentMonthStats(orders,month,getCustomerAmount,normalizePhone){
    const customers=new Set();
    let cents=0;
    for(const order of orders){
      if(order.status==="Отменён"||!order.date?.startsWith(month))continue;
      const customer=normalizePhone(order.phone)||String(order.name||"").toLocaleLowerCase("ru");
      if(customer)customers.add(customer);
      if(!order.paid)continue;
      const amount=getCustomerAmount(order);
      if(Number.isFinite(amount))cents+=Math.round(amount*100);
    }
    return {paid:cents/100,customers:customers.size};
  }

  function build(orders,{period="month",basis="appointment",today=dates.moscowDay(new Date())}={}){
    const [from,to]=dates.bounds(period,today);
    const totals=emptyCounts(),buckets=new Map();
    if(from&&to){
      const end=Date.parse(to);
      for(let day=Date.parse(from);day<=end;day+=dayMilliseconds){
        buckets.set(new Date(day).toISOString().slice(0,10),emptyCounts());
      }
    }
    let undated=0;
    for(const order of orders){
      const rawDay=dates.getDate(order,basis);
      const day=/^\d{4}-\d{2}-\d{2}$/.test(rawDay)&&Number.isFinite(Date.parse(rawDay))?rawDay:"";
      if(!day){
        undated++;
        if(from||to)continue;
      }
      else if((from&&day<from)||(to&&day>to))continue;
      const status=statusKeys.get(order.status)??"other";
      const bucket=day?day.slice(0,period==="all"?7:10):"";
      if(!buckets.has(bucket))buckets.set(bucket,emptyCounts());
      const counts=buckets.get(bucket);
      totals.total++;totals[status]++;
      counts.total++;counts[status]++;
    }
    const timeline=[...buckets].sort(([left],[right])=>left.localeCompare(right))
      .map(([date,counts])=>({date,...counts}));
    return {period,basis,from,to,totals,timeline,undated};
  }

  function csvFor(report){
    const columns=["Период","Всего",...statuses.map(([, ,label])=>label)];
    const rows=[...report.timeline,{date:"Итого",...report.totals}].map(row=>[
      row.date||"Без даты",row.total,...statuses.map(([key])=>row[key])
    ]);
    return "\uFEFF"+[columns,...rows].map(row=>row.map(dates.quoteCsv).join(";")).join("\r\n");
  }

  function mount(panel,{getOrders,getReady,getStale,getCustomerAmount,normalizePhone,onViewChange,onOpenOrder}){
    const doc=panel.ownerDocument;
    const el=(tag,cls,text)=>{
      const element=doc.createElement(tag);
      if(cls)element.className=cls;
      if(text!=null)element.textContent=text;
      return element;
    };
    const createFilter=(caption,options,key)=>{
      const label=el("label","ra-filter",caption),select=el("select");
      select.setAttribute("aria-label",caption);
      for(const [value,text] of options){
        const option=el("option","",text);option.value=value;select.append(option);
      }
      select.value=key;
      label.append(select);
      return {label,select};
    };
    const formatNumber=new Intl.NumberFormat("ru-RU");
    const formatMoney=new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",maximumFractionDigits:2});
    const dateFormat=new Intl.DateTimeFormat("ru-RU",{timeZone:"UTC",day:"numeric",month:"short"});
    const monthFormat=new Intl.DateTimeFormat("ru-RU",{timeZone:"UTC",month:"short",year:"numeric"});
    const period=createFilter("Период",periods,"month");
    const basis=createFilter("Группировка по дате",dateBases,"appointment");
    const controls=el("div","ra-controls");
    const can=key=>root.__rdCan?.("reports."+key,true)!==false;
    const exportButton=el("button","secondary","Скачать CSV");exportButton.type="button";
    controls.append(period.label,basis.label,exportButton);
    const status=el("p","pr-empty");status.setAttribute("role","status");
    const summary=el("dl","ra-summary");
    const trend=el("section","rd-panel ra-trend");
    trend.setAttribute("aria-label","Динамика заказов");
    const recent=el("section","rd-panel ra-recent");
    panel.append(controls,status,summary,trend,recent);
    let report=null,source=null,latest=[],renderedKey="";

    function render(){
      if(panel.hidden)return;
      const orders=getOrders(),ready=getReady(),stale=getStale();
      const today=dates.moscowDay(new Date());
      const key=[period.select.value,basis.select.value,today,ready,stale].join("|");
      if(orders===source&&key===renderedKey)return;
      if(orders!==source)latest=[...orders].sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||""))).slice(0,5);
      source=orders;renderedKey=key;
      report=ready?build(orders,{period:period.select.value,basis:basis.select.value,today}):null;
      exportButton.hidden=!can("export");
      exportButton.disabled=exportButton.hidden||!report?.totals.total||stale;
      const notice=!ready?"Данные появятся после загрузки заказов.":
        stale?"Показаны последние загруженные заказы.":
        report.undated&&report.period!=="all"?
          "Без выбранной даты, вне отчёта: "+formatNumber.format(report.undated):"";
      status.textContent=notice;status.hidden=!notice;
      summary.replaceChildren();trend.replaceChildren();recent.replaceChildren();
      trend.hidden=recent.hidden=!report;
      if(!report)return;
      for(const [key,label] of [["total","Всего заказов"],...statuses.map(([key,,label])=>[key,label])]){
        if(key==="other"&&!report.totals.other)continue;
        const metric=el("div","rd-panel");
        metric.append(el("dt","",label),el("dd","",formatNumber.format(report.totals[key])));
        summary.append(metric);
      }
      const monthStats=appointmentMonthStats(orders,today.slice(0,7),getCustomerAmount,normalizePhone);
      const paid=el("div","rd-panel"),customers=el("div","rd-panel");
      paid.append(el("dt","","Оплаченные заказы с выездом в этом месяце"),
        el("dd","",formatMoney.format(monthStats.paid)));
      customers.append(el("dt","","Клиенты с выездом в этом месяце"),
        el("dd","",formatNumber.format(monthStats.customers)));
      if(can("amounts"))summary.append(paid);
      summary.append(customers);
      recent.hidden=!can("details");
      recent.append(el("h2","","Последние заказы"));
      if(!latest.length)recent.append(el("p","pr-empty","Заказов пока нет."));
      for(const order of can("details")?latest:[]){
        const button=el("button","ra-order");button.type="button";
        button.dataset.orderId=String(order.id);
        button.append(el("strong","",order.name||"Клиент"),
          el("span","",[order.date,order.master,order.status].filter(Boolean).join(" · ")));
        button.addEventListener("click",()=>onOpenOrder(order.id,()=>{
          [...recent.querySelectorAll("button")].find(candidate=>candidate.dataset.orderId===String(order.id))?.focus();
        }));
        recent.append(button);
      }
      trend.append(el("h2","","Динамика заказов"));
      if(!report.totals.total){trend.append(el("p","pr-empty","За выбранный период заказов нет."));return;}
      const table=el("table","ra-trend-table"),head=el("thead"),header=el("tr"),body=el("tbody");
      const timelineColumns=[["date","Период"],["total","Всего"],["completed","Выполнены"],["cancelled","Отменены"]];
      for(const [,caption] of timelineColumns){
        const cell=el("th","",caption);cell.scope="col";header.append(cell);
      }
      head.append(header);table.append(head,body);trend.append(table);
      const max=report.timeline.reduce((largest,row)=>Math.max(largest,row.total),0);
      for(const item of report.timeline){
        const row=el("tr");
        const stamp=item.date.length===7?item.date+"-01":item.date;
        const dateLabel=item.date?(item.date.length===7?monthFormat:dateFormat).format(new Date(stamp+"T12:00:00Z")):"Без даты";
        const first=el("th","",dateLabel);first.scope="row";
        const count=el("td","",formatNumber.format(item.total));
        const bar=el("div","ra-trend-bar");bar.setAttribute("aria-hidden","true");
        bar.style.setProperty("--ra-bar-width",(item.total/max*100)+"%");
        count.append(bar);
        row.append(first,count,el("td","",formatNumber.format(item.completed)),el("td","",formatNumber.format(item.cancelled)));
        body.append(row);
      }
    }
    period.select.addEventListener("change",render);
    basis.select.addEventListener("change",render);
    exportButton.addEventListener("click",()=>{
      if(getStale()){render();return;}
      if(!can("export")||exportButton.disabled||!report)return;
      const url=URL.createObjectURL(new Blob([csvFor(report)],{type:"text/csv;charset=utf-8"}));
      const link=el("a");link.href=url;link.download="rabota-orders-"+dates.moscowDay(new Date())+".csv";
      doc.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    const setOpen=open=>{panel.hidden=!open;if(open)render();onViewChange(open);};
    return {render,open:()=>setOpen(true),back:()=>setOpen(false),isOpen:()=>!panel.hidden,
      reset(){panel.hidden=true;source=null;report=null;renderedKey="";period.select.value="month";
        basis.select.value="appointment";latest=[];
        summary.replaceChildren();trend.replaceChildren();recent.replaceChildren();}
    };
  }

  if(root)root.__rdCreateOrderAnalytics=mount;
  if(typeof module==="object"&&module.exports)module.exports={build,csvFor,appointmentMonthStats};
})(typeof window!=="undefined"?window:null);
