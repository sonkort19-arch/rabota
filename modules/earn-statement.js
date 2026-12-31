/* Same server projection for the employee and the owner's staff card.
   A period filters earnings, never the available salary or settlement balance. */
(function(root){
  "use strict";
  const fmt=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
  const money=n=>Number.isSafeInteger(n)?fmt.format(n/100).replace(/,00$/,"")+" ₽":"—";
  const local=d=>d?.split("-").reverse().join(".")||"";
  const plus=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
  const el=(tag,c,t)=>{
    const node=document.createElement(tag);node.className="pys-"+c;
    if(t!=null)node.textContent=t;return node;
  };
  const note=text=>el("span","note",text);
  const btn=(title,type,onClick)=>{
    const b=el("button",type,title);b.type="button";b.onclick=onClick;return b;
  };
  const pair=(label,n)=>{
    const node=el("div","pair");node.append(note(label),el("strong","money",money(n)));return node;
  };
  function span(type,today,from,to){
    const first=today.slice(0,7)+"-01";
    if(type==="today")return [today,today];
    if(type==="week"){
      const monday=plus(today,-(new Date(today).getUTCDay()+6)%7);
      return [monday,plus(monday,6)];
    }
    if(type==="month")return [first,plus(plus(first,32).slice(0,7)+"-01",-1)];
    if(type==="previous")return [plus(first,-1).slice(0,7)+"-01",plus(first,-1)];
    if(type==="range")return [from,to];
    return [null,null];
  }
  function entry(o,master,api){
    const forecast=["unpaid","upcoming"].includes(o.status);
    const d=el("details","job"),head=el("summary","job-head"),caption=el("span","job-info");
    const id=o.order_number?"№"+String(o.order_number).padStart(5,"0"):"";
    caption.append(el("strong","job-name",o.name||id||"Заказ"));
    const meta=[local(o.day||o.appointment_date),o.name&&id,o.service_type==="diagnostic"?"Диагностика":o.service_type==="flush"?"Промывка":""];
    caption.append(note(meta.filter(Boolean).join(" · ")));
    const label={unpaid:"Оплата не отмечена",review:"На сверке",refunded:"Возврат",
      free:"Бесплатно",upcoming:"Ожидается"}[o.status];
    if(label)caption.append(el("span",o.status==="unpaid"?"warning":"note",label));
    if(o.order_id){
      const photo=el("span","photo");photo.setAttribute("aria-hidden","true");head.append(photo);
      root.__rdPortraits?.card?.(photo,o.order_id);
    }
    head.append(caption,el("strong","money",money(master?o.work:o.earned)));
    d.append(head);
    d.addEventListener("toggle",()=>{
      if(!d.open||d.childElementCount>1)return;
      const body=el("div","breakdown");
      const add=(title,n)=>{if(Number.isSafeInteger(n))body.append(pair(title,n));};
      add("Стоимость услуги",o.service);
      if(o.tariff)body.append(note(o.tariff));
      if(master){
        add("За работу"+(Number.isFinite(o.rate)?" · "+o.rate+"%":""),o.work);
        if(o.bonus)add("Доплата на помощника",o.bonus);
        if(o.travel)add("Дорога",o.travel);
        add(forecast?"Всего ожидается":"Всего начислено",o.earned);
        if(!forecast){
          if(o.held)add("Оставил себе",o.held);
          if(o.paid)add("Получил отдельно",o.paid);
          if(o.due)add("Осталось получить",o.due);
          if(o.closed)body.append(note("Учтено до открытия кассы"));
        }
      }else add(forecast?"Ожидаемый бонус":"Бонус за заказ",o.earned);
      if(o.status==="review")body.append(note("Сумма появится после сверки."));
      if(forecast)body.append(note(o.earned==null?"Стоимость уточняется.":"Расчёт предварительный. В сумму к выплате не входит."));
      if(o.order_id&&api.openOrder)body.append(btn("Открыть заказ","link",()=>api.openOrder(o.order_id)));
      d.append(body);
    });
    return d;
  }
  function history(s,data){
    const list=el("section","list"),tabs=el("div","tabs");
    const rows=data.orders.filter(o=>(o.status==="upcoming")===s.upcoming);
    for(const [i,t] of ["Выполненные","Предстоящие"].entries()){
      const b=btn(t,"tab",()=>{s.upcoming=!!i;history(s,data);s.jobs.firstChild.children[i].focus({preventScroll:true});});
      b.setAttribute("aria-pressed",String(s.upcoming===!!i));tabs.append(b);
    }
    if(!rows.length)list.append(note(s.upcoming?"Предстоящих заказов за период нет.":"Выполненных заказов за период нет."));
    function more(k){
      for(const row of rows.slice(k,k+25))list.append(entry(row,s.master,s.api));
      if(rows.length>k+25)list.append(btn("Показать ещё","link",ev=>{ev.currentTarget.remove();more(k+25);}));
    }
    more(0);s.jobs.replaceChildren(tabs,list);
  }
  function draw(s,data){
    const {master,detail:d}=s.api;
    const total=el("section","balance"),card=el("section","card");
    const forecast=data.orders.filter(o=>o.status==="unpaid"||o.status==="upcoming");
    const from=data.from,to=data.to;
    const inPeriod=r=>(!from||r.day>=from)&&(!to||r.day<=to);
    const historyRows=d?.history?.filter(inPeriod)||[];
    const sum=k=>historyRows.filter(r=>k.includes(r.kind)).reduce((a,r)=>a+r.amount,0);
    const amount=master?data.work:d.due;
    total.append(el("span","title",master?"Личный заработок":"Осталось получить за всё время"),
      el("strong","hero",money(amount)));
    if(master){
      total.append(el("span","lifetime",[from,to].filter(Boolean).map(local).join(" – ")));
      if(data.bonus)card.append(pair("Доплата на помощника",data.bonus));
      if(data.travel)card.append(pair("Дорога",data.travel));
      card.append(pair("Всего начислено",data.earned),pair("Оставил из оплат",data.held));
      if(data.paid)card.append(pair("Выдано отдельно",data.paid));
      if(data.orders.some(o=>o.closed&&o.held==null))card.append(note("Прошлые расчёты закрыты. Для части заказов способ получения неизвестен."));
      const b=s.api.balance?.();
      if(Number.isSafeInteger(b))card.append(pair(b<0?"Компания должна сейчас":"К передаче сейчас",Math.abs(b)));
      if(data.orders.some(o=>o.status==="review"))card.append(note("Заказы на сверке будут учтены после уточнения."));
    }else{
      total.append(el("span","lifetime","Начислено "+money(d.earned)+" · Получено "+money(d.paid)));
      const extra=sum(["minimum"]);
      const commissions=sum(["order","refund","correction"]);
      card.append(pair("Бонусы за заказы",commissions));
      if(commissions!==data.earned)card.append(note("Заказы показаны по дате оплаты, изменения бонусов по дате начисления."));
      if(extra)card.append(pair("Доплата до гарантии",extra));
      card.append(pair("Начислено за период",sum(["order","refund","minimum","correction","fixed"])),
        pair(d.restricted?"Доступные выплаты":"Получено за период",sum(["payout","opening"])));
      const terms=d.months?.find(m=>m.month===from?.slice(0,7)&&m.month===to?.slice(0,7));
      if(terms?.daily)card.append(note("Гарантия на сегодня "+money(terms.guarantee)+
        (terms.unpaid_days?" · Дней без оплаты "+terms.unpaid_days:"")));
      if(terms?.starts_on)card.append(note("Начало работы "+local(terms.starts_on)+". Бонусы входят в гарантию."));
      if(d.restricted)card.append(note("Часть выплат скрыта по правам доступа."));
    }
    if(forecast.length){
      card.append(pair(master?"Ожидается за работу":"Ожидаемые бонусы",master?data.expected_work:data.expected));
      if(forecast.some(o=>o.earned==null))card.append(note("Заказы без точной цены в прогноз не входят."));
    }
    s.hero.replaceChildren(total);s.summary.replaceChildren(card);
    history(s,data);
    if(s.api.renderLog)s.api.renderLog(s.log,historyRows);
  }
  function render(host,api){
    const s={api,master:api.master,hero:el("div","period"),summary:el("div","period"),jobs:el("div","period"),
      log:el("div","period"),upcoming:false};
    const today=api.today,bar=el("label","bar","Период"),select=el("select","month");
    const choice={today:"Сегодня",week:"Неделя",month:"Месяц",previous:"Прошлый месяц",all:"Весь период",range:"Выбрать даты"};
    for(const [value,name] of Object.entries(choice))select.add(new Option(name,value));
    select.value=api.selection?.key||"month";bar.append(select);
    const form=el("div","dates"),fields=["С","По"].map(title=>{
      const label=el("label","date",title),input=el("input","input");
      input.type="date";label.append(input);form.append(label);return input;
    });
    const dates=api.selection?.dates||span("month",today);
    fields.forEach((v,i)=>{v.value=dates[i];});
    form.hidden=true;
    const status=el("div","note");status.setAttribute("role","status");
    host.append(s.hero);
    if(api.actions)host.append(api.actions);
    host.append(bar,form,status,s.summary,s.jobs,s.log);
    let active=null,disposed=false,sig="";
    function clear(){for(const node of [s.hero,s.summary,s.jobs,s.log])node.replaceChildren();sig="";}
    const valid=()=>!disposed&&api.current();
    async function load(quiet=false){
      if(!valid()||quiet&&active)return;
      active?.abort();active=null;
      const [from,to]=span(select.value,today,fields[0].value,fields[1].value);
      if(api.selection)Object.assign(api.selection,{key:select.value,dates:fields.map(f=>f.value)});
      form.hidden=select.value!=="range";
      if(!quiet)clear();
      if(!form.hidden&&(!from||!to||from>to)){status.textContent="Проверьте начало и конец периода.";return;}
      if(!quiet)status.textContent="Загружаем заказы…";
      const controller=active=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),15000);
      try{
        const data=await api.request("rpc/rabota_earn_statement_v1","POST",
          {p_member:api.id,p_from:from,p_to:to},{signal:controller.signal});
        await root.__rdAfterSwipe?.();
        if(!valid()||active!==controller)return;
        if(data?.member_id!==api.id||data.role!==(api.master?"master":"manager")||!Array.isArray(data.orders))
          throw Error("Неверная выписка");
        const key=JSON.stringify([data,api.balance?.()]);
        if(key!==sig){draw(s,data);sig=key;}
        status.replaceChildren();
      }catch(e){
        if(!valid()||active!==controller)return;
        clear();
        if(e?.code==="42501"||[401,403].includes(e?.status)){status.textContent="Нет доступа к выписке.";api.denied?.();return;}
        status.replaceChildren(note("Не удалось загрузить расчёт."),btn("Повторить","link",()=>load()));
      }finally{clearTimeout(timeout);if(active===controller)active=null;}
    }
    select.onchange=()=>load();for(const f of fields)f.onchange=()=>load();
    return {ready:load(),refresh:()=>load(true),dispose({retain=false}={}){
      disposed=true;active?.abort();
      if(!retain)clear();
    }};
  }
  root.__rdEarnStatement=Object.freeze({render});
})(window);
