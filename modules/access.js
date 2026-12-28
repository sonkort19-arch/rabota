/* Сеанс держит только действующие права. Каталог и правила для редактора
   приходят тем же RPC, который вычисляет разрешения для операций. */
"use strict";
(function(root){
  const presets=Object.freeze({
    "Только просмотр":["balance"],
    "Приём денег":["receive"],
    "Приём и сверка":["receive","balance","reconcile"]
  });
  const scopeNames={own:"Свои",assigned:"Назначенные",all:"Все"};
  const equal=(a,b)=>Array.isArray(a)&&Array.isArray(b)?
    a.length===b.length&&a.every(value=>b.includes(value)):a===b;
  const describe=value=>Array.isArray(value)?value.join(", ")||"Ничего":
    typeof value==="boolean"?(value?"Да":"Нет"):scopeNames[value]||value||"По должности";
  const validMap=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
  // The retired section may still be present in older permission snapshots.
  const retired=key=>key==="ai"||key.startsWith("ai.");
  function checked(row,member,editor=false){
    if(row?.user_id!==member.user_id||row.role!==member.role||!Number.isSafeInteger(row.revision)||
       row.revision<0||!validMap(row.rights)||editor&&(!validMap(row.overrides)||!validMap(row.defaults)||
       !Array.isArray(row.catalog)||!row.catalog.length))
      throw Error("Сервер не подтвердил права сотрудника.");
    return row;
  }
  function createAccess(){
    let current=null;
    const can=(key,fallback=false)=>{
      if(retired(key))return false;
      if(!current)return Boolean(fallback);
      if(current.role==="owner")return true;
      return current.rights[key]===true&&current.rights[key.split(".")[0]+".enabled"]===true;
    };
    return Object.freeze({
      async read(member,request,signal){
        if(!member)return null;
        if(member.access_api===undefined){
          if(current?.user_id===member.user_id)throw Error("Не удалось проверить версию прав.");
          return null;
        }
        if(member.access_api!==1)throw Error("Версия прав изменилась. Обновите приложение.");
        return checked(await request("rpc/rabota_access_v1?p_user_id="+encodeURIComponent(member.user_id),
          "GET",undefined,{signal}),member);
      },
      ready:()=>current!==null,
      paymentsEnabled:()=>current?.payments_api===1,
      earningsEnabled:()=>current?.earnings_api===1,
      changed:next=>Boolean(current)!==Boolean(next)||Boolean(current&&(
        current.earnings_api!==next.earnings_api||current.payments_api!==next.payments_api||current.portrait_api!==next.portrait_api||current.work_inbox!==next.work_inbox||current.user_id!==next.user_id||current.role!==next.role||current.revision!==next.revision||
        current.wallet_master_id!==next.wallet_master_id||current.wallet_master!==next.wallet_master||
        JSON.stringify(current.rights)!==JSON.stringify(next.rights))),
      accept(row){
        current=row?{earnings_api:row.earnings_api,payments_api:row.payments_api,portrait_api:row.portrait_api,work_inbox:row.work_inbox,user_id:row.user_id,role:row.role,revision:row.revision,
          rights:{...row.rights},wallet_master_id:row.wallet_master_id,wallet_master:row.wallet_master}:null;
      },
      reset(){current=null;},
      can,
      scope:section=>current?.rights?.[section+".scope"]??null,
      selection:(section,kind)=>{
        const ids=current?.rights?.[section+"."+kind];
        return Array.isArray(ids)?[...ids]:null;
      },
      hasWorkInbox:()=>current?.work_inbox===true,
      isWalletMaster:()=>current?.wallet_master===true,
      walletMasterId:()=>current?.wallet_master_id||null
    });
  }

  // Changing one setting must not turn every inherited permission into a grant.
  function createDraft(snapshot){
    const labels=new Map(),needs=new Map();
    const defaults=snapshot.defaults,overrides={...snapshot.overrides};
    // Keep historical audit labels and round-trip saved overrides unchanged.
    const legacy=snapshot.catalog.some(section=>retired(section.key));
    const catalog=snapshot.catalog.map(section=>{
      const enabled=section.key+".enabled";
      labels.set(enabled,section.label);
      needs.set(enabled,section.requires||[]);
      const actions=section.actions.filter(item=>{
        if(section.key!=="wallet")return true;
        return snapshot.wallet_master?!["receive","reject","reverse","correct_closed"].includes(item.key):
          !["send","confirm_reverse"].includes(item.key);
      });
      if(section.key==="wallet"){
        const pinned=["balance","receive","reconcile","reject"];
        const order=item=>pinned.includes(item.key)?pinned.indexOf(item.key):pinned.length;
        actions.sort((a,b)=>order(a)-order(b));
      }
      for(const action of actions){
        const id=section.key+"."+action.key;
        labels.set(id,action.label);
        needs.set(id,[enabled,...(action.requires||[])]);
      }
      const note=legacy&&section.key==="settings"?
        "Аккаунт и выход доступны всегда. Роли и права доступа меняет только владелец.":section.note;
      return {...section,enabled,actions,note};
    }).filter(section=>!retired(section.key));
    const read=key=>Object.hasOwn(overrides,key)?overrides[key]:defaults[key];
    const can=(key,path=[])=>!retired(key)&&read(key)===true&&!path.includes(key)&&
      (needs.get(key)||[]).every(parent=>can(parent,path.concat(key)));
    const missing=key=>(needs.get(key)||[]).filter(parent=>!can(parent)).map(parent=>labels.get(parent)||parent);
    function write(key,value){
      if(retired(key))return;
      if(equal(value,defaults[key]))delete overrides[key];
      else overrides[key]=value;
    }
    function preset(name){
      if(!Object.hasOwn(presets,name))return;
      write("wallet.enabled",true);
      for(const action of catalog.find(row=>row.key==="wallet").actions)
        write("wallet."+action.key,presets[name].includes(action.key));
    }
    const changed=()=>[...new Set([...Object.keys(overrides),...Object.keys(snapshot.overrides)])]
      .some(key=>!equal(overrides[key],snapshot.overrides[key]));
    return {read,can,write,missing,preset,labels,catalog,overrides,changed};
  }
  function auditList(snapshot,make){
    const details=make("details","staff-audit");
    details.append(make("summary","","Журнал изменений прав"));
    const list=make("ul"),{labels}=createDraft(snapshot);
    const formatter=new Intl.DateTimeFormat("ru-RU",{dateStyle:"medium",timeStyle:"medium",timeZone:"Europe/Moscow"});
    const options=new Map([...(snapshot.staff||[]),...(snapshot.cashboxes||[])].map(item=>[item.id,item.name]));
    const valueOf=value=>Array.isArray(value)?value.map(key=>options.get(key)||key).join(", ")||"Ничего":describe(value);
    for(const entry of snapshot.audit||[]){
      const row=make("li");
      const date=new Date(entry.created_at);
      const time=Number.isFinite(date.getTime())?formatter.format(date)+" МСК":"";
      row.append(make("strong","",entry.actor_name||entry.actor_id),make("p","muted",time));
      const before=entry.before||{},after=entry.after||{};
      for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
        if(equal(before[key],after[key]))continue;
        const [section,field]=key.split(".");
        const group=labels.get(section+".enabled")||section;
        const title=labels.get(key)||({staff:"Сотрудники",scope:"Записи",cashboxes:"Кассы"})[field]||key;
        row.append(make("p","",(field==="enabled"?"":group+" · ")+title+" — "+
          valueOf(before[key])+" → "+valueOf(after[key])));
      }
      list.append(row);
    }
    if(!list.children.length)list.append(make("li","muted","Изменений пока нет."));
    details.append(list);
    return details;
  }
  function mountEditor(target,{member,make,button,read,save,valid,onSaved,requestId}){
    const status=make("p","staff-notice muted");
    status.setAttribute("role","status");
    const retry=button("Обновить права",()=>void load());
    const container=make("div","staff-rights");
    target.replaceChildren(container,status,retry);
    let reading=false;
    const active=()=>valid()&&container.isConnected;
    async function load(){
      if(reading||!active())return;
      reading=true;retry.hidden=true;
      container.replaceChildren();
      status.textContent="Проверяем права сотрудника…";
      try{
        const data=checked(await read(),member,true);
        if(!active())return;
        render(data);
        status.textContent="";
      }catch{
        if(!active())return;
        status.textContent="Не удалось загрузить права. Проверьте подключение и откройте карточку заново.";
        retry.hidden=false;
      }finally{reading=false;}
    }
    function render(data){
      const draft=createDraft(data);
      const form=make("form","staff-form"),fields=make("fieldset","staff-form-fields");
      fields.append(make("legend","staff-menu-title","Разделы и действия"));
      const hint=make("p","muted","Раскройте раздел, чтобы выбрать действия. Выключенный раздел закрывает все его действия. Изменения вступят в силу после сохранения.");
      const summary=make("details","staff-rights-summary");
      const summaryLabel=make("summary"),summaryBody=make("div");
      summary.append(summaryLabel,summaryBody);
      const saveBtn=make("button","primary staff-save","Сохранить права");
      saveBtn.type="submit";
      let pending=null,busy=false;
      const updates=[];
      const itemName=(name,selected)=>(data[name]||[]).filter(item=>selected.includes(item.id)).map(item=>item.name);
      function update(){
        status.textContent="";
        const result=[];
        for(const refresh of updates)refresh();
        for(const section of draft.catalog){
          if(!draft.can(section.enabled))continue;
          const values=section.actions.filter(action=>draft.can(section.key+"."+action.key)).map(action=>action.label);
          if(!values.length)values.push(section.key==="wallet"?"Действия и данные закрыты":"Просмотр");
          if(section.scopes)values.unshift(describe(draft.read(section.key+".scope")));
          for(const name of ["staff","cashboxes"]){
            const selected=draft.read(section.key+"."+name);
            if(!section[name])continue;
            values.push((name==="staff"?"Сотрудники":"Кассы")+" — "+
              (Array.isArray(selected)?itemName(name,selected).join(", ")||"ничего не выбрано":"по должности"));
          }
          const row=make("div");
          row.append(make("strong","",section.label),make("p","muted",values.join(" · ")));
          result.push(row);
        }
        summaryLabel.textContent="Итоговые права · "+result.length+" из "+draft.catalog.length;
        summaryBody.replaceChildren(...result,make("p","muted","Личный аккаунт и выход доступны всегда."));
        saveBtn.disabled=busy||!draft.changed();
      }
      function checkbox(label,value,change,cls="staff-right"){
        const row=make("label",cls);
        const box=make("input");
        box.type="checkbox";
        box.setAttribute("aria-label",label);
        row.append(box);
        if(cls==="staff-right")row.append(make("span","",label));
        updates.push(()=>{box.checked=value();});
        box.addEventListener("change",()=>{change(box.checked);update();});
        return row;
      }
      function options(section,kind){
        const key=section.key+"."+kind;
        const group=make("fieldset","staff-toggles");
        group.append(make("legend","",kind==="staff"?"Сотрудники":"Кассы"));
        const items=data[kind]||[];
        group.append(make("p","muted",kind==="staff"?
          "По должности сотруднику доступны только его записи. Пустой список закрывает все записи.":
          "Для приёма платежей, возвратов и выплат выберите кассы явно. Смешанная оплата требует обеих касс."));
        group.append(checkbox("По должности",()=>!Array.isArray(draft.read(key)),
          selected=>draft.write(key,selected?null:[])));
        for(const item of items){
          group.append(checkbox(item.name,()=>draft.read(key)?.includes(item.id)||false,selected=>{
            const ids=new Set(draft.read(key)||[]);
            if(selected)ids.add(item.id);else ids.delete(item.id);
            draft.write(key,[...ids]);
          }));
        }
        return group;
      }
      for(const section of draft.catalog){
        const group=make("section","staff-rights-group");
        const head=make("div","staff-rights-header"),content=make("div","staff-rights-content");
        content.id="staff-rights-"+section.key;
        content.hidden=true;
        const expand=button("",()=>{
          content.hidden=!content.hidden;expand.setAttribute("aria-expanded",String(!content.hidden));
        },"staff-rights-expand");
        expand.setAttribute("aria-expanded","false");
        expand.setAttribute("aria-controls",content.id);
        const title=make("span"),count=make("small","muted");
        title.append(make("strong","",section.label),count);
        expand.append(title,make("span","settings-chevron","›"));
        head.append(expand,checkbox(section.label,()=>draft.read(section.enabled)===true,
          checked=>draft.write(section.enabled,checked),"staff-toggle"));
        if(data.wallet_master&&["payments","salary","reports"].includes(section.key))
          content.append(make("p","staff-rights-required","Включение раздела может открыть суммы за прежние периоды. Для «Моего заработка» достаточно разрешения «Начисления» в кассе."));
        if(section.note)content.append(make("p","muted",section.note));
        const disabledBy=make("p","staff-rights-required");
        group.append(head,disabledBy,content);
        const controls=make("fieldset","staff-toggles");
        controls.append(make("legend","",section.key==="wallet"?"Разрешить отдельно":section.actions.length?"Действия":"Просмотр раздела"));
        updates.push(()=>{
          const enabled=draft.can(section.enabled);
          const missing=draft.missing(section.enabled);
          const blocked=draft.read(section.enabled)&&missing.length;
          disabledBy.hidden=!blocked;
          disabledBy.textContent=blocked?"Требуется «"+missing.join("», «")+"».":"";
          controls.disabled=!enabled;
          const total=section.actions.filter(item=>draft.can(section.key+"."+item.key)).length;
          count.textContent=!enabled?"Доступ закрыт":total?"Выбрано действий · "+total:
            section.key==="wallet"?"Данные закрыты":"Только просмотр";
        });
        if(section.key==="wallet"){
          const sets=make("div","staff-rights-sets");
          for(const name of Object.keys(presets).filter(name=>!data.wallet_master||name==="Только просмотр"))
            sets.append(button(name,()=>{draft.preset(name);update();}));
          content.append(make("p","muted","Набор включает доступ к кассе и заменяет только её галочки. Перед сохранением их можно изменить."),sets);
        }
        if(section.scopes?.length){
          const label=make("label","staff-field","Какие записи видны");
          const select=make("select","staff-control");
          for(const key of section.scopes){
            const option=make("option","",scopeNames[key]);option.value=key;select.append(option);
          }
          updates.push(()=>{select.value=draft.read(section.key+".scope")||"";});
          select.addEventListener("change",()=>{draft.write(section.key+".scope",select.value);update();});
          label.append(select);controls.append(label);
        }
        for(const action of section.actions){
          const id=section.key+"."+action.key;
          const row=checkbox(action.label,()=>draft.read(id)===true,value=>draft.write(id,value));
          const note=make("small","staff-rights-required");
          updates.push(()=>{
            const missing=draft.missing(id).filter(label=>label!==section.label);
            note.hidden=!missing.length;
            note.textContent=missing.length?"Нужно включить «"+missing.join("», «")+"».":"";
          });
          row.lastChild.append(note);controls.append(row);
          if(data.wallet_master&&id==="wallet.accruals")controls.append(make("p","muted",
            "Открывает «Мой заработок» с 20 декабря 2026 года. Видны личные начисления, дорога, доплата на помощника и выплаты."));
          if(id==="wallet.reconcile")controls.append(make("p","muted",
            "Видны стоимость каждого заказа, дорога, скидка, доля компании, расходы, возвраты, исправления и передачи до копейки. По разнице сумм можно вычислить, сколько удержал мастер. Доступ к общей прибыли и зарплатам задаётся отдельно."));
          if(id==="wallet.receive")controls.append(make("p","muted",
            "Видна ожидающая передача. Получатель выбирает наличные и карту и подтверждает всю сумму без повторного согласования."));
        }
        for(const kind of ["staff","cashboxes"])if(section[kind])controls.append(options(section,kind));
        content.append(controls);fields.append(group);
      }
      form.append(hint,fields,summary,saveBtn);
      container.replaceChildren(form,auditList(data,make));
      form.addEventListener("submit",async event=>{
        event.preventDefault();
        if(busy||!active()||!draft.changed())return;
        const overrides=JSON.stringify(draft.overrides);
        if(pending?.overrides!==overrides)pending={overrides,id:requestId()};
        busy=true;fields.disabled=true;saveBtn.disabled=true;
        status.textContent="Сохраняем права…";
        try{
          const next=checked(await save({p_user_id:member.user_id,p_revision:data.revision,
            p_overrides:JSON.parse(overrides),p_request_id:pending.id}),member,true);
          if(!active())return;
          if(next.revision<=data.revision||[...new Set([...Object.keys(next.overrides),...Object.keys(draft.overrides)])]
              .some(key=>!equal(next.overrides[key],draft.overrides[key]))){
            const conflict=Error("После записи права изменились.");
            conflict.code="40001";throw conflict;
          }
          render(next);
          status.textContent="Права сохранены.";
          onSaved();
        }catch(error){
          if(!active())return;
          const conflict=error.code==="40001"||error.status===409;
          retry.hidden=false;
          fields.disabled=conflict;saveBtn.disabled=conflict;
          status.textContent=conflict?"Права уже изменены. Загрузите текущие настройки.":
            error.code==="23514"?"Проверьте выбранные права и их зависимости.":
            "Сохранение не подтверждено. Повторите с прежними настройками или загрузите актуальные права.";
        }finally{busy=false;}
      });
      update();
    }
    void load();
  }
  if(root){
    root.__rdRights=createAccess();
    root.__rdCan=root.__rdRights.can;
    root.__rdIsWalletMaster=root.__rdRights.isWalletMaster;
    root.__rdMountRightsEditor=mountEditor;
  }
  if(typeof module!=="undefined")module.exports={createAccess,createDraft,checked};
})(typeof window==="undefined"?null:window);
