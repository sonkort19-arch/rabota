/* Inline actions in the existing personal statement and the owner's staff card.
   All amounts here are integer kopecks. The server owns the payment and its balance. */
(function(root){
  "use strict";
  const intents=root.__rdCreateWriteIntents("earn-requests");
  const amountFormat=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
  const timeFormat=new Intl.DateTimeFormat("ru-RU",{day:"2-digit",month:"2-digit",year:"numeric",
    hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"});
  const money=n=>Number.isSafeInteger(n)&&n>=0;
  const rub=n=>money(n)?amountFormat.format(n/100).replace(/,00$/,"")+"\u00a0₽":"—";
  const entry=n=>money(n)?String(Math.floor(n/100))+(n%100?","+String(n%100).padStart(2,"0"):""):"";
  const parse=input=>{
    const text=input.value.trim().replace(/[\u00a0\u202f]/g," ");
    if(text.includes(" ")&&!/^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/.test(text))return null;
    return root.__rdPaymentHistory.cents(text.replaceAll(" ",""));
  };
  const at=value=>Number.isFinite(Date.parse(value))?timeFormat.format(new Date(value)):"";
  const day=value=>value.split("-").reverse().join(".");
  const denied=e=>e?.code==="42501"||e?.status===403||e?.status===401;
  const definitive=e=>denied(e)||e?.status>=400&&e.status<500&&e.status!==408||
    ["40001","PT409","23505","23514","22023"].includes(e?.code);
  const statusLabels={requested:"Заявка на выплату",partial:"Частично выплачено",issued:"Ожидает подтверждения",
    disputed:"Есть расхождение",confirmed:"Получение подтверждено",adjusted:"Сумма исправлена",rejected:"Заявка отклонена"};
  const pending=row=>["requested","partial","issued","disputed"].includes(row.status);
  const safeError=error=>["40001","PT409"].includes(error?.code)?"Данные изменились. Обновите расчёт.":
    denied(error)?"Доступ изменился. Откройте расчёт заново.":
    error?.code==="WRITE_INTENT_STORAGE"?error.message:
    ["23514","22023"].includes(error?.code)&&/^[А-ЯЁ]/.test(error.message)?error.message:
    "Не удалось выполнить действие. Проверьте данные и соединение.";
  function el(tag,cls="",text=""){
    const node=document.createElement(tag);
    if(cls)node.className="pqr-"+cls;
    node.textContent=text;return node;
  }
  function button(label,act,style="primary"){
    const b=el("button",style,label);
    b.type="button";b.onclick=act;return b;
  }
  function note(text){return el("span","note",text);}
  function pair(label,value){
    const row=el("div","line");
    row.append(el("span","",label),el("strong","",value));return row;
  }
  function field(parent,name,label,value="",type="text"){
    const row=el("label","field",label),input=el("input");
    input.type=type;input.name=name;input.value=value;
    input.autocomplete="off";input.required=true;
    if(type==="text"){
      input.inputMode="decimal";input.placeholder="0,00";input.maxLength=14;
    }
    row.append(input);parent.append(row);return input;
  }
  function reason(parent,name,label){
    const input=field(parent,name,label);
    input.inputMode="text";input.maxLength=160;input.placeholder="Укажите причину";return input;
  }
  function errorLine(){
    const node=el("div","error");
    node.setAttribute("role","alert");return node;
  }
  function lock(node,locked){
    node.setAttribute("aria-busy",String(locked));
    for(const child of node.querySelectorAll("button,input,textarea,select")){
      if(locked&&!child.disabled){child.disabled=true;child.dataset.pqrLock="1";}
      else if(!locked&&child.dataset.pqrLock){child.disabled=false;delete child.dataset.pqrLock;}
    }
  }
  function focus(node){node?.focus({preventScroll:true});}
  function submitButton(label){
    const node=el("button","primary",label);node.type="submit";return node;
  }

  let state=null;
  function reset(){
    if(!state)return;
    clearTimeout(state.timer);state.read?.abort();state.host.replaceChildren();state=null;
  }
  function render(host,api){
    reset();
    const {self,detail,legacyPayout,actorId}=api;
    if(detail.role!=="manager"||!detail.id||!actorId||self&&detail.id!==actorId)return;
    if(legacyPayout)legacyPayout.hidden=true;
    const s=state={host,api};
    const member=detail.id,wrap=el("section","wrap"),content=el("div","content"),problem=errorLine();
    wrap.setAttribute("aria-label","Заявки и выплаты");
    wrap.append(content,problem);host.replaceChildren(wrap);
    const valid=()=>state===s&&wrap.isConnected&&!wrap.closest("[hidden]");
    function schedule(){
      clearTimeout(s.timer);
      if(valid())s.timer=setTimeout(()=>{
        if(!valid()){if(state===s)reset();return;}
        if(!document.hidden&&!s.busy&&!s.retry)void load(true);else schedule();
      },15000);
    }
    function stop(){
      if(legacyPayout)legacyPayout.hidden=true;
      reset();host.append(note("Доступ изменился. Откройте расчёт заново."));
    }
    async function rpc(action,payload,read=false){
      if(!valid())throw Error("Сеанс изменился.");
      const abort=new AbortController(),timeout=setTimeout(()=>abort.abort(),15000);
      if(read)s.read=abort;
      try{
        const data=await api.request("rpc/rabota_earn_"+action+"_v1","POST",
          {p_member:member,...payload},{signal:abort.signal});
        if(!data||typeof data.enabled!=="boolean"||data.enabled&&
          (data.member_id!==member||!money(data.due)||!Array.isArray(data.requests)))
          throw Error("Нет подтверждения операции.");
        return data;
      }finally{
        clearTimeout(timeout);
        if(s.read===abort)s.read=null;
      }
    }
    async function load(quiet=false){
      if(!valid()||s.busy||s.read||s.retry)return;
      try{
        const data=await rpc("requests",{},true);
        if(!valid()||s.busy)return;
        if(!data.enabled){
          if(legacyPayout)legacyPayout.hidden=false;
          reset();return;
        }
        const changed=s.data&&JSON.stringify(data)!==JSON.stringify(s.data);
        if(!s.data||changed){
          const editing=!!content.querySelector("form");
          s.data=data;draw();
          if(editing)problem.textContent="Данные изменились. Проверьте сумму ещё раз.";
          if(changed&&data.due!==detail.due)void api.refresh?.();
        }else if(!content.querySelector("form"))problem.replaceChildren();
      }catch(error){
        if(!valid()||s.busy||error?.name==="AbortError")return;
        if(denied(error)){stop();return;}
        if(!quiet||!s.data)content.replaceChildren();
        problem.replaceChildren(note("Не удалось обновить заявки."),button("Повторить",()=>load(),"secondary"));
      }finally{if(valid())schedule();}
    }
    async function save(action,data,checkOnly=false){
      if(!valid()||s.busy||s.retry&&!checkOnly)return;
      if(navigator.onLine===false){
        if(!s.retry)problem.textContent="Нет сети. Операция не отправлена.";
        return;
      }
      clearTimeout(s.timer);s.busy=true;s.read?.abort();
      lock(content,true);lock(problem,true);
      const payload={p_member:member,p_action:action,p_data:data};
      let intent,result,sent=false;
      try{
        intent=await intents.get(actorId,payload,{expectedKey:s.retry?.key});
        if(!valid())return;
        const receipt=()=>rpc("requests",{p_request_id:intent.requestId});
        if(intent.reused||checkOnly)result=await receipt();
        if(!valid())return;
        if(result?.ok!==true&&!checkOnly){
          sent=true;
          try{result=await rpc("action",{p_action:action,p_request_id:intent.requestId,p_data:data});}
          catch(error){
            if(definitive(error)||!valid())throw error;
            result=await receipt();
          }
        }
        if(!valid())return;
        if(result?.ok!==true){
          if(checkOnly&&result?.ok===false){
            s.retry=null;
            problem.textContent="Запись не найдена. Проверьте данные и повторите действие.";
            return;
          }
          throw Error("Нужна проверка записи.");
        }
        s.retry=null;
        await intents.finish(intent).catch(()=>{});
        if(!valid())return;
        s.data={enabled:true,member_id:result.member_id,due:result.due,requests:result.requests};
        draw();
        // Refresh the directory and till after an acknowledged write only.
        // A failure here must never resubmit the write.
        try{await api.refresh?.();}catch{
          if(valid())problem.textContent="Действие сохранено. Обновите расчёт.";
        }
      }catch(error){
        if(!valid())return;
        if(denied(error)){stop();return;}
        if(intent&&(sent||intent.reused)&&(!sent||!definitive(error))){
          s.retry=intent;
          problem.replaceChildren(note("Нет подтверждения. Сначала проверьте, сохранилась ли операция."),
            button("Проверить запись",()=>save(action,data,true),"secondary"));
        }else{
          if(intent)await intents.finish(intent).catch(()=>{});
          if(!valid())return;
          problem.replaceChildren(el("span","",safeError(error)),button("Обновить расчёт",()=>api.refresh?.(),"secondary"));
        }
      }finally{
        s.busy=false;
        if(valid()){
          if(!s.retry)lock(content,false);
          lock(problem,false);schedule();
        }
      }
    }
    function edit(action,row,payment){
      if(!valid()||s.busy||s.retry)return;
      const form=el("form","panel"),fields=el("div","fields"),error=errorLine();
      const limit=Math.min(s.data.due,row?.remaining??s.data.due);
      const props=row?{id:row.id,version:row.version}:{};
      const mixed=action==="adjust"&&payment.cash>0&&payment.card>0;
      const submit=submitButton({request:"Отправить заявку",issue:"Выдал деньги",reject:"Отклонить заявку",
        dispute:"Отправить на сверку",adjust:"Исправить на "+rub(payment?.actual)}[action]);
      const cancel=button("Отмена",()=>{draw();focus(content.querySelector("button"));},"secondary");
      const title={request:"Запросить выплату",issue:"Выдать деньги",reject:"Отклонить заявку",
        dispute:"Есть расхождение",adjust:"Исправить выплату"}[action];
      form.setAttribute("aria-label",title);
      form.append(el("strong","title",title),fields,error,submit,cancel);
      let amount,method,cash,comment;
      if(action==="request"||action==="issue"){
        fields.append(pair(action==="request"?"Можно получить":"Можно выдать",rub(limit)));
        amount=field(fields,"amount","Сумма, ₽",entry(limit));
      }
      if(action==="issue"||mixed&&payment.actual>0){
        if(mixed)fields.append(pair("Получено",rub(payment.actual)));
        const label=el("label","field","Способ выплаты");
        method=el("select");method.name="method";
        for(const [key,name] of [["cash","Наличные"],["card","Карта"],["mixed","Наличные + карта"]])
          method.append(new Option(name,key));
        method.value=mixed?"mixed":api.snapshot?.cash===0&&api.snapshot?.card>0?"card":"cash";
        label.append(method);fields.append(label);
        cash=field(fields,"cash","Наличными, ₽");
        const card=note("");fields.append(card);
        const update=()=>{
          cash.parentElement.hidden=cash.disabled=card.hidden=method.value!=="mixed";
          const a=mixed?payment.actual:parse(amount),c=parse(cash);
          card.textContent=money(a)&&money(c)&&c<=a?"На карту "+rub(a-c):"Укажите наличную часть выплаты.";
        };
        if(amount)amount.oninput=update;
        method.onchange=cash.oninput=update;update();
      }
      if(action==="issue")fields.append(note("Нажмите после передачи денег. Сумма сразу спишется из кассы."));
      if(action==="dispute"){
        fields.append(pair("Указано в выплате",rub(payment.amount)));
        amount=field(fields,"amount","Получено фактически, ₽");
        comment=reason(fields,"comment","Что не совпало");
      }
      if(action==="reject")comment=reason(fields,"reason","Причина отказа");
      if(action==="adjust")fields.append(note("В кассу и к выплате вернётся "+rub(payment.amount-payment.actual)+"."));
      form.onsubmit=event=>{
        event.preventDefault();
        if(!valid()||s.busy||s.retry)return;
        error.textContent="";
        const a=mixed?payment.actual:amount?parse(amount):null;
        const warn=message=>{error.textContent=message;};
        if(comment&&!comment.value.trim())return warn("Укажите причину.");
        if(action==="reject")return save(action,{...props,reason:comment.value.trim()});
        if(action==="dispute"){
          if(!money(a)||a>=payment.amount)return warn("Укажите полученную сумму от нуля до "+rub(payment.amount-1)+".");
          return save(action,{...props,actual:a,comment:comment.value.trim()});
        }
        if(!mixed&&(!money(a)||!a||a>limit))return warn("Укажите сумму от 0,01 ₽ до "+rub(limit)+".");
        if(action==="request")return save(action,{amount:a});
        const c=a===0||method.value==="card"?0:method.value==="cash"?a:parse(cash);
        if(!money(c)||c>a||a&&method.value==="mixed"&&(c===0||c===a))
          return warn("Проверьте разбивку между наличными и картой.");
        if(mixed&&(c>payment.cash||a-c>payment.card))return warn("По каждому способу можно только уменьшить выданную сумму.");
        return save(action,{...props,cash:c,card:a-c});
      };
      content.replaceChildren(form);problem.replaceChildren();focus(form.querySelector("input,select"));
    }
    function history(rows){
      const list=el("details","panel");
      list.append(el("summary","","История заявок"));
      for(const row of rows){
        const group=el("div","item");
        group.append(pair(statusLabels[row.status],rub(row.amount)),note(at(row.created_at)));
        if(row.reason)group.append(note(row.reason));
        for(const p of row.payments){
          const item=el("div","payment");
          item.append(pair("Выдано",rub(p.amount)),note(at(p.issued_at)));
          if(!self&&money(p.cash)&&money(p.card)){
            item.append(note([p.cash&&"Наличные "+rub(p.cash),p.card&&"Карта "+rub(p.card)].filter(Boolean).join(" · ")));
          }
          if(p.status==="confirmed")item.append(note("Получение подтверждено · "+at(p.responded_at)));
          if(money(p.actual)&&p.status!=="confirmed"){
            item.append(pair("Фактически",rub(p.actual)),note(p.comment));
            if(p.adjusted_at)item.append(note("Исправлено · "+at(p.adjusted_at)));
          }
          group.append(item);
        }
        list.append(group);
      }
      return list;
    }
    function draw(){
      const data=s.data,row=data.requests.find(pending);
      content.replaceChildren();problem.replaceChildren();
      const issueAllowed=!!api.snapshot?.started_at&&detail.active&&!detail.review;
      if(row){
        const panel=el("section","panel"),p=row.payments[0],args={id:row.id,version:row.version};
        const openPayment=row.status==="issued"||row.status==="disputed";
        panel.append(pair(statusLabels[row.status],rub(openPayment?p.amount:row.remaining)));
        if(openPayment){
          panel.append(note("Выдано · "+at(p.issued_at)));
          if(row.remaining>0)panel.append(pair("Остаток заявки",rub(row.remaining)));
          if(row.status==="issued"){
            if(self){
              panel.append(button("Получила",()=>save("confirm",args)),
                button("Есть расхождение",()=>edit("dispute",row,p),"secondary"));
            }else panel.append(note("Деньги уже списаны. Ждём подтверждения сотрудника."));
          }else{
            panel.append(pair("Получено фактически",rub(p.actual)),note(p.comment));
            if(!self&&issueAllowed){
              panel.append(note("Если это ошибка, в кассу и к выплате вернётся "+rub(p.amount-p.actual)+"."),
                button("Исправить на "+rub(p.actual),()=>p.cash&&p.card?edit("adjust",row,p):save("adjust",args)));
            }else if(self)panel.append(note("Владелец проверит сумму."));
          }
        }else{
          panel.append(note("Заявка на "+rub(row.amount)+" · "+at(row.created_at)));
          if(!self){
            if(issueAllowed&&data.due>0)panel.append(button("Выдать деньги",()=>edit("issue",row)));
            panel.append(button(row.status==="partial"?"Отклонить остаток":"Отклонить",()=>edit("reject",row),"secondary"));
          }else panel.append(note("Заявка у владельца."));
        }
        content.append(panel);
      }else if(data.due>0&&(self||issueAllowed)){
        content.append(self?button("Запросить выплату",()=>edit("request")):
          button("Выплатить",()=>edit("issue")));
      }
      if(data.requests.length)content.append(history(data.requests));
      if(!content.childElementCount)content.append(note("Открытых заявок нет."));
    }
    void load();
  }

  /* Vacations change only future guaranteed accruals. The owner's card uses
     the same user-scoped request transport as payroll settings. */
  function vacation(host,{member,actor,valid,request}){
    if(!member||!actor||!root.__rdRights?.earningsEnabled?.())return;
    const panel=el("details","panel"),body=el("div","fields"),error=errorLine();
    panel.append(el("summary","","Отпуск"),body,error);
    panel.classList.add("pqr-vacation");panel.hidden=true;host.append(panel);
    const current=()=>panel.isConnected&&valid();
    let busy=false,uncertain;
    async function send(payload={}){
      if(!current()||busy)return;
      const write=!!payload.p_action;
      if(write&&navigator.onLine===false){
        if(!uncertain)error.textContent="Нет сети. Операция не отправлена.";
        return;
      }
      busy=true;lock(body,true);lock(error,true);
      let intent,submitted=false;
      try{
        const data={p_member:member,...payload};
        if(write){
          intent=await intents.get(actor,["vacation",data],{expectedKey:uncertain?.key});
          if(!current())return;
          data.p_request_id=intent.requestId;submitted=true;
        }
        const result=await request("rabota_vacation_v1",data);
        if(!current())return;
        if(!result||typeof result.enabled!=="boolean"||
          result.enabled&&(!result.today||!result.earliest||!Array.isArray(result.items)))throw Error();
        if(intent)await intents.finish(intent).catch(()=>{});
        uncertain=null;
        if(!current())return;
        if(!result.enabled){panel.remove();return;}
        panel.hidden=false;error.replaceChildren();draw(result);
      }catch(e){
        if(!current())return;
        if(denied(e)){panel.remove();return;}
        panel.hidden=false;
        if(!write){
          error.replaceChildren(note("Не удалось загрузить отпуска."),button("Повторить",()=>send(),"secondary"));
        }else if(submitted&&!definitive(e)){
          uncertain=intent;
          error.replaceChildren(note("Нет подтверждения записи."),button("Повторить с теми же данными",()=>send(payload),"secondary"));
        }else{
          if(intent)await intents.finish(intent).catch(()=>{});
          uncertain=null;
          error.replaceChildren(el("span","",safeError(e)),button("Обновить отпуска",()=>send(),"secondary"));
        }
      }finally{
        busy=false;
        if(current()){if(!uncertain)lock(body,false);lock(error,false);}
      }
    }
    function draw({items,earliest,today}){
      const min=earliest>today?earliest:today;
      body.replaceChildren(note("В оплачиваемом отпуске гарантия начисляется каждый день. В отпуске без оплаты начисление приостанавливается."));
      if(min>today)body.append(note("Начало ежедневного расчёта — "+day(min)+"."));
      for(const entry of items){
        const row=el("div","item");
        row.append(el("strong","",day(entry.from)+" – "+day(entry.to)),
          note(entry.paid?"Оплачиваемый":"Без оплаты"));
        if(entry.can_cancel){
          const stop=entry.from<today;
          const cancel=button(stop?"Завершить с сегодняшнего дня":"Отменить отпуск",()=>{
            const actions=el("div","fields");
            actions.append(note(stop?"Начисления за прошедшие дни сохранятся.":"Отменить этот отпуск?"),
              button("Подтвердить",()=>send({p_action:"cancel",p_id:entry.id})),
              button("Оставить",()=>{actions.replaceWith(cancel);focus(cancel);},"secondary"));
            cancel.replaceWith(actions);focus(actions.querySelector("button"));
          },"secondary");
          row.append(cancel);
        }
        body.append(row);
      }
      const add=button("Добавить отпуск",()=>{
        const form=el("form","fields");
        const from=field(form,"from","С даты",min,"date"),to=field(form,"to","По дату включительно",min,"date");
        from.min=to.min=min;
        from.onchange=()=>{to.min=from.value||min;if(to.value<from.value)to.value=from.value;};
        const label=el("label","field","Тип отпуска"),type=el("select");
        type.name="paid";type.append(new Option("Оплачиваемый","paid"),new Option("Без оплаты","unpaid"));
        label.append(type);
        form.append(label,submitButton("Сохранить отпуск"),button("Отмена",()=>{
          form.replaceWith(add);error.replaceChildren();focus(add);
        },"secondary"));
        form.onsubmit=event=>{
          event.preventDefault();
          if(!current()||busy)return;
          if(from.value<min||to.value<from.value){
            error.textContent="Проверьте даты отпуска.";return;
          }
          void send({p_action:"add",p_from:from.value,p_to:to.value,p_paid:type.value==="paid"});
        };
        add.replaceWith(form);focus(from);
      });
      body.append(add);
    }
    Promise.resolve().then(()=>send());
  }
  root.__rdPaymentRequests=Object.freeze({render,reset,vacation});
})(window);
