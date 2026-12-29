/* Owner earnings. One read ties together confirmed order margins, dated
   manager postings, the first customer contact and actual business expenses.
   All money below is in integer kopecks, including comparisons and charts. */
"use strict";
(function(root){
  const node=typeof module==="object"&&module.exports;
  const dates=node?require("../order-field-report-model.js"):root.__rdOrderFieldReportModel;
  const catalog=node?require("../whatsapp-client.js"):root.__rdClientWhatsApp;
  const codes=new Map();
  for(const item of catalog.CLIENT_SOURCES){
    codes.set(item.value,item.value);
    codes.set(item.label.toLocaleLowerCase("ru-RU"),item.value);
  }
  const code=value=>{
    const key=String(value??"").trim();
    return codes.get(key.toLocaleLowerCase("ru-RU"))??key;
  };
  const label=key=>catalog.sourceLabel(key)||key||"Не указан";
  const monthOf=day=>day.slice(0,7);
  const iso=d=>d.toISOString().slice(0,10);
  function monthStart(day,delta=0){
    const d=new Date(monthOf(day)+"-01T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth()+delta);
    return iso(d);
  }
  const shiftDay=(day,count)=>iso(new Date(Date.parse(day+"T00:00:00Z")+count*86400000));
  const monthEnd=day=>shiftDay(monthStart(day,1),-1);
  function comparison(from,to){
    if(from.endsWith("-01")&&to===monthEnd(from))
      return [monthStart(from,-1),shiftDay(from,-1)];
    const days=(Date.parse(to)-Date.parse(from))/86400000+1;
    return [shiftDay(from,-days),shiftDay(from,-1)];
  }
  class ReportError extends Error {}
  function ensure(value){
    if(!value)throw new ReportError("Не удалось сверить данные отчёта. Обновите страницу.");
  }
  function units(value){
    ensure(Number.isSafeInteger(value));
    return value;
  }
  function dayOf(value){
    const day=dates.moscowDay(value);
    ensure(day);
    return day;
  }
  // The actual drawer records the entire purchase at once. For earnings
  // only, allocate one share per month, earliest months get any spare kopecks.
  function allocate(amount,day,months){
    ensure(units(amount)>=0&&units(months)>=1&&months<=60);
    return Array.from({length:months},(_,i)=>({
      day:i?monthStart(day,i):day,
      amount:Math.floor(amount/months)+(i<amount%months?1:0)
    }));
  }
  function prepare(snapshot){
    ensure(snapshot?.role==="owner"&&["clients","orders","expenses","manager"]
      .every(key=>Array.isArray(snapshot[key])));
    const today=dayOf(snapshot.as_of),orders=new Map(),clients=new Map(),events=[];
    const undated=[],missingCancellation=[];
    for(const item of snapshot.clients){
      ensure(item.id&&!clients.has(item.id));
      clients.set(item.id,{id:item.id,key:code(item.source),day:dayOf(item.created_at),bookings:[],paid:[],history:[]});
    }
    function post(day,kind,value,title,order,extra){
      units(value);
      if(!value&&!extra?.review)return;
      events.push({day,kind,value,title,order,key:order?.key,...extra});
    }
    for(const row of snapshot.orders){
      const client=clients.get(row.client);
      ensure(row.id&&!orders.has(row.id)&&(!row.client||client));
      const order={id:row.id,number:row.order_number,key:client?.key??code(row.source),
        day:dayOf(row.created_at),cancelled:row.status==="Отменён",
        cancelledDay:row.cancelled_at?dayOf(row.cancelled_at):"",known:Boolean(client)};
      orders.set(row.id,order);
      if(order.cancelled&&!order.cancelledDay)missingCancellation.push(order);
      if(!order.cancelled)client?.bookings.push(order);
      if(row.lost_trip)post(dayOf(row.cancelled_at??row.trip_at),"trip",-units(row.lost_trip),"Дорога при отмене",order);
      if(!row.revenue||!row.paid_at){
        if(row.paid||row.revenue)undated.push(order);
        continue;
      }
      const revenue=units(row.revenue),paid=row.paid_day||dayOf(row.paid_at);
      ensure(revenue>0&&(row.status==="Выполнен"||row.refunded_at));
      order.paid=paid;
      order.paymentTime=Date.parse(row.paid_at);
      order.revenue=revenue;
      order.review=row.verified!==true;
      if(order.review)order.reason=row.review_reason||"Начисления по заказу пока не подтверждены.";
      client?.history.push(order);
      if(!row.refunded_at)client?.paid.push(order);
      post(paid,"revenue",revenue,"Оплата заказа",order,{review:order.review});
      if(row.refunded_at){
        order.refunded=dayOf(row.refunded_at);
        post(order.refunded,"refund",-revenue,"Возврат клиенту",order,{review:order.review});
      }
      if(order.review)continue;
      const master=units(row.original_master),helper=units(row.original_helper);
      const originalMargin=units(row.original_profit)+units(row.original_manager);
      ensure(originalMargin===revenue-master-helper);
      post(paid,"master",-master,"Мастер и дорога",order);
      post(paid,"helper",-helper,"Помощник",order);
      if(order.refunded){
        // Keep the original receipt in its own month, apply only the
        // difference to the date of the confirmed refund.
        post(order.refunded,"master",master-units(row.master),"Перерасчёт мастера",order);
        post(order.refunded,"helper",helper-units(row.helper),"Перерасчёт помощника",order);
        const net=units(row.profit)+units(row.manager);
        ensure(net===-row.master-row.helper);
      }
    }
    for(const client of clients.values()){
      client.history.sort((a,b)=>a.paymentTime-b.paymentTime||a.id.localeCompare(b.id));
      client.history.forEach((order,i)=>{order.repeat=i>0||client.key==="regular";});
    }
    // Actual manager postings include guarantee top-ups, corrections and
    // decisions to retain or revoke commission. Payouts have no effect here.
    for(const row of snapshot.manager){
      const order=orders.get(row.order_id);
      post(dayOf(row.at_time),"manager",-units(row.amount),order?"Менеджер":"Общие начисления менеджерам",order);
    }
    for(const row of snapshot.expenses){
      const day=dayOf(row.at_time),amount=units(row.amount);
      ensure(amount>=0);
      if(row.kind==="withdraw"){
        post(day,"withdraw",-amount,"Личное изъятие");
        continue;
      }
      ensure(row.kind==="expense");
      const order=orders.get(row.order_id),ad=Boolean(row.source);
      const category=ad?"Реклама":row.category?.trim().toLocaleLowerCase("ru-RU")==="реклама"?
        "Реклама без источника":row.category||"Прочие расходы";
      const portions=allocate(amount,day,ad?row.months??1:1);
      for(const [index,part] of portions.entries()){
        if(part.day>today)continue;
        const key=ad?code(row.source):order?.key;
        post(part.day,"expense",-part.amount,ad?label(key):category,order,
          {key,category,ad,allocation:portions.length>1?{index:index+1,months:portions.length,amount}:null});
      }
    }
    events.sort((a,b)=>b.day.localeCompare(a.day));
    return {today,clients,orders,events,undated,missingCancellation};
  }

  const within=(day,from,to)=>Boolean(day)&&day>=from&&day<=to;
  function summary(data,from,to,details=true){
    const groups=new Map(),lines=new Map(),reviews=new Set(),perOrder=new Map();
    const result={from,to,revenue:0,profit:0,costs:0,withdrawn:0,groups,lines,reviews,perOrder,
      confirmed:0,sales:0,refunds:0,linked:0,common:0,ads:0,underReview:0};
    function group(key){
      if(!groups.has(key))groups.set(key,{
        key,contacts:0,booked:0,converted:0,received:0,cancelled:0,paid:0,revenue:0,
        profit:0,ads:0,newProfit:0,repeatProfit:0,otherProfit:0,orders:new Set(),expenses:[],reviews:new Set()
      });
      return groups.get(key);
    }
    if(details){
      for(const client of data.clients.values()){
        if(!within(client.day,from,to))continue;
        const g=group(client.key);
        g.contacts++;
        if(client.bookings.length)g.booked++;
        if(client.paid.length)g.converted++;
        for(const order of client.bookings)g.orders.add(order);
      }
      for(const order of data.orders.values()){
        if(!order.cancelled&&within(order.day,from,to)){
          const g=group(order.key);g.received++;g.orders.add(order);
        }
        if(within(order.cancelledDay,from,to)){
          const g=group(order.key);g.cancelled++;g.orders.add(order);
        }
      }
    }
    for(const row of data.events){
      if(!within(row.day,from,to))continue;
      const {kind,value,order,review}=row;
      const sales=kind==="revenue"||kind==="refund";
      if(kind==="withdraw")result.withdrawn-=value;
      else{
        if(sales){
          result.revenue+=value;
          if(kind==="revenue"){
            result.sales++;
            if(!review)result.confirmed++;
          }else result.refunds-=value;
        }else result.costs-=value;
        if(review){reviews.add(order);result.underReview+=value;}
        else result.profit+=value;
      }
      if(!details)continue;
      const key=kind==="expense"?"expense:"+row.category:kind;
      if(!lines.has(key))lines.set(key,{kind,category:row.category,sum:0,items:[]});
      const line=lines.get(key);
      line.sum+=value;line.items.push(row);
      if(order){
        if(!perOrder.has(order))perOrder.set(order,{profit:0,revenue:0,items:[],review:false});
        const entry=perOrder.get(order);
        entry.items.push(row);
        if(sales)entry.revenue+=value;
        if(review)entry.review=true;
        else entry.profit+=value;
      }
      if(kind==="withdraw")continue;
      if(row.key===undefined){result.common-=value;continue;}
      const g=group(row.key);
      if(order&&order.key===row.key)g.orders.add(order);
      if(kind==="revenue")g.paid++;
      if(sales)g.revenue+=value;
      if(review){g.reviews.add(order);continue;}
      g.profit+=value;
      if(row.ad){g.ads-=value;result.ads-=value;g.expenses.push(row);}
      else{
        if(order?.repeat===false)g.newProfit+=value;
        else if(order?.repeat===true)g.repeatProfit+=value;
        else g.otherProfit+=value;
        result.linked+=value;
      }
    }
    for(const g of groups.values()){
      g.contactPrice=g.contacts?Math.round(g.ads/g.contacts):null;
      g.customerPrice=g.converted?Math.round(g.ads/g.converted):null;
      g.known=!g.reviews.size||Array.from(g.orders).some(order=>!order.review&&perOrder.has(order));
    }
    result.retained=units(result.profit-result.withdrawn);
    result.pending=reviews.size>0;
    result.known=!result.pending||result.confirmed>0;
    return result;
  }
  const model={allocate,prepare,summary,monthStart,monthEnd,comparison};
  if(node){module.exports=model;return;}

  const whole=new Intl.NumberFormat("ru-RU");
  const fraction=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
  const money=n=>n==null?"—":(n%100?fraction:whole).format(units(n)/100)+" ₽";
  const signed=n=>(n>0?"+":"")+money(n);
  const months="Январь Февраль Март Апрель Май Июнь Июль Август Сентябрь Октябрь Ноябрь Декабрь".split(" ");
  const monthName=day=>months[Number(day.slice(5,7))-1];
  const monthTitle=day=>monthName(day)+" "+day.slice(0,4);
  const short=day=>day.split("-").reverse().join(".");
  const titleOf={revenue:"Оплаты клиентов",refund:"Возвраты",master:"Мастера и дорога",helper:"Помощники",
    trip:"Дорога при отмене",manager:"Менеджеры",withdraw:"Забрал себе"};
  const metrics={profit:"Прибыль",revenue:"Выручка",costs:"Расходы"};
  const sourceMetrics={contacts:"Обращения",paid:"Оплаты",revenue:"Выручка",profit:"Заработок"};
  function el(tag,cls="",value){
    const item=document.createElement(tag);
    if(cls)item.className=cls;
    if(value!=null)item.textContent=String(value);
    return item;
  }
  function button(title,fn,cls=""){
    const b=el("button",cls,title);
    b.type="button";b.addEventListener("click",fn);return b;
  }
  function picker(options,selected,text,fn){
    const pick=el("select");pick.setAttribute("aria-label",text);
    for(const [key,value] of Object.entries(options)){
      const opt=el("option","",value);opt.value=key;pick.append(opt);
    }
    pick.value=selected;
    pick.addEventListener("change",()=>fn(pick.value));return pick;
  }
  function line(text,value,cls=""){
    const row=el("div","pinc-pair "+cls);
    row.append(el("span","",text),el("strong","",value));return row;
  }
  const note=text=>el("p","pinc-note",text);
  // Only materialise long lists on demand. No large, hidden customer directory
  // is attached to the DOM on first paint.
  function detail(head,fill,cls=""){
    const box=el("details",cls),summary=el("summary");
    summary.append(head);box.append(summary);
    box.addEventListener("toggle",()=>{
      if(box.open&&box.children.length===1){
        const body=el("div","pinc-inner");
        fill(body);box.append(body);
      }
    });
    return box;
  }
  function rows(container,items,make){
    let index=0;
    function next(){
      const end=Math.min(items.length,index+20);
      for(;index<end;index++)container.append(make(items[index]));
      if(index<items.length){
        const more=button("Показать ещё",()=>{more.remove();next();},"pinc-link");
        container.append(more);
      }
    }
    next();
  }

  function orderName(s,order){
    const name=s.names.get(order.id);
    return [order.number?"№"+String(order.number).padStart(5,"0"):"Заказ",name].filter(Boolean).join(" · ");
  }
  function orderLink(s,order,amount,caption){
    const item=button("",()=>{if(current===s)s.api.openOrder(order.id);},"pinc-order");
    item.append(line(orderName(s,order),amount),note(caption));return item;
  }
  function eventRow(s,row){
    const part=row.allocation;
    const text=short(row.day)+" · "+row.title+(part?" · месяц "+part.index+" из "+part.months+
      " · всего "+money(part.amount):"");
    if(row.order)return orderLink(s,row.order,signed(row.value),text);
    return line(text,signed(row.value),"pinc-subline");
  }
  function orderList(s,box,entries){
    const items=[...entries].sort((a,b)=>(b.refunded||b.paid||b.day).localeCompare(a.refunded||a.paid||a.day));
    if(!items.length){box.append(note("Заказов пока нет"));return;}
    rows(box,items,order=>{
      const entry=s.result.perOrder.get(order);
      const text=order.paid?"Оплачен "+short(order.paid)+" · "+money(order.revenue)+
        (order.refunded?" · Возврат "+short(order.refunded):""):
        order.cancelled?"Отменён"+(order.cancelledDay?" · "+short(order.cancelledDay):""):
        "Создан · "+short(order.day);
      if(!entry)return orderLink(s,order,"",text);
      const header=line(orderName(s,order),entry.review?"На сверке":money(entry.profit));
      const title=el("div");title.append(header,note(text));
      return detail(title,body=>{
        if(entry.review)body.append(note(order.reason));
        for(const row of entry.items)body.append(line(row.title,signed(row.value)));
        body.append(line("Заработок за период",entry.review?"—":money(entry.profit),"pinc-total"),
          button("Открыть заказ",()=>{if(current===s)s.api.openOrder(order.id);},"pinc-link"));
      });
    });
  }

  function datesPanel(s){
    const node=el("section","pinc-dates"),bar=el("div","pinc-range");
    const {today}=s.data,[from,to]=s.range;
    const label=s.period==="today"?short(from):s.period==="month"?monthTitle(from):
      s.period==="year"?from.slice(0,4):s.period==="all"?"Весь период":short(from)+" – "+short(to);
    const advance=step=>s.period==="year"?monthStart(from,step*12):s.period==="month"?monthStart(from,step):
      shiftDay(from,s.period==="week"?step*7:step);
    const fixed=s.period==="custom"||s.period==="all";
    const prev=button("‹",()=>period(s,s.period,advance(-1)),"pinc-arrow");
    const next=button("›",()=>period(s,s.period,advance(1)),"pinc-arrow");
    prev.setAttribute("aria-label","Предыдущий период");next.setAttribute("aria-label","Следующий период");
    prev.disabled=fixed||from<="1900-01-01";next.disabled=fixed||advance(1)>today;
    const menu=el("div","pinc-choose");
    const toggle=button(label,()=>{
      menu.hidden=!menu.hidden;toggle.setAttribute("aria-expanded",String(!menu.hidden));
    },"pinc-toggle");
    menu.hidden=true;toggle.setAttribute("aria-expanded","false");
    bar.append(prev,toggle,next);node.append(bar,menu);
    for(const [key,title] of [["today","Сегодня"],...dates.PERIODS]){
      if(key!=="custom")menu.append(button(title,()=>period(s,key,today)));
    }
    const form=el("form"),start=el("input"),end=el("input");
    for(const [input,text,value] of [[start,"С",from],[end,"По",to]]){
      const label=el("label","",text);input.type="date";input.required=true;
      input.min="1900-01-01";input.max=today;input.value=value>today||value<"1900-01-01"?today:value;
      label.append(input);form.append(label);
    }
    const custom=el("button","","Показать даты");
    custom.type="submit";form.append(custom);
    const validate=()=>end.setCustomValidity(start.value>end.value?"Укажите дату не раньше начала периода":"");
    form.addEventListener("input",validate);
    form.addEventListener("submit",e=>{
      e.preventDefault();validate();
      if(form.reportValidity())period(s,"custom",today,start.value,end.value);
    });
    menu.append(form);return node;
  }
  function period(s,key,anchor,from,to){
    s.period=key;
    s.range=key==="all"?["0001-01-01",s.data.today]:dates.bounds(key,anchor,from,to);
    draw(s);
  }

  function trend(s){
    const box=el("section","pinc-card pinc-trend"),top=el("div","pinc-top"),chart=el("div","pinc-chart");
    const last=monthStart(s.range[1]>s.data.today?s.data.today:s.range[1]);
    const data=Array.from({length:6},(_,i)=>{
      const start=monthStart(last,i-5);
      return summary(s.data,start,monthEnd(start),false);
    });
    function update(key){
      s.metric=key;chart.replaceChildren();
      const values=data.map(row=>key==="profit"&&!row.known?null:row[key]);
      const low=Math.min(0,...values),high=Math.max(0,...values);
      const y=n=>(n-low)/Math.max(1,high-low)*100;
      chart.style.setProperty("--pinc-zero",y(0)+"%");
      data.forEach((row,i)=>{
        const value=values[i],desc=monthTitle(row.from)+" · "+money(value);
        const b=button("",()=>period(s,"month",row.from),"pinc-month");
        b.title=desc;b.setAttribute("aria-label",desc);
        if(s.period==="month"&&row.from===s.range[0])b.setAttribute("aria-current","date");
        const area=el("span","pinc-plot"),bar=el("span",value<0?"pinc-loss":"");
        bar.style.bottom=y(Math.min(0,value))+"%";
        bar.style.height=value===null?"0":Math.abs(y(value)-y(0))+"%";
        if(value)bar.style.minHeight="2px";
        area.append(bar);b.append(area,el("span","",monthName(row.from).slice(0,3)));chart.append(b);
      });
    }
    top.append(el("h3","","6 месяцев"),picker(metrics,s.metric,"Показатель графика",update));
    box.append(top,chart);update(s.metric);return box;
  }

  function compare(value,previous){
    if(previous==null)return "";
    if(value===previous)return "Без изменений";
    return "На "+money(Math.abs(value-previous))+(value>previous?" больше":" меньше");
  }
  function overview(s,node){
    const r=s.result,[from,to]=s.range;
    const past=s.period==="year"?[monthStart(from,-12),shiftDay(from,-1)]:comparison(from,to);
    const previous=s.period==="all"?null:summary(s.data,...past);
    const hero=el("section","pinc-card pinc-hero");
    hero.append(el("span","",r.pending?"Прибыль по проверенным данным":"Чистая прибыль"),
      el("strong","",r.known?money(r.profit):"—"));
    if(previous?.known&&!r.pending&&!previous.pending){
      const when=s.period==="month"?monthTitle(past[0]).toLocaleLowerCase("ru-RU"):short(past[0])+" – "+short(past[1]);
      hero.append(el("span","",r.profit===previous.profit?"Столько же, сколько за "+when:
        compare(r.profit,previous.profit)+", чем за "+when));
    }
    node.append(hero);
    if(r.pending)node.append(detail(line("Заказы на сверке",r.reviews.size),body=>{
      body.append(note("Пока не подтверждены доли сотрудников, эти оплаты видны в выручке. Прибыль по ним не рассчитана."));
      orderList(s,body,r.reviews);
    },"pinc-card"));
    const costs=el("section","pinc-card");
    costs.append(el("h3","","Как получилась сумма"));
    function breakdown(key){
      const item=r.lines.get(key);
      if(!item)return;
      costs.append(detail(line(titleOf[item.kind]||item.category,signed(item.sum)),body=>{
        if(previous){
          const old=previous.lines.get(key)?.sum??0;
          body.append(note("За прошлый период "+money(Math.abs(old))+" · "+compare(Math.abs(item.sum),Math.abs(old))));
        }
        rows(body,item.items,row=>eventRow(s,row));
      }));
    }
    for(const key of Object.keys(titleOf))if(key!=="withdraw")breakdown(key);
    for(const [key,item] of r.lines)if(item.kind==="expense")breakdown(key);
    if(!r.lines.has("revenue"))costs.firstChild.after(line("Оплаты клиентов","0 ₽"));
    if(r.underReview)costs.append(line("Исключено до сверки",signed(-r.underReview)));
    costs.append(line("Прибыль",r.known?money(r.profit):"—","pinc-total"));
    const personal=el("section","pinc-card");
    personal.append(r.withdrawn?detail(line("Забрал себе",money(r.withdrawn)),body=>{
      rows(body,r.lines.get("withdraw").items,row=>eventRow(s,row));
    }):line("Забрал себе","0 ₽"),line("Оставил в бизнесе",r.known?money(r.retained):"—","pinc-total"),
      note("Здесь прибыль за период за вычетом личных изъятий. Деньги на карте и наличные смотрите в кассе."));
    node.append(costs,personal,trend(s));
    if(r.perOrder.size)node.append(detail(line("Заработок по заказам",r.perOrder.size),body=>{
      orderList(s,body,r.perOrder.keys());
    },"pinc-card"));
  }

  function sourceInfo(s,body,g){
    body.append(el("h4","","Кто обратился впервые"),
      line("Обратились",g.contacts),line("Записались",g.booked),line("Оплатили",g.converted));
    if(g.contacts){
      body.append(note("Пока без записи — "+(g.contacts-g.booked)+". Записались и пока не оплатили — "+
        (g.booked-g.converted)+". Учтены и более поздние записи этих людей."));
    }
    if(g.ads){
      body.append(line("Цена обращения",money(g.contactPrice)),line("Цена клиента с оплатой",money(g.customerPrice)));
    }
    const dated=(title,field)=>{
      const entries=[...g.orders].filter(order=>(field!=="day"||!order.cancelled)&&within(order[field],...s.range));
      const head=line(title,entries.length);
      return entries.length?detail(head,box=>orderList(s,box,entries)):head;
    };
    body.append(el("h4","","Заказы за период"),
      dated("Записано","day"),dated("Отменено","cancelledDay"),dated("Оплачено","paid"),
      line("Выручка за вычетом возвратов",money(g.revenue)));
    const known=g.known;
    body.append(el("h4","","Что заработали"),
      line("Первые заказы",known?money(g.newProfit):"—"),
      line("Повторные заказы",known?money(g.repeatProfit):"—"));
    if(g.otherProfit)body.append(line("Другие операции",money(g.otherProfit)));
    if(g.ads){
      body.append(detail(line("Реклама",signed(-g.ads)),box=>{
        box.append(note("Если рекламу оплатили на несколько месяцев, здесь учтена только часть за выбранное время."));
        rows(box,g.expenses,row=>eventRow(s,row));
      }));
    }
    body.append(line("До общих расходов",known?money(g.profit):"—","pinc-total"));
    if(g.reviews.size)body.append(detail(line("На сверке",g.reviews.size),box=>orderList(s,box,g.reviews)));
    if(g.orders.size)body.append(detail(line("Все заказы источника",g.orders.size),box=>orderList(s,box,g.orders)));
  }
  function sources(s,node){
    const r=s.result,groups=[...r.groups.values()];
    const card=el("section","pinc-card"),title=el("div","pinc-top"),list=el("div","pinc-sources");
    function sort(key){
      s.sourceMetric=key;list.replaceChildren();
      const values=groups.map(g=>Math.abs(g[key]));
      const scale=Math.max(1,...values);
      for(const g of groups.sort((a,b)=>b[key]-a[key]||label(a.key).localeCompare(label(b.key),"ru"))){
        const header=el("div","pinc-source");
        const track=el("div","pinc-track"),bar=el("div",g[key]<0?"pinc-loss":"");
        bar.style.width=Math.abs(g[key])/scale*100+"%";track.append(bar);
        const unknown=key==="profit"&&!g.known;
        if(unknown)bar.hidden=true;
        header.append(line(label(g.key),key==="contacts"||key==="paid"?g[key]:unknown?"—":money(g[key])),track);
        list.append(detail(header,body=>sourceInfo(s,body,g)));
      }
    }
    title.append(el("h3","","Источники"),picker(sourceMetrics,s.sourceMetric,"Сравнить источники",sort));
    card.append(title,list);
    if(groups.length)sort(s.sourceMetric);
    else card.append(note("За выбранные даты обращений и оплат нет."));
    const overview=el("section","pinc-card");
    const total=key=>groups.reduce((sum,g)=>sum+g[key],0);
    overview.append(line("Обратились впервые",total("contacts")),line("Оплачено заказов",r.sales),
      line("Заработок до рекламы",r.known?money(r.linked):"—"),line("Затраты на рекламу",money(r.ads)),
      line("До общих расходов",r.known?money(r.linked-r.ads):"—","pinc-total"));
    if(r.pending)overview.append(detail(line("На сверке",r.reviews.size),body=>{
      body.append(note("Оплат с проверенными начислениями — "+r.confirmed+". Пока в заработок вошли только они."));
      orderList(s,body,r.reviews);
    }));
    node.append(overview,card,detail(el("span","","Как считаются источники"),body=>{
      body.append(note("Каждый телефон учитывается один раз, по первому обращению или заказу. Повторный заказ остаётся у первого источника. Заказы без телефона входят только в суммы и число заказов."),
        note("Обращения привязаны к первой дате контакта. Оплаты, отмены и возвраты попадают в период по дате самой операции."),
        note("Цена обращения — затраты на рекламу, разделённые на число новых обращений. Для цены клиента делим на число тех, кто оплатил заказ."),
        line("Общие расходы за период",money(r.common)),
        note("Здесь общие расходы бизнеса и доплаты без привязки к заказам. Они вычитаются один раз в обзоре."));
    },"pinc-card"));
  }

  function draw(s){
    if(current!==s)return;
    const node=el("div","pinc"),nav=el("div","pinc-nav");
    for(const [key,text] of [["overview","Обзор"],["sources","Откуда узнали"]]){
      const b=button(text,()=>{
        if(s.page===key)return;
        s.page=key;draw(s);
      });
      b.setAttribute("aria-pressed",String(s.page===key));nav.append(b);
    }
    s.result=summary(s.data,...s.range);
    node.append(nav,datesPanel(s));
    if(s.page==="sources")sources(s,node);else overview(s,node);
    const {undated,missingCancellation}=s.data;
    const issues=(list,title)=>detail(line(title,list.length),body=>{
      body.append(note("Эти операции не включены в период. Исторические данные требуют проверки."));
      orderList(s,body,list);
    },"pinc-card");
    if(undated.length)node.append(issues(undated,"Нет подтверждения или даты оплаты"));
    if(s.page==="sources"&&missingCancellation.length)
      node.append(issues(missingCancellation,"Нет даты отмены"));
    s.host.replaceChildren(node);
  }
  let current=null;
  function reset(){
    const s=current;current=null;
    if(s){s.controller.abort();s.host.replaceChildren();}
  }
  async function render(host,api){
    const prev=current&&current.host===host&&current.api.actorId===api.actorId?current:null;
    if(prev)prev.controller.abort();
    else reset();
    const s=current={api,host,controller:new AbortController(),
      period:prev?.period,range:prev?.range,
      page:api.section==="sources"&&prev?.api.section!=="sources"?"sources":prev?.page??"overview",
      metric:prev?.metric??"profit",sourceMetric:prev?.sourceMetric??"contacts"};
    const status=el("div","pinc","Считаем заработок…");status.setAttribute("role","status");
    if(!prev?.range)host.replaceChildren(status);
    host.inert=true;
    const timer=setTimeout(()=>s.controller.abort(),15000);
    try{
      const payload=await api.request("rpc/rabota_payment_income_v1","GET",undefined,{signal:s.controller.signal});
      await root.__rdAfterSwipe?.();
      if(current!==s)return;
      ensure(payload?.user_id===api.actorId&&api.actorId);
      s.data=prepare(payload);
      s.names=new Map(api.orders.map(order=>[order.id,order.name]));
      if(s.range)draw(s);
      else period(s,"month",s.data.today);
    }catch(error){
      if(current!==s)return;
      status.textContent=error instanceof ReportError?error.message:
        error?.status===403||error?.code==="42501"?"Доступ к отчёту закрыт.":
        "Не удалось получить данные о заработке. Проверьте соединение.";
      status.append(button("Обновить",()=>{if(current===s)void render(host,api);},"pinc-link"));
      host.replaceChildren(status);
    }finally{clearTimeout(timer);if(current===s)host.inert=api.canInteract?.()===false;}
  }
  root.__rdPaymentIncome=Object.freeze({render,reset});
})(typeof window==="undefined"?globalThis:window);
