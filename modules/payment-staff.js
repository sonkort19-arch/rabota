/* "Сотрудники" and "Мой заработок". Amounts are integer kopecks.
   Only the owner sees the directory. Employee details always come from the
   guarded statement RPC, never a filtered copy of the owner's snapshot. */
(function (root) {
  "use strict";
  let state=null;
  const roles={master:"Мастер",manager:"Менеджер",helper:"Помощник"};
  const labels={order:"Заказ",travel:"Дорога",minimum:"Доплата до минимума",
    assistance:"Помощь мастеру",correction:"Исправление",refund:"Возврат",
    fixed:"За неполный месяц",opening:"Учтено до запуска кассы",
    payout:"Выплата",held:"Оставил из оплаты",reallocated:"Зачтено при расчёте"};
  const received=new Set(["held","payout","reallocated","opening"]);
  const money=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
  const moscow=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"});
  const monthName=new Intl.DateTimeFormat("ru-RU",{month:"long",year:"numeric",timeZone:"UTC"});
  const rub=n=>money.format(n/100).replace(/,00$/,"")+"\u00a0₽";
  const sum=(rows,key)=>rows.reduce((value,row)=>value+row[key],0);
  const number=row=>row.order_number==null?"":" №"+String(row.order_number).padStart(5,"0");
  const monthOf=row=>row.day.slice(0,7);

  function el(tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className="pys-"+cls;
    if(text!=null)node.textContent=text;
    return node;
  }
  function button(title,cls,act){
    const b=el("button",cls,title);b.type="button";
    b.addEventListener("click",()=>act(b));return b;
  }
  function note(text){return el("span","note",text);}
  function pair(label,value){
    const line=el("div","pair");
    line.append(note(label),el("strong","money",value));return line;
  }
  function header(label,amount){
    const block=el("section","balance");
    block.append(el("span","",label),el("strong","",rub(amount)));return block;
  }
  function row(title,subtitle,value,onClick){
    const body=onClick?button("","row",onClick):el("div","row");
    const text=el("span","caption",title);
    if(subtitle)text.append(note(subtitle));
    body.append(text,el("strong","money",value));
    if(onClick)body.append(el("span","arrow","›"));
    return body;
  }
  function disposeStatement(s,retain=false){
    s?.statement?.dispose({retain});
    if(s){s.statement=null;s.sequence=(s.sequence||0)+1;}
    root.__rdPaymentRequests?.reset();
  }
  function directory(s){
    disposeStatement(s);
    const {snapshot}=s.api;
    const list=el("div","list");
    for(const person of snapshot.staff){
      const blurb=[roles[person.role],!person.active&&"Неактивен",person.review&&(person.holder&&!person.due?"Оплата клиента на сверке":"На сверке")].filter(Boolean);
      list.append(row(person.name,blurb.join(" · "),rub(person.due),()=>load(s,person.id)));
    }
    s.box.replaceChildren(header("К выплате сотрудникам",snapshot.salary_due),list);
    if(!list.childElementCount)list.append(note("Сотрудников пока нет"));
  }
  function back(s){
    return button("‹ Все сотрудники","back",()=>{
      s.id=null;s.month=null;s.paid=false;s.data=null;
      directory(s);
    });
  }
  function appendPage(list,items,renderRow,start=0){
    for(const item of items.slice(start,start+30))list.append(renderRow(item));
    if(items.length>start+30)list.append(button("Показать ещё","link",b=>{
      b.remove();appendPage(list,items,renderRow,start+30);
    }));
  }
  function events(s,host,rows){
    const tabs=el("div","tabs"),list=el("div","list");
    for(const [index,title] of ["Начисления","Выплаты"].entries()){
      const tab=button(title,"tab",()=>{
        s.paid=!!index;events(s,host,rows);host.firstChild.children[index].focus({preventScroll:true});
      });
      tab.setAttribute("aria-pressed",String(s.paid===!!index));
      tabs.append(tab);
    }
    const items=rows.filter(item=>received.has(item.kind)===s.paid);
    if(!items.length)list.append(note(s.paid?"За месяц нет выплат":"За месяц нет начислений"));
    appendPage(list,items,item=>{
      const title=item.kind==="order"&&item.service_type==="diagnostic"?"Диагностика":labels[item.kind]||"Начисление";
      const day=item.kind==="fixed"&&item.work_from?item.work_from:item.day;
      const detail=[(item.kind==="fixed"?"С ":"")+day.slice(8)+"."+day.slice(5,7)];
      if(item.kind==="opening")detail.push("Без списания из кассы");
      if(item.cash)detail.push("Наличные "+rub(item.cash));
      if(item.card)detail.push("Карта "+rub(item.card));
      return row(title+number(item),detail.join(" · "),rub(item.amount),
        item.order_id&&s.api.openOrder?()=>s.api.openOrder(item.order_id):null);
    });
    host.replaceChildren(tabs,list);
  }
  function holderStatement(s,jobs){
    const view=el("details","detail");
    const resolved=jobs.filter(j=>j.status!=="review");
    view.append(el("summary","","Как видит мастер"),
      note("По заказам, оплаченным в этом месяце. Учёт с 20 декабря 2026 года."));
    if(resolved.length!==jobs.length)view.append(note("Заказы на сверке не входят в итог."));
    for(const [field,title] of [["work","Работа"],["bonus","Доплата"],["travel","Дорога"],
        ["held","Оставил из оплаты"],["paid","Выдано отдельно"],["due","Осталось выдать"]]){
      view.append(pair(title,rub(sum(resolved,field))));
    }
    const statuses={review:"На сверке",refunded:"Возврат",paid:"Выплачено",partial:"Частично выплачено",
      pending:"К выплате",held:"Оставил из оплаты"};
    view.addEventListener("toggle",()=>appendPage(view,jobs,job=>{
      const subtitle=job.status==="partial"?"Получено "+rub(job.received)+" · Осталось "+rub(job.due):statuses[job.status];
      return row("Заказ"+number(job),subtitle,job.status==="review"?"—":rub(job.earned),
        job.order_id&&s.api.openOrder?()=>s.api.openOrder(job.order_id):null);
    }),{once:true});
    return view;
  }
  function period(s,host){
    const {data:d,month}=s;
    const rows=d.history.filter(r=>monthOf(r)===month);
    const terms=d.months?.find(m=>m.month===month);
    const overview=el("section","card");
    overview.append(pair("Начислено",rub(sum(rows.filter(r=>!received.has(r.kind)),"amount"))),
      pair(d.restricted?"Доступные выплаты":"Выплачено",rub(sum(rows.filter(r=>received.has(r.kind)),"amount"))));
    if(d.restricted)overview.append(note("Часть выплат скрыта по правам доступа."));
    if(terms?.fixed!=null&&terms.work_from){
      overview.append(note("Сумма за неполный месяц с "+terms.work_from.slice(8)+"."+terms.work_from.slice(5,7)+
        " уже включает комиссии по заказам."));
    }else if(terms?.minimum){
      overview.append(pair("Минимум",rub(terms.minimum)));
      if(terms.topup>0)overview.append(note(terms.closed?
        "Доплата "+rub(terms.topup)+" уже включена в начисления.":
        "Если закрыть месяц сейчас, доплата составит "+rub(terms.topup)+"."));
    }
    if(d.activity){
      const stats=d.activity.find(a=>a.month===month);
      overview.append(note("Записано заказов "+(stats?.booked||0)+" · Оплачено "+(stats?.paid||0)));
    }
    const log=el("section","events");
    host.replaceChildren(overview);
    const jobs=s.jobs.filter(j=>monthOf(j)===month);
    if(jobs.length)host.append(holderStatement(s,jobs));
    host.append(log);events(s,log,rows);
  }
  function details(s){
    const {data:d,api,box,self}=s;
    box.replaceChildren();
    if(!self)box.append(back(s),el("h3","name",d.name));
    const total=header(self?"К получению за всё время":"К выплате за всё время",d.due);
    total.append(el("span","lifetime","Начислено "+rub(d.earned)+" · Получено "+rub(d.paid)));
    box.append(total);
    if(self&&api.delegated)box.append(button("Зарплаты сотрудников","link",()=>api.delegated()));
    if(!self){
      if(d.review)box.append(note(d.holder&&!d.due?
        "Зарплата закрыта. В кассе Рауля осталось уточнить получателя оплаты клиента.":
        "Расчёт требует сверки. Выплата временно недоступна."));
      else if(!d.active)box.append(note("Сотрудник неактивен. Выплата недоступна."));
      else if(d.due>0){
        if(api.snapshot.started_at)box.append(button("Выплатить","pay",b=>api.payout(d.id,b)));
        else box.append(note("Чтобы провести выплату, укажите начальные остатки в кассе."));
      }
      if(d.holder)box.append(button("Касса Рауля","link",()=>api.wallet()));
    }
    if(d.configured===false)box.append(note("Условия начислений ещё не настроены."));
    s.jobs=(d.statement||[]).map(job=>({...job,day:moscow.format(new Date(job.paid_at))}));
    const current=d.today.slice(0,7);
    const months=new Set([current,...d.history.map(monthOf),...s.jobs.map(monthOf),
      ...(d.months||[]).map(m=>m.month),...(d.activity||[]).map(m=>m.month)]);
    if(!months.has(s.month))s.month=current;
    const bar=el("label","bar","Период"),select=el("select","month"),body=el("div","period");
    for(const month of [...months].sort().reverse()){
      const text=monthName.format(new Date(month+"-01T00:00:00Z")).replace(/\s*г\.$/,"");
      select.append(new Option(text[0].toUpperCase()+text.slice(1),month));
    }
    select.value=s.month;
    select.onchange=()=>{s.month=select.value;period(s,body);};
    bar.append(select);
    box.append(bar,body);period(s,body);
  }
  async function earnings(s,retain){
    const {api,data:d,self}=s;
    // Keep the previous, inert statement in place until the second guarded
    // read finishes. Never expose a partial report during a return swipe.
    const box=retain?document.createDocumentFragment():s.box;
    const actions=el("div","period"),current=()=>s===state&&s.data===d;
    box.replaceChildren();
    if(!self)box.append(back(s),el("h3","name",d.name));
    let legacyPayout=null;
    if(self&&api.delegated)actions.append(button("Зарплаты сотрудников","link",()=>api.delegated()));
    if(!self){
      if(d.holder)actions.append(button("Касса Рауля","link",()=>api.wallet()));
      if(d.review)actions.append(note(d.holder&&!d.due?"Зарплата закрыта. В кассе осталось уточнить оплату.":"Расчёт требует сверки."));
      else if(!d.active)actions.append(note("Сотрудник неактивен."));
      else if(!d.holder&&d.due>0&&api.snapshot.started_at){
        legacyPayout=button("Выплатить","pay",b=>api.payout(d.id,b));
        actions.append(legacyPayout);
      }
    }
    const refresh=async()=>{
      if(!current())return;
      if(!self&&api.refresh)return api.refresh();
      return load(s,s.id);
    };
    const statement=s.statement=root.__rdEarnStatement.render(box,{
      ...api,actions,detail:d,master:d.holder,today:d.today,id:d.id,current,
      selection:s.selection,
      balance:()=>api.snapshot?.wallet_balance,
      denied:()=>{if(current())reset();},
      renderLog(host,rows){
        const log=el("details","detail"),body=el("section","events");
        log.append(el("summary","","История начислений и выплат"),body);
        host.replaceChildren(log);events(s,body,rows);
      }
    });
    if(retain){
      await statement.ready;
      if(!current()||s.statement!==statement)return;
      s.box.replaceChildren(box);
    }
    if(!d.holder&&d.active){
      const requests=el("div","period");
      actions.prepend(requests);
      root.__rdPaymentRequests?.render(requests,{...api,detail:d,self,refresh,legacyPayout});
    }
  }
  async function load(s,id,retain=false){
    disposeStatement(s,retain);
    const sequence=s.sequence;
    if(s.id!==id)s.selection={};
    s.id=id;
    // Keep an already rendered statement visible, but never let its payout
    // controls run until its own guarded RPC has also completed.
    s.box.inert=retain;
    if(!retain)s.box.replaceChildren(note("Загружаем расчёт…"));
    try{
      const data=await s.api.request("rpc/rabota_payment_staff_v1","POST",{p_member:id});
      await root.__rdAfterSwipe?.();
      if(state!==s||sequence!==s.sequence)return;
      if(!data?.id||data.id!==(s.self?s.api.actorId:id)||!Array.isArray(data.history)||
        (s.self&&data.role!=="manager"))throw Error("Некорректная выписка");
      const sameRole=s.data?.role===data.role&&s.data?.holder===data.holder;
      s.data=data;
      if(root.__rdRights?.earningsEnabled?.()&&root.__rdEarnStatement&&
        (data.holder||data.role==="manager"&&data.configured!==false))await earnings(s,retain&&sameRole);
      else details(s);
    }catch(error){
      if(state!==s||sequence!==s.sequence)return;
      const denied=error?.code==="42501"||[401,403].includes(error?.status);
      s.box.replaceChildren(note(denied?"Нет доступа к расчёту.":"Не удалось загрузить расчёт."));
      if(!s.self&&!denied)s.box.append(back(s));
      if(!denied)s.box.append(button("Повторить","link",()=>load(s,id)));
    }finally{if(state===s&&sequence===s.sequence)s.box.inert=false;}
  }
  function reset(){
    disposeStatement(state);
    if(state)state.box.remove();
    state=null;
  }
  function render(host,api,self=false){
    const prev=state?.host===host&&state.self===self&&state.api.actorId===api.actorId?state:null;
    if(prev&&!self&&prev.id&&prev.data?.id===prev.id&&(!api.employeeId||api.employeeId===prev.id)){
      prev.api=api;
      return load(prev,prev.id,true);
    }
    reset();
    const s=state={host,api,self,box:el("div","staff"),paid:prev?.paid||false,month:prev?.month};
    host.replaceChildren(s.box);
    const id=prev&&prev.api.employeeId===api.employeeId?prev.id:api.employeeId;
    if(self||id)return load(s,self?null:id);
    directory(s);
  }
  root.__rdPaymentStaff={render,renderSelf:(host,api)=>render(host,api,true),reset,
    pause:()=>{if(state&&!state.self)disposeStatement(state,true);}};
})(window);
