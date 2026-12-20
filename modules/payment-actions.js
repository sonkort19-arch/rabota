"use strict";
/* The caller owns authorization, request IDs, reconciliation of lost replies
   and refreshing the shared ledger. All amounts passed to it are kopecks. */
(function(host){
  const limit=1000000000;
  const labels={expense:"Расход",withdraw:"Изъять деньги",deposit:"Внести деньги",transfer:"Перевод",
    payout:"Выплатить зарплату",adjust:"Сверка кассы",void:"Отменить операцию"};
  const submitText={expense:"Сохранить расход",withdraw:"Изъять",deposit:"Внести",transfer:"Перевести",
    payout:"Записать выплату",adjust:"Скорректировать остатки",void:"Отменить операцию"};
  const rubles=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:0});
  const {day,cents}=host?host.__rdPaymentHistory:require("./payment-history.js");
  const digits=n=>Math.floor(Math.abs(n)/100);
  const fraction=n=>n%100?","+String(Math.abs(n)%100).padStart(2,"0"):"";
  const rub=n=>Number.isSafeInteger(n)?(n<0?"−":"")+rubles.format(digits(n))+fraction(n)+" ₽":"—";
  const entry=n=>Number.isSafeInteger(n)?digits(n)+fraction(n):"";
  function parse(value){
    const text=String(value??"").trim().replace(/[\u00a0\u202f]/g," ");
    if(text.includes(" ")&&!/^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/.test(text))return null;
    return cents(text.replaceAll(" ",""));
  }
  function split(amount,method,cash){
    if(!Number.isSafeInteger(amount)||amount<=0||amount>limit)return null;
    if(method==="cash")return {cash:amount,card:0};
    if(method==="card")return {card:amount,cash:0};
    return method==="mixed"&&Number.isSafeInteger(cash)&&cash>0&&cash<amount?{cash,card:amount-cash}:null;
  }
  function requireValue(ok,message){
    if(!ok)throw Error(message);
  }
  // Edits replace both legs atomically. Check the net effect before offering
  // a salary-reserve warning, which can never authorize an overdraft.
  function funded(kind,base,row,data){
    const sign=type=>["expense","payout","withdraw"].includes(type)?-1:1;
    for(const key of ["cash","card"]){
      const previous=!row?.id?0:row[key]??sign(row.kind)*(row.input?.[key]||0);
      const change=kind==="void"?0:sign(kind)*data[key];
      requireValue(base[key]-previous+change>=0,key==="cash"?"Недостаточно наличных.":"На карте недостаточно денег.");
    }
    return data;
  }
  function operation(kind,values,base,row,today){
    const reason=(values.reason||"").trim(),note=(values.note||"").trim();
    if(kind==="void"||row?.id){
      requireValue(row?.id&&row.status!=="void","Операция недоступна.");
      requireValue(reason,kind==="void"?"Укажи причину отмены.":"Укажи причину исправления.");
      if(kind==="void")return funded(kind,base,row,{id:row.id,reason});
      requireValue(row.kind===kind,"Открой операцию заново.");
    }
    const date=kind==="adjust"?today:values.date;
    requireValue(/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>=day(base.started_at)&&date<=today&&
      Number.isFinite(Date.parse(date))&&day(date)===date,"Выбери дату с начала учёта по сегодняшний день.");
    if(kind==="adjust"){
      requireValue(!row?.id,"Отмени корректировку и проведи сверку заново.");
      const cash=parse(values.cash),card=parse(values.card);
      requireValue(cash!==null&&card!==null,"Введи оба остатка с точностью до копейки.");
      requireValue(cash<=limit&&card<=limit,"На каждый остаток действует лимит "+rub(limit)+".");
      requireValue(cash!==base.cash||card!==base.card,"Остатки совпадают.");
      requireValue(note,"Укажи причину расхождения.");
      return {date,cash,card,expected_cash:base.cash,expected_card:base.card,note};
    }
    const amount=parse(values.amount);
    requireValue(amount>0&&amount<=limit,"Введи сумму от 0,01 до "+rub(limit)+" с точностью до копейки.");
    const data={date};
    if(note)data.note=note;
    if(row?.id)Object.assign(data,{replace_id:row.id,reason});
    if(kind==="transfer"){
      requireValue(["card","cash"].includes(values.method),"Выбери направление перевода.");
      data.cash=values.method==="card"?amount:-amount;
      data.card=-data.cash;
    }else{
      requireValue(values.method,"Выбери карту, наличные или оба способа.");
      const parts=split(amount,values.method,parse(values.cash));
      requireValue(parts,"Наличными должно быть больше нуля и меньше всей суммы.");
      Object.assign(data,parts);
    }
    if(kind==="expense"){
      const category=base.categories.find(c=>c.id===values.category_id);
      requireValue(category,"Выбери категорию расхода.");
      data.category_id=category.id;
      if(category.advertising){
        requireValue(values.source,"Выбери источник рекламы.");
        data.source=values.source;
        data.months=Number(values.months);
        requireValue(Number.isInteger(data.months)&&data.months>=1&&data.months<=60,"Укажи срок от 1 до 60 месяцев.");
      }
      if(values.order_id)data.order_id=values.order_id;
    }
    if(kind==="payout"){
      const staff=base.staff.find(item=>item.id===values.member_id);
      requireValue(staff&&!staff.review&&staff.active===true,"Выбери сотрудника.");
      requireValue(amount<=payable(staff,row),"К выплате осталось "+rub(payable(staff,row))+".");
      data.member_id=staff.id;
    }
    return funded(kind,base,row,data);
  }
  function payable(staff,row){
    const old=row?.input;
    return staff.due+(staff.id===old?.member_id?old.cash+old.card:0);
  }
  if(typeof module!=="undefined"&&module.exports)module.exports={parse,split,operation,day};
  if(!host)return;

  const el=(tag,cls="",text="")=>{
    const node=document.createElement(tag);
    if(cls)node.className="pa-"+cls;
    if(text)node.textContent=text;
    return node;
  };
  function button(title,cls,handler){
    const node=el("button",cls,title);
    node.type="button";
    node.addEventListener("click",handler);
    return node;
  }
  function input(name,value="",type="text"){
    const node=el("input");
    node.type=type;node.name=name;node.autocomplete="off";node.value=value;
    return node;
  }
  function money(name,value){
    const node=input(name,entry(value));
    node.inputMode="decimal";node.placeholder="0";node.maxLength=20;
    let grouped=false;
    node.addEventListener("blur",()=>{
      const amount=parse(node.value);
      if(amount!==null){
        node.value=rubles.format(digits(amount))+fraction(amount);
        grouped=amount>=100000;
      }
    });
    // Keep select-all and the caret intact until an actual edit.
    node.addEventListener("input",()=>{
      if(!grouped)return;
      grouped=false;
      const clean=s=>s.replace(/[\u00a0\u202f]/g,"");
      const caret=clean(node.value.slice(0,node.selectionStart)).length;
      node.value=clean(node.value);
      node.setSelectionRange(caret,caret);
    });
    return node;
  }
  function field(text,control){
    const label=el("label","field");
    label.append(el("span","",text),control);
    return label;
  }
  function picker(name,items,value,placeholder){
    const select=el("select");
    select.name=name;
    if(placeholder)select.add(new Option(placeholder,""));
    for(const [key,text] of items)select.add(new Option(text,key));
    if(value!=null)select.value=value;
    return select;
  }
  function options(name,title,choices,current){
    const group=el("fieldset","group"),grid=el("div","options");
    group.append(el("legend","",title),grid);
    for(const [key,text,hint] of choices){
      const label=el("label","option"),radio=input(name,key,"radio");
      radio.checked=current===key;
      label.append(radio,el("span","",text));
      if(hint)label.append(el("small","",hint));
      grid.append(label);
    }
    return group;
  }
  function formValues(form){return Object.fromEntries(new FormData(form));}
  function details(title,...children){
    const group=el("details","extra");
    group.append(el("summary","",title),...children);
    return group;
  }
  function orderPicker(orders,selected){
    const id=input("order_id",selected||"","hidden"),search=input("lookup","","search");
    search.placeholder="Номер заказа или имя";
    search.setAttribute("aria-label",search.placeholder);
    const results=el("div","results"),section=details("Связать с заказом",id,search,results);
    const summary=section.firstChild;
    const label=row=>[row.referenceCode||"Заказ",row.name,row.date?.split("-").reverse().join(".")].filter(Boolean).join(" · ");
    function refresh(){
      const query=search.value.trim().toLocaleLowerCase("ru").replace(/^№\s*/,"");
      results.replaceChildren();
      if(id.value)results.append(button("Убрать связь","link",()=>choose(null)));
      let count=0;
      for(const row of orders){
        const text=label(row);
        if(query&&!text.toLocaleLowerCase("ru").includes(query))continue;
        if(++count>40){results.append(el("p","hint","Уточни номер или имя."));break;}
        results.append(button(text,"result",()=>choose(row)));
      }
      if(!count)results.append(el("p","hint","Заказов не найдено."));
    }
    function choose(row){
      id.value=row?.id||"";
      summary.textContent=row?label(row):"Связать с заказом";
      section.open=false;search.value="";summary.focus();
    }
    if(selected){
      const row=orders.find(item=>item.id===selected);
      summary.textContent=row?label(row):"Заказ из истории";
    }
    section.addEventListener("toggle",()=>{if(section.open)refresh();});
    search.addEventListener("input",refresh);
    return section;
  }

  function expenseFields(fields,base,api,old,editCategory){
    const categories=el("fieldset","group"),header=el("div","row"),grid=el("div","options");
    const add=button("＋ Новая","link",()=>editCategory(null,selectCategory));
    const rename=button("Переименовать","link",()=>editCategory(chosen(),selectCategory));
    categories.setAttribute("aria-label","Категория");
    categories.append(header,grid);
    header.append(el("span","","Категория"),add,rename);
    const sources=host.__rdClientWhatsApp?.CLIENT_SOURCES||[];
    const source=picker("source",sources.map(s=>[s.value,s.label]),old.source,"Выбрать");
    const months=picker("months",Array.from({length:60},(_,i)=>[i+1,String(i+1)]),old.months??1);
    const ad=el("div","ad");
    ad.append(field("Источник рекламы",source),field("Месяцев",months));
    const chosen=()=>base.categories.find(c=>c.id===grid.querySelector("input:checked")?.value);
    let all=false;
    const more=button("","link",()=>{all=!all;update();});
    function update(){
      const selected=chosen();
      ad.hidden=!selected?.advertising;
      source.disabled=months.disabled=ad.hidden;
      rename.hidden=!selected;
      add.hidden=base.categories.length>=20;
      more.hidden=base.categories.length<=6;
      more.textContent=all?"Свернуть":"Все категории";
      more.setAttribute("aria-expanded",String(all));
      [...grid.children].forEach((item,i)=>{item.hidden=!all&&i>=6&&!item.firstChild.checked;});
    }
    function selectCategory(id){
      const choices=base.categories.map(c=>[c.id,c.name]);
      const next=options("category_id","",choices,id);
      grid.replaceChildren(...next.lastChild.children);
      update();
    }
    selectCategory(old.category_id);
    grid.addEventListener("change",update);
    categories.append(more,ad);
    fields.append(categories);
    return orderPicker(api.orders||[],old.order_id);
  }

  function accountFields(fields,kind,old,base,amount){
    const transfer=kind==="transfer";
    const method=transfer?(old.cash>0?"card":old.card>0?"cash":""):
      old.cash&&old.card?"mixed":old.card?"card":old.cash?"cash":"";
    const choices=transfer?
      [["card","С карты в наличные",rub(base.card)],["cash","Из наличных на карту",rub(base.cash)]]:
      [["card","Карта",rub(base.card)],["cash","Наличные",rub(base.cash)],["mixed","Вместе","Карта + нал."]];
    const bank=options("method",transfer?"Откуда перевести":kind==="deposit"?"Куда внести":"Откуда списать",choices,method);
    fields.append(bank);
    if(transfer)return;
    const cash=money("cash",method==="mixed"?old.cash:null);
    const mixed=el("div","pair"),rest=el("output","hint");
    rest.setAttribute("aria-live","polite");
    mixed.append(field("Наличными, ₽",cash),rest);
    function refresh(){
      const splitValue=split(parse(amount.value),"mixed",parse(cash.value));
      cash.disabled=mixed.hidden=!bank.querySelector('[value="mixed"]:checked');
      rest.textContent=splitValue?"Картой "+rub(splitValue.card):"Укажи часть наличными";
    }
    bank.addEventListener("change",refresh);
    amount.addEventListener("input",refresh);
    cash.addEventListener("input",refresh);
    fields.append(mixed);refresh();
  }

  function staffFields(fields,staff,row,amount){
    const eligible=staff.filter(member=>member.active===true&&!member.review&&payable(member,row)>0);
    if(!eligible.length){
      fields.append(el("p","hint",staff.some(m=>m.review)?
        "Перед выплатой нужна сверка в разделе «Сотрудники».":"Сейчас нет начислений к выплате."));
      return false;
    }
    const selected=row?.input?.member_id||row?.member_id;
    const pick=picker("member_id",eligible.map(m=>[m.id,m.name]),selected,"Выбрать сотрудника");
    const due=()=>eligible.find(m=>m.id===pick.value);
    const full=button("","link",()=>{amount.value=entry(payable(due(),row));amount.dispatchEvent(new Event("input"));});
    const box=el("div","staff");
    function refresh(){
      full.hidden=!due();
      if(due())full.textContent="Вся сумма · "+rub(payable(due(),row));
    }
    refresh();
    pick.addEventListener("change",refresh);
    box.append(field("Сотрудник",pick),full);
    fields.append(box);
    return true;
  }

  function adjustment(fields,base,save,note){
    fields.append(el("p","hint","Сколько денег сейчас на карте и наличными?"));
    const entries=[["card","На карте"],["cash","Наличными"]].map(([key,title])=>{
      const control=money(key,base[key]);
      const diff=el("span","hint"),status=el("div","check");
      status.append(el("span","hint","В кассе "+rub(base[key])),diff);
      const group=el("div","pair");
      group.append(field(title+", ₽",control),status);
      fields.append(group);
      control.addEventListener("input",refresh);
      return {control,diff,key};
    });
    const text=field("Причина расхождения",note);
    fields.append(text);
    const status=el("p","hint");fields.append(status);
    function refresh(){
      let matches=true;
      for(const {control,diff,key} of entries){
        const actual=parse(control.value),delta=actual-base[key];
        if(actual===null||delta!==0)matches=false;
        diff.textContent=actual===null?"Проверь сумму":delta===0?"Совпадает":(delta>0?"+":"")+rub(delta);
        diff.classList.toggle("pa-difference",actual!==null&&delta!==0);
      }
      status.textContent=matches?"Остатки совпадают":"Корректировка сохранится в истории и не изменит прибыль.";
      note.disabled=text.hidden=matches;
      save.textContent=matches?"Готово":submitText.adjust;
    }
    refresh();
    return ()=>text.hidden;
  }

  let active=null;
  function close(){
    if(!active)return;
    const {dialog,trigger}=active;active=null;
    dialog.close();dialog.remove();
    if(trigger?.isConnected)trigger.focus({preventScroll:true});
  }
  function open(kind,api,row,trigger=document.activeElement){
    if(active||!Object.hasOwn(labels,kind))return false;
    const editing=Boolean(row?.id)&&kind!=="void";
    if(row?.data?.input&&!row.input)row={...row,input:row.data.input};
    const old=row?.input||{};
    const base={...api.snapshot,categories:[...(api.snapshot.categories||[])],staff:api.snapshot.staff||[]};
    const today=day(Date.now());
    const dialog=el("dialog","sheet"),head=el("header","head");
    const title=el("h2","",editing?"Исправить · "+labels[kind].toLocaleLowerCase("ru"):labels[kind]);
    title.id="paTitle";title.tabIndex=-1;
    const dismiss=button("×","close",()=>{if(!busy)close();});
    dismiss.setAttribute("aria-label","Закрыть");
    head.append(title,dismiss);
    dialog.setAttribute("aria-labelledby",title.id);
    const form=el("form","form"),fields=el("fieldset","fields");
    form.noValidate=true;
    const footer=el("footer","footer"),error=el("p","error"),save=el("button","primary",editing?"Сохранить исправление":submitText[kind]);
    error.setAttribute("role","alert");save.type="submit";
    if(kind==="void")save.classList.add("pa-danger");
    const correction=el("fieldset","category");
    correction.hidden=correction.disabled=true;
    const cancel=button("Отменить","secondary",cancelStep);
    cancel.hidden=true;
    footer.append(error,save,cancel);
    form.append(fields,correction,footer);
    dialog.append(head,form);

    let busy=false,categoryEdit=null,confirmation=null,uncertain=null,balanced=null,done=false;
    const current=()=>active?.dialog===dialog;
    const originalTitle=title.textContent,originalSave=save.textContent;
    const note=input("note",old.note||"");note.maxLength=160;
    const reason=input("reason");reason.maxLength=240;
    if(kind==="void"){
      const total=old.cash+old.card;
      const desc=base.staff.find(m=>m.id===old.member_id)?.name||
        base.categories.find(c=>c.id===old.category_id)?.name||labels[row?.kind]||"Запись";
      const sum=row?.kind==="transfer"?Math.abs(old.cash):row?.kind==="adjust"?null:total;
      fields.append(el("p","summary",desc+(sum!=null&&Number.isSafeInteger(sum)?" · "+rub(sum):"")),
        el("p","hint","Остатки пересчитаются. Исходная запись останется в истории."),field("Причина отмены",reason));
    }else if(kind==="adjust"){
      balanced=adjustment(fields,base,save,note);
    }else setupMovement();
    function setupMovement(){
      const amount=money("amount",editing?(kind==="transfer"?Math.abs(old.cash):old.cash+old.card):null);
      const extra=kind==="expense"?expenseFields(fields,base,api,old,editCategory):null;
      if(kind==="payout"&&!staffFields(fields,base.staff,row,amount)){
        done=true;save.textContent="Понятно";return;
      }
      fields.append(field("Сумма, ₽",amount));
      amount.className="pa-amount";
      accountFields(fields,kind,old,base,amount);
      const date=input("date",old.date||today,"date");
      date.min=day(base.started_at);date.max=today;
      const info=details("",field("Дата операции",date),field("Комментарий",note));
      const updateHint=()=>{info.firstChild.textContent=(date.value===today?"Сегодня":date.value.split("-").reverse().join(".")||"Выбрать дату")+
          (note.value.trim()?" · "+note.value.trim():" · Комментарий");};
      updateHint();date.addEventListener("change",updateHint);note.addEventListener("input",updateHint);
      fields.append(info);
      if(extra){
        fields.append(extra);
        if(!editing&&api.raulExpense)fields.append(button("Связать с кассой Рауля","link",()=>{
          const draft=formValues(form);
          if(draft.category_id||draft.amount||draft.method||draft.note||draft.order_id||draft.date!==today){
            confirmation={action:"openWallet"};
            error.textContent="Откроется пустая форма кассы Рауля. Этот расход не сохранится.";
            save.textContent="Перейти в кассу Рауля";
            cancel.hidden=false;cancel.textContent="Назад";
            fields.disabled=true;
          }else{close();api.raulExpense();}
        }));
      }
      if(editing)fields.append(field("Причина исправления",reason));
    }

    function editCategory(existing,selectCategory){
      if(busy||uncertain)return;
      const name=input("name",existing?.name||"");
      name.maxLength=25;
      correction.replaceChildren(field("Название",name));
      if(!existing){
        const ad=el("label","toggle"),box=input("advertising","yes","checkbox");
        ad.append(box,"Расходы на рекламу");
        correction.append(ad);
      }
      categoryEdit={existing,selectCategory};
      correction.hidden=correction.disabled=false;
      fields.hidden=fields.disabled=true;
      title.textContent=existing?"Переименовать категорию":"Новая категория";
      save.textContent="Сохранить категорию";cancel.textContent="Назад";cancel.hidden=false;
      error.textContent="";
      dialog.scrollTop=0;name.focus();
    }
    function cancelStep(){
      if(busy||uncertain)return;
      if(confirmation){
        confirmation=null;
        save.classList.remove("pa-warn");
      }else if(categoryEdit){
        categoryEdit=null;
        fields.hidden=false;
        correction.hidden=correction.disabled=true;
        correction.replaceChildren();
        dialog.scrollTop=0;
      }else{close();return;}
      fields.disabled=false;
      title.textContent=originalTitle;
      save.textContent=originalSave;
      error.textContent="";
      cancel.hidden=true;
      title.focus({preventScroll:true});
    }
    function setBusy(flag){
      busy=flag;
      fields.disabled=busy||done||Boolean(confirmation||uncertain||categoryEdit);
      correction.disabled=busy||done||Boolean(uncertain)||!categoryEdit;
      save.disabled=dismiss.disabled=cancel.disabled=busy;
      dialog.setAttribute("aria-busy",String(busy));
    }
    function confirmShortage(data,message){
      confirmation={action:kind,data:{...data,confirm:true,expected_free:base.free}};
      error.textContent=message;
      save.textContent=kind==="withdraw"?"Всё равно изъять":"Всё равно продолжить";
      save.classList.add("pa-warn");
      cancel.hidden=false;cancel.textContent="Отменить";
      fields.disabled=true;
    }
    function request(){
      if(uncertain||confirmation)return uncertain||confirmation;
      const values=formValues(form);
      if(categoryEdit){
        const name=values.name.trim();
        requireValue(name&&!/[\[\]·\x00-\x1f]/.test(name),"Введи название без квадратных скобок и знака «·».");
        const {existing}=categoryEdit;
        const data=existing?{id:existing.id,expected_name:existing.name,name}:
          {name,advertising:values.advertising==="yes"||name.toLocaleLowerCase("ru")==="реклама"};
        return {action:"category",data};
      }
      const data=operation(kind,values,base,row,today);
      const extra=data.cash+data.card-(editing?old.cash+old.card:0);
      if(kind==="withdraw"&&Number.isSafeInteger(base.free)&&extra>0&&extra>base.free){
        confirmShortage(data,"После изъятия на зарплаты не хватит "+rub(extra-base.free)+".");
        return null;
      }
      return {action:kind,data};
    }
    function categorySaved(id,data){
      const {existing,selectCategory}=categoryEdit;
      if(existing){
        base.categories=base.categories.map(c=>c.id===existing.id?{...existing,name:data.name}:c);
      }else base.categories.push({id,...data});
      cancelStep();selectCategory(id);
    }
    async function submit(event){
      event.preventDefault();
      if(!current()||busy||save.disabled)return;
      if(done||balanced?.()){close();return;}
      error.textContent="";
      let ask;
      try{ask=request();}
      catch(e){error.textContent=e.message;return;}
      if(!ask)return;
      const {action,data}=ask;
      if(action==="openWallet"){close();api.raulExpense();return;}
      setBusy(true);
      const label=save.textContent;
      save.textContent="Сохраняем…";
      try{
        const result=await api.action(action,data);
        if(!current())return;
        if(!result?.ok||!result.id)throw Object.assign(Error(),{uncertain:true});
        if(action!=="category"){close();return;}
        uncertain=null;setBusy(false);categorySaved(result.id,data);
      }catch(e){
        if(!current())return;
        save.textContent=label;
        if(e?.uncertain){
          uncertain=ask;
          error.textContent="Нет подтверждения. Повторно проверим ту же операцию.";
          save.textContent="Проверить и повторить";
          cancel.hidden=true;
        }else{
          uncertain=null;
          if(e?.code==="PT409"){
            done=true;confirmation=categoryEdit=null;
            cancel.hidden=true;save.classList.remove("pa-warn","pa-danger");
            save.textContent="К платежам";
            error.textContent=e.message||"Остатки изменились. Обнови платежи.";
          }else if(!data.confirm&&/на зарплаты не хватит/i.test(e?.message)&&["withdraw","deposit","void"].includes(action)){
            confirmShortage(data,e.message);
          }else{
            if(confirmation){setBusy(false);cancelStep();}
            save.textContent=categoryEdit?"Сохранить категорию":originalSave;
            cancel.hidden=!categoryEdit;
            error.textContent=e?.message||"Не удалось сохранить. Проверь данные.";
          }
        }
        setBusy(false);
      }
    }
    form.addEventListener("submit",submit);
    form.addEventListener("keydown",event=>{
      // Enter on a phone's number pad closes the keyboard without recording money.
      if(event.key==="Enter"&&event.target.tagName==="INPUT"){
        event.preventDefault();event.target.blur();
      }
    });
    dialog.addEventListener("cancel",event=>{
      event.preventDefault();
      if(!busy&&!uncertain&&(categoryEdit||confirmation))cancelStep();
      else if(!busy)close();
    });
    dialog.addEventListener("close",()=>{if(current())close();});
    active={dialog,trigger};
    document.body.append(dialog);
    dialog.showModal();
    title.focus({preventScroll:true});
    return true;
  }
  host.__rdPaymentActions=Object.freeze({open,close});
})(typeof window==="undefined"?null:window);
