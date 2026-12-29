"use strict";
/* Взаиморасчёты. Все денежные поля RPC — целые копейки. Снимок и записи
   формирует сервер. Клиент только отображает их и рассчитывает сдачу на карту. */
(function(host){
  const cents=Number.isSafeInteger;
  const rubles=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:0});
  const time=new Intl.DateTimeFormat("ru-RU",{
    timeZone:"Europe/Moscow",day:"2-digit",month:"2-digit",year:"numeric",
    hour:"2-digit",minute:"2-digit",second:"2-digit"
  });
  const stamp=value=>value&&Number.isFinite(Date.parse(value))?time.format(new Date(value))+" МСК":"";
  const list=value=>Array.isArray(value)?value:[];
  const format=(n,sign=false)=>cents(n)?
    (n<0?"−":sign&&n>0?"+":"")+rubles.format(Math.trunc(Math.abs(n)/100))+","+
      String(Math.abs(n)%100).padStart(2,"0")+" ₽":"—";
  function parseAmount(value){
    const text=String(value??"").replace(/[\s\u00a0\u202f]/g,"").replace(",",".");
    if(!/^\d{1,13}(?:\.\d{1,2})?$/.test(text))return null;
    const [whole,fraction=""]=text.split(".");
    const result=Number(whole)*100+Number(fraction.padEnd(2,"0"));
    return cents(result)&&result>0?result:null;
  }
  function split(amount,method,value){
    if(!cents(amount)||amount<=0)return null;
    if(method==="cash")return {cash:amount,card:0};
    if(method==="card")return {cash:0,card:amount};
    const cash=parseAmount(value);
    if(method!=="mixed"||!cash||cash>=amount)return null;
    return {cash,card:amount-cash};
  }
  function allocation(amount,kind){
    if(!cents(amount)||amount<=0||!["half","company","master"].includes(kind))return null;
    const company=kind==="half"?Math.ceil(amount/2):kind==="company"?amount:0;
    return {company,master:amount-company};
  }
  const afterTransfer=(balance,pending)=>cents(balance)&&cents(pending?.amount)
    ?balance+(pending.direction==="to_master"?pending.amount:-pending.amount):null;
  const firstDay="2026-12-20";
  const periods={today:"Сегодня",yesterday:"Вчера",week:"Текущая неделя",month:"Текущий месяц",
    previous:"Прошлый месяц",custom:"Произвольный период"};
  const earningsStatus={held:"Уже получил",pending:"Ожидается выплата",partial:"Получил часть",
    paid:"Расчёт закрыт",refunded:"Возврат",review:"На сверке"};
  // Use the CRM's Moscow calendar. Don't shift a historical period into a later month.
  function earningsRange(calendar,period,today,start,end){
    if(!Object.hasOwn(periods,period))return null;
    let [from,to]=calendar.bounds(period,today,start,end);
    if(period!=="custom"&&from<firstDay)from=firstDay;
    if(!from||!to||from<firstDay||from>to||to>today)return null;
    return {p_from:from,p_to:to};
  }
  function checkedEarnings(calendar,range,data){
    if(!Array.isArray(data?.orders)||data.from!==range.p_from||data.to!==range.p_to)return false;
    const ids=new Set(),totals={work:0,bonus:0,travel:0,earned:0,held:0,paid:0,received:0,due:0};
    for(const row of data.orders){
      const day=calendar.moscowDay(row?.paid_at);
      if(!row?.order_id||ids.has(row.order_id)||!Object.hasOwn(earningsStatus,row.status)||
         !day||day<data.from||day>data.to)return false;
      ids.add(row.order_id);
      if(row.status==="review")continue;
      for(const field of Object.keys(totals)){
        if(!cents(row[field]))return false;
        totals[field]+=row[field];
      }
      if(row.earned!==row.work+row.bonus+row.travel||
         row.received!==row.held+row.paid||row.due!==row.earned-row.received)return false;
    }
    return Object.keys(totals).every(key=>cents(data[key])&&totals[key]===data[key]);
  }
  const kinds={payment:"Оплата",refund:"Возврат",correction:"Исправление",expense:"Расход",
    void:"Отмена расхода",transfer:"Передача",discount:"Скидка"};
  const earlyDeposit=row=>row.kind==="correction"&&row.detail?.early_deposit===true;
  const entryTitle=row=>earlyDeposit(row)?"Деньги получены ранее":kinds[row.kind]||"Операция";
  const statuses={pending:"Ожидает подтверждения",confirmed:"Подтверждено",rejected:"Отклонено",void:"Отменено"};
  const allocations={half:"Пополам",company:"За счёт компании",master:"За счёт Рауля"};
  const methods={cash:"Наличные",card:"Карта",mixed:"Наличные + карта"};
  const parties={company:"Компания",master:"Рауль"};
  const discountReasons={regular:"Постоянный клиент",volume:"Большой объём работ",
    agreement:"Договорённость с клиентом",owner:"Скидка по разрешению владельца",other:"Другое"};
  const direction=row=>row.direction==="to_master"?"Компания → Рауль":"Рауль → компания";
  function decisions(row,master,can){
    if(!row||row.mine||row.status!=="pending")return {};
    if(row.direction==="to_master"&&master){
      const allowed=can("confirm_reverse");
      return {receive:allowed,reject:allowed};
    }
    if(row.direction==="to_company"&&!master)return {receive:can("receive"),reject:can("reject")};
    return {};
  }
  function csv(rows){
    const cell=value=>{
      const text=String(value??"").replace(/[\r\n\t]/g," ");
      return '"'+(/^[\s]*[=+@-]/.test(text)&&typeof value!=="number"?"'":"")+text.replace(/"/g,'""')+'"';
    };
    return "\uFEFF"+rows.map(row=>row.map(cell).join(";")).join("\r\n");
  }
  if(typeof module!=="undefined"&&module.exports)
    module.exports={format,parseAmount,split,allocation,afterTransfer,decisions,csv,earningsRange,checkedEarnings};
  if(!host)return;

  const el=(tag,css,value)=>{
    const node=document.createElement(tag);
    if(css)node.className=css;
    if(value!=null)node.textContent=String(value);
    return node;
  };
  const box=css=>el("div",css);
  const note=text=>el("p","wl-note",text);
  const title=text=>el("h3","",text);
  function button(label,fn,css=""){
    const b=el("button",css,label);
    b.type="button";
    if(css==="wl-add")b.setAttribute("aria-label",label);
    b.addEventListener("click",fn);
    return b;
  }
  function line(label,value,css=""){
    const row=box("wl-line "+css);
    row.append(el("span","",label),el("strong","",value));
    return row;
  }
  function moneyLine(parent,name,amount,signed=false){
    if(cents(amount))parent.append(line(name,format(amount,signed)));
  }
  function field(text,control){
    const label=el("label","wl-field",text);
    label.append(control);
    return label;
  }
  function select(options,value){
    const node=el("select");
    for(const [key,label] of Object.entries(options))node.add(new Option(label,key));
    if(value&&Object.hasOwn(options,value))node.value=value;
    return node;
  }
  function amountField(){
    const node=el("input");
    node.type="text";
    node.inputMode="decimal";
    node.maxLength=18;
    node.placeholder="0,00";
    node.required=true;
    return node;
  }
  function inputMessage(label){
    const node=el("textarea");
    node.rows=2;
    node.required=true;
    node.maxLength=240;
    return {label:field(label,node),node};
  }
  function details(text,amount){
    const node=el("details","wl-details"),summary=el("summary");
    summary.append(el("span","",text));
    if(cents(amount))summary.append(el("strong","",format(amount)));
    node.append(summary);
    return node;
  }
  function onExpand(node,render){
    node.addEventListener("toggle",function first(){
      if(!node.open)return;
      node.removeEventListener("toggle",first);
      render(node);
    });
  }
  function appendRows(container,rows,render){
    let start=0;
    const more=button("Показать ещё",add);
    function add(){
      more.remove();
      const end=Math.min(start+50,rows.length);
      while(start<end)container.append(render(rows[start++]));
      if(start<rows.length)container.append(more);
    }
    add();
  }
  function splitPicker(parent,amount){
    const method=select({cash:"Всё наличными",card:"Всё на карту",mixed:"Наличные + карта"});
    const input=amountField(),cashField=field("Наличными, ₽",input),rest=box("wl-note");
    rest.setAttribute("aria-live","polite");
    const calculate=()=>{
      const value=split(amount,method.value,input.value);
      input.disabled=cashField.hidden=method.value!=="mixed";
      rest.textContent=value?"На карту "+format(value.card):"Наличными должно быть больше нуля и меньше всей суммы.";
      return value;
    };
    method.onchange=input.oninput=calculate;
    parent.append(field("Способ передачи",method),cashField,rest);
    calculate();
    return ()=>{
      const result=calculate();
      if(!result)throw Error("Проверьте сумму наличными.");
      return result.cash;
    };
  }
  function allocationPicker(parent,total,initial){
    const choice=select(allocations,initial),preview=box("wl-note");
    const render=()=>{
      const parts=allocation(total(),choice.value);
      preview.textContent=parts?"Компания "+format(parts.company)+" · Рауль "+format(parts.master):"";
    };
    parent.append(field("Распределение",choice),preview);
    choice.onchange=render;
    render();
    return {render,value:()=>choice.value};
  }
  function photoInput(parent){
    const input=el("input");
    input.type="file";
    input.accept="image/png,image/jpeg,image/webp";
    parent.append(field("Фото чека (необязательно)",input));
    return async()=>{
      const file=input.files[0];
      if(!file)return undefined;
      if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>20*1024*1024)
        throw Error("Прикрепите фото JPG, PNG или WebP до 20 МБ.");
      // Local decoding and re-encoding drops the original photo's EXIF including GPS.
      const image=new Image();
      try{
        await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onerror=reader.onabort=image.onerror=reject;
          image.onload=resolve;
          reader.onload=()=>{image.src=reader.result;};
          reader.readAsDataURL(file);
        });
        const canvas=el("canvas"),ratio=Math.min(1,1800/Math.max(image.naturalWidth,image.naturalHeight));
        canvas.width=Math.round(image.naturalWidth*ratio);
        canvas.height=Math.round(image.naturalHeight*ratio);
        const context=canvas.getContext("2d");
        context.fillStyle="#fff";
        context.fillRect(0,0,canvas.width,canvas.height);
        context.drawImage(image,0,0,canvas.width,canvas.height);
        for(const quality of [.9,.75,.55]){
          const data=canvas.toDataURL("image/jpeg",quality);
          if(data.startsWith("data:image/jpeg;base64,")&&data.length<=2796200)return data;
        }
      }catch{throw Error("Не удалось прочитать фото. Выберите другое изображение.");}
      finally{image.removeAttribute("src");}
      throw Error("Слишком большое фото. Выберите другое изображение.");
    };
  }
  host.__rdCreateWallet=function createWallet({root,request,withDeadline,canRead,actor,isOwner,isMaster,can,changed}){
    const intents=host.__rdCreateWriteIntents("wallet");
    const permitted=key=>canRead()&&(isOwner()||can(key));
    const canLink=()=>isOwner()&&canRead()&&host.__rdRights?.earningsEnabled?.()===true;
    let earlyOrders=[];
    let state=null,visible=false,generation=0,controller=null,timer,dialog=null,writing=false,subject=null;
    let message="",linked=null,stale=true,previewRead=null;
    const unresolved=new Map();
    function badge(count){
      const selector=host.__rdPayments?.enabled()?'[data-page="finance"] .rd-icon,[data-payment-tab="wallet"]':
        '[data-page="wallet"] .rd-icon,[data-mw-page="wallet"] .mw-icon';
      for(const icon of document.querySelectorAll(selector)){
        let counter=icon.querySelector(".rd-reminder-badge");
        if(!cents(count)||count<=0){counter?.remove();continue;}
        if(!counter){
          counter=el("span","rd-reminder-badge");
          icon.append(counter);
        }
        counter.textContent=String(count);
        counter.setAttribute("aria-label","Требуют решения — "+count);
      }
    }
    function close(){
      if(!dialog)return;
      dialog.cancelRead?.();
      dialog.close();
      dialog.remove();
      dialog=null;
    }
    function reset(){
      generation++;
      close();
      linked?.dispose();
      controller?.abort();
      controller=previewRead=null;
      clearTimeout(timer);
      visible=writing=false;
      earlyOrders=[];
      unresolved.clear();
      subject=state=null;
      stale=true;
      message="";
      root.hidden=true;
      root.inert=false;
      root.replaceChildren();
      badge(0);
    }
    const current=(token,user)=>token===generation&&user===actor()&&!!user&&canRead();
    const denied=error=>[401,403].includes(error?.status)||error?.code==="42501";
    function timedRequest(path,payload,abort,timeout=12000){
      return withDeadline(signal=>{
        signal.addEventListener("abort",()=>abort?.abort(),{once:true});
        return request(path,"POST",payload,{signal:abort?.signal||signal});
      },timeout,"Сервер кассы не ответил.");
    }
    const rpc=(name,...args)=>timedRequest("rpc/rabota_wallet_"+name,...args);
    function schedule(){
      clearTimeout(timer);
      if(canRead()&&!document.hidden)timer=setTimeout(refresh,visible?15000:45000);
    }
    async function refresh({previewOnly=false}={}){
      if(!canRead()||!actor()){reset();return;}
      if((earlyOrders.length||dialog?.earlyDeposit)&&!canLink()){reset();return;}
      if(document.hidden||controller||writing)return;
      const token=generation,user=actor(),full=visible||previewOnly;
      const abort=controller=new AbortController();
      if(previewOnly)previewRead=abort;
      try{
        if(navigator.onLine===false)throw Error("Нет связи");
        const response=await rpc("v1",{p_count:!full},abort);
        // A scope mismatch must invalidate the preview even mid-drag.
        if(full&&typeof response?.master==="boolean"&&response.master!==!!isMaster()){
          if(current(token,user)&&abort===controller){
            host.__rdCancelModuleSwipe?.();
            reset();
          }
          return;
        }
        if(full)await host.__rdAfterSwipe?.();
        if(!current(token,user)||abort!==controller)return;
        if(!cents(response?.count)||response.count<0)throw Error("Ошибка снимка кассы.");
        badge(response.count);
        if(full&&typeof response.master!=="boolean")throw Error("Ошибка снимка кассы.");
        if(previewOnly){
          if(!isOwner()||!host.__rdPayments?.enabled())return;
          // Keep the rendering only. Drop event handlers and their references
          // to the journal. A preview never becomes an actionable snapshot.
          const screen=box("wl-screen wl-stack");
          fillScreen(screen,response);
          keepPreview(screen);
          return;
        }
        if(full&&visible){
          const modified=stale||JSON.stringify(state)!==JSON.stringify(response);
          if(modified)state=response;
          stale=false;
          if(modified&&dialog?.invalid?.(response)){
            close();
            message="Данные изменились. Проверьте сумму и состояние операции.";
          }
          if(modified||message)render();
          // A company payout can change a statement without changing the wallet journal.
          dialog?.refreshStatement?.();
          openNotice(state);
          if(canLink()){
            // A missing candidate list must never block the ordinary wallet.
            let rows=[];
            try{
              const out=await timedRequest("rpc/rabota_earn_links_v1",{},abort);
              rows=list(out?.orders).filter(job=>job?.order_id&&job.version&&cents(job.amount)&&job.amount>0&&
                list(job.receipts).length&&job.receipts.every(row=>row?.id&&cents(row.cash)&&row.cash>=0&&
                  cents(row.card)&&row.card>=0&&row.cash+row.card===row.amount&&row.amount===job.amount));
            }catch(error){
              if(denied(error))throw error;
            }
            if(!current(token,user)||abort!==controller||!visible)return;
            if(!canLink())rows=[];
            if(JSON.stringify(earlyOrders)!==JSON.stringify(rows)){
              earlyOrders=rows;
              if(dialog?.earlyDeposit){
                close();
                message="Список поступлений изменился. Проверьте заказ и сумму.";
              }
              render();
            }
          }
        }
      }catch(error){
        if(!current(token,user)||abort!==controller)return;
        if(denied(error)){
          if(visible||root.closest("[data-rd-swipe-preview]"))host.__rdCancelModuleSwipe?.();
          reset();return;
        }
        if(previewOnly)return;
        if(visible){
          stale=true;
          earlyOrders=[];
          if(!dialog?.querySelector("form"))close();
          state=null;
          message="Не удалось обновить кассу. Проверьте соединение и повторите.";
          render();
        }
      }finally{
        if(previewRead===abort)previewRead=null;
        if(controller===abort){
          controller=null;
          if(previewOnly&&visible)void refresh();
          else schedule();
        }
      }
    }
    function resume(){
      if(subject&&subject!==actor())reset();
      if(!canRead()){reset();return;}
      subject=actor();
      return refresh();
    }
    function preview(){
      if(!canRead()||subject&&subject!==actor()){reset();return;}
      if(!state&&!root.inert)root.replaceChildren(note("Загружаем кассу…"));
    }
    function keepPreview(screen){
      root.inert=true;
      root.replaceChildren(screen.cloneNode(true));
    }
    function prepare(snapshot){
      if(visible||writing||document.hidden||!isOwner()||!host.__rdPayments?.enabled()||
          !canRead()||!subject||subject!==actor()||previewRead)return;
      // The owner's payment response and wallet use the same journal balance.
      // Pending transfers and disputed amounts need the complete wallet reply.
      if(!root.inert){
        const screen=box("wl-screen wl-stack");
        if(cents(snapshot?.wallet_balance)&&snapshot.wallet_pending===0&&snapshot.wallet_issues===0)
          screen.append(headline({balance:snapshot.wallet_balance}));
        else{
          const card=box("wl-card wl-stack wl-main");
          card.append(el("span","wl-label","Касса Рауля"),el("strong","wl-amount","—"));
          screen.append(card);
        }
        keepPreview(screen);
      }
      if(!navigator.onLine||navigator.connection?.saveData||/2g/.test(navigator.connection?.effectiveType))return;
      // Supersede a count-only poll. The full response also supplies its badge.
      controller?.abort();
      controller=null;
      return refresh({previewOnly:true});
    }
    function show(active){
      if(!canRead()){reset();return;}
      if(subject&&subject!==actor())reset();
      subject=actor();
      if(visible===!!active&&(!active||state||controller)){
        if(state)badge(state.count);
        return;
      }
      visible=!!active;
      earlyOrders=[];
      root.hidden=!visible;
      close();
      // Only the owner's payment tab may keep the previous rendering. No
      // financial state is reused and its controls stay inert until refresh.
      if(!visible){
        if(!isOwner()||!host.__rdPayments?.enabled())root.inert=false;
        else if(state&&!stale&&root.firstElementChild)keepPreview(root.firstElementChild);
      }
      state=null;
      stale=true;
      // Finish the in-flight preview and then verify the active wallet.
      if(visible&&controller&&controller===previewRead)return;
      controller?.abort();
      controller=null;
      if(!visible){if(!root.inert)root.replaceChildren();schedule();return;}
      preview();
      return refresh();
    }
    async function receipt(intent){
      if(intent.early){
        if(!canLink())throw Error("Доступ изменился.");
        const found=await timedRequest("rpc/rabota_earn_links_v1",{p_request:intent.requestId});
        if(found?.linked===false)return null;
        if(found?.linked===true)return {id:intent.requestId,status:"confirmed"};
        throw Error("Сервер не подтвердил связь с поступлением.");
      }
      const payload={p_request_id:intent.requestId};
      if(intent.resolve){
        const result=await rpc("resolution_v1",payload);
        if(result===null)return null;
        if(result?.ok&&result.request_id===intent.requestId)
          return {id:result.request_id,status:"confirmed"};
        throw Error("Нет подтверждения получателя.");
      }
      return rpc("request_v1",payload);
    }
    async function submit(action,data){
      if(writing||!canRead()||!actor())throw Error("Действие недоступно.");
      if(navigator.onLine===false)throw Error("Нет связи с сервером. Запись не отправлена.");
      const token=generation,user=actor(),payload={p_action:action,p_data:data};
      const key=action+"/"+(data.id||data.p_order_id||data.p_order||"");
      function check(){
        if(!current(token,user)||action==="early"&&!canLink())throw Error("Доступ изменился.");
      }
      writing=true;
      controller?.abort();
      controller=null;
      let intent,result,submitted=false;
      try{
        check();
        intent=await intents.get(user,payload,{expectedKey:unresolved.get(key)?.key});
        intent.resolve=action==="resolve";
        intent.early=action==="early";
        check();
        if(intent.reused)result=await receipt(intent);
        check();
        if(!result?.id){
          submitted=true;
          if(intent.early){
            const linked=await timedRequest("rpc/rabota_earn_link_v1",{...data,p_request:intent.requestId},null,22000);
            if(linked?.linked===true)result={id:intent.requestId,status:"confirmed"};
          }else if(intent.resolve){
            const resolved=await rpc("resolve_v1",{...data,p_request_id:intent.requestId},null,22000);
            if(resolved?.ok&&resolved.request_id===intent.requestId&&resolved.receiver===data.p_receiver)
              result={id:intent.requestId,status:"confirmed"};
          }else result=await rpc("act_v1",{...payload,p_request_id:intent.requestId},null,22000);
        }
        check();
        if(!result?.id||!result.status)throw Error("Нет подтверждения записи.");
      }catch(error){
        check();
        // A 23505 here means a conflicting actor or payload. The earlier receipt is for a different action.
        const definite=error?.code==="23505"||error?.status>=400&&error.status<500&&error.status!==408;
        if(definite&&submitted&&intent){
          unresolved.delete(key);
          await intents.finish(intent);
        }
        if(denied(error)){reset();throw Error("Доступ изменился.");}
        if(!submitted||definite)throw error;
        unresolved.set(key,intent);
        try{result=await receipt(intent);}catch{result=null;}
        check();
        if(!result?.id||!result.status)throw Error("Не удалось подтвердить запись. Проверьте историю. Повторите с теми же данными, когда связь восстановится.");
      }finally{
        if(current(token,user)){writing=false;schedule();}
      }
      check();
      unresolved.delete(key);
      try{await intents.finish(intent);}catch{/* Повтор сверится по сохранённому номеру. */}
      check();
      changed?.();
      return result;
    }
    function sheet(name,invalid=()=>true){
      if(!canRead()||writing)return null;
      close();
      const node=dialog=el("dialog","wl-sheet");
      const heading=box("wl-heading"),h=el("h2","",name);
      h.id="wl-dialog-title";
      h.tabIndex=-1;
      node.setAttribute("aria-labelledby",h.id);
      const cancel=button("×",()=>{if(!node.busy)close();},"wl-close");
      cancel.setAttribute("aria-label","Закрыть");
      heading.append(h,cancel);
      node.append(heading);
      node.invalid=invalid;
      node.addEventListener("cancel",event=>{
        event.preventDefault();
        if(!node.busy)close();
      });
      const body=box("wl-stack");
      node.append(body);
      document.body.append(node);
      node.showModal();
      h.focus({preventScroll:true});
      return {node,body,cancel};
    }
    function actionDialog({name,action,label,build,invalid,warning=false,saved}){
      const modal=sheet(name,invalid);
      if(!modal)return;
      const {node,body,cancel}=modal,fields=el("fieldset","wl-stack"),form=el("form","wl-stack");
      form.autocomplete="off";
      const collect=build(fields);
      const error=el("p","wl-error");
      error.setAttribute("role","alert");
      const save=el("button",warning?"wl-danger":"wl-primary",label);
      save.type="submit";
      form.append(fields,error,save);
      if(action==="send")form.append(button("Отмена",()=>{if(!node.busy)close();}));
      body.append(form);
      form.addEventListener("submit",async event=>{
        event.preventDefault();
        if(node.busy||dialog!==node||!canRead())return;
        if(action==="early"&&!canLink()){reset();return;}
        node.busy=cancel.disabled=save.disabled=true;
        error.textContent="";
        const token=generation,user=actor();
        try{
          const data=await collect();
          if(!current(token,user)||dialog!==node)return;
          fields.disabled=true;
          save.textContent="Сохраняем…";
          const receipt=await submit(action,data);
          if(!current(token,user)||dialog!==node)return;
          if(action==="early")earlyOrders=[];
          message=action==="early"?"Деньги учтены. Повторного зачисления нет.":
            action==="expense"&&receipt.status==="pending"?"Расход отправлен на проверку.":
            action==="send"||action==="reverse"?"Передача ожидает подтверждения.":
            action==="reject"?"Передача отклонена.":"Операция сохранена.";
          close();
          stale=true;
          if(saved)void saved();
          await refresh();
        }catch(problem){
          if(!current(token,user)||dialog!==node)return;
          error.textContent=problem?.message||"Операция не подтверждена.";
          save.textContent=unresolved.size?"Проверить и повторить":label;
          error.scrollIntoView({block:"nearest"});
          if(problem?.status>=400&&problem?.code!=="42501")void refresh();
        }finally{
          node.busy=cancel.disabled=save.disabled=fields.disabled=false;
        }
      });
    }
    function expenseControls(container,total){
      const charge=!isMaster(),allocate=charge&&permitted("allocate");
      let payer,method,picker;
      if(charge){
        payer=select({company:"Компания",master:"Рауль"});
        method=select({cash:"Наличные",card:"Карта"});
        const pair=box("wl-pair");
        pair.append(field("Кто заплатил",payer),field("Способ оплаты",method));
        container.append(pair);
        if(allocate)picker=allocationPicker(container,total);
      }
      const photo=photoInput(container);
      const notice=note("");
      function describe(){
        const immediate=charge&&(isOwner()||permitted("expense_post")&&payer.value==="company");
        notice.textContent=immediate?"Расход будет проведён сразу.":"Деньги будут учтены после подтверждения.";
      }
      if(payer)payer.onchange=describe;
      describe();
      container.append(notice);
      return {
        recalculate:()=>picker?.render(),
        async collect(amount,purpose){
          if(!cents(amount)||amount<=0||amount>1000000000)throw Error("Укажите сумму от 0,01 до 10 000 000 ₽.");
          if(!purpose.trim())throw Error("Укажите назначение расхода.");
          if(!permitted("expense_add"))throw Error("Доступ к расходам отозван.");
          const data={amount,purpose:purpose.trim()};
          if(charge)Object.assign(data,{payer:payer.value,method:method.value});
          if(picker)data.allocation=picker.value();
          const receipt=await photo();
          if(receipt)data.receipt=receipt;
          return data;
        }
      };
    }
    function openExpense(){
      if(!permitted("expense_add"))return;
      actionDialog({
        name:"Добавить расход",action:"expense",label:isOwner()?"Сохранить расход":"Отправить",
        invalid:()=>!permitted("expense_add"),
        build(fields){
          const amount=amountField(),purpose=inputMessage("Назначение");
          purpose.node.placeholder="Например, расходники для промывки";
          fields.append(field("Сумма, ₽",amount),purpose.label);
          const controls=expenseControls(fields,()=>parseAmount(amount.value));
          amount.oninput=controls.recalculate;
          return ()=>controls.collect(parseAmount(amount.value),purpose.node.value);
        }
      });
    }
    // Расход в общей форме проходит либо через этот RPC, либо через прежний.
    // Две записи для одной покупки не отправляются.
    function linkExpense(container,amount){
      linked?.dispose();
      if(!permitted("expense_add")||isMaster())return null;
      const token=generation,user=actor();
      const wrapper=box("wl-link"),toggle=el("input"),label=el("label","wl-toggle");
      toggle.type="checkbox";
      label.append(toggle,"Связать с кассой Рауля");
      const pane=box("wl-stack");
      pane.hidden=true;
      wrapper.append(label,pane);
      container.append(wrapper);
      const controls=expenseControls(pane,()=>parseAmount(amount.value));
      amount.addEventListener("input",controls.recalculate);
      toggle.onchange=()=>{
        pane.hidden=!toggle.checked;
        controls.recalculate();
      };
      return linked={
        active:()=>toggle.checked,
        async save(note){
          const data=await controls.collect(parseAmount(amount.value),note);
          if(!current(token,user)||!wrapper.isConnected)throw Error("Доступ к кассе изменился.");
          const result=await submit("expense",data);
          if(current(token,user))void refresh();
          return result;
        },
        dispose(){
          amount.removeEventListener("input",controls.recalculate);
          wrapper.remove();
          linked=null;
        }
      };
    }
    function send(data){
      const reverse=data.balance<0,amount=Math.abs(data.balance);
      if(!amount||data.blocked||data.pending||
          !(reverse?!isMaster()&&permitted("reverse"):isMaster()&&permitted("send")&&!data.unreviewed))return;
      actionDialog({
        name:reverse?"Передача Раулю":"Подтвердите передачу",
        action:reverse?"reverse":"send",label:reverse?"Передал Раулю":"Да, передал "+format(amount),
        invalid:fresh=>fresh.revision!==data.revision||fresh.balance!==data.balance||
          !reverse&&(fresh.orders!==data.orders||fresh.costs!==data.costs)||
          !!fresh.pending||fresh.blocked||!reverse&&!!fresh.unreviewed,
        build(fields){
          fields.append(el("strong","wl-amount",format(amount)));
          if(!reverse&&permitted("reconcile")&&cents(data.orders)){
            fields.append(line("Заказов с последней передачи",data.orders));
            moneyLine(fields,"Поправка по расходам",data.costs,true);
          }
          fields.append(note(reverse?"Подтвердите, что уже передали всю сумму. Приложение только запишет передачу.":
            "Подтвердите, что уже передали деньги компании. Получатель подтвердит приём в своей кассе."));
          const cash=reverse?splitPicker(fields,amount):null;
          return ()=>({amount,revision:data.revision,...cash&&{cash:cash()}});
        }
      });
    }
    function decide(row,reject){
      const allowed=decisions(row,isMaster(),permitted);
      if(reject?!allowed.reject:!allowed.receive)return;
      actionDialog({
        name:reject?"Отклонить передачу":"Подтвердить получение",
        action:reject?"reject":"receive",warning:reject,label:reject?"Отклонить":"Получил",
        invalid:fresh=>fresh.pending?.id!==row.id||fresh.pending?.amount!==row.amount,
        build(fields){
          fields.append(line(direction(row),format(row.amount)));
          const reason=reject?inputMessage("Причина отклонения"):null;
          if(reason)fields.append(reason.label);
          if(row.direction==="to_master")paymentBreakdown(fields,row);
          const cash=!reject&&row.direction==="to_company"?splitPicker(fields,row.amount):null;
          if(!reject)fields.append(note("Нажмите «Получил» после того, как получили всю сумму."));
          return ()=>{
            if(reason&&!reason.node.value.trim())throw Error("Укажите причину отклонения.");
            return {id:row.id,amount:row.amount,...cash&&{cash:cash()},...reason&&{reason:reason.node.value.trim()}};
          };
        }
      });
    }
    async function openLinkedVoid(operationId,saved){
      if(!permitted("expense_void")||!operationId||writing)return false;
      const token=generation,user=actor();
      try{
        const snapshot=await rpc("v1",{p_count:false});
        if(!current(token,user)||!permitted("expense_void"))return false;
        const row=list(snapshot.expenses).find(item=>item.operation_id===operationId&&item.status==="confirmed");
        if(!row)return false;
        reviewExpense(row,"void",saved);
        return true;
      }catch{return false;}
    }
    function reviewExpense(row,action,saved){
      const reject=action==="expense_reject",cancel=action==="void";
      const allocate=!reject&&!cancel&&permitted("allocate");
      actionDialog({
        name:cancel?"Отменить расход":reject?"Отклонить расход":"Проверка расхода",
        action,saved,warning:reject||cancel,label:cancel?"Отменить расход":reject?"Отклонить":
          action==="allocate"?"Распределить":"Подтвердить",
        invalid:fresh=>!list(fresh.expenses).some(item=>item.id===row.id&&
          item.amount===row.amount&&item.revision===row.revision&&item.status===row.status&&item.allocation===row.allocation),
        build(fields){
          fields.append(line(row.purpose,format(row.amount)),note("Плательщик — "+parties[row.payer]));
          const picker=allocate?allocationPicker(fields,()=>row.amount,row.allocation):null;
          if(!picker&&row.allocation)fields.append(note(allocations[row.allocation]));
          const reason=reject||cancel?inputMessage(cancel?"Причина отмены":"Причина отклонения"):null;
          if(reason)fields.append(reason.label);
          return ()=>{
            if(reason&&!reason.node.value.trim())throw Error("Укажите причину.");
            return {id:row.id,amount:row.amount,revision:row.revision,...reason?{reason:reason.node.value.trim()}:
              {allocation:picker?.value()||row.allocation}};
          };
        }
      });
    }
    function paymentBreakdown(container,row){
      moneyLine(container,"Наличные",row.cash);
      moneyLine(container,"Карта",row.card);
    }
    function entryDetail(container,row){
      const d=row.detail||{};
      if(d.backdated===true||row.backdated===true)container.append(note("Оплата внесена позже"));
      if(d.purpose)container.append(note(d.purpose));
      if(d.order_number)container.append(line("Заказ","№ "+d.order_number));
      if(d.direction)container.append(note(direction(d)));
      if(d.actor||row.actor_name)container.append(line("Сотрудник",d.actor||row.actor_name));
      if(d.sender)container.append(line("Передал",d.sender));
      if(d.receiver)container.append(line("Получатель",parties[d.receiver]||d.receiver));
      if(cents(d.radiators))container.append(line("Радиаторы",d.radiators));
      if(cents(d.loops))container.append(line("Контуры",d.loops));
      if(d.discount>0)moneyLine(container,"До скидки",d.price_before_discount??d.service+d.discount);
      moneyLine(container,"Скидка уже учтена",d.discount);
      if(d.discount_reason)container.append(note(discountReasons[d.discount_reason]||d.discount_reason));
      if(d.comment)container.append(note(d.comment));
      moneyLine(container,"Услуга",d.service);
      moneyLine(container,"Дорога",d.travel);
      moneyLine(container,"Итого",d.total);
      moneyLine(container,"Сумма",d.amount);
      paymentBreakdown(container,d);
      if(d.payer)container.append(line(row.kind==="refund"?"Деньги вернул":"Заплатил",parties[d.payer]));
      if(d.method)container.append(line("Способ оплаты",methods[d.method]));
      moneyLine(container,"Доля компании",d.company_share??d.company);
      moneyLine(container,["payment","correction"].includes(row.kind)?
        (isMaster()?"Моё начисление без дороги":"Работа Рауля"):"Доля Рауля",d.master);
      if(!isMaster()){
        moneyLine(container,"Начислено помощнику",d.helper);
        moneyLine(container,"Начислено менеджеру",d.manager);
      }
      moneyLine(container,"Удержано из оплаты",d.held);
      if(typeof d.travel_taken==="boolean")container.append(line("Поездка",d.travel_taken?"Состоялась":"Не состоялась"));
      moneyLine(container,"Возврат за счёт компании",d.refund_company);
      moneyLine(container,"Возврат за счёт Рауля",d.refund_master);
      if(!isMaster()){
        if(d.manager_decision)container.append(line("Невыплаченная комиссия",d.manager_decision==="keep"?"Сохранить":"Отменить"));
        moneyLine(container,"Отменено у менеджера",d.manager_cancelled);
      }
      moneyLine(container,"Сторно невыплаченной зарплаты",d.unpaid_reversal);
      if(d.reason&&d.reason!==d.discount_reason)container.append(note("Причина — "+d.reason));
      for(const [label,part] of [["До изменения",d.before],["После изменения",d.after]]){
        if(part&&typeof part==="object"){
          const item=details(label,part.total);
          entryDetail(item,{kind:row.kind,detail:{...part,before:null,after:null}});
          container.append(item);
        }else moneyLine(container,label,part);
      }
      moneyLine(container,"Изменение баланса",row.delta??d.delta,true);
      moneyLine(container,"Остаток",row.saldo);
    }
    function entryRow(row,amount=row.delta){
      const d=row.detail||{};
      const node=details(entryTitle(row)+(d.order_number?" № "+d.order_number:""),amount);
      onExpand(node,()=>{
        node.append(note(stamp(row.created_at)));
        entryDetail(node,row);
      });
      return node;
    }
    function reconcile(container,entries,opening,closing){
      const rows=list(entries);
      moneyLine(container,"На начало",opening);
      const grouped=new Map();
      for(const row of rows){
        const kind=earlyDeposit(row)?"early":row.kind==="transfer"?row.detail?.direction:row.kind;
        if(cents(row.delta))grouped.set(kind,(grouped.get(kind)||0)+row.delta);
      }
      const subtitles={payment:"Доли компании по заказам",to_company:"Передано компании",to_master:"Передано Раулю",
        early:"Деньги получены ранее"};
      for(const [kind,value] of grouped)
        moneyLine(container,subtitles[kind]||kinds[kind]||"Другие изменения",value,true);
      if(cents(closing))container.append(line("Итого",format(closing),"wl-total"));
      if(rows.length){
        container.append(title("Операции"));
        appendRows(container,rows,row=>entryRow(row));
      }else container.append(note("Нет операций за этот период."));
    }
    function transferInfo(container,row){
      container.append(note(direction(row)+" · "+(statuses[row.status]||"")));
      if(row.sender)container.append(line("Передал",row.sender));
      container.append(note(stamp(row.created_at)));
      if(row.receiver)container.append(line(row.status==="rejected"?"Отклонил(а)":"Принял(а)",row.receiver));
      if(row.decided_at)container.append(note(stamp(row.decided_at)));
      if(row.reason)container.append(note("Причина — "+row.reason));
      paymentBreakdown(container,row);
      if(permitted("reconcile")&&Array.isArray(row.entries)){
        container.append(title("Состав на момент передачи"));
        reconcile(container,row.entries,row.opening,row.closing);
      }
    }
    function transferRow(row){
      const item=details(direction(row)+" · "+(statuses[row.status]||""),row.amount);
      onExpand(item,()=>transferInfo(item,row));
      return item;
    }
    async function showReceipt(row,button,holder){
      if(!permitted("receipts"))return;
      const token=generation,user=actor();
      button.disabled=true;
      try{
        const data=await rpc("receipt_v1",{p_id:row.id});
        if(!current(token,user)||!permitted("receipts")||!holder.isConnected)return;
        if(typeof data!=="string"||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(data))
          throw Error("Нет фото.");
        const image=el("img","wl-receipt");
        image.src=data;
        image.alt="Чек расхода";
        holder.replaceChildren(image);
        button.remove();
      }catch(error){
        if(!current(token,user))return;
        if(denied(error)){reset();return;}
        holder.textContent="Не удалось загрузить чек.";
        button.disabled=false;
      }
    }
    function expenseInfo(container,row){
      if(row.author)container.append(line("Автор",row.author));
      container.append(note(stamp(row.created_at)));
      if(row.payer)container.append(line("Плательщик",parties[row.payer]));
      if(row.method)container.append(line("Способ оплаты",methods[row.method]));
      if(row.allocation)container.append(line("Распределение",allocations[row.allocation]));
      moneyLine(container,"Компания",row.company);
      moneyLine(container,"Рауль",row.master);
      if(row.reviewer)container.append(line("Проверил(а)",row.reviewer));
      if(row.decided_at)container.append(note(stamp(row.decided_at)));
      if(row.reason)container.append(note("Причина — "+row.reason));
      if(row.receipt&&permitted("receipts")){
        const holder=box("wl-note"),load=button("Открыть чек",()=>void showReceipt(row,load,holder));
        container.append(load,holder);
      }
      if(row.status==="confirmed"&&permitted("expense_void"))
        container.append(button("Отменить расход",()=>reviewExpense(row,"void"),"wl-danger"));
    }
    function expenseRow(row){
      const item=details((row.purpose||"Чек")+" · "+(statuses[row.status]||""),row.amount);
      onExpand(item,()=>expenseInfo(item,row));
      return item;
    }
    function myExpenses(data){
      if(!isMaster()||!permitted("expenses"))return;
      const modal=sheet("Мои расходы");
      if(!modal)return;
      const rows=list(data.expenses).filter(row=>row.mine||row.payer==="master"||row.master>0);
      if(!rows.length)modal.body.append(note("Своих расходов пока нет."));
      appendRows(modal.body,rows,expenseRow);
    }
    function personalBreakdown(container,data){
      moneyLine(container,"Моя доля за работу",data.work);
      moneyLine(container,"Доплата на помощника",data.bonus);
      moneyLine(container,"Дорога",data.travel);
    }
    function receivedBreakdown(container,data){
      moneyLine(container,"Оставил из оплат клиентов",data.held);
      moneyLine(container,"Выплатила компания",data.paid);
      container.append(line("Уже получил",format(data.received),"wl-total"),
        line("Осталось получить",format(data.due),"wl-due"));
    }
    function personalOrder(row){
      const review=row.status==="review";
      const text=("Заказ "+host.__rdOrderReference.code(row.order_number)).trim();
      const item=details(text,review?null:row.earned);
      const caption=el("small","wl-order-status",earningsStatus[row.status]);
      caption.dataset.status=row.status;
      item.querySelector("summary span").append(caption);
      onExpand(item,()=>{
        item.append(note(stamp(row.paid_at)));
        if(review){
          item.append(note("Владелец проверяет расчёт. Заказ пока исключён из итогов."));
          return;
        }
        if(row.receiver)item.append(line("Получатель оплаты",row.receiver==="master"?"Я":"Компания"));
        if(permitted("reconcile")){
          moneyLine(item,row.service_type==="diagnostic"?"Диагностика":"Промывка",row.service);
          if(row.discount>0)moneyLine(item,"Скидка уже учтена",row.discount);
          if(row.status==="refunded"&&row.billed_travel!==row.travel)
            moneyLine(item,"Дорога в исходной оплате",row.billed_travel);
          moneyLine(item,"Оплачено клиентом",row.total);
        }
        personalBreakdown(item,row);
        item.append(line("Мой заработок",format(row.earned),"wl-total"));
        receivedBreakdown(item,row);
        if(permitted("reconcile"))moneyLine(item,"Изменение баланса кассы",row.transfer,true);
      });
      return item;
    }
    function renderEarnings(body,data){
      const local=day=>day.split("-").reverse().join(".");
      const dates=data.from===data.to?local(data.from):local(data.from)+" – "+local(data.to);
      const hero=box("wl-earnings-total");
      const underReview=data.orders.filter(row=>row.status==="review").length;
      const onlyReview=underReview>0&&underReview===data.orders.length;
      hero.append(el("span","","Начислено за период"),el("strong","wl-amount",onlyReview?"На сверке":format(data.earned)),
        el("small","",dates+" · МСК"));
      body.replaceChildren(hero);
      if(!onlyReview){
        const summary=box("wl-stack wl-breakdown");
        personalBreakdown(summary,data);
        const received=box("wl-stack wl-breakdown");
        receivedBreakdown(received,data);
        body.append(summary,received);
      }
      let hint="Заказы за период по дате оплаты. Выплаты компании сначала покрывают более ранние заказы.";
      if(underReview)hint+=" Заказы на сверке не входят в итог.";
      body.append(note(hint),title("История начислений"));
      if(!data.orders.length)body.append(note("За этот период начислений пока нет."));
      appendRows(body,data.orders,personalOrder);
    }
    function myEarnings(){
      const allowed=()=>isMaster()&&permitted("accruals");
      if(!allowed())return;
      const modal=sheet("Мой заработок",()=>!allowed());
      if(!modal)return;
      const {node,body}=modal,calendar=host.__rdProfitReportModel;
      if(host.__rdRights?.earningsEnabled?.()&&host.__rdEarnStatement){
        const who=actor(),epoch=generation;
        const panel=document.createElement("section");panel.className="pys-staff";body.append(panel);
        const api=host.__rdEarnStatement.render(panel,{
          id:who,master:true,today:calendar.moscowDay(new Date()),request,
          current:()=>current(epoch,who)&&node===dialog&&allowed(),denied:()=>close(),
          balance:()=>state?.balance,openOrder:host.__rdCan?.("orders.full")?orderId=>{
            if(node!==dialog||!allowed())return;
            close();host.__rdOrdersWorkspace?.show({orderId});
          }:null
        });
        node.cancelRead=api.dispose;node.refreshStatement=api.refresh;
        return;
      }
      const user=actor(),token=generation,period=select(periods,"month");
      const dates=box("wl-pair"),from=el("input"),to=el("input");
      const rows=box("wl-stack"),status=note("");
      status.setAttribute("role","status");
      const retry=button("Повторить",()=>void load());
      for(const date of [from,to]){
        date.type="date";
        date.min=firstDay;
        date.onchange=()=>void load();
      }
      dates.append(field("С даты",from),field("По дату",to));
      body.append(field("Период",period),dates,status,retry,rows);
      let active=null,signature=null;
      const currentSheet=()=>current(token,user)&&node===dialog&&allowed();
      node.cancelRead=()=>{active?.abort();active=null;};
      async function load(quiet=false){
        if(!currentSheet()||quiet&&active)return;
        node.cancelRead();
        const today=calendar.moscowDay(new Date());
        from.max=to.max=today;
        dates.hidden=period.value!=="custom";
        const range=earningsRange(calendar,period.value,today,from.value,to.value);
        retry.hidden=true;
        if(!quiet||!range){
          signature=null;
          rows.replaceChildren();
        }
        if(!range){
          status.textContent=dates.hidden?"Учёт начинается 20 декабря 2026 года.":
            "Выберите даты с 20 декабря 2026 года по сегодняшний день. Конец периода не может быть раньше начала.";
          return;
        }
        if(dates.hidden){
          from.value=range.p_from;
          to.value=range.p_to;
        }
        if(!quiet)status.textContent="Загружаем начисления…";
        const abort=active=new AbortController();
        try{
          const response=await timedRequest("rpc/rabota_raul_earnings_v1",range,abort);
          if(!currentSheet()||active!==abort)return;
          if(!checkedEarnings(calendar,range,response))throw Error("Ошибка расчёта.");
          const next=JSON.stringify(response);
          status.textContent="";
          if(next!==signature)renderEarnings(rows,response);
          signature=next;
        }catch(error){
          if(!currentSheet()||active!==abort)return;
          if(denied(error)){reset();return;}
          rows.replaceChildren();
          signature=null;
          status.textContent="Не удалось проверить начисления. Повторите загрузку.";
          retry.hidden=false;
        }finally{
          if(active===abort)active=null;
        }
      }
      period.onchange=()=>void load();
      node.refreshStatement=()=>void load(true);
      void load();
    }
    function history(data,only){
      const modal=sheet(only?"Сверка баланса":"История операций");
      if(!modal)return;
      const {body}=modal;
      if(only){
        body.append(note("С 20 декабря 2026 года, 00:00 МСК. Ожидающие передачи пока входят в остаток."));
        reconcile(body,data.entries,0,data.balance??data.closing);
        return;
      }
      const groups=[
        ["transfers","Передачи",transferRow],
        ["expenses","Расходы",expenseRow],
        ["discounts","Скидки",row=>entryRow(row,row.detail?.discount)],
        ["corrections","Исправления",row=>entryRow(row)]
      ].filter(([key])=>permitted(key)||key==="expenses"&&permitted("receipts"));
      if(list(data.notices).length)groups.push(["notices","Уведомления",row=>{
        const item=entryRow(row,row.detail?.amount);
        if(statuses[row.detail?.status])item.append(note(statuses[row.detail.status]));
        return item;
      }]);
      const choice=select(Object.fromEntries(groups.map(([key,label])=>[key,label]))),rows=box("wl-stack");
      function display(){
        const [key,,renderRow]=groups.find(group=>group[0]===choice.value);
        rows.replaceChildren();
        if(key==="discounts")rows.append(note("Скидки уже учтены в стоимости услуги."));
        if(!list(data[key]).length)rows.append(note("Операций пока нет."));
        appendRows(rows,list(data[key]),renderRow);
      }
      if(!groups.length){body.append(note("Операций пока нет."));return;}
      choice.onchange=display;
      body.append(field("Показать",choice),rows);
      display();
    }
    function analytics(data){
      const modal=sheet("Показатели кассы");
      if(!modal)return;
      const {body}=modal;
      body.append(note("С 20 декабря 2026 года"));
      const item=data.analytics;
      if(permitted("analytics")&&item){
        if(cents(item.orders))body.append(line("Заказов",item.orders));
        moneyLine(body,"Доли по оплатам у Рауля",item.share,true);
        moneyLine(body,"Поправка по расходам",item.costs,true);
        moneyLine(body,"Возвраты",item.refunds,true);
        moneyLine(body,"Исправления",item.corrections,true);
        moneyLine(body,"Передачи",item.transfers,true);
        moneyLine(body,"Скидки уже учтены",item.discounts);
      }
      if(permitted("profit"))body.append(line("Прибыль",cents(data.profit)?format(data.profit):"На сверке"));
      if(permitted("accruals")&&!isMaster()){
        body.append(title("Начисления"));
        const rows=list(data.accruals??data.entries).filter(row=>!earlyDeposit(row)&&["payment","correction","refund"].includes(row.kind));
        if(!rows.length)body.append(note("Начислений пока нет."));
        appendRows(body,rows,row=>entryRow(row,row.detail?.master));
      }
    }
    async function download(){
      if(!permitted("export")||stale||!visible)return;
      const token=generation,user=actor();
      let data;
      try{
        // Check the export permission now, including when a previously opened tab is used.
        data=await rpc("v1",{p_count:false});
        if(!visible||!current(token,user)||!permitted("export"))return;
        if(!data?.can_export){reset();return;}
      }catch(error){
        if(!visible||!current(token,user))return;
        if(denied(error)){reset();return;}
        message="Не удалось проверить доступ к выгрузке. Повторите позже.";
        render();
        return;
      }
      const rows=[["Дата, МСК","Операция","Заказ","Изменение, коп.","Остаток, коп.","Сумма, коп.","Наличные, коп.","Карта, коп."]];
      if(permitted("reconcile")){
        for(const row of list(data.entries)){
          const d=row.detail||{};
          rows.push([stamp(row.created_at),entryTitle(row),d.order_number,row.delta,row.saldo,d.total??d.amount,d.cash,d.card]);
        }
      }else{
        if(permitted("balance"))rows.push(["","Остаток","","",data.balance]);
        if(permitted("transfers"))for(const row of list(data.transfers))
          rows.push([stamp(row.decided_at||row.created_at),direction(row)+" · "+statuses[row.status],"","","",row.amount,row.cash,row.card]);
        if(permitted("expenses"))for(const row of list(data.expenses))
          rows.push([stamp(row.created_at),row.purpose+" · "+statuses[row.status],"","","",row.amount]);
        if(permitted("discounts"))for(const row of list(data.discounts))
          rows.push([stamp(row.created_at),"Скидка",row.detail?.order_number,"","",row.detail?.discount]);
        if(permitted("corrections"))for(const row of list(data.corrections))
          rows.push([stamp(row.created_at),entryTitle(row),row.detail?.order_number,row.delta,"",row.detail?.total]);
      }
      const link=el("a");
      link.download="Касса Рауля.csv";
      link.href=URL.createObjectURL(new Blob([csv(rows)],{type:"text/csv;charset=utf-8"}));
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    }
    function pendingCard(row,data){
      const card=box("wl-card wl-stack wl-pending");
      if(row.event_id)card.dataset.walletEvent=row.event_id;
      const actions=decisions(row,isMaster(),permitted);
      const label=actions.receive||actions.reject?"К подтверждению":"Ожидает подтверждения";
      card.append(el("span","wl-tag",label),el("strong","wl-amount",format(row.amount)),
        note(direction(row)+" · "+stamp(row.created_at)));
      if(row.direction==="to_master")paymentBreakdown(card,row);
      if(permitted("balance")&&cents(data.balance)){
        card.append(line("Текущий баланс",format(data.balance)),
          line("Накопилось после передачи",format(afterTransfer(data.balance,row),true),"wl-total"));
      }
      if(permitted("reconcile")&&Array.isArray(row.entries)){
        const snapshot=details("Состав передачи");
        onExpand(snapshot,()=>reconcile(snapshot,row.entries,row.opening,row.closing));
        card.append(snapshot);
      }
      if(actions.receive||actions.reject){
        const buttons=box("wl-actions");
        if(actions.receive)buttons.append(button("Получил",()=>decide(row,false),"wl-primary"));
        if(actions.reject)buttons.append(button("Отклонить",()=>decide(row,true),"wl-danger"));
        card.append(buttons);
      }
      return card;
    }
    function headline(data){
      const card=box("wl-card wl-stack wl-main"),balance=data.balance,master=isMaster();
      const label=data.blocked?"Остаток без спорных операций":balance===0?"Расчёты закрыты":
        balance<0?(master?"Компания должна вам":isOwner()?"Вы должны Раулю":"Компания должна Раулю"):
        master?"К передаче компании":"К получению";
      const amount=format(Math.abs(balance));
      card.append(el("span","wl-label",label));
      if(master&&permitted("reconcile")){
        const total=button(amount,()=>history(data,true),"wl-amount wl-open-balance");
        total.setAttribute("aria-label",amount+" · Открыть сверку");
        card.append(total);
      }else card.append(el("strong","wl-amount",amount));
      if(data.blocked)card.append(note("Передача будет доступна после сверки спорных операций владельцем."));
      else if(master&&data.unreviewed)card.append(note("Передачу можно заявить после проверки расходов."));
      else if(master&&balance>0&&permitted("send")&&cents(data.revision))
        card.append(button("Отдал деньги",()=>send(data),"wl-primary"));
      else if(!master&&balance<0&&permitted("reverse"))
        card.append(button("Передал Раулю",()=>send(data),"wl-primary"));
      return card;
    }
    function summary(data){
      const card=box("wl-card wl-stack");
      if(data.last){
        const last=details("Последняя передача",data.last.amount);
        onExpand(last,()=>transferInfo(last,list(data.transfers).find(row=>row.id===data.last.id)||data.last));
        card.append(last);
      }
      if(cents(data.orders)){
        card.append(line("Заказов после последней передачи",data.orders));
        moneyLine(card,"Доли по оплатам у Рауля",data.share,true);
        moneyLine(card,"Поправка по расходам",data.costs,true);
      }
      if(cents(data.unreviewed))card.append(line("Расходов на проверке",data.unreviewed));
      return card;
    }
    function resolve(row){
      if(!isOwner()||row.kind!=="legacy_receiver")return;
      actionDialog({
        name:"Уточнить получателя",action:"resolve",label:"Подтвердить получателя",
        invalid:fresh=>!list(fresh.issues).some(issue=>issue.id===row.id&&
          issue.version===row.version&&issue.amount===row.amount),
        build(fields){
          const reason=inputMessage("На чём основано решение");
          const choice=select({"":"Выберите получателя",company:"Компания",master:"Рауль"});
          choice.required=true;
          fields.append(line("Заказ № "+row.order_number,format(row.amount)),note(row.reason),
            field("Кто фактически получил оплату",choice),reason.label,
            note("Подтвердите только проверенный факт. От выбора зависит баланс кассы и остаток к выплате."));
          return ()=>{
            if(!isOwner())throw Error("Решение доступно владельцу.");
            if(!choice.value||!reason.node.value.trim())throw Error("Выберите получателя и укажите основание.");
            return {p_order_id:row.id,p_version:row.version,p_receiver:choice.value,p_reason:reason.node.value.trim()};
          };
        }
      });
    }
    function linkEarlyDeposit(){
      if(!canLink()||!visible||stale||!earlyOrders.length)return;
      const orders=earlyOrders,revision=state.revision;
      actionDialog({
        name:"Деньги уже получил",action:"early",label:"Связать с поступлением",
        invalid:fresh=>!canLink()||orders!==earlyOrders||fresh.revision!==revision,
        build(fields){
          const options=Object.fromEntries(orders.map(order=>[order.order_id,
            "№ "+order.order_number+" · "+format(order.amount)]));
          const order=select(orders.length===1?options:{"":"Выберите заказ",...options});
          const receipt=select({}),reason=inputMessage("Причина");
          order.required=receipt.required=true;
          reason.node.minLength=3;
          const info=box("wl-stack"),breakdown=box("wl-stack wl-breakdown");
          const receiptField=field("Поступление в кассу",receipt);
          const selected=()=>orders.find(job=>job.order_id===order.value);
          const selectedReceipt=()=>selected()?.receipts.find(row=>row.id===receipt.value);
          function showReceiptInfo(){
            breakdown.replaceChildren();
            const row=selectedReceipt();
            if(!row)return;
            breakdown.append(note(row.title||"Поступление"),note(stamp(row.at_time)));
            moneyLine(breakdown,"Уже в кассе",row.amount);
            paymentBreakdown(breakdown,row);
            breakdown.append(note("К передаче станет меньше на "+format(row.amount)+". Остатки на карте и наличными не изменятся."));
          }
          function showOrder(){
            info.replaceChildren();
            const job=selected();
            receipt.disabled=receiptField.hidden=!job;
            receipt.replaceChildren(new Option("Выберите поступление",""));
            if(job){
              info.append(note("Оплата клиента · "+stamp(job.paid_at)));
              moneyLine(info,"Доля компании",job.amount);
              for(const row of job.receipts)receipt.add(new Option(stamp(row.at_time)+" · "+(row.title||"Поступление"),row.id));
            }
            showReceiptInfo();
          }
          order.onchange=showOrder;
          receipt.onchange=showReceiptInfo;
          fields.append(note("Выберите ранее внесённые деньги по этому заказу. Зачислять их повторно не нужно."),
            field("Заказ",order),info,receiptField,breakdown,reason.label);
          showOrder();
          return ()=>{
            const job=selected(),row=selectedReceipt(),text=reason.node.value.trim();
            if(!canLink()||orders!==earlyOrders||!visible||stale||state?.revision!==revision)
              throw Error("Данные изменились. Обновите кассу и заново выберите поступление.");
            if(!job||!row||row.amount!==job.amount)throw Error("Выберите заказ и поступление на ту же сумму.");
            if(text.length<3)throw Error("Укажите причину, минимум 3 символа.");
            return {p_order:job.order_id,p_version:job.version,p_receipt:row.id,p_reason:text};
          };
        }
      });
      if(dialog)dialog.earlyDeposit=true;
    }
    function issueList(rows){
      const issues=details("Требуют сверки · "+rows.length);
      issues.open=true;
      for(const row of rows){
        issues.append(line(row.order_number?"Заказ № "+row.order_number:row.id,
          cents(row.amount)?format(row.amount):kinds[row.kind]||""),note(row.reason));
        if(row.kind==="legacy_receiver"&&row.id&&row.version&&cents(row.amount))
          issues.append(button("Уточнить получателя",()=>resolve(row)));
      }
      return issues;
    }
    // Notification URLs never contain amounts. Locate a matching card only in
    // the current server projection and never replay a decision from a link.
    function openNotice(data){
      const url=new URL(host.location.href),event=url.searchParams.get("wallet_event");
      if(!event||dialog||url.searchParams.get("view")!=="wallet")return;
      url.searchParams.delete("wallet_event");
      host.history.replaceState(host.history.state,"",url);
      const card=Array.from(root.querySelectorAll("[data-wallet-event]"))
        .find(node=>node.dataset.walletEvent===event);
      if(card){
        card.tabIndex=-1;
        card.focus({preventScroll:true});
        card.scrollIntoView({block:"center"});
        return;
      }
      const notice=list(data.notices).find(row=>row.id===event);
      if(!notice)return;
      const modal=sheet(kinds[notice.kind]||"Уведомление кассы");
      if(!modal)return;
      const status=statuses[notice.detail?.status];
      modal.body.append(note(stamp(notice.created_at)));
      if(status)modal.body.append(title(status));
      entryDetail(modal.body,notice);
    }
    function audit(){
      if(!isOwner())return;
      const modal=sheet("Журнал действий",()=>!isOwner());
      if(!modal)return;
      const labels={send:"Передача компании",reverse:"Передача Раулю",receive:"Получение",
        reject:"Отклонение передачи",expense:"Создание расхода",approve:"Подтверждение расхода",
        expense_reject:"Отклонение расхода",allocate:"Распределение расхода",void:"Отмена расхода",
        resolve:"Уточнение получателя"};
      const token=generation,user=actor(),rows=box("wl-stack"),status=note("");
      const more=button("Показать ещё",()=>void load());
      modal.body.append(rows,status,more);
      let before=null;
      async function load(){
        if(!isOwner()||modal.node!==dialog||more.disabled)return;
        more.disabled=true;
        status.textContent="Загружаем журнал…";
        try{
          const entries=await rpc("audit_v1",{p_before:before});
          if(!current(token,user)||modal.node!==dialog||!isOwner())return;
          if(!Array.isArray(entries))throw Error("Ошибка журнала.");
          for(const row of entries){
            const item=details(labels[row.action]||"Операция",row.current_record?.amount);
            item.append(note(stamp(row.created_at)),line("Сотрудник",row.actor));
            for(const [label,data] of [["До",row.previous],["После",row.current_record]]){
              if(!data)continue;
              item.append(title(label));
              if(data.status)item.append(note(statuses[data.status]));
              if(data.allocation)item.append(note(allocations[data.allocation]));
              entryDetail(item,{detail:data});
            }
            rows.append(item);
            before=row.seq;
          }
          status.textContent=before?"":"Записей пока нет.";
          more.hidden=entries.length<50;
        }catch(error){
          if(!current(token,user)||modal.node!==dialog)return;
          if(denied(error)){reset();return;}
          status.textContent="Не удалось загрузить журнал.";
          more.textContent="Повторить";
        }finally{more.disabled=false;}
      }
      void load();
    }
    function addPendingExpenses(panel,data){
      for(const row of list(data.expenses)){
        if(row.status!=="pending"||row.mine||!cents(row.amount))continue;
        const allocate=permitted("allocate"),approve=permitted("approve")&&(allocate||row.allocation);
        if(!allocate&&!approve&&!permitted("expense_reject"))continue;
        const item=box("wl-card wl-stack");
        if(row.event_id)item.dataset.walletEvent=row.event_id;
        item.append(title("Расход на проверке"),line(row.purpose,format(row.amount)));
        expenseInfo(item,row);
        const actions=box("wl-actions");
        if(approve)actions.append(button("Подтвердить",()=>reviewExpense(row,"approve"),"wl-primary"));
        else if(allocate)actions.append(button("Распределить",()=>reviewExpense(row,"allocate"),"wl-primary"));
        if(permitted("expense_reject"))actions.append(button("Отклонить",()=>reviewExpense(row,"expense_reject"),"wl-danger"));
        item.append(actions);
        panel.append(item);
      }
    }
    function render(){
      if(!visible||!canRead())return;
      root.inert=false;
      const data=state,screen=box("wl-screen wl-stack");
      if(message){
        const status=el("p",stale?"wl-error":"wl-status",message);
        status.setAttribute("role","status");
        screen.append(status);
        message="";
      }
      if(stale||!data){
        screen.append(button("Повторить загрузку",()=>void refresh()));
        root.replaceChildren(screen);
        return;
      }
      fillScreen(screen,data);
      root.replaceChildren(screen);
    }
    function fillScreen(screen,data){
      if(isMaster())screen.classList.add("wl-personal");
      if(data.pending)screen.append(pendingCard(data.pending,data));
      else if(cents(data.balance)&&(permitted("balance")||permitted("reverse")&&data.balance<0||
        permitted("send")&&data.balance>0))screen.append(headline(data));
      else if(permitted("receive")||permitted("reject")||permitted("confirm_reverse")){
        const empty=box("wl-card wl-stack");
        empty.append(title("Нет передач на подтверждение"),note("Новые заявки появятся здесь."));
        screen.append(empty);
      }
      if(isOwner()&&list(data.issues).length)screen.append(issueList(data.issues));
      if(!isMaster()&&(data.last||cents(data.orders)||cents(data.unreviewed)))screen.append(summary(data));
      addPendingExpenses(screen,data);
      const last=list(data.notices)[0];
      if(last&&last.detail?.status!=="pending"){
        const row=details("Последнее уведомление",last.detail?.amount??last.detail?.total);
        row.append(title([kinds[last.kind],statuses[last.detail?.status]].filter(Boolean).join(" · ")),
          note(stamp(last.created_at)));
        entryDetail(row,last);
        if(last.detail?.status==="rejected")row.open=true;
        screen.append(row);
      }
      const scope=box("wl-stack wl-tools");
      function link(label,icon,open){
        const entry=button(label,open,"wl-link-btn");
        if(isMaster()&&host.__rdWorkspaceIcon)entry.prepend(host.__rdWorkspaceIcon(icon));
        scope.append(entry);
      }
      if(permitted("expense_add"))scope.append(button("Добавить расход",openExpense,"wl-add"));
      if(isMaster()&&permitted("accruals"))link("Мой заработок","salary",myEarnings);
      if(permitted("reconcile"))link("Сверка баланса","reports",()=>history(data,true));
      if(canLink()&&earlyOrders.length)link("Деньги уже получил","cash",linkEarlyDeposit);
      if(isMaster()&&permitted("expenses"))link("Мои расходы","expenses",()=>myExpenses(data));
      if(["transfers","expenses","discounts","corrections","receipts"].some(permitted)||list(data.notices).length)
        link("История операций","history",()=>history(data,false));
      if(permitted("analytics")||permitted("profit")||!isMaster()&&permitted("accruals"))
        link("Показатели кассы","chart",()=>analytics(data));
      if(isOwner())scope.append(button("Журнал действий",audit,"wl-link-btn"));
      if(data.can_export&&permitted("export")&&["reconcile","transfers","expenses","discounts","corrections","balance"].some(permitted))
        scope.append(button("Выгрузить CSV",()=>void download(),"wl-link-btn"));
      if(scope.childElementCount)screen.append(scope);
      if(!screen.childElementCount)screen.append(note("Нет доступных операций."));
      screen.append(button("Обновить",()=>void refresh(),"wl-refresh"));
    }
    return {show,refresh,resume,reset,preview,prepare,openExpense,linkExpense,openLinkedVoid};
  };
})(typeof window==="undefined"?null:window);
