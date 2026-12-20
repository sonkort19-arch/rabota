/* Рабoта · компактные заказы. Только интерфейс: данные и обработчики остаются в index.html. */
"use strict";
(()=>{
  const originalDecorate=window.__rdDecorateOrder;
  const originalRefresh=window.__rdRefresh;
  const services=window.__rdOrderServices;
  if(typeof originalDecorate!=="function")return;
  const dateFormatter=new Intl.DateTimeFormat("ru-RU",{timeZone:"UTC",day:"numeric",month:"short",year:"numeric"});

  // Keep the list static: a single dialog displays the selected live order.
  let activeId=null,activeDialog=null,returnFocus=null,returnToSource=null;
  function visibleCards(){
    return Array.from(document.querySelectorAll("#orders .rd-list-row"))
      .filter(node=>!node.closest("[hidden]")&&node.dataset.rdOrderId);
  }
  function orderCard(id){
    return visibleCards().find(node=>node.dataset.rdOrderId===id)||null;
  }
  function closeDialog({focus=true,dismiss=false}={}){
    if(!activeDialog)return;
    const dialog=activeDialog,id=activeId,trigger=returnFocus,onDismiss=returnToSource;
    activeDialog=null;activeId=null;returnFocus=null;returnToSource=null;
    dialog.remove();
    document.removeEventListener("keydown",onDialogKey,true);
    if(dismiss&&onDismiss){onDismiss();return;}
    if(focus){
      const originalAvailable=trigger?.isConnected&&!trigger.closest("[hidden]");
      const target=originalAvailable?trigger:orderCard(id)?.querySelector(".rd-list-toggle");
      if(!originalAvailable)target?.scrollIntoView({block:"nearest"});
      target?.focus({preventScroll:true});
    }
  }
  function onDialogKey(event){
    if(!activeDialog)return;
    if(window.__rdOrderReschedule?.isOpen())return;
    if(document.querySelector(".rd-pay-overlay")||document.getElementById("orderOverlay")?.hidden===false)return;
    if(event.key==="Escape"){event.preventDefault();closeDialog({dismiss:true});return;}
    if(event.key==="ArrowLeft"&&event.target?.tagName!=="SELECT"&&event.target?.tagName!=="INPUT"){
      event.preventDefault();moveDialog(-1);return;
    }
    if(event.key==="ArrowRight"&&event.target?.tagName!=="SELECT"&&event.target?.tagName!=="INPUT"){
      event.preventDefault();moveDialog(1);return;
    }
    if(event.key!=="Tab")return;
    const controls=Array.from(activeDialog.querySelectorAll("button,a,select,input,textarea,[tabindex]"))
      .filter(node=>!node.disabled&&!node.closest("[hidden]")&&node.tabIndex!==-1);
    if(!controls.length)return;
    const first=controls[0],last=controls[controls.length-1];
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  }
  function moveDialog(delta){
    const workspace=window.__rdOrdersWorkspace;
    const {previous,next}=dialogPosition();
    const target=delta<0?previous:next;
    if(!target)return;
    activeId=String(target);
    workspace?.revealOrder(activeId);
    paintDialog(true);
  }
  function dialogPosition(){
    const position=window.__rdOrdersWorkspace?.listPosition(activeId);
    if(position)return position;
    const rows=visibleCards(),index=rows.findIndex(row=>row.dataset.rdOrderId===activeId);
    return {index,total:rows.length,previous:rows[index-1]?.dataset.rdOrderId,next:rows[index+1]?.dataset.rdOrderId};
  }
  function labeledRow(label,value,variant){
    if(value===null||value===undefined||value==="")return null;
    const row=text("div","","rd-order-detail");
    row.append(text("span",label,"rd-order-detail-label"),
      text("span",value,"rd-order-detail-value"+(variant?" "+variant:"")));
    return row;
  }
  // Show the immutable creator only in the owner's detail view. Never infer
  // authorship from the assigned master, the current user, or the last edit.
  function creatorRow(order,previous){
    if(currentRole!=="owner")return null;
    const id=order.createdBy;
    const connection=window.__rdSettingsConnection;
    const getActor=()=>window.__rdAccountSettings?.getUserId?.();
    const generation=connection?.getScope?.(),actor=getActor();
    if(id&&previous?.dataset.creatorId===id&&previous.__rdCreatorScope===generation&&
       previous.__rdCreatorActor===actor)return previous;
    const row=labeledRow("Создал заказ",id?"Загрузка…":"Не указан");
    row.classList.add("rd-order-creator");
    if(!id)return row;
    row.dataset.creatorId=id;
    row.__rdCreatorScope=generation;
    row.__rdCreatorActor=actor;
    const value=row.querySelector(".rd-order-detail-value");
    if(!actor||!connection?.request||!connection?.getScope){
      value.textContent="Не удалось загрузить";
      return row;
    }
    const stillOwner=()=>generation===connection.getScope()&&currentRole==="owner"&&getActor()===actor;
    void connection.request(
      "rabota_members?select=user_id,full_name,master_name,role&user_id=eq."+encodeURIComponent(id)+"&limit=1",
      "GET").then(rows=>{
      if(!stillOwner())return;
      const member=Array.isArray(rows)&&rows.length===1&&rows[0]?.user_id===id?rows[0]:null;
      const name=String(member?.full_name||"").trim()||String(member?.master_name||"").trim();
      const roles={owner:"Владелец",manager:"Менеджер",master:"Мастер",helper:"Помощник"};
      value.textContent=name||(member?(roles[member.role]||"Сотрудник")+" (имя не указано)":"Не найден");
    }).catch(()=>{
      if(stillOwner())value.textContent="Не удалось загрузить";
    });
    return row;
  }
  function paymentCaption(order){
    const snapshot=window.__rdPayrollSnapshot?.();
    const refund=(snapshot?.accounting?.refunds??snapshot?.refunds)?.find(record=>record.orderId===String(order.id));
    if(refund&&order.status==="Отменён")
      return text("span","Возврат учтён · "+formatMoney(refund.amount),"rd-order-payment-state");
    if(order.status!=="Выполнен")return null;
    if(services.isFreeDiagnostic(order))
      return text("span","Оплата не требуется","rd-order-payment-state");
    if(order.paid&&window.__rdPayrollMode?.()==="v3"){
      const amount=window.__rdPayableOrderAmount(order.paymentAmount);
      if(amount===null||amount!==window.__rdPayableOrderTotal(order))
        return text("span","Оплата требует сверки","rd-order-payment-state is-unpaid");
    }
    return text("span",order.paid?
      ("Оплачено"+(order.paymentMethod==="cash"?" · наличные":order.paymentMethod==="card"?" · карта":order.paymentMethod==="mixed"?" · наличные + карта":"")):
      "Ждём оплату",
      "rd-order-payment-state "+(order.paid?"is-paid":"is-unpaid"));
  }
  function takeActions(card){
    // Reuse the original role-aware controls. Attach the close handler once per edit button.
    const actions=card.querySelector(".actions");
    const controls=card.querySelector(".card-controls");
    const edit=actions?.querySelector(".action.edit");
    if(edit)edit.addEventListener("click",()=>closeDialog({focus:false}),true);
    return {actions,controls};
  }
  function paintDialog(resetScroll=false){
    if(!activeDialog||!activeId)return;
    const row=orderCard(activeId);
    if(!row){closeDialog();return;}
    const order=row.__rdOrder;
    const inside=activeDialog.querySelector(".rd-order-content");
    if(!order||!inside)return;
    const payload=row.__rdActions??=takeActions(makeCard(order));
    const previousCreator=inside.querySelector(".rd-order-creator");
    const previousHistory=inside.querySelector(".rd-reschedule-history");
    const previousChanges=inside.querySelector(".rd-master-changes");
    const previousHelper=inside.querySelector(".rd-helper-assignment");
    const historyOpened=!resetScroll&&Boolean(previousHistory?.open);
    inside.replaceChildren();
    const title=activeDialog.querySelector(".rd-order-title");
    title.textContent=order.name||"Без имени";
    activeDialog.querySelector(".rd-order-subtitle").textContent=
      (order.date?compactDate(order.date):"Без даты")+(order.time?" · "+order.time:"")+
      (order.master?" · "+order.master:"");
    const referenceSlot=activeDialog.querySelector(".rd-order-reference-slot");
    if(referenceSlot){
      referenceSlot.replaceChildren();
      const referenceRow=window.__rdOrderReference?.createRow(order.orderNumber,document);
      if(referenceRow)referenceSlot.append(referenceRow);
    }
    const state=text("span",order.status||"Записан","rd-order-state "+(colorByStatus[order.status]||"s-booked"));
    const travel=window.__rdTravelAmount(order.travelAmount);
    const customerTotal=window.__rdOrderCustomerTotal(order);
    const price=text("strong",formatMoney(customerTotal),"rd-order-total");
    const heading=text("div","","rd-order-summary");
    heading.append(state);
    if(travel>0){
      const totalGroup=text("div","","rd-order-total-group");
      totalGroup.append(text("span","Итого для клиента","rd-order-total-label"),price);
      heading.append(totalGroup);
    }else heading.append(price);
    const payment=paymentCaption(order);
    if(payment)heading.append(payment);
    inside.append(heading);
    const entries=text("div","","rd-order-attributes");
    const travelOutcome=window.__rdTravelOutcomeLabel(order);
    const diagnostic=services.isDiagnostic(order);
    const service=services.label(order);
    const radiator=(order.radiators!==""&&order.radiators!=null?order.radiators+" шт.":"")+
      (order.radiatorType?(order.radiators!==""&&order.radiators!=null?" · ":"")+order.radiatorType:"");
    const attrs=[
      travel>0?labeledRow(service,formatMoney(order.price)):labeledRow("Услуга",service),
      travel>0?labeledRow("Дорога",formatMoney(travel)+(travelOutcome?" · "+travelOutcome:"")):null,
      labeledRow("Адрес",order.address),
      diagnostic&&order.serviceMinutes?labeledRow("Время работ",order.serviceMinutes+" мин"):null,
      diagnostic?null:labeledRow("Радиаторы",radiator),
      diagnostic?null:labeledRow("Тёплый пол",order.floorLoops!==""&&order.floorLoops!=null?order.floorLoops+" контур(ов)":""),
      labeledRow("Мастер",order.master),
      creatorRow(order,previousCreator)
    ];
    attrs.filter(Boolean).forEach(item=>entries.append(item));
    inside.append(entries);
    window.__rdMountPaidActions?.(order,inside);
    const actions=text("div","","rd-order-actions");
    if(payload?.actions){
      payload.actions.classList.add("rd-order-actions-list");
      actions.append(payload.actions);
    }
    inside.append(actions);
    const visibleNote=window.__rdOrderNotes?.display(order.details,currentRole)||"";
    if(visibleNote){
      const comments=document.createElement("details");
      comments.className="rd-order-comment";
      const summary=text("summary","Комментарий к заказу","rd-order-comment-toggle");
      const note=text("p",visibleNote,"rd-order-comment-text");
      comments.append(summary,note);
      inside.append(comments);
    }
    const history=window.__rdOrderReschedule?.createHistory(order,{opened:historyOpened});
    if(history)inside.append(history);
    const changes=window.__rdMasterOrderActions?.history(order,previousChanges);
    if(changes)inside.append(changes);
    if(!diagnostic){
      const helper=previousHelper?.dataset.orderId===order.id&&previousHelper.dataset.orderPaid===String(Boolean(order.paid))?previousHelper:window.__rdHelperOrderPanel?.(order);
      if(helper)inside.append(helper);
    }
    const closedDiagnostic=diagnostic&&order.status==="Выполнен"&&(order.paid||services.isFreeDiagnostic(order));
    const statusControls=closedDiagnostic?null:payload?.controls;
    if(statusControls){
      const manual=document.createElement("details");
      manual.className="rd-order-manual-status";
      manual.append(text("summary","Другой статус","rd-order-manual-label"));
      const controls=text("div","","rd-order-status-controls");
      controls.append(statusControls);
      manual.append(controls);
      // Used by the compact footer shortcut. No second visible status selection.
      inside.append(manual);
    }
    const footer=activeDialog.querySelector(".rd-order-footer");
    footer.replaceChildren();
    const {index,total}=dialogPosition();
    const prev=activeDialog.querySelector(".rd-order-prev");
    const next=activeDialog.querySelector(".rd-order-next");
    const position=activeDialog.querySelector(".rd-order-position");
    prev.disabled=index<=0;
    next.disabled=index<0||index===total-1;
    position.textContent=(index+1)+"/"+total;
    // Existing status control handlers remain active inside the collapsed editor.
    const select=statusControls?.querySelector("select.compact-select");
    let ctaLabel=null,newStatus=null,existingButton=null;
    if(order.status==="В работе"&&!order.paid){ctaLabel="Завершить заказ";newStatus="Выполнен";}
    else if(order.status==="Записан"){ctaLabel="Начать работу";newStatus="В работе";}
    else if(order.status==="Выполнен"&&!order.paid&&!closedDiagnostic){
      ctaLabel="Принять оплату";
      existingButton=statusControls?.querySelector("button.payment");
    }
    if(ctaLabel&&!select?.disabled&&(newStatus?!select?.querySelector('option[value="'+newStatus+'"]')?.disabled:existingButton)){
      const cta=text("button",ctaLabel,"rd-order-primary");
      cta.type="button";
      cta.addEventListener("click",()=>{
        if(newStatus&&select&&!select.disabled){
          cta.disabled=true;
          select.value=newStatus;
          select.dispatchEvent(new Event("change",{bubbles:true}));
          // No optimistic success: persistOrder handles failures and rerenders on success.
          // Re-enable after the existing handler finishes or rolls back.
          cta.disabled=false;
        }else if(existingButton&&!existingButton.disabled)existingButton.click();
      });
      footer.append(cta);
    }
    if(statusControls){
      const manualLink=text("button","Другой статус","rd-order-manual-link");
      manualLink.type="button";
      manualLink.setAttribute("aria-label","Показать ручное изменение статуса заказа");
      manualLink.addEventListener("click",()=>{
        const manual=activeDialog?.querySelector(".rd-order-manual-status");
        if(!manual)return;
        manual.open=!manual.open;
        if(manual.open){
          manual.scrollIntoView({block:"nearest",behavior:"smooth"});
          const select=manual.querySelector("select.compact-select");
          if(select)select.focus({preventScroll:true});
        }else{
          manualLink.focus({preventScroll:true});
        }
      });
      footer.append(manualLink);
    }
    footer.hidden=closedDiagnostic;
    if(resetScroll){
      inside.scrollTop=0;
      activeDialog.querySelector(".rd-order-dialog").focus({preventScroll:true});
    }
  }
  function openDialog(id,trigger,onDismiss){
    if(!id||window.__rdCanShowModule?.("orders")===false)return;
    const closeLabel=onDismiss?"Назад к источнику":"Закрыть заказ";
    if(activeDialog){
      activeId=id;
      returnToSource=onDismiss;
      activeDialog.querySelector(".rd-order-close").setAttribute("aria-label",closeLabel);
      paintDialog(true);
      return;
    }
    if(!orderCard(id))return;
    returnFocus=trigger||document.activeElement;
    returnToSource=onDismiss;
    const overlay=text("div","","rd-order-overlay");
    const dialog=text("section","","rd-order-dialog");
    dialog.setAttribute("role","dialog");
    dialog.setAttribute("aria-modal","true");
    dialog.setAttribute("aria-labelledby","rdOrderDialogTitle");
    dialog.tabIndex=-1;
    const head=text("div","","rd-order-head");
    const heading=text("div","","rd-order-heading");
    const title=text("h2","","rd-order-title");
    title.id="rdOrderDialogTitle";
    heading.append(title,text("p","","rd-order-subtitle"),text("div","","rd-order-reference-slot"));
    const nav=text("div","","rd-order-navigation");
    const prev=text("button","‹","rd-order-prev");
    const next=text("button","›","rd-order-next");
    prev.type=next.type="button";
    prev.setAttribute("aria-label","Предыдущий заказ");
    next.setAttribute("aria-label","Следующий заказ");
    prev.addEventListener("click",()=>moveDialog(-1));
    next.addEventListener("click",()=>moveDialog(1));
    nav.append(prev,text("span","","rd-order-position"),next);
    const close=text("button","×","rd-order-close");
    close.type="button";close.setAttribute("aria-label",closeLabel);
    close.addEventListener("click",()=>closeDialog({dismiss:true}));
    const headControls=text("div","","rd-order-head-controls");
    headControls.append(nav,close);
    head.append(heading,headControls);
    dialog.append(head,text("div","","rd-order-content"),text("div","","rd-order-footer"));
    overlay.append(dialog);
    overlay.addEventListener("click",event=>{if(event.target===overlay)closeDialog({dismiss:true});});
    document.body.append(overlay);
    activeDialog=overlay;activeId=id;
    document.addEventListener("keydown",onDialogKey,true);
    paintDialog(true);
  }
  const text=(tag,value,cls)=>{
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    el.textContent=String(value==null?"":value);
    return el;
  };
  function cell(cls,...children){
    const node=text("span","","rd-list-"+cls);
    node.append(...children);
    return node;
  }
  let priceFormatter;
  function formatMoney(value){
    if(value===null||value===undefined||value==="")return "Не указана";
    const number=Number(value);
    return Number.isFinite(number)?(priceFormatter??=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2})).format(number)+" ₽":"Не указана";
  }
  function compactDate(value){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||"")))return String(value||"Без даты");
    const date=new Date(value+"T12:00:00Z");
    if(!Number.isFinite(date.getTime()))return String(value);
    return dateFormatter.format(date);
  }
  const colorByStatus={
    "Записан":"s-booked","В работе":"s-progress",
    "Выполнен":"s-done","Отменён":"s-cancelled"
  };
  window.__rdDecorateOrder=(card,order)=>{
    if(!card||!order||currentRole==="master"){
      originalDecorate(card);
      return;
    }
    const id=String(order.id||"");
    const name=String(order.name||"Без имени");
    const toggle=text("button","","rd-list-toggle");
    toggle.type="button";
    toggle.setAttribute("aria-haspopup","dialog");
    const total=formatMoney(window.__rdOrderCustomerTotal(order));
    const address=text("small",order.address||"Адрес не указан","rd-list-address");
    const identity=cell("identity",text("strong",name,"rd-list-name"),address);
    const time=text("small",order.time||"Время не указано");
    const price=text("strong",total);
    if(!card.children.length){
      // Day headings and the work line already supply the date and master.
      toggle.append(identity,cell("when",time),cell("price",price));
    }else{
      const initial=Array.from(name)[0]?.toLocaleUpperCase("ru-RU")||"К";
      toggle.append(
        cell("person",text("span",initial,"rd-list-avatar"),identity),
        cell("when",text("strong",order.date?compactDate(order.date):"Без даты"),time),
        cell("master",text("small","Мастер"),text("strong",order.master||"Не назначен")),
        cell("price",text("small",window.__rdTravelAmount(order.travelAmount)>0?"Итого":"Стоимость"),price),
        cell("meta",text("span",(order.master||"Не назначен")+" · "+total,"rd-list-meta-text")));
    }
    const state=cell("state",text("span",order.status||"Записан",
      "rd-list-status "+(colorByStatus[order.status]||"s-booked")));
    const paymentLabel=order.status==="Выполнен"&&!services.isFreeDiagnostic(order)?
      (order.paid?"Оплачено":"Ждём оплату"):"";
    toggle.append(state);
    if(paymentLabel)toggle.append(cell("paid",text("span",paymentLabel,
      "rd-list-pay "+(order.paid?"is-paid":"is-unpaid"))));
    if(card.children.length){
      toggle.append(cell("arrow",text("span","›","rd-list-chevron")));
      card.__rdActions=takeActions(card);
    }
    card.__rdOrder=order;
    card.dataset.rdOrderId=id;
    toggle.setAttribute("aria-label","Открыть заказ: "+name+(services.isDiagnostic(order)?", "+services.label(order):""));
    window.__rdOrderSource(address,order,toggle);
    toggle.addEventListener("click",()=>openDialog(id,toggle));
    card.classList.add("rd-list-row");
    card.replaceChildren(toggle);
    window.__rdPortraits?.card(card,order.id);
  };
  // Owner dashboard deep link: open the same compact dialog as tapping a list row.
  window.__rdOpenOrderDetail=(orderId,onDismiss)=>{
    if(window.__rdCurrentPage!=="orders"||currentRole==="master"||window.__rdCanShowModule?.("orders")===false)return false;
    const id=String(orderId||"");
    let row=orderCard(id);
    if(!row){
      closeDialog({focus:false});
      window.__rdOrdersWorkspace?.revealOrder(id);
      row=orderCard(id);
    }
    if(!row)return false;
    const trigger=row.querySelector(".rd-list-toggle");
    openDialog(id,trigger,onDismiss);
    return true;
  };
  window.__rdActiveOrderDetail=()=>activeId;
  window.__rdCloseOrderDetail=()=>closeDialog({focus:false});
  window.__rdRefresh=(...args)=>{
    if(typeof originalRefresh==="function")originalRefresh(...args);
    if(activeDialog){
      if(window.__rdCurrentPage!=="orders")closeDialog();
      else paintDialog();
    }
    const root=document.getElementById("orders");
    if(window.__rdOrdersWorkspace?.isActive())return;
    if(!root||currentRole==="master"||window.__rdCurrentPage!=="orders"||
       !root.querySelector(".rd-list-row")||root.querySelector(".rd-list-columns"))return;
    const header=text("div","","rd-list-columns");
    header.setAttribute("aria-hidden","true");
    ["Клиент и адрес","Дата и время","Мастер","Стоимость","Статус","Оплата",""].forEach(label=>
      header.appendChild(text("span",label)));
    root.insertBefore(header,root.firstChild);
  };
})();
