/* One owner workspace over the existing payment, payroll and wallet events.
   No balances, names or payment payloads are persisted by this view. */
"use strict";
((root)=>{
  const model=root.__rdPaymentHistory;
  const tabs=[["cash","Касса"],["income","Мой заработок"],["staff","Сотрудники"],["wallet","Касса Рауля"]];
  const kindNames={receipt:"Оплата заказа",refund:"Возврат клиенту",wallet_in:"Получено от Рауля",
    wallet_out:"Передано Раулю",payout:"Выплата зарплаты",deposit:"Внесение",withdraw:"Личное изъятие",
    correction:"Исправление оплаты",expense:"Расход",transfer:"Перевод",adjust:"Корректировка остатка"};
  const labels={opening:"На начало",incoming:"Поступило",expenses:"Расходы бизнеса",payout:"Выплаты сотрудникам",
    withdraw:"Личные изъятия",refund:"Возвраты клиентам",other:"Другие списания",transfer:"Переводы",correction:"Корректировки"};
  const periods={today:"Сегодня",week:"Эта неделя",month:"Этот месяц",range:"Выбрать даты"};
  const formatter=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2});
  const precision=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
  const rub=n=>Number.isSafeInteger(n)?(n%100?precision:formatter).format(n/100)+" ₽":"—";
  const signed=n=>(n>0?"+":"")+rub(n);
  const dateLabel=new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",year:"numeric",timeZone:"Europe/Moscow"});
  const timeLabel=new Intl.DateTimeFormat("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"});
  const stamp=t=>dateLabel.format(new Date(t))+" · "+timeLabel.format(new Date(t));
  const el=(tag,cls="",value)=>{
    const node=document.createElement(tag);node.className=cls;
    if(value!=null)node.textContent=String(value);
    return node;
  };
  const button=(value,cls,fn)=>{
    const node=el("button",cls,value);node.type="button";
    node.addEventListener("click",()=>fn(node));return node;
  };
  const paths={
    withdraw:"M12 19V5m-6 6 6-6 6 6",deposit:"M12 5v14m-6-6 6 6 6-6",
    expense:"M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2ZM9 10h6m-6 4h4",
    more:"M5 12h.2M12 12h.2M19 12h.2",
    transfer:"M4 8h16l-4-4M20 16H4l4 4",adjust:"M9 5H5v16h14V5h-4M9 3h6v4H9Zm0 11 2 2 4-5",
    payout:"M16 20v-1a6 6 0 0 0-12 0v1M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm4 1h4m-2-2v4",
    next:"m10 6 6 6-6 6",down:"m6 9 6 6 6-6",close:"m6 6 12 12M6 18 18 6",
    card:"M3 5h18v14H3Zm0 5h18M6 15h3",cash:"M2 5h20v14H2Zm13 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM6 12h.1M18 12h.1",
    wallet:"M4 7V5c0-1 .9-2 2-2h10M4 7h16v13H4V7Zm16 5h-6v4h6",
    calendar:"M4 5h16v16H4ZM8 3v4m8-4v4M4 10h16",
    history:"M4 12a8 8 0 1 1 2 5m-2-5V7m0 5h5m3-4v5l3 1"
  };
  function icon(key){
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path=document.createElementNS(svg.namespaceURI,"path");
    svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
    path.setAttribute("d",paths[key]||paths.history);svg.append(path);return svg;
  }
  function line(label,amount,cls=""){
    const node=el("div","py-line "+cls);
    node.append(el("span","",label),el("strong","",amount));return node;
  }
  const enabled=()=>root.__rdRights?.paymentsEnabled?.()&&currentRole==="owner"&&!!currentUser?.id;
  const panel=()=>document.getElementById("rdPayments");
  const wallet=()=>document.getElementById("rdWallet");
  const valid=s=>state===s&&enabled()&&s.user===currentUser.id&&s.scope===accessGeneration;
  const active=s=>valid(s)&&!panel().hidden;
  const lastTab=()=>state&&valid(state)?state.tab:null;
  const scrollTop=()=>state?.scroll[lastTab()]||0;
  function rememberScroll(offset){
    if(state&&active(state))state.scroll[state.tab]=offset;
  }
  const intents=root.__rdCreateWriteIntents("owner-payments");
  let state=null,modal=null;
  function dismiss(){
    const node=modal;modal=null;
    if(node){node.close();node.remove();}
  }
  function sheet(title){
    dismiss();
    const d=modal=el("dialog","py-sheet");
    const heading=el("h2","",title),top=el("div","py-sheet-top");
    heading.id="pySheetHeading";d.setAttribute("aria-labelledby",heading.id);
    const close=button("","py-close",dismiss);
    close.setAttribute("aria-label","Закрыть");close.append(icon("close"));
    top.append(heading,close);d.append(top);
    d.addEventListener("close",()=>{if(modal===d)modal=null;d.remove();});
    d.addEventListener("click",e=>{if(e.target!==d)return;
      const r=d.getBoundingClientRect();if(e.clientY<r.top||e.clientY>r.bottom||e.clientX<r.left||e.clientX>r.right)dismiss();
    });
    document.body.append(d);d.showModal();return d;
  }
  function pause(s){
    clearInterval(s.poll);
    s.controller?.abort();s.controller=null;
    s.orderId=null;s.transferIds=null;
    dismiss();root.__rdPaymentActions?.close();
    if(s.tab==="staff")root.__rdPaymentStaff.pause();
    if(s.body)s.body.inert=true;
    s.stale=true;
  }
  function hide(){
    if(!state)return;
    if(!valid(state)||state.writing)return reset();
    if(panel().hidden)return;
    pause(state);
    if(state.tab==="wallet")root.__rdWallet.show(false);
    panel().hidden=true;
  }
  function reset(){
    if(!state)return;
    const s=state;state=null;
    pause(s);
    root.__rdPaymentIncome?.reset();root.__rdPaymentStaff?.reset();
    root.__rdWallet.reset();
    panel().hidden=true;panel().replaceChildren();
  }
  const conflict=error=>["40001","PT409"].includes(error?.code);
  const definite=error=>conflict(error)||error?.status>=400&&error.status<500&&error.status!==408;
  function message(error){
    if(conflict(error))return error.message;
    if(error?.status===403||error?.code==="42501")return "Доступ изменился. Обновите приложение.";
    if(error instanceof TypeError||error?.status>=500)return "Нет ответа сервера. Проверьте соединение.";
    return error?.message||"Проверьте соединение.";
  }
  function check(s){
    if(!valid(s))throw Error("Сеанс изменился. Откройте платежи заново.");
  }
  function request(s,path,method,payload,opts){
    check(s);
    const run=signal=>dbRequest(path,method,payload,{...opts,signal}).then(value=>{check(s);return value;});
    if(opts?.signal)return run(opts.signal);
    return sharedServices.withRequestDeadline(run,15000,"Сервер не ответил вовремя.");
  }
  async function action(s,kind,data){
    check(s);
    if(s.writing)throw Error("Дождитесь сохранения операции.");
    if(!active(s)||s.stale)throw Error("Сначала обновите остатки в кассе.");
    if(!navigator.onLine)throw Error("Нет сети. Операция не отправлена.");
    const input={p_action:kind,p_data:data};
    s.writing=true;
    let intent,submitted=false,confirmed=false;
    const send=(op,body)=>request(s,"rpc/rabota_payment_action_v1","POST",
      {p_request_id:intent.requestId,p_action:op,p_data:body});
    try{
      intent=await intents.get(s.user,input,{expectedKey:s.unresolved?.key});
      check(s);
      let result;
      if(intent.reused){
        result=await send("check",{});
        if(typeof result?.ok!=="boolean")throw Error("Не удалось проверить прошлую запись.");
      }
      if(!result?.ok){
        submitted=true;
        try{result=await send(kind,data);}
        catch(error){
          if(definite(error))throw error;
          result=await send("check",{}).catch(()=>null);
          if(!result?.ok)throw Object.assign(Error("Ответ не получен. Проверьте запись с прежними данными."),{uncertain:true});
        }
      }
      if(result?.ok!==true||!result.id)throw Object.assign(Error("Нет подтверждения операции."),{uncertain:true});
      confirmed=true;s.unresolved=null;
      await intents.finish(intent).catch(()=>{});
      if(valid(s)){
        void refreshFinance(true).catch(()=>{});
        await load(s,{force:true});
      }
      return result;
    }catch(error){
      const definitive=definite(error);
      if(intent&&!confirmed&&(submitted||intent.reused)){
        if(definitive&&submitted){s.unresolved=null;await intents.finish(intent).catch(()=>{});}
        else{s.unresolved=intent;error.uncertain=true;}
      }
      if(valid(s)&&(conflict(error)||kind==="start"&&error?.code==="23505")){
        s.stale=true;
        s.status.replaceChildren(el("span","","Данные изменились. Нужно сверить остатки."),
          button("Обновить","py-secondary",()=>load(s,{force:true})));
      }
      throw Object.assign(Error(message(error)),{uncertain:!!error.uncertain,code:error.code});
    }finally{s.writing=false;}
  }
  function context(s){
    return {snapshot:s.snapshot,actorId:s.user,get orders(){return getOrders();},section:s.section,employeeId:s.employeeId,
      request:(...args)=>request(s,...args),action:(kind,data)=>action(s,kind,data),
      refresh:()=>load(s,{force:true}),wallet:()=>go(s,"wallet"),openOrder:id=>openOrder(s,id),
      payout:(id,trigger)=>edit(s,"payout",{member_id:id},trigger),
      raulExpense:()=>{check(s);go(s,"wallet");root.__rdWallet.openExpense();}};
  }
  function edit(s,kind,row,trigger){
    if(!valid(s))return;
    if(s.stale||!s.snapshot?.started_at){s.status.scrollIntoView({block:"center"});return;}
    dismiss();
    root.__rdPaymentActions.open(kind,context(s),row,trigger);
  }
  function openOrder(s,id){
    if(!valid(s))return;
    const {user,scope,employeeId,section}=s;
    dismiss();
    if(!root.__rdNavigate("orders"))return false;
    return root.__rdOpenOrderDetail?.(String(id),()=>{
      if(currentUser?.id===user&&accessGeneration===scope&&root.__rdCurrentPage==="orders")
        root.__rdNavigate("payments",true,employeeId,section);
    });
  }
  function start(s){
    const card=el("section","py-box py-start");
    card.append(el("h2","","Сколько денег сейчас?"),
      el("p","","Укажи фактические остатки без денег у Рауля. Предыдущие операции сохранятся в истории."));
    const form=el("form","py-start-form");
    function field(key,title){
      const label=el("label","",title),input=el("input");
      input.type="text";input.name=key;input.required=true;
      input.inputMode="decimal";input.autocomplete="off";input.placeholder="0,00";input.maxLength=13;
      label.append(input);form.append(label);return input;
    }
    const cardInput=field("card","На карте, ₽"),cashInput=field("cash","Наличные, ₽");
    const submit=el("button","py-primary","Проверить остатки");
    const error=el("p","py-error");error.setAttribute("role","alert");
    form.append(submit,error);
    form.onsubmit=e=>{
      e.preventDefault();
      const card=model.cents(cardInput.value),cash=model.cents(cashInput.value);
      if(card===null||cash===null){error.textContent="Укажи обе суммы с точностью до копейки.";return;}
      error.textContent="";
      const d=sheet("Начальные остатки");
      d.append(line("На карте",rub(card)),line("Наличные",rub(cash)),line("Всего",rub(card+cash),"py-total"),
        el("p","","Касса начнёт отсчёт после подтверждения. Сверь суммы с деньгами на руках и в банке."));
      const problem=el("p","py-error");problem.setAttribute("role","alert");
      d.append(problem,button("Начать учёт","py-primary",async btn=>{
        btn.disabled=true;
        try{await action(s,"start",{cash,card,version:s.snapshot.version});if(d===modal)dismiss();}
        catch(e){
          btn.disabled=false;problem.textContent=message(e);
          if(s.stale){
            btn.hidden=true;
            d.append(button("Обновить остатки","py-secondary",()=>{dismiss();void load(s,{force:true});}));
          }
        }
      }));
    };
    card.append(form);return card;
  }
  function shortcuts(s){
    const bar=el("div","py-actions");
    for(const [key,title] of [["expense","Расход"],["withdraw","Изъять"],["more","Ещё"]]){
      const btn=button("","py-shortcut py-"+key,b=>key==="more"?more(s):edit(s,key,null,b));
      btn.append(icon(key),el("span","",title));bar.append(btn);
    }
    return bar;
  }
  function more(s){
    const d=sheet("Ещё");
    for(const [key,title] of [["deposit","Внести деньги"],["transfer","Перевод между кассами"],["payout","Выплатить зарплату"],["adjust","Сверка кассы"]]){
      const b=button("","py-menu-item",()=>edit(s,key,null,s.body.querySelector(".py-more")));
      b.append(icon(key),el("span","",title),icon("next"));d.append(b);
    }
  }
  function hero(s){
    const snap=s.snapshot;
    const block=el("section","py-hero");
    const grid=el("div","py-pockets");
    for(const [key,title,amount] of [["all","Всего в кассе",snap.cash+snap.card],["card","На карте",snap.card],["cash","Наличные",snap.cash]]){
      const b=button("","py-balance py-"+key,()=>{
        s.filter=key;s.limit=40;
        for(const target of block.querySelectorAll("button"))target.setAttribute("aria-pressed",String(target===b));
        historyView(s);
      });
      const name=el("span","",title);
      if(key!=="all")name.prepend(icon(key));
      b.setAttribute("aria-pressed",String(s.filter===key));
      b.append(name,el("strong",amount>=1000000000?"py-large":"",rub(amount)));
      (key==="all"?block:grid).append(b);
    }
    block.append(grid);return block;
  }
  function obligations(s){
    const {wallet_balance:b,wallet_pending:pending,wallet_issues:issues,staff,salary_due,free,started_at}=s.snapshot;
    const group=el("section","py-box py-obligations");
    function row(name,title,amount,hint,fn){
      const r=fn?button("","py-obligation",fn):el("div","py-obligation");
      const item=el("span","",title);
      if(hint)item.append(el("small","",hint));
      const badge=el("span","py-symbol");badge.append(icon(name));
      r.append(badge,item,el("strong",amount<0?"py-negative":"",rub(amount)));
      if(fn)r.append(icon("next"));
      group.append(r);
    }
    row("wallet",issues?"Сверка с Раулем":b<0?"К возврату Раулю":"У Рауля к передаче",Number.isSafeInteger(b)?Math.abs(b):null,
      issues?"Нужно уточнить получателя":pending?"Ожидает подтверждения "+rub(Math.abs(pending)):"",()=>go(s,"wallet"));
    row("payout","К выплате сотрудникам",salary_due,"",()=>go(s,"staff"));
    if(started_at)row("cash",free<0?"Не хватает на выплаты":"Свободные деньги",Math.abs(free),
      staff.some(p=>p.review&&p.due>0)?"Предварительно, есть оплата на сверке":"");
    if(free<0)group.lastElementChild.classList.add("py-shortage");
    return group;
  }
  function periodPicker(s){
    const d=sheet("Период"),today=model.day(Date.now());
    for(const kind of ["today","week","month"]){
      const b=button(periods[kind],"py-menu-item",()=>select({kind}));
      b.prepend(icon("calendar"));
      if(kind===s.period.kind)b.classList.add("py-highlight");
      d.append(b);
    }
    function select(period){s.period=period;s.limit=40;dismiss();historyView(s);}
    const form=el("form","py-range"),[start,end]=model.dates(s.period);
    const date=(label,value)=>{
      const item=el("label","",label),input=el("input");
      input.type="date";input.max=today;input.required=true;input.value=value;
      item.append(input);form.append(item);return input;
    };
    const from=date("С",start),to=date("По",end);
    from.onchange=()=>{to.min=from.value;if(to.value<from.value)to.value=from.value;};
    form.append(el("button","py-primary","Показать"));
    form.onsubmit=e=>{e.preventDefault();if(from.value<=to.value)select({kind:"range",start:from.value,end:to.value});};
    d.append(form);
  }
  function title(s,row){
    const data=row.data;
    const person=s.snapshot.staff.find(p=>p.id===data.member_id);
    const order=data.order_number??getOrders().find(o=>o.id===data.order_id)?.referenceCode;
    const prefix=kindNames[row.kind]||"Операция";
    if(row.kind==="payout"&&person)return "Зарплата · "+person.name;
    if(row.kind==="transfer")return row.card>0?"С наличных на карту":"С карты в наличные";
    if(row.kind==="expense"&&data.category_id){
      const category=s.snapshot.categories.find(c=>c.id===data.category_id);
      if(category)return category.name;
    }
    return (data.title||prefix)+(order&&!data.title?.includes("№")?" · №"+order:"");
  }
  function details(s,row){
    const d=sheet(title(s,row)),data=row.data;
    d.append(el("p","",data.paid_day?"Оплачено "+dateLabel.format(new Date(data.paid_day))+" · Время не указано":
      data.undated?"Дата оплаты не указана":stamp(row.at_time)));
    if(row.status==="void")d.append(el("strong","py-negative","Операция отменена"));
    if(data.before_start)d.append(el("p","","До начала учёта. В текущие остатки не входит."));
    if(data.cash_effect===false){
      const amount=data.customer_amount??data.amount;
      if(amount)d.append(line("Сумма",rub(amount)));
      d.append(el("p","",data.receiver==="master"?"Оплата у мастера. В кассу войдёт только подтверждённая передача.":"Без движения денег в кассе компании."));
    }else{
      if(row.card)d.append(line("На карте",signed(row.card)));
      if(row.cash)d.append(line("Наличными",signed(row.cash)));
    }
    const actor=data.actor_name||s.snapshot.staff.find(p=>p.id===row.actor)?.name;
    if(actor)d.append(line("Записал",actor));
    const recorded=data.recorded_at||data.created_at;
    if(data.paid_day)d.append(line("Закрыли в приложении",stamp(row.at_time)));
    if(recorded&&stamp(recorded)!==stamp(row.at_time))d.append(line("Время записи",stamp(recorded)));
    if(data.voided_at)d.append(line("Отменено",stamp(data.voided_at)));
    if(data.source){
      const source=root.__rdClientWhatsApp?.CLIENT_SOURCES?.find(entry=>entry.value===data.source);
      d.append(line("Реклама",source?.label||data.source),line("Месяцев",data.months));
    }
    for(const text of new Set([data.note,data.input?.note,data.input?.reason,data.reason,data.void_reason].filter(Boolean)))d.append(el("p","",text));
    if(data.order_id){
      d.append(button("Открыть заказ","py-secondary",()=>openOrder(s,data.order_id)));
      const order=getOrders().find(o=>o.id===data.order_id);
      if(row.kind==="receipt"&&row.status==="active"&&order?.paid&&order.status==="Выполнен"&&root.__rdRefundPayment){
        d.append(button("Вернуть деньги","py-secondary",async()=>{
          dismiss();
          if(await root.__rdRefundPayment(data.order_id,s.history)&&valid(s))await load(s,{force:true});
        }));
      }
    }
    if(["wallet_in","wallet_out"].includes(row.kind))d.append(button("Открыть кассу Рауля","py-secondary",()=>{dismiss();go(s,"wallet");}));
    if(row.status==="active"&&data.manual&&data.input&&!data.before_start){
      const entry={...row,input:data.input};
      if(["deposit","withdraw","payout","transfer","expense"].includes(row.kind))
        d.append(button("Исправить","py-secondary",()=>edit(s,row.kind,entry,s.history)));
      d.append(button("Отменить операцию","py-danger",()=>edit(s,"void",entry,s.history)));
    }
  }
  function addRows(s,rootNode,rows,filter,limit){
    let lastDay="";
    for(const row of rows.slice(0,limit)){
      if(!row.data.undated&&row.day!==lastDay){
        lastDay=row.day;
        rootNode.append(el("h3","py-date",dateLabel.format(new Date(lastDay))));
      }
      const amount=model.delta(row,filter),data=row.data;
      const voided=row.status==="void",archived=data.before_start;
      const outside=data.cash_effect===false;
      const color=voided||outside||!amount?"":amount>0?"py-plus":"py-minus";
      const r=button("","py-row "+color+(voided?" py-void":""),()=>details(s,row));
      const mark=el("span","py-symbol");
      mark.append(icon(row.kind==="transfer"?"transfer":amount>0?"deposit":row.kind==="expense"?"expense":"withdraw"));
      const item=el("span","py-row-name",title(s,row));
      const method=data.undated?"Способ не указан":outside?data.review?"Уточнить получателя":data.receiver==="master"?"У мастера":"Вне кассы":
        row.cash&&row.card?"Наличные и карта":row.cash?"Наличные":"Карта";
      item.append(el("small","",[data.paid_day?"Получено ранее":data.undated?"Без даты":timeLabel.format(new Date(row.at_time)),method,
        voided?"Отменено":archived?"До старта":""].filter(Boolean).join(" · ")));
      const display=outside?rub(data.customer_amount??data.amount??data.profit_expense):!amount&&row.kind==="transfer"?rub(Math.abs(row.card)):signed(amount);
      r.append(mark,item,el("strong","",display),icon("next"));rootNode.append(r);
    }
    if(!rows.length)rootNode.append(el("p","py-empty","За этот период операций нет"));
  }
  function historyView(s){
    const h=s.history;
    if(!h)return;
    const report=model.balance(s.snapshot,s.filter,s.period);
    const top=el("div","py-history-title");
    const period=button(s.period.kind==="range"?"Период":periods[s.period.kind],"py-period",()=>periodPicker(s));
    period.append(icon("down"));
    top.append(el("h2","",s.filter==="all"?"Операции":s.filter==="card"?"По карте":"Наличные"),period);
    h.replaceChildren(top);
    if(s.period.kind==="range")h.append(el("p","py-range-label",[report.start,report.end].map(d=>dateLabel.format(new Date(d))).join(" — ")));
    if(report.valid){
      const view=el("details","py-summary"),summary=el("summary");
      const movement=report.closing-report.stats.opening;
      summary.append(el("span","","Сводка за период"),el("strong","",signed(movement)),icon("down"));
      view.append(summary);
      for(const [key,value] of Object.entries(report.stats))if(value||key==="opening")
        view.append(line(key==="opening"&&report.partial?"При запуске":labels[key],key==="opening"?rub(value):signed(value)));
      view.append(line(report.end===model.day(Date.now())?"Сейчас":"На конец дня",rub(report.closing),"py-total"));
      if(report.partial)view.append(el("small","py-tip","Отсчёт с "+stamp(s.snapshot.started_at)));
      h.append(view);
    }
    const rows=report.rows.filter(row=>row.data.cash_effect!==false||row.status==="void");
    const outside=report.rows.filter(row=>row.data.cash_effect===false&&row.status!=="void");
    if(!report.valid&&report.rows.length)h.append(el("small","py-tip","История до начала учёта остатков"));
    if(outside.length){
      const group=el("details","py-summary py-outside");
      const head=el("summary","", "Вне кассы · "+outside.length);
      head.append(icon("down"));group.append(head);
      addRows(s,group,outside,s.filter,outside.length);h.append(group);
    }
    if(s.filter==="all"){
      const undated=s.snapshot.rows.filter(row=>row.data.undated);
      if(undated.length){
        const group=el("details","py-summary py-undated");
        const head=el("summary","","Архив без даты оплаты · "+undated.length);
        head.append(icon("down"));group.append(head);
        group.addEventListener("toggle",()=>{
          if(group.open&&group.childElementCount===1)addRows(s,group,undated,"all",undated.length);
        });
        h.append(group);
      }
    }
    addRows(s,h,rows,s.filter,s.limit);
    if(s.limit<rows.length)h.append(button("Показать ещё","py-secondary",()=>{
      s.limit+=40;historyView(s);
    }));
  }
  function historyForOrder(s,id){
    const rows=s.snapshot.rows.filter(row=>row.data.order_id===id||(["wallet_in","wallet_out"].includes(row.kind)&&s.transferIds?.includes(row.id)));
    const d=sheet("Операции по заказу");
    if(!rows.length){
      d.append(el("p","","Проверьте расчёт по заказу в кассе Рауля."),
        button("Касса Рауля","py-secondary",()=>{dismiss();go(s,"wallet");}));
    }else addRows(s,d,rows,"all",rows.length);
  }
  function cash(s){
    const body=s.pages.cash;
    body.replaceChildren();
    s.history=el("section","py-history");s.history.tabIndex=-1;
    if(s.snapshot.started_at)body.append(hero(s),shortcuts(s));
    else body.append(start(s));
    body.append(obligations(s),s.history);
    historyView(s);
    s.cashDay=model.day(Date.now());
  }
  function draw(s){
    if(s.tab==="staff")return root.__rdPaymentStaff.render(s.body,context(s));
    if(s.tab==="income")return income(s,s.section);
    if(!s.cashDay)cash(s);
    if(s.orderId){historyForOrder(s,s.orderId);s.orderId=null;}
  }
  function income(s,section){
    // The read-only report needs neither the cash snapshot nor a retained
    // copy of the order list. It may finish while another tab owns the screen.
    return root.__rdPaymentIncome.render(s.pages.income,{
      actorId:s.user,section,get orders(){return getOrders();},
      request:(...args)=>request(s,...args),openOrder:id=>openOrder(s,id),
      canInteract:()=>active(s)&&s.tab==="income"&&!s.stale
    });
  }
  // Prepare only immediate neighbours. The directory and cash use the same
  // validated snapshot; a cold income report is an optional read, never a write.
  function prepare(s){
    const tab=s.tab;
    const schedule=root.requestIdleCallback||root.requestAnimationFrame;
    schedule(()=>{
      if(!active(s)||s.tab!==tab||s.stale||document.hidden||panel().closest("[data-rd-swiping]"))return;
      if(tab==="income"){
        if(!s.cashDay)cash(s);
        if(!s.pages.staff.childElementCount)
          root.__rdPaymentStaff.render(s.pages.staff,{...context(s),employeeId:null});
      }else if(!s.pages.income.childElementCount&&navigator.onLine&&!navigator.connection?.saveData&&
          !/2g/.test(navigator.connection?.effectiveType)){
        void income(s,"income");
      }
    });
  }
  function errorView(s,error){
    if(!valid(s))return;
    s.stale=true;
    s.body.inert=true;
    if([401,403].includes(error?.status)||error?.code==="42501"){
      root.__rdCancelModuleSwipe?.();
      s.snapshot=null;s.cashDay=null;dismiss();root.__rdPaymentActions.close();
      root.__rdPaymentStaff.reset();root.__rdPaymentIncome.reset();root.__rdWallet.reset();
      for(const body of Object.values(s.pages))body.replaceChildren();
      s.history=null;
    }
    s.status.replaceChildren(el("span","",(s.snapshot?"Показаны прежние данные. ":"")+message(error)),
      button("Обновить","py-secondary",()=>load(s,{force:true})));
  }
  async function load(s,{force=false}={}){
    if(!active(s)||s.tab==="wallet")return;
    if(s.controller&&!force)return;
    if(force){s.stale=true;s.body.inert=true;}
    s.controller?.abort();
    const controller=s.controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),15000);
    try{
      const data=await request(s,"rpc/rabota_payments_v1","GET",undefined,{signal:controller.signal});
      await root.__rdAfterSwipe?.();
      if(!active(s)||s.controller!==controller)return;
      const snap=model.verify(data,s.snapshot);
      const changed=snap!==s.snapshot;
      if(changed||s.cashDay!==model.day(Date.now()))s.cashDay=null;
      s.status.replaceChildren();s.stale=false;
      s.snapshot=snap;
      s.body.inert=false;
      if(changed||force||s.tab==="cash"&&!s.cashDay)draw(s);
      if(force)prepare(s);
    }catch(error){
      if(valid(s)&&s.controller===controller)errorView(s,error);
    }finally{
      clearTimeout(timeout);
      if(s.controller===controller)s.controller=null;
    }
  }
  function go(s,to){
    if(!active(s)||s.writing||modal||s.tab===to)return;
    root.__rdNavigate("payments",true,null,to);
  }
  // The global gesture controller handles axis locking, velocity, interruption
  // and cancellation. The wallet lives next to the payments host in the shell.
  function swipeContext(target){
    const s=state;
    if(!s||!active(s)||s.writing||modal||!target.closest("#appScreen"))return null;
    const tab=s.tab,buttons=Array.from(s.nav.querySelectorAll("[data-payment-tab]")),key=b=>b.dataset.paymentTab;
    const screen=document.getElementById("appScreen");
    const outgoing=tab==="wallet"?[wallet()]:[s.status,s.body];
    return {buttons,key,index:buttons.findIndex(b=>key(b)===tab),dock:s.nav,screen,outgoing,
      valid:()=>active(s)&&!s.writing&&!modal&&s.tab===tab,
      commit:to=>go(s,to),
      preview(to){
        if(to==="wallet")root.__rdWallet.preview();
        const body=to==="wallet"?wallet():s.pages[to];
        const node=body.childElementCount?body:el("div","rd-panel rd-swipe-loading",tabs.find(([id])=>id===to)[1]);
        const offset=s.scroll[to]||0;
        // A scrolled page can have a partly or completely off-screen tab strip.
        // Move both strips then, otherwise keep the shared strip in place.
        const separate=screen.scrollTop>0||offset>0;
        const navHeight=separate?0:s.nav.getBoundingClientRect().height;
        if(separate)outgoing.push(s.nav);
        return {node,scrollTop:offset,mount(overlay){
          if(separate){
            const strip=s.nav.cloneNode(true);
            for(const b of strip.children){
              if(key(b)===to)b.setAttribute("aria-current","page");
              else b.removeAttribute("aria-current");
              b.removeAttribute("data-payment-tab");
            }
            overlay.prepend(strip);
          }else overlay.style.setProperty("--py-nav-height",navHeight+"px");
          panel().append(overlay);
        },cleanup(){
          if(separate)outgoing.pop();
          if(node!==wallet())node.remove();
        }};
      }};
  }
  function preview(){
    if(!lastTab()||!panel().hidden)return null;
    const view={node:panel(),scrollTop:scrollTop()};
    if(state.tab==="wallet"){
      root.__rdWallet.preview();
      const marker=document.createComment("wallet"),content=wallet();
      view.mount=overlay=>{
        content.replaceWith(marker);
        overlay.append(content);
        document.getElementById("appScreen").append(overlay);
      };
      view.cleanup=()=>marker.replaceWith(content);
    }
    return view;
  }
  function show(section,employeeId){
    if(!enabled())return;
    const tab=section==="sources"?"income":tabs.find(([name])=>name===section)?.[0]||"cash";
    const node=panel();
    if(state?.writing&&valid(state))return;
    if(!state||!valid(state)){
      reset();
      const s=state={user:currentUser.id,scope:accessGeneration,filter:"all",period:{kind:"today"},limit:40,
        scroll:{},pages:{cash:el("div","py-content"),income:el("div","py-content"),staff:el("div","py-content")},
        status:el("div","py-status"),nav:el("nav","py-tabs")};
      s.nav.setAttribute("aria-label","Разделы платежей");s.status.setAttribute("role","status");
      for(const [key,title] of tabs){
        const b=button(title,"py-tab",()=>go(s,key));
        b.dataset.paymentTab=key;s.nav.append(b);
      }
      node.replaceChildren(s.nav,s.status);
    }
    const s=state;
    const previous=s.stale?null:s.snapshot;
    pause(s);
    node.hidden=false;
    s.tab=tab;s.employeeId=employeeId;s.section=section;
    for(const b of s.nav.children){
      if(b.dataset.paymentTab===tab)b.setAttribute("aria-current","page");
      else b.removeAttribute("aria-current");
    }
    if(s.body!==s.pages[tab]){
      s.body?.remove();
      s.body=s.pages[tab];
      if(s.body)node.append(s.body);
    }
    s.status.replaceChildren();
    root.__rdWallet.show(tab==="wallet");
    if(tab==="wallet")return;
    if(tab==="staff")void root.__rdWallet.prepare(previous);
    // The old rendering is read-only until the new snapshot is verified.
    s.body.inert=true;
    if(!s.body.childElementCount)s.status.textContent="Проверяем данные…";
    if(tab==="cash")s.poll=setInterval(()=>{
      if(!document.hidden&&active(s)&&!s.writing&&!modal&&!document.querySelector("dialog[open]")&&s.snapshot?.started_at)
        void load(s);
    },30000);
    void load(s,{force:true});
  }
  function refresh(){
    if(state&&active(state)&&!state.writing&&!modal&&!document.hidden&&!document.querySelector("dialog[open]"))
      void load(state,{force:true});
  }
  function openOrderHistory(id,transferIds=[]){
    if(!enabled()||!root.__rdNavigate("payments",true,null,"cash")||!state)return false;
    state.orderId=id;state.transferIds=transferIds;
    return true;
  }
  root.__rdPayments=Object.freeze({show,hide,refresh,reset,openOrderHistory,enabled,swipeContext,preview,lastTab,rememberScroll,scrollTop});
})(window);
