/* Only the assigned master's visible fields cross the wire. Contact edits,
 * cancellations and rescheduling have separate, version-checked RPCs. */
"use strict";
(function(root){
  const stamp=new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Moscow"});
  const coordinates=/^(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/;
  function validPoint(value){
    const match=coordinates.exec(value);
    return Boolean(match&&Math.abs(Number(match[1]))<=90&&Math.abs(Number(match[2]))<=180);
  }
  // Existing orders store the route in address. Preserve unstructured addresses
  // verbatim and use a recognisable suffix only for a separately entered point.
  const separator=" · Геометка ";
  function splitAddress(value){
    const address=String(value??""),at=address.lastIndexOf(separator);
    const point=address.slice(at+separator.length);
    if(at>=0&&validPoint(point))return {address:address.slice(0,at),point};
    if(validPoint(address))return {address:"",point:address};
    return {address,point:""};
  }
  function joinAddress(address,point){
    if(point&&!validPoint(point))throw Error("Укажите широту и долготу через запятую, например 55.7558, 37.6173.");
    const combined=address&&point?address+separator+point:address||point;
    if(combined.length>240)throw Error("Сократите адрес. Вместе с координатами можно сохранить до 240 знаков.");
    return combined;
  }
  function createMasterOrderActions({make,getRole,getActor,getScope,getOrders,can,locked,
    request,reloadOrders,normalizePhone,writeIntents,focusModal}){
    let active=null;
    const profile=()=>getRole()==="master"&&can("orders.raul_workspace");
    const allowed=(order,key)=>profile()&&can("orders."+key)&&order?.assignedUserId===getActor()&&
      Boolean(order?.id&&order.updatedAt&&!order.archivedFinance&&!locked(order)&&order.status!=="Отменён"&&
        !(order.status==="Выполнен"&&order.serviceType==="diagnostic"));
    const current=id=>getOrders().find(item=>item.id===id);
    function button(label,cls,action){
      const node=make("button",cls,label);
      node.type="button";node.addEventListener("click",action);
      return node;
    }
    function close(restore=true){
      if(!active)return;
      const {overlay,release,opener}=active;
      active=null;
      overlay.remove();
      release(restore);
      if(restore&&!opener?.isConnected)
        root.document.querySelector(".master-order-sheet .mw-order-modal-close")?.focus({preventScroll:true});
    }
    function field(container,title,tag,attributes={}){
      const label=make("label","rd-reschedule-field",title);
      const input=Object.assign(make(tag),attributes);
      label.append(input);container.append(label);
      return input;
    }
    function options(select,items){
      for(const [value,name] of items){
        const option=make("option","",name);option.value=value;select.append(option);
      }
    }
    function editForm(fields,order){
      const notes=root.__rdOrderNotes.parse(order.details);
      const place=splitAddress(order.address);
      const name=field(fields,"Имя клиента","input",{required:true,maxLength:100,value:order.name});
      const phone=field(fields,"Телефон","input",{required:true,maxLength:30,type:"tel",value:order.phone});
      const address=field(fields,"Адрес","input",{maxLength:240,value:place.address});
      const point=field(fields,"Координаты для маршрута","input",{maxLength:50,value:place.point,
        placeholder:"Широта, долгота",spellcheck:false});
      const comment=field(fields,"Комментарий к заказу","textarea",{maxLength:900,rows:3,value:notes.master});
      return ()=>{
        if(!name.value.trim())throw Error("Укажите имя клиента.");
        if(!normalizePhone(phone.value))throw Error("Проверьте номер телефона.");
        return {p_name:name.value.trim(),p_phone:phone.value.trim(),p_comment:comment.value.trim(),
          p_address:address.value===place.address&&point.value===place.point?order.address:
            joinAddress(address.value.trim(),point.value.trim())};
      };
    }
    function cancellationForm(fields,order){
      const reason=field(fields,"Причина отмены","select",{required:true});
      const choices=["Клиент отказался","Клиент не отвечает","Невозможно выполнить работу"];
      options(reason,[["","Выберите причину"],...choices.map(text=>[text,text]),["other","Другая причина"]]);
      const comment=field(fields,"Комментарий","textarea",{maxLength:300,rows:3});
      const toggle=()=>{
        comment.parentElement.hidden=reason.value!=="other";
        comment.required=reason.value==="other";
      };
      reason.addEventListener("change",toggle);toggle();
      let travel;
      if(order.travelAmount>0){
        travel=field(fields,"Состоялась ли поездка?","select",{required:true});
        options(travel,[["","Выберите"],["yes","Да, поездка состоялась"],["no","Нет, поездки не было"]]);
      }
      fields.append(make("p","rd-reschedule-current","Заказ останется в истории. Владелец и менеджер получат уведомление."));
      return ()=>{
        const text=reason.value==="other"?comment.value.trim():reason.value;
        if(!text)throw Error("Укажите причину отмены.");
        if(travel&&!travel.value)throw Error("Укажите, состоялась ли поездка.");
        return {p_reason:text,p_travel_taken:travel?travel.value==="yes":null};
      };
    }
    async function saveAction(order,action,data,isCurrent){
      const payload={p_order_id:order.id,p_version:order.updatedAt,...data};
      const intent=await writeIntents.get(getActor(),payload);
      if(!isCurrent()||!allowed(current(order.id),action))throw Error("Проверьте доступ к заказу.");
      const cancel=action==="cancel";
      const path=cancel?"rpc/rabota_cancel_own_order_v1":"rpc/rabota_edit_own_order_v1";
      try{
        const reply=await request(path,"POST",{...payload,p_request_id:intent.requestId});
        if(reply?.ok!==true||reply.order_id!==order.id||reply.request_id!==intent.requestId||
           !cancel&&(typeof reply.version!=="string"||!Number.isFinite(Date.parse(reply.version))))
          throw Error("Нет подтверждения операции.");
      }catch(error){
        if(error.code!=="40001"&&(!error.status||error.status>=500||error.status===408)){
          const target=cancel?"отмену":"изменения";
          throw Object.assign(Error("Ответ не получен. Проверьте "+target+" с теми же данными."),{uncertain:true});
        }
        await writeIntents.finish(intent).catch(()=>{});
        throw error;
      }
      await writeIntents.finish(intent).catch(()=>{});
      if(!isCurrent())return;
      try{await reloadOrders();}
      catch(error){return error;}
    }
    function open(id,action,opener){
      const order=current(id);
      if(active||!allowed(order,action))return;
      const generation=getScope(),cancel=action==="cancel";
      const overlay=make("div","rd-reschedule rd-master-order-overlay");
      const dialog=make("form","rd-reschedule-dialog rd-master-order-edit");
      const title=make("h2","",cancel?"Отменить заказ":"Данные клиента");
      title.id="rdMasterActionTitle";
      dialog.tabIndex=-1;dialog.autocomplete="off";
      dialog.setAttribute("role","dialog");dialog.setAttribute("aria-modal","true");
      dialog.setAttribute("aria-labelledby",title.id);
      const fields=make("fieldset","rd-master-order-fields");
      const readFields=cancel?cancellationForm(fields,order):editForm(fields,order);
      const status=make("p","rd-reschedule-status");
      status.setAttribute("role","status");
      const label=cancel?"Подтвердить отмену":"Сохранить изменения";
      const save=make("button","primary",label);save.type="submit";
      const isCurrent=()=>active?.overlay===overlay&&getScope()===generation;
      let busy=false;
      const leave=()=>{if(!busy&&isCurrent())close();};
      const exit=button("×","rd-reschedule-close",leave);
      exit.setAttribute("aria-label","Закрыть");
      dialog.append(title,exit,make("p","rd-reschedule-customer",[order.referenceCode,order.name].filter(Boolean).join(" · ")),
        fields,status,save);
      fields.addEventListener("input",()=>{if(!busy&&!save.disabled)status.textContent="";});
      overlay.append(dialog);
      overlay.addEventListener("click",event=>{if(event.target===overlay)leave();});
      dialog.addEventListener("submit",async event=>{
        event.preventDefault();
        if(busy||save.disabled||!isCurrent())return;
        const live=current(id);
        if(!allowed(live,action)||live.updatedAt!==order.updatedAt){
          status.textContent="Заказ или доступ изменился. Откройте заказ заново.";
          save.disabled=true;return;
        }
        busy=true;exit.disabled=save.disabled=fields.disabled=true;
        status.textContent="";save.textContent="Сохраняем…";
        try{
          const refreshError=await saveAction(order,action,readFields(),isCurrent);
          if(!isCurrent())return;
          if(refreshError){
            fields.remove();save.remove();
            status.textContent=(cancel?"Заказ отменён.":"Изменения сохранены.")+" Обновите список заказов.";
            exit.disabled=busy=false;exit.focus();
          }else close();
        }catch(error){
          if(!isCurrent())return;
          const uncertain=Boolean(error.uncertain);
          const blocked=["40001","23505","42501"].includes(error.code);
          fields.disabled=uncertain||blocked;
          status.textContent=error.code==="40001"?
            "Заказ изменился. Обновите список и откройте его заново.":error.message||"Не удалось подтвердить действие.";
          save.textContent=uncertain?(cancel?"Проверить отмену":"Проверить изменения"):label;
          save.disabled=blocked;
          busy=exit.disabled=false;
        }
      });
      root.document.body.append(overlay);
      active={overlay,opener,release:focusModal(overlay,dialog,leave,{opener,initial:dialog})};
    }
    function controls(order){
      if(!profile())return null;
      const box=make("div","rd-master-order-actions");
      const add=(action,text,show,invoke)=>{
        if(!show||!allowed(order,action))return;
        const btn=button(text,"secondary",()=>invoke(btn));
        btn.dataset.orderAction=action;
        btn.setAttribute("aria-haspopup","dialog");
        box.append(btn);
      };
      add("edit","Изменить данные",true,btn=>open(order.id,"edit",btn));
      add("reschedule","Перенести",root.__rdCanReschedule?.(order),btn=>{
        const live=current(order.id);
        if(allowed(live,"reschedule"))root.__rdOrderReschedule.open(live,btn);
      });
      add("cancel","Отменить заказ",true,btn=>open(order.id,"cancel",btn));
      return box.childElementCount?box:null;
    }
    function history(order,previous){
      if(getRole()!=="owner"||!order.assignedUserId||order.assignedUserId!==root.__rdRights.walletMasterId())return null;
      if(previous?.dataset.orderId===order.id&&previous.dataset.version===order.updatedAt)return previous;
      const generation=getScope(),section=make("details","rd-reschedule-history rd-master-changes");
      section.dataset.orderId=order.id;section.dataset.version=order.updatedAt;
      const content=make("div","rd-reschedule-history-content");
      section.append(make("summary","","Изменения мастера"),content);
      let loaded=false;
      section.addEventListener("toggle",async()=>{
        if(loaded||!section.open)return;
        loaded=true;content.textContent="Загружаем историю…";
        try{
          const rows=await request("rpc/rabota_raul_order_actions_v1","POST",{p_order_id:order.id});
          if(getScope()!==generation||!section.isConnected)return;
          if(!Array.isArray(rows))throw Error();
          if(!rows.length){content.textContent="Изменений пока не было.";return;}
          const list=make("ul","rd-reschedule-history-list");
          for(const row of rows){
            const item=make("li");
            item.append(make("strong","",row.action==="cancel"?"Отмена заказа":"Изменение данных"),
              make("span","",row.actor_name+" · "+stamp.format(new Date(row.at))+" МСК"));
            if(row.reason)item.append(make("span","",row.reason));
            if(typeof row.after.travel_taken==="boolean")
              item.append(make("span","",row.after.travel_taken?"Поездка состоялась":"Поездки не было"));
            for(const [key,caption] of Object.entries({name:"Имя",phone:"Телефон",address:"Адрес",comment:"Комментарий",status:"Статус"})){
              if(row.before[key]!==row.after[key])
                item.append(make("span","",caption+" · "+(row.before[key]||"—")+" → "+(row.after[key]||"—")));
            }
            list.append(item);
          }
          content.replaceChildren(list);
        }catch(_){
          if(getScope()===generation){
            loaded=false;
            content.textContent="Не удалось загрузить. Закройте и снова раскройте историю.";
          }
        }
      });
      return section;
    }
    return {profile,controls,close,history,openContact:(id,opener)=>open(id,"edit",opener),
      mapText:address=>splitAddress(address).point||String(address||"").trim()};
  }
  root.__rdCreateMasterOrderActions=createMasterOrderActions;
})(window);
