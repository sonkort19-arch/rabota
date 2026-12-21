"use strict";
(function(root){
  const roles={owner:"Владелец",manager:"Менеджер",master:"Мастер",helper:"Помощник"};
  const statuses={active:"Активен",invited:"Приглашён",pending:"Запрос на доступ",blocked:"Заблокирован",
    archived:"В архиве",accepted:"Завершено",expired:"Срок истёк",revoked:"Приглашение отозвано"};
  const views=[
    ["all","Все сотрудники"],["active","Активные сотрудники"],["invitations","Приглашённые сотрудники"],
    ["pending","Запросы на доступ"],["blocked","Заблокированные сотрудники"]
  ];
  // One selector preserves both broad groups and precise statuses without duplicate controls.
  const rosterFilters=[
    ...views.map(([key,label])=>({value:key==="all"?"":"view:"+key,label,view:key,status:""})),
    ...[["invited","Действующие приглашения"],["expired","Просроченные приглашения"],
      ["revoked","Отозванные приглашения"],["blocked","Только заблокированные"],["archived","В архиве"]]
      .map(([status,label])=>({value:"status:"+status,label,view:"all",status}))
  ];
  const memberSections=[
    ["profile","Личные данные","Имя, телефон, электронная почта",'<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>'],
    ["permissions","Права доступа","Разделы, данные и действия",'<path d="M12 21s7-3 7-10V5l-7-2-7 2v6c0 7 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>'],
    ["finance","Оплата труда","Условия, начисления и выплаты",'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M21 10h-6a2 2 0 0 0 0 4h6m-5-2h1"/>'],
    ["statistics","Рабочая статистика","Назначенные и выполненные заказы",'<path d="M4 3v17h17M8 16v-4m5 4V8m5 8V5"/>'],
    ["account","Управление аккаунтом","Должность и состояние доступа",'<circle cx="12" cy="8" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2M19 4v4m-2-2h4"/>'],
    ["audit","Журнал действий","История изменений",'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>']
  ];
  const sectionName=key=>memberSections.find(([id])=>id===key)?.[1];
  const auditLabels={created:"Сотрудник создан",member_created:"Сотрудник создан",invite_created:"Приглашение создано",
    invitation_created:"Приглашение создано",invite_revoked:"Приглашение отозвано",invitation_revoked:"Приглашение отозвано",
    activated:"Доступ активирован",member_activated:"Доступ активирован",approve:"Запрос одобрен",approved:"Запрос одобрен",
    role:"Должность изменена",role_changed:"Должность изменена",permissions:"Видимость изменена",
    permissions_changed:"Видимость изменена",block:"Доступ заблокирован",blocked:"Доступ заблокирован",
    restore:"Доступ восстановлен",restored:"Доступ восстановлен",archive:"Сотрудник архивирован",archived:"Сотрудник архивирован",
    profile:"Личные данные изменены",profile_changed:"Личные данные изменены",
    portrait_saved:"Фото профиля и заказов обновлено",portrait_removed:"Фото профиля и заказов удалено"};
  const timestamp=new Intl.DateTimeFormat("ru-RU",{dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Moscow"});
  const dateOnly=new Intl.DateTimeFormat("ru-RU",{dateStyle:"medium",timeZone:"Europe/Moscow"});
  function when(value,formatter=timestamp){
    const date=new Date(value||"");
    return Number.isNaN(+date)?"—":formatter.format(date);
  }
  const roleName=row=>roles[row.role]||"—";
  const nameOf=row=>row.full_name?.trim()||row.master_name?.trim()||row.email||roleName(row);
  const invited=row=>row.kind==="invitation";
  const accountStatus=row=>invited(row)&&row.status==="invited"&&!(Date.parse(row.expires_at)>Date.now())?"expired":row.status;
  const routeId=row=>invited(row)?"invite:"+row.id:row.user_id;
  const retryable=error=>!error?.status||error.status>=500||[408,429].includes(error.status);
  const schemaMissing=error=>["PGRST202","42883"].includes(error?.code);
  function matchesRow(row,{view,role,status,query}){
    const current=accountStatus(row);
    if(view==="invitations"&&!invited(row))return false;
    if(view==="blocked"&&!["blocked","archived"].includes(current))return false;
    if(["active","pending"].includes(view)&&current!==view)return false;
    if(role&&row.role!==role||status&&current!==status)return false;
    if(!query)return true;
    return [nameOf(row),row.email,row.phone].some(value=>String(value||"").toLocaleLowerCase("ru").includes(query));
  }
  function internationalPhone(input){
    const compact=input.replace(/[\s()-]/g,"");
    if(/^8\d{10}$/.test(compact))return "+7"+compact.slice(1);
    if(/^7\d{10}$/.test(compact))return "+"+compact;
    return /^\+[1-9]\d{6,14}$/.test(compact)?compact:null;
  }
  function invitationUrl(origin,token){
    return new URL("/#staff-invite="+token,origin).href;
  }
  function createStaffModule({elements,make,dbRequest,getRole,getScope,getPage,getActiveElement,
    reloadOrders,friendlyError,confirm,alert,onMastersChange,onError,moduleVisibility,withRequestDeadline,
    navigateToMember,navigateToPayroll,navigateToOrder,navigateToPayrollSettings,refreshMemberHeader,payroll=root?.__rdStaffPayroll,
    browser=root,digestInvite=root?.__rdStaffInviteDigest}){
    let teamSnapshot=null,teamRead=null,teamUpdatedAt=0,activeMasterNames=null,legacy=false;
    let selectedMember=null,detailEntry=null,controls=null,addEntry=null;
    let view="all",query="",roleFilter="",statusFilter="";
    const generatedInvites=new Map();
    const rowNodes=new Map();
    const isOwner=scope=>scope===getScope()&&getRole()==="owner";
    const stillOpen=(scope,entry)=>isOwner(scope)&&detailEntry===entry&&selectedMember===entry.id&&entry.panel.isConnected;
    const uuid=()=>browser.crypto.randomUUID();
    const rpc=(name,body)=>withRequestDeadline(signal=>dbRequest("rpc/"+name,"POST",body,{signal}),
      12000,"Сервер не подтвердил операцию.");
    const rpcRead=(name,params)=>dbRequest("rpc/"+name+"?"+new URLSearchParams(params),"GET");
    function button(label,callback,css="secondary"){
      const node=make("button",css,label);
      node.type="button";
      if(callback)node.addEventListener("click",callback);
      return node;
    }
    function notice(className="staff-notice muted"){
      const node=make("p",className);
      node.setAttribute("role","status");
      node.hidden=true;
      return node;
    }
    function showNotice(node,message){
      node.textContent=message;
      node.hidden=!message;
    }
    function reset(){
      teamSnapshot=null;teamRead=null;teamUpdatedAt=0;activeMasterNames=null;legacy=false;
      selectedMember=null;detailEntry=null;addEntry=null;
      generatedInvites.clear();rowNodes.clear();
      elements.requests.replaceChildren();elements.members.replaceChildren();elements.detail?.replaceChildren();
      if(elements.detail)elements.detail.hidden=true;
      if(elements.list)elements.list.hidden=false;
      if(elements.rosterTitle)elements.rosterTitle.textContent="Сотрудники";
      view="all";query="";roleFilter="";statusFilter="";
      if(controls){
        controls.search.value="";controls.role.value="";controls.status.value="";
        controls.setFilterOpen(false);
        controls.toolbar.hidden=true;
      }
      showNotice(elements.status,"");
    }
    function field(parent,label,{type="text",value="",autocomplete="off",required=false,readOnly=false,maxLength=254}={}){
      const wrap=make("label","staff-field",label);
      const input=make("input","staff-control");
      Object.assign(input,{type,value,autocomplete,required,readOnly,maxLength});
      wrap.append(input);parent.append(wrap);
      return input;
    }
    function select(parent,label,options,initial=""){
      const wrap=make("label","staff-field",label),input=make("select","staff-control");
      for(const [value,title] of options){
        const option=make("option","",title);option.value=value;input.append(option);
      }
      input.setAttribute("aria-label",label);
      input.value=initial;
      wrap.append(input);parent.append(wrap);
      return input;
    }
    function checkboxGroup(target,role,record={}){
      target.replaceChildren(make("legend","","Доступные модули"));
      const options=moduleVisibility?.optionsFor(role)||[];
      const editable=options.filter(option=>option.defaultVisible||option.key==="prospects"||record.shown_modules?.includes(option.key));
      const inputs=editable.map(({key,label,defaultVisible})=>{
        const row=make("label","staff-toggle");
        const input=make("input");input.type="checkbox";
        input.checked=defaultVisible?!record.hidden_modules?.includes(key):Boolean(record.shown_modules?.includes(key));
        row.append(make("span","",label),input);target.append(row);
        return {key,defaultVisible,input};
      });
      return ()=>({
        p_hidden_modules:inputs.filter(item=>item.defaultVisible&&!item.input.checked).map(item=>item.key),
        p_shown_modules:inputs.filter(item=>!item.defaultVisible&&item.input.checked).map(item=>item.key)
      });
    }
    function createVisibilityEditor(member,options){
      const editor=make("section","team-visibility");
      const title=make("h2","team-visibility-title","Видимость модулей");
      const fields=make("fieldset","team-visibility-fields");
      fields.append(make("legend","","Показывать сотруднику"),
        make("p","muted","Роль ограничивает доступ к данным. Доступ к потенциальным клиентам не меняет права на заказы."));
      const checkboxes=options.map(({key,label,defaultVisible})=>{
        const row=make("label","team-visibility-option");
        const checkbox=make("input");
        checkbox.type="checkbox";
        checkbox.addEventListener("change",()=>{setStatus("");syncControls();});
        row.append(checkbox,make("span","",label));
        fields.append(row);
        return {key,defaultVisible,checkbox};
      });
      const status=make("p","team-visibility-status muted");
      status.setAttribute("role","status");
      const save=make("button","primary team-visibility-action","Сохранить");
      const retry=make("button","secondary team-visibility-action","Повторить загрузку");
      save.type=retry.type="button";
      editor.append(title,fields,status,save,retry);

      const table="rabota_module_visibility";
      const userFilter="user_id=eq."+encodeURIComponent(member.user_id);
      let snapshot=null,busy=false;
      function selectedOverrides(){
        const hidden_modules=[],shown_modules=[];
        for(const {key,defaultVisible,checkbox} of checkboxes){
          if(defaultVisible&&!checkbox.checked)hidden_modules.push(key);
          if(!defaultVisible&&checkbox.checked)shown_modules.push(key);
        }
        return {hidden_modules,shown_modules};
      }
      const sameModules=(left,right)=>left.length===right.length&&left.every(key=>right.includes(key));
      const sameOverrides=(left,right)=>sameModules(left.hidden_modules,right.hidden_modules)&&
        sameModules(left.shown_modules,right.shown_modules);
      const missingSchema=error=>["PGRST204","PGRST205","42703","42P01"].includes(error?.code);
      const current=scope=>scope===getScope()&&getRole()==="owner"&&editor.isConnected;
      function setStatus(message){
        status.textContent=message;
        status.hidden=!message;
      }
      function syncControls(){
        fields.hidden=save.hidden=!snapshot;
        fields.disabled=busy;
        save.disabled=busy||!snapshot||sameOverrides(selectedOverrides(),snapshot);
        retry.hidden=busy||Boolean(snapshot);
      }
      function parseRows(rows){
        if(!Array.isArray(rows)||rows.length>1)throw Error("Некорректный ответ сервера.");
        if(!rows.length)return {revision:null,hidden_modules:[],shown_modules:[]};
        const row=rows[0];
        if(row?.user_id!==member.user_id||!Number.isInteger(row.revision)||row.revision<1||
           !Array.isArray(row.hidden_modules)||
           (row.shown_modules!==undefined&&!Array.isArray(row.shown_modules)))
          throw Error("Некорректный ответ сервера.");
        return {
          revision:row.revision,
          hidden_modules:options.filter(({key,defaultVisible})=>defaultVisible&&row.hidden_modules.includes(key))
            .map(({key})=>key),
          shown_modules:options.filter(({key,defaultVisible})=>!defaultVisible&&row.shown_modules?.includes(key))
            .map(({key})=>key)
        };
      }
      async function read(){
        return parseRows(await dbRequest(table+"?select=user_id,hidden_modules,shown_modules,revision&"+userFilter,"GET"));
      }
      function accept(next){
        snapshot=next;
        for(const {key,defaultVisible,checkbox} of checkboxes)
          checkbox.checked=defaultVisible?!next.hidden_modules.includes(key):next.shown_modules.includes(key);
      }
      async function load(){
        const scope=getScope();
        if(busy||!current(scope))return;
        busy=true;
        setStatus("Загружаем настройки…");
        syncControls();
        try{
          const next=await read();
          if(current(scope)){accept(next);setStatus("");}
        }catch(error){
          if(current(scope))setStatus(missingSchema(error)
            ?"Настройка видимости модулей пока недоступна на сервере."
            :"Не удалось загрузить видимость модулей.");
        }finally{
          busy=false;
          if(current(scope))syncControls();
        }
      }
      retry.addEventListener("click",load);
      save.addEventListener("click",async()=>{
        const scope=getScope();
        if(save.disabled||!current(scope))return;
        const overrides=selectedOverrides();
        const revision=snapshot.revision;
        busy=true;
        setStatus("Сохраняем настройки…");
        syncControls();
        try{
          const path=revision===null?table:table+"?"+userFilter+"&revision=eq."+revision;
          const payload=revision===null?{user_id:member.user_id,...overrides}:overrides;
          const method=revision===null?"POST":"PATCH";
          const result=await withRequestDeadline(signal=>dbRequest(path,method,payload,{signal}),
            12000,"Сервер не подтвердил сохранение.");
          if(!current(scope))return;
          const next=parseRows(result);
          if(next.revision===null||!sameOverrides(next,overrides))
            throw Error("Сервер не подтвердил сохранение.");
          accept(next);
          setStatus("Настройки сохранены.");
        }catch(error){
          if(!current(scope))return;
          if(missingSchema(error)){
            snapshot=null;
            setStatus("Настройка видимости модулей пока недоступна на сервере.");
            return;
          }
          if(error.status>=400&&error.status<500&&error.status!==409&&error.status!==408){
            setStatus("Не удалось сохранить видимость модулей.");
            return;
          }
          try{
            const latest=await read();
            if(!current(scope))return;
            if(sameOverrides(latest,overrides)){
              accept(latest);
              setStatus("Настройки сохранены.");
            }else if(latest.revision!==revision){
              accept(latest);
              setStatus("Настройки изменились. Проверьте текущие галочки и сохраните снова.");
            }else setStatus("Сервер не подтвердил сохранение. Попробуйте сохранить ещё раз.");
          }catch{
            if(!current(scope))return;
            snapshot=null;
            setStatus("Не удалось проверить результат сохранения. Повторите загрузку.");
          }
        }finally{
          busy=false;
          if(current(scope))syncControls();
        }
      });
      setStatus("");
      syncControls();
      return {editor,open(){if(!snapshot)void load();}};
    }
    function ensureControls(){
      if(controls||!elements.list)return controls;
      const toolbar=make("section","staff-toolbar");
      const searchRow=make("div","staff-search-row");
      const search=make("input","staff-control staff-search");
      Object.assign(search,{type:"search",maxLength:100,placeholder:"Поиск сотрудника",autocomplete:"off"});
      search.setAttribute("aria-label","Поиск");
      const filters=make("div","staff-filters");
      filters.id="staffRosterFilters";filters.hidden=true;
      const role=select(filters,"Должность",[["","Все должности"],["manager",roles.manager],["master",roles.master],["helper",roles.helper]]);
      const status=select(filters,"Статус",rosterFilters.map(({value,label})=>[value,label]));
      const filterButton=button("",()=>setFilterOpen(filters.hidden),"secondary staff-filter-button");
      filterButton.setAttribute("aria-label","Фильтры");
      filterButton.setAttribute("aria-controls",filters.id);
      filterButton.title="Фильтры";
      const svg=browser.document.createElementNS("http://www.w3.org/2000/svg","svg");
      for(const [key,value] of Object.entries({viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":"1.8","stroke-linecap":"round","aria-hidden":"true",focusable:"false"}))svg.setAttribute(key,value);
      const path=browser.document.createElementNS("http://www.w3.org/2000/svg","path");
      path.setAttribute("d","M4 6h7m4 0h5M4 12h3m4 0h9M4 18h11m4 0h1M11 3v6M7 9v6M15 15v6");
      svg.append(path);filterButton.append(svg);
      function setFilterOpen(open){
        filters.hidden=!open;
        filterButton.setAttribute("aria-expanded",String(open));
      }
      setFilterOpen(false);
      filterButton.addEventListener("keydown",event=>{
        if(event.key==="Escape"&&!filters.hidden){setFilterOpen(false);event.preventDefault();}
      });
      filters.addEventListener("keydown",event=>{
        if(event.key==="Escape"){setFilterOpen(false);filterButton.focus();event.preventDefault();}
      });
      const clear=button("Сбросить фильтры",()=>{
        view="all";statusFilter="";roleFilter="";role.value="";status.value="";
        renderTeam();filterButton.focus();setFilterOpen(false);
      },"secondary staff-clear-filters");
      filters.append(clear);
      search.addEventListener("input",()=>{query=search.value.trim().toLocaleLowerCase("ru");renderTeam();});
      role.addEventListener("change",()=>{roleFilter=role.value;renderTeam();});
      status.addEventListener("change",()=>{
        const selection=rosterFilters.find(item=>item.value===status.value)||rosterFilters[0];
        view=selection.view;statusFilter=selection.status;renderTeam();
      });
      const add=button("Добавить сотрудника",event=>navigateToMember("add",event.detail===0),"primary staff-add");
      searchRow.append(search,filterButton);
      toolbar.append(add,searchRow,filters);elements.list.prepend(toolbar);
      controls={toolbar,search,role,status,add,filterButton,setFilterOpen};
      return controls;
    }
    function initials(row){
      return nameOf(row).split(/\s+/).slice(0,2).map(part=>Array.from(part)[0]).join("").toLocaleUpperCase("ru");
    }
    function avatar(row){
      const node=make("span","staff-avatar",initials(row));
      node.setAttribute("aria-hidden","true");
      return node;
    }
    function badge(row){
      const current=accountStatus(row);
      const node=make("span","staff-badge",statuses[current]||"—");node.dataset.staffStatus=current;
      return node;
    }
    function updateRow(row){
      const id=routeId(row);
      let entry=rowNodes.get(id);
      if(!entry){
        const node=button("",event=>navigateToMember(id,event.detail===0),"team-item team-member-button staff-row");
        node.dataset.settingsMember=id;
        node.setAttribute("aria-controls","teamMemberDetail");
        const copy=make("span","team-member-copy");
        const name=make("strong"),meta=make("span","muted"),status=make("span","staff-row-status");
        copy.append(name,meta,status);
        const chevron=make("span","team-member-chevron","›");chevron.setAttribute("aria-hidden","true");
        const face=avatar(row);node.append(face,copy,chevron);
        entry={node,face,name,meta,status};rowNodes.set(id,entry);
      }
      entry.face.textContent=initials(row);
      entry.name.textContent=nameOf(row);
      entry.meta.textContent=roleName(row);
      entry.status.replaceChildren(badge(row));
      return entry.node;
    }
    function renderTeam(){
      if(!teamSnapshot||getPage()!=="settings"||!elements.list)return;
      const ui=ensureControls();ui.toolbar.hidden=false;ui.add.hidden=legacy;
      for(const option of ui.status.options){
        const filter=rosterFilters.find(item=>item.value===option.value);
        const count=teamSnapshot.filter(row=>matchesRow(row,filter)).length;
        option.textContent=filter.label+" · "+count;
      }
      ui.filterButton.classList.toggle("staff-filter-active",Boolean(roleFilter||view!=="all"||statusFilter));
      const focus=getActiveElement?.();
      const restoreFocus=elements.members.contains(focus)&&focus;
      const visible=teamSnapshot.filter(row=>matchesRow(row,{view,role:roleFilter,status:statusFilter,query}));
      const ids=new Set(teamSnapshot.map(routeId));
      for(const id of rowNodes.keys())if(!ids.has(id))rowNodes.delete(id);
      const selectedFilter=rosterFilters.find(item=>item.value===ui.status.value)||rosterFilters[0];
      elements.rosterTitle.textContent=selectedFilter.label+" · "+visible.length;
      elements.members.replaceChildren(...(visible.length?visible.map(updateRow):[make("p","team-empty","Сотрудники не найдены.")]));
      if(restoreFocus?.isConnected)restoreFocus.focus({preventScroll:true});
    }
    function identity(panel,row,{compact=false}={}){
      const heading=make("header","staff-identity");
      const headerText=make("div","staff-identity-copy");
      headerText.append(make("h2","",nameOf(row)),make("p","muted",roleName(row)),badge(row));
      heading.append(avatar(row),headerText);panel.append(heading);
      const info=make("dl","staff-info");
      const date=invited(row)?["Действует до",when(row.expires_at)]:["В команде с",when(row.activated_at||(row.status!=="pending"?row.created_at:null),dateOnly)];
      const values=compact?[date]:[["Телефон",row.phone],["Электронная почта",row.email],date];
      if(compact)info.classList.add("staff-overview-date");
      for(const [label,value] of values){
        const pair=make("div");pair.append(make("dt","",label),make("dd","",value||"—"));info.append(pair);
      }
      panel.append(info);
    }
    function formSection(parent,title){
      const form=make("form","staff-form"),fields=make("fieldset","staff-form-fields");
      if(title)fields.append(make("legend","",title));
      const message=notice();form.append(fields,message);parent.append(form);
      return {form,fields,message};
    }
    function submitButton(form,label){
      const submit=button(label,null,"primary staff-save");submit.type="submit";
      form.append(submit);return submit;
    }
    function openClipboardDocument(value,output,label){
      const wrap=make("label","staff-field",label);
      const input=make("textarea","staff-control");
      Object.assign(input,{value,readOnly:true,rows:value.includes("\n")?4:2});
      wrap.append(input);output.append(wrap);
      input.focus();input.select();
    }
    async function copy(value){
      try{await browser.navigator.clipboard.writeText(value);return true;}catch{return false;}
    }
    function shareTools(row,secret){
      const box=make("section","staff-invite-tools");
      const url=invitationUrl(browser.location.origin,secret);
      const draft="Здравствуйте, "+nameOf(row)+"! Это приглашение в CRM «Работа». Откройте ссылку и подтвердите свою электронную почту. Ссылка действует до "+when(row.expires_at)+" (МСК).\n"+url;
      const message=notice();
      const fallback=make("div","staff-copy-fallback");
      const actions=make("div","staff-actions");
      const usable=()=>{
        if(accountStatus(row)==="invited")return true;
        fallback.replaceChildren();
        showNotice(message,"Срок приглашения истёк. Создайте новую ссылку.");
        return false;
      };
      const report=async(value,label)=>{
        const copied=await copy(value);
        if(!box.isConnected)return false;
        fallback.replaceChildren();
        if(!copied)openClipboardDocument(value,fallback,label);
        return copied;
      };
      const share=button("Поделиться ссылкой",async()=>{
        if(!usable())return;
        if(browser.navigator.share){
          try{await browser.navigator.share({title:"CRM «Работа»",url});return;}
          catch(error){if(error?.name==="AbortError")return;}
        }
        showNotice(message,await report(url,"Ссылка для копирования")?"Ссылка скопирована. Вставьте её в сообщение.":"Выделите ссылку для копирования.");
      });
      const copyLink=button("Скопировать ссылку",async()=>{
        if(!usable())return;
        showNotice(message,await report(url,"Ссылка для копирования")?"Ссылка скопирована.":"Выделите ссылку для копирования.");
      });
      const whatsapp=button("Отправить через WhatsApp",async()=>{
        if(!usable())return;
        if(browser.navigator.share){
          try{await browser.navigator.share({title:"Приглашение в CRM «Работа»",text:draft});return;}
          catch(error){if(error?.name==="AbortError")return;}
        }
        const copied=await report(draft,"Черновик для копирования");
        showNotice(message,copied?"Черновик скопирован. Откройте чат и вставьте сообщение.":"Скопируйте черновик, затем откройте чат и вставьте его.");
        chat.hidden=false;
      });
      const chat=make("a","secondary staff-chat","Открыть чат в WhatsApp");
      chat.href="https://wa.me/"+String(row.phone||"").replace(/\D/g,"");
      chat.target="_blank";chat.rel="noopener noreferrer";chat.hidden=true;
      actions.append(whatsapp,share,copyLink,chat);
      box.append(actions,message,fallback);
      return box;
    }
    async function refreshAfterWrite(scope,entry,success){
      try{
        await loadTeam({afterWrite:true});
      }catch{
        if(isOwner(scope))showNotice(elements.status,"Изменение сохранено. Нажмите «Обновить», чтобы получить новый список.");
      }
      if(stillOpen(scope,entry)&&success)showNotice(entry.message,success);
    }
    function mountInviteForm(entry,prior={}){
      const {panel}=entry;
      entry.invitation=null;
      panel.classList.remove("staff-card-modern");
      panel.replaceChildren();
      const {form,fields,message}=formSection(panel,invited(prior)?"Новое приглашение":"Данные сотрудника");
      const name=field(fields,"Имя и фамилия",{value:prior.full_name||prior.master_name||"",autocomplete:"name",required:true,maxLength:100});
      const phone=field(fields,"Телефон",{type:"tel",value:prior.phone||"",autocomplete:"tel",required:true,maxLength:30});
      phone.placeholder="+7 900 000-00-00";
      const email=field(fields,"Электронная почта для подтверждения",{type:"email",value:prior.email||"",autocomplete:"email",required:true,readOnly:invited(prior)||prior.status==="pending"});
      const position=select(fields,"Должность",[["manager",roles.manager],["master",roles.master]],prior.role==="master"?"master":"manager");
      const helperHint=make("p","muted","Помощник: 1 500 ₽ за подтверждённое участие в выполненном и полностью оплаченном заказе.");
      helperHint.hidden=true;fields.append(helperHint);
      const modules=make("fieldset","staff-toggles");fields.append(modules);
      let overrides=checkboxGroup(modules,position.value,prior);
      position.addEventListener("change",()=>{overrides=checkboxGroup(modules,position.value);helperHint.hidden=position.value!=="helper";});
      fields.append(make("p","muted","Сотрудник подтвердит указанный адрес при входе."));
      const submit=submitButton(form,"Создать приглашение");
      const capabilityScope=getScope();
      if(prior.role==="helper")submit.disabled=true;
      void rpcRead("rabota_helper_ready_v1",{}).then(enabled=>{
        if(enabled!==true||!stillOpen(capabilityScope,entry))return;
        const option=make("option","",roles.helper);option.value="helper";position.append(option);
        if(prior.role==="helper"){position.value="helper";overrides=checkboxGroup(modules,"helper",prior);helperHint.hidden=false;submit.disabled=false;}
      }).catch(()=>{});
      entry.message=message;
      let intent=null,busy=false;
      form.addEventListener("submit",async event=>{
        event.preventDefault();
        if(busy||submit.disabled||getRole()!=="owner")return;
        const scope=getScope();
        const fullName=name.value.trim(),number=internationalPhone(phone.value);
        if(fullName.length<2){showNotice(message,"Введите имя и фамилию сотрудника.");name.focus();return;}
        if(!number){showNotice(message,"Введите телефон с кодом страны.");phone.focus();return;}
        const payload={p_full_name:fullName,p_phone:number,p_email:email.value.trim().toLowerCase(),
          p_role:position.value,...overrides()};
        if(invited(prior))payload.p_previous_invite_id=prior.id;
        const key=JSON.stringify(payload);
        busy=true;fields.disabled=submit.disabled=true;
        showNotice(message,"Создаём приглашение…");
        try{
          if(intent?.key!==key){
            const token=Array.from(browser.crypto.getRandomValues(new Uint8Array(32)),octet=>octet.toString(16).padStart(2,"0")).join("");
            const hash=await digestInvite(await digestInvite(token));
            if(!stillOpen(scope,entry))return;
            intent={key,token,payload:{...payload,p_request_id:uuid(),p_token_hash:hash}};
          }
          const sent=await rpc("rabota_staff_invite",intent.payload);
          if(!isOwner(scope))return;
          if(!sent?.id||!Number.isFinite(Date.parse(sent.expires_at)))throw Error("Некорректный ответ сервера.");
          const row={...prior,...sent,kind:"invitation",status:sent.status||"invited",full_name:sent.full_name||fullName,
            phone:sent.phone||number,email:sent.email||payload.p_email,role:sent.role||payload.p_role};
          generatedInvites.set(row.id,intent.token);
          if(invited(prior))generatedInvites.delete(prior.id);
          if(stillOpen(scope,entry))renderInvitation(entry,row,"Приглашение создано.");
          if(entry.id==="add")addEntry=null;
          void refreshAfterWrite(scope,entry);
        }catch(error){
          if(!stillOpen(scope,entry))return;
          if(retryable(error))showNotice(message,"Сервер не подтвердил создание. Нажмите «Создать приглашение» ещё раз, чтобы проверить результат.");
          else{
            intent=null;
            showNotice(message,error.code==="23505"?"Для этой почты уже есть сотрудник или приглашение. Откройте его карточку.":
              error.code==="22023"?"Проверьте данные сотрудника. Перевыпуск доступен только для того же адреса.":
              "Не удалось создать приглашение. Обновите список и попробуйте ещё раз.");
          }
        }finally{
          busy=false;
          if(stillOpen(scope,entry)){fields.disabled=false;submit.disabled=false;}
        }
      });
    }
    function renderInvitation(entry,row,message=""){
      const {panel}=entry;
      entry.invitation=row;
      panel.classList.remove("staff-card-modern");
      panel.replaceChildren();identity(panel,row);
      const status=notice();entry.message=status;showNotice(status,message);
      panel.append(status);
      if(message){status.tabIndex=-1;status.focus({preventScroll:true});}
      const active=accountStatus(row)==="invited",secret=generatedInvites.get(row.id);
      if(active&&secret)panel.append(shareTools(row,secret));
      if(active&&!secret)panel.append(make("p","muted","Создайте новую ссылку, чтобы отправить приглашение повторно."));
      if(accountStatus(row)==="accepted")return;
      const actions=make("div","staff-actions");
      const renew=button("Создать новое приглашение",()=>mountInviteForm(entry,row));actions.append(renew);
      if(active)actions.append(button("Отозвать приглашение",async event=>{
        if(!confirm("Отозвать приглашение для «"+nameOf(row)+"»?"))return;
        const scope=getScope(),revoke=event.currentTarget;
        revoke.disabled=renew.disabled=true;showNotice(status,"Отзываем приглашение…");
        try{
          const revoked=await rpc("rabota_staff_revoke_invite",{p_invite_id:row.id});
          if(revoked!==true)throw Error("Сервер не подтвердил отзыв.");
          if(!isOwner(scope))return;
          generatedInvites.delete(row.id);
          if(stillOpen(scope,entry))renderInvitation(entry,{...row,status:"revoked"},"Приглашение отозвано.");
          void refreshAfterWrite(scope,entry);
        }catch(error){
          if(stillOpen(scope,entry))showNotice(status,retryable(error)
            ?"Сервер не подтвердил отзыв. Повторите действие или обновите список.":friendlyError(error));
        }finally{
          if(stillOpen(scope,entry))revoke.disabled=renew.disabled=false;
        }
      },"secondary staff-danger"));
      panel.append(actions);
    }
    function updateView(entry,member,action,submit,fields,message){
      let pending=null,stale=false;
      return async(values={})=>{
        if(stale||entry.mutation||getRole()!=="owner")return;
        const scope=getScope();
        const key=JSON.stringify(values);
        if(pending?.key!==key)pending={key,id:uuid()};
        const payload={p_user_id:member.user_id,p_action:action,p_revision:member.revision,p_request_id:pending.id,...values};
        entry.mutation=true;
        if(fields)fields.disabled=true;
        submit.disabled=true;
        showNotice(message,"Сохраняем изменения…");
        try{
          const detail=await rpc("rabota_staff_update",payload);
          if(!isOwner(scope))return;
          if(detail?.member?.user_id!==member.user_id)throw Error("Некорректный ответ сервера.");
          pending=null;
          if(stillOpen(scope,entry)){
            entry.record=detail;
            const open=Number(detail.stats?.open)||0;
            const note=action==="block"||action==="archive"
              ?"Доступ закрыт. "+(open?"Незавершённых заказов: "+open+". Назначения сохранены.":"Незавершённых заказов нет.")
              :action==="restore"?detail.member.status==="pending"?"Запрос восстановлен.":"Доступ восстановлен. Сотрудник может войти снова.":
                "Изменения сохранены.";
            renderMember(entry,detail,note);
            if(action==="profile")refreshMemberHeader?.();
            entry.message.tabIndex=-1;entry.message.focus({preventScroll:true});
            if(action==="approve")void reloadOrders({background:true}).catch(()=>{});
          }
          void refreshAfterWrite(scope,entry);
        }catch(error){
          if(!stillOpen(scope,entry))return;
          if(error.code==="40001"||error.status===409&&error.code!=="23505"){
            showNotice(message,"Карточку изменили в другом сеансе. Загрузите текущие данные.");
            stale=true;
            const refresh=button("Загрузить карточку",()=>void loadMember(entry));
            message.after(refresh);
            return;
          }
          if(!retryable(error))pending=null;
          showNotice(message,retryable(error)
            ?"Сервер не подтвердил операцию. Повторите действие, чтобы проверить результат."
            :friendlyError(error));
        }finally{
          entry.mutation=false;
          if(stillOpen(scope,entry)){
            submit.disabled=stale;
            if(fields)fields.disabled=false;
          }
        }
      };
    }
    function profileSection(target,entry,member){
      if(member.role==="owner"){
        target.append(make("p","muted","Владелец управляет всем рабочим пространством. Личные настройки доступны в разделе «Аккаунт»."));
        return;
      }
      const readOnly=()=>{
        target.replaceChildren();
        const info=make("dl","staff-profile-info");
        for(const [label,value] of [["Имя и фамилия",member.full_name||member.master_name],["Телефон",member.phone],["Электронная почта аккаунта",member.email]]){
          const pair=make("div");pair.append(make("dt","",label),make("dd","",value||"—"));info.append(pair);
        }
        const edit=button("Редактировать данные",editProfile,"primary staff-save");
        target.append(info,edit);return edit;
      };
      function editProfile(){
        if(entry.mutation)return;
        target.replaceChildren();
        const {form,fields,message}=formSection(target);
        const name=field(fields,"Имя и фамилия",{value:member.full_name||member.master_name||"",autocomplete:"name",required:true,maxLength:100});
        const phone=field(fields,"Телефон",{type:"tel",value:member.phone||"",autocomplete:"tel",maxLength:30});
        field(fields,"Электронная почта аккаунта",{type:"email",value:member.email||"",readOnly:true});
        const submit=submitButton(form,"Сохранить личные данные");
        const cancel=button("Отмена",()=>{if(!entry.mutation)readOnly().focus();},"secondary staff-cancel-edit");
        form.append(cancel);
        const update=updateView(entry,member,"profile",submit,fields,message);
        form.addEventListener("submit",event=>{
          event.preventDefault();
          const fullName=name.value.trim(),number=phone.value.trim()?internationalPhone(phone.value):null;
          if(fullName.length<2){showNotice(message,"Введите имя и фамилию сотрудника.");name.focus();return;}
          if(phone.value.trim()&&!number){showNotice(message,"Введите телефон с кодом страны.");phone.focus();return;}
          void update({p_full_name:fullName,p_phone:number});
        });
        name.focus({preventScroll:true});
      }
      readOnly();
    }
    function paymentPolicySection(target,entry,member){
      if(!browser.__rdRights?.earningsEnabled?.()||member.status!=="active")return;
      const scope=getScope(),master=member.role==="master";
      const section=make("details","staff-payment-policy");
      section.append(make("summary","","Приём оплаты"));
      target.prepend(section);
      const valid=()=>stillOpen(scope,entry)&&entry.tab==="permissions"&&section.isConnected;
      const {form,fields,message}=formSection(section);
      const modes=[
        ["master","Всегда получает мастер"],["company","Всегда получает компания"],
        ["choice","Выбирать при каждой оплате"]
      ];
      const receiver=master?select(fields,"Кто получает деньги по заказам мастера",modes):null;
      const mode=value=>master&&value.receiver_configured===false?"legacy":value.receiver;
      const legacyHint=make("p","muted","Пока действует прежний порядок. Если оплату отмечает мастер, деньги у него. В остальных случаях деньги у компании.");
      legacyHint.hidden=true;
      if(master)fields.append(legacyHint);
      if(master)fields.append(make("p","muted","Выбор доступен только с правом указывать получателя. Прежние оплаты не изменятся."));
      const toggle=make("label","staff-toggle"),backdate=make("input");
      backdate.type="checkbox";
      toggle.append(make("span","","Указывать оплату задним числом"),backdate);
      fields.append(toggle,make("p","muted","До 7 дней назад по Москве. Действует только с правом отмечать оплату заказа."));
      const save=submitButton(form,"Сохранить приём оплаты");
      const reload=button("Обновить условия",()=>void load());
      form.append(reload);
      const audit=make("details","staff-audit");
      audit.hidden=true;section.append(audit);
      let policy=null,pending=null,busy=false;
      function changes(){
        const data={};
        if(receiver&&receiver.value!==mode(policy))data.receiver=receiver.value;
        if(backdate.checked!==policy.backdate)data.backdate=backdate.checked;
        return data;
      }
      function sync(){
        fields.hidden=save.hidden=!policy;
        fields.disabled=busy;
        save.disabled=busy||!policy||!Object.keys(changes()).length;
        reload.disabled=busy;
        legacyHint.hidden=receiver?.value!=="legacy";
      }
      function accept(next){
        if(!Number.isSafeInteger(next?.revision)||next.revision<0||typeof next.backdate!=="boolean"||
          receiver&&!["master","company","choice"].includes(next.receiver))
          throw Error("Сервер не подтвердил условия.");
        policy=next;
        if(receiver){
          receiver.querySelector('[value="legacy"]')?.remove();
          if(mode(next)==="legacy"){
            const option=make("option","","По прежним правилам");
            option.value="legacy";option.disabled=true;receiver.prepend(option);
          }
          receiver.value=mode(next);
        }
        backdate.checked=next.backdate;
        const history=make("ul");
        for(const row of Array.isArray(next.audit)?next.audit:[]){
          const item=make("li");
          const label=master&&(modes.find(([key])=>key===mode(row))?.[1]||"По прежним правилам");
          item.append(make("strong","",[when(row.at),row.by].filter(Boolean).join(" · ")),
            make("p","",[label,row.backdate?"Прошедшая дата разрешена":"Только текущая дата"].filter(Boolean).join(" · ")));
          history.append(item);
        }
        audit.hidden=!history.children.length;
        audit.replaceChildren(make("summary","","История изменений"),history);
        pending=null;
      }
      async function load(){
        if(!valid()||busy)return;
        busy=true;reload.hidden=true;sync();showNotice(message,"Загружаем условия…");
        try{
          const next=await rpc("rabota_payment_policy_v1",{p_member:member.user_id});
          if(!valid())return;
          accept(next);showNotice(message,"");
        }catch{
          if(!valid())return;
          showNotice(message,"Не удалось проверить условия. Обновите данные.");
          reload.hidden=false;
        }finally{busy=false;if(valid())sync();}
      }
      fields.addEventListener("change",()=>{showNotice(message,"");sync();});
      section.addEventListener("toggle",()=>{if(section.open&&!policy)void load();});
      form.addEventListener("submit",async event=>{
        event.preventDefault();
        if(!valid()||busy||!policy||save.disabled)return;
        const data=changes(),key=JSON.stringify(data);
        if(!Object.keys(data).length)return;
        if(pending?.key!==key)pending={key,id:uuid()};
        busy=true;sync();showNotice(message,"Сохраняем…");
        try{
          const next=await rpc("rabota_payment_policy_v1",{p_member:member.user_id,p_revision:policy.revision,
            p_request:pending.id,p_data:data});
          if(!valid())return;
          if(next?.revision!==policy.revision+1||Object.entries(data).some(([key,value])=>next[key]!==value)||
            data.receiver&&next.receiver_configured===false){
            reload.hidden=false;
            showNotice(message,"Условия изменились. Обновите данные и проверьте настройки.");
            return;
          }
          accept(next);reload.hidden=true;showNotice(message,"Условия приёма оплаты сохранены.");
        }catch{
          if(!valid())return;
          reload.hidden=false;
          showNotice(message,"Сервер не подтвердил сохранение. Повторите с теми же условиями или обновите данные.");
        }finally{busy=false;if(valid())sync();}
      });
      reload.hidden=true;sync();
    }
    function permissionsSection(target,entry,member){
      if(member.role!=="owner"&&member.activated_at&&browser.__rdRights?.ready()){
        const scope=getScope();
        browser.__rdMountRightsEditor(target,{
          member,make,button,requestId:uuid,
          valid:()=>stillOpen(scope,entry)&&entry.tab==="permissions",
          read:()=>rpcRead("rabota_access_v1",{p_user_id:member.user_id}),
          save:payload=>{
            entry.refreshDetail=true;
            return rpc("rabota_set_access_v1",payload);
          },
          onSaved:()=>void loadTeam({afterWrite:true})
        });
        paymentPolicySection(target,entry,member);
        return;
      }
      const actions={owner:"Полный доступ к CRM, управление сотрудниками и правами.",
        manager:"Работа с продажами, заказами и клиентами. Личные настройки аккаунта.",
        master:"Назначенные заказы, рабочее расписание, свои начисления и выплаты, уведомления и личные настройки.",
        helper:"Только назначенные заказы, отметка участия, собственная зарплата, уведомления и личные настройки."};
      target.append(make("h3","",roleName(member)),make("p","muted",actions[member.role]));
      if(member.role==="owner"||!member.activated_at)return;
      const {form,fields,message}=formSection(target);
      const toggles=make("fieldset","staff-toggles");fields.append(toggles);
      const overrides=checkboxGroup(toggles,member.role,member);
      if(member.role!=="helper")fields.append(make("p","muted","Права на заказы действуют отдельно. При отключении модуля «Потенциальные клиенты» его уведомления также отключаются."));
      const submit=submitButton(form,"Сохранить права");
      const update=updateView(entry,member,"permissions",submit,fields,message);
      form.addEventListener("submit",event=>{event.preventDefault();void update(overrides());});
    }
    function financeSection(target,entry,member){
      const status=notice();target.append(status);
      if(!member.activated_at&&member.role!=="owner"){
        showNotice(status,"Учёт доступен после подключения сотрудника.");return;
      }
      if(navigateToPayroll)target.append(button("Открыть начисления и выплаты",()=>navigateToPayroll(member.user_id)));
      if(member.role==="helper"){
        showNotice(status,"1 500 ₽ за подтверждённое участие в выполненном и полностью оплаченном заказе. Дорога начисляется мастеру.");
        return;
      }
      if(member.role==="manager"&&browser?.__rdPayrollReport?.mountManagerSettings){
        const scope=getScope();
        status.hidden=true;
        const actor=()=>browser.__rdManagerPayrollActor?.();
        browser.__rdPaymentRequests?.vacation(target,{member:member.user_id,actor:actor(),request:rpc,
          valid:()=>stillOpen(scope,entry)&&entry.tab==="finance"});
        browser.__rdPayrollReport.mountManagerSettings(target,{employeeId:member.user_id,
          valid:()=>stillOpen(scope,entry),
          load:(id,signal)=>browser.__rdManagerPayroll.read(dbRequest,id,actor(),{owner:true,signal}),
          save:(id,intent)=>browser.__rdManagerPayroll.save(dbRequest,id,actor(),intent)});
        return;
      }
      const retry=button("Повторить",load);retry.hidden=true;target.append(retry);
      const edit=button("Изменить условия оплаты",()=>navigateToPayrollSettings?.());
      edit.hidden=true;target.append(edit);
      async function load(){
        const scope=getScope();
        retry.hidden=true;edit.hidden=true;
        if(!payroll){showNotice(status,"Условия начисления доступны в разделе «Финансы».");return;}
        showNotice(status,"Загружаем условия начисления…");
        try{
          const result=await withRequestDeadline(signal=>payroll.read(dbRequest,member.user_id,{signal}),
            8000,"Сервер не ответил.");
          if(stillOpen(scope,entry)&&status.isConnected){
            showNotice(status,result?.terms?payroll.formatTerms(result.terms):"Условия начисления в CRM не настроены.");
            edit.hidden=!(member.role==="master"&&result?.activeMaster&&result?.terms&&navigateToPayrollSettings);
          }
        }catch{
          if(stillOpen(scope,entry)&&status.isConnected){
            showNotice(status,"Не удалось загрузить условия начисления.");retry.hidden=false;
          }
        }
      }
      void load();
    }
    function statisticsSection(target,detail){
      const stats=detail.stats;
      if(!stats){target.append(make("p","muted","Статистика по назначениям пока недоступна."));return;}
      const summary=make("dl","staff-statistics");
      for(const [label,value] of [["Назначено",stats.assigned],["Выполнено",stats.completed],["Незавершённые",stats.open]]){
        const pair=make("div");pair.append(make("dt","",label),make("dd","",value??"—"));summary.append(pair);
      }
      target.append(summary);
      if(!detail.open_orders?.length)return;
      target.append(make("h3","","Незавершённые заказы"));
      const list=make("ul","staff-orders");
      for(const order of detail.open_orders){
        const item=make("li");
        const label=[order.appointment_date?when(order.appointment_date+"T12:00:00Z",dateOnly):null,order.appointment_time?.slice(0,5),order.status].filter(Boolean).join(" · ");
        item.append(navigateToOrder?button(label||"Открыть заказ",()=>navigateToOrder(order.id)):make("span","",label||"Заказ"));
        list.append(item);
      }
      target.append(list);
      if(stats.open>detail.open_orders.length)target.append(make("p","muted","Показаны ближайшие заказы."));
    }
    function accountSection(target,entry,detail){
      const member=detail.member;
      if(member.role==="owner"){
        target.append(make("p","muted","Доступ владельца защищён от блокировки и изменения роли."));return;
      }
      if(member.status==="pending"){
        const {form,fields,message}=formSection(target,"Подтвердить запрос");
        const name=field(fields,"Имя и фамилия",{value:member.full_name||member.master_name||"",required:true,maxLength:100});
        if(legacy){
          const submit=submitButton(form,"Подтвердить мастера");
          form.addEventListener("submit",async event=>{
            event.preventDefault();
            const fullName=name.value.trim(),scope=getScope();
            if(!fullName||submit.disabled||!confirm("Подтвердить доступ мастера «"+fullName+"»?"))return;
            submit.disabled=true;
            try{
              await rpc("rabota_approve_master",{p_user_id:member.user_id,p_master_name:fullName});
              if(!isOwner(scope))return;
              await refreshAfterWrite(scope,entry,"Доступ подтверждён.");
              if(isOwner(scope))await reloadOrders();
            }catch(error){
              if(stillOpen(scope,entry))showNotice(message,friendlyError(error));
            }finally{if(stillOpen(scope,entry))submit.disabled=false;}
          });
          return;
        }
        const role=select(fields,"Должность",[["master",roles.master],["manager",roles.manager]],"master");
        const scope=getScope();void rpcRead("rabota_helper_ready_v1",{}).then(enabled=>{if(enabled===true&&stillOpen(scope,entry)){const option=make("option","",roles.helper);option.value="helper";role.append(option);}}).catch(()=>{});
        const submit=submitButton(form,"Подтвердить доступ");
        const update=updateView(entry,member,"approve",submit,fields,message);
        form.addEventListener("submit",event=>{
          event.preventDefault();
          const fullName=name.value.trim();
          if(fullName.length<2){showNotice(message,"Введите имя и фамилию сотрудника.");name.focus();return;}
          if(confirm("Подтвердить запрос на доступ?"))void update({p_full_name:fullName,p_role:role.value});
        });
        if(member.email)target.append(button("Создать приглашение",()=>mountInviteForm(entry,member)));
      }else if(member.status!=="archived"&&member.role!=="helper"){
        const {form,fields,message}=formSection(target,"Изменить должность");
        const role=select(fields,"Новая должность",[["manager",roles.manager],["master",roles.master]],member.role);
        const submit=submitButton(form,"Сохранить должность");submit.disabled=true;
        const update=updateView(entry,member,"role",submit,fields,message);
        role.addEventListener("change",()=>{submit.disabled=role.value===member.role;});
        form.addEventListener("submit",event=>{
          event.preventDefault();
          if(role.value==="master"&&!member.full_name&&!member.master_name){
            showNotice(message,"Укажите имя и фамилию в разделе «Личные данные».");return;
          }
          if(role.value!==member.role&&confirm("Изменить должность сотрудника «"+nameOf(member)+"»?"))void update({p_role:role.value});
        });
      }
      const actions=make("div","staff-actions"),message=notice();
      const attach=(action,label,prompt,danger=false)=>{
        const control=button(label,()=>{if(confirm(prompt))void update();},danger?"secondary staff-danger":"secondary");
        const update=updateView(entry,member,action,control,null,message);
        actions.append(control);
      };
      const open=Number(detail.stats?.open)||0;
      const named=" «"+nameOf(member)+"»";
      const incomplete=open?" Незавершённых заказов: "+open+". Назначения сохранятся.":"";
      if(member.status==="active")attach("block","Заблокировать доступ","Заблокировать доступ сотрудника"+named+"?"+incomplete,true);
      if(member.status==="blocked"||member.status==="archived"&&member.activated_at)
        attach("restore","Восстановить доступ","Восстановить доступ сотрудника"+named+"?");
      if(member.status==="archived"&&!member.activated_at)
        attach("restore","Восстановить запрос","Вернуть запрос сотрудника"+named+" в список на подтверждение?");
      if(member.status!=="archived")attach("archive","Архивировать сотрудника","Архивировать сотрудника"+named+"?"+incomplete,true);
      if(open){
        const summary=make("details","staff-unfinished");
        summary.append(make("summary","","Незавершённые заказы · "+open));
        statisticsSection(summary,detail);target.append(summary);
      }
      target.append(actions,message);
    }
    function auditSection(target,rows){
      const history=make("section","staff-audit");
      history.setAttribute("aria-label","Журнал действий");
      if(!rows?.length)history.append(make("p","muted","Записей пока нет."));
      const items=make("ul");
      const fields={previous_role:"Прежняя должность",role:"Должность",previous_status:"Прежний статус",status:"Статус",
        hidden_modules:"Скрытые модули",shown_modules:"Показанные модули"};
      const profileFields={full_name:"Имя и фамилия",phone:"Телефон"};
      const labels=Object.fromEntries(["master","manager","helper"].flatMap(role=>moduleVisibility?.optionsFor(role)||[]).map(item=>[item.key,item.label]));
      function format(value){
        if(Array.isArray(value))return value.map(item=>labels[item]||item).join(", ")||"—";
        if(value&&typeof value==="object"&&("from" in value||"to" in value))return format(value.from)+" → "+format(value.to);
        if(typeof value==="boolean")return value?"Да":"Нет";
        if(typeof value!=="string")return "—";
        return roles[value]||statuses[value]||value;
      }
      for(const record of rows||[]){
        const item=make("li");
        item.append(make("strong","",auditLabels[record.action]||"Изменение сотрудника"),
          make("p","muted",[when(record.created_at),record.actor_name||record.actor_id].filter(Boolean).join(" · ")));
        const changes=record.changes||{};
        const summary=Object.entries(fields).filter(([key])=>Object.hasOwn(changes,key))
          .map(([key,label])=>label+" — "+format(changes[key])).join(" · ");
        if(summary)item.append(make("p","",summary));
        if(Array.isArray(changes.fields)&&changes.fields.length)item.append(make("p","",
          changes.fields.map(key=>profileFields[key]).filter(Boolean).join(", ")));
        if(changes.expires_at)item.append(make("p","","Действует до "+when(changes.expires_at)));
        items.append(item);
      }
      history.append(items);target.append(history);
    }
    function renderMember(entry,detail,message=""){
      const {panel}=entry,member=detail.member;
      panel.replaceChildren();
      entry.invitation=null;
      panel.classList.toggle("staff-card-modern",!legacy);
      const status=notice();showNotice(status,message);entry.message=status;
      if(legacy){
        identity(panel,member);panel.append(status);
        if(member.status==="pending")accountSection(panel,entry,detail);
        else if(member.role!=="owner"){
          const options=moduleVisibility?.optionsFor(member.role);
          if(options?.length){
            const visibility=createVisibilityEditor(member,options);
            panel.append(visibility.editor);visibility.open();
          }
        }
        return;
      }
      const key=entry.tab;
      if(!sectionName(key)){
        const overview=make("section","staff-overview");
        identity(overview,member,{compact:true});
        if(member.user_id&&member.status==="active"){
          const portrait=browser?.__rdPortraits?.button(member.user_id,nameOf(member));
          if(portrait)overview.append(portrait);
        }
        panel.append(overview,status);
        const navigation=make("nav","staff-card-menu settings-group-rows");
        navigation.setAttribute("aria-label","Разделы карточки сотрудника");
        for(const [id,title,description,path] of memberSections){
          const row=button("",event=>navigateToMember(entry.id,event.detail===0,id),"settings-row staff-menu-row");
          row.dataset.staffSection=id;row.setAttribute("aria-label",title);
          const icon=make("span","settings-icon");
          icon.setAttribute("aria-hidden","true");
          icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" focusable="false">'+path+'</svg>';
          const copy=make("span","settings-row-copy");
          copy.append(make("strong","",title),make("span","settings-row-description",description));
          const arrow=make("span","settings-chevron","›");arrow.setAttribute("aria-hidden","true");
          row.append(icon,copy,arrow);navigation.append(row);
        }
        panel.append(make("h2","staff-menu-title","Управление сотрудником"),navigation);
        return;
      }
      const context=make("div","staff-section-context");
      context.append(avatar(member),make("strong","",nameOf(member)),make("span","muted",roleName(member)),badge(member));
      const body=make("section","staff-card-body");body.setAttribute("aria-label",sectionName(key));
      panel.append(context,status,body);
      switch(key){
        case "profile":profileSection(body,entry,member);break;
        case "permissions":permissionsSection(body,entry,member);break;
        case "finance":financeSection(body,entry,member);break;
        case "statistics":statisticsSection(body,detail);break;
        case "account":
          if(member.status==="pending"&&member.email)body.append(make("p","muted","Электронная почта: "+member.email));
          accountSection(body,entry,detail);break;
        case "audit":auditSection(body,detail.audit);break;
      }
    }
    async function loadMember(entry){
      const scope=getScope(),generation=Symbol();entry.read=generation;
      const {panel}=entry,record=entry.summary;
      panel.replaceChildren();identity(panel,record,{compact:true});
      const message=notice();showNotice(message,"Загружаем карточку…");panel.append(message);
      try{
        const detail=await rpcRead("rabota_staff_detail",{p_user_id:record.user_id});
        if(!stillOpen(scope,entry)||entry.read!==generation)return;
        if(detail?.member?.user_id!==record.user_id)throw Error("Некорректный ответ сервера.");
        entry.record=detail;renderMember(entry,detail);
      }catch{
        if(stillOpen(scope,entry)&&entry.read===generation){
          showNotice(message,"Не удалось загрузить карточку.");
          panel.append(button("Повторить загрузку",()=>void loadMember(entry)));
        }
      }
    }
    function showMember(id,section=null){
      const {list,detail}=elements;
      if(!list||!detail||getRole()!=="owner")return null;
      if(!id){
        selectedMember=null;detailEntry=null;
        detail.hidden=true;list.hidden=false;
        detail.replaceChildren();
        return null;
      }
      if(id==="add"&&legacy)return false;
      const row=teamSnapshot?.find(record=>routeId(record)===id);
      if(id!=="add"&&!row)return teamSnapshot?false:null;
      list.hidden=true;detail.hidden=false;
      const tab=!legacy&&id!=="add"&&!invited(row)&&sectionName(section)?section:null;
      if(selectedMember===id&&detailEntry){
        if(detailEntry.tab!==tab){
          detailEntry.tab=tab;
          if(detailEntry.refreshDetail){
            detailEntry.refreshDetail=false;
            detailEntry.record=null;
            void loadMember(detailEntry);
          }else if(detailEntry.record&&!legacy&&!invited(row))renderMember(detailEntry,detailEntry.record);
        }
        return id==="add"?"Добавить сотрудника":sectionName(tab)||nameOf(detailEntry.record?.member||row);
      }
      const entry=id==="add"&&addEntry?addEntry:{id,panel:make("div","team-member-detail staff-card"),summary:row,tab};
      selectedMember=id;detailEntry=entry;
      detail.replaceChildren(entry.panel);
      if(id==="add"){
        if(!addEntry){addEntry=entry;mountInviteForm(entry);}
      }else if(invited(row))renderInvitation(entry,row);
      else if(legacy){entry.record={member:row};renderMember(entry,entry.record);}
      else void loadMember(entry);
      return id==="add"?"Добавить сотрудника":sectionName(tab)||nameOf(row);
    }
    function loadTeam({force=false,afterWrite=false}={}){
      if(getRole()!=="owner")return Promise.resolve([]);
      if(teamSnapshot)renderTeam();
      if(teamRead&&!afterWrite)return teamRead;
      if(!force&&!afterWrite&&teamSnapshot&&Date.now()-teamUpdatedAt<30000)return Promise.resolve(teamSnapshot);
      if(afterWrite)teamUpdatedAt=0;
      if(!teamSnapshot)showNotice(elements.status,"Загружаем сотрудников…");
      const scope=getScope();
      const pending=(async()=>{
        const rows=[];
        let useLegacy=legacy&&!force;
        for(let offset=0;;offset+=200){
          let page;
          if(!useLegacy){
            try{page=await rpcRead("rabota_staff_list",{p_offset:offset,p_limit:200});}
            catch(error){if(offset||!schemaMissing(error))throw error;useLegacy=true;}
          }
          if(!isOwner(scope))return [];
          if(pending!==teamRead)return teamRead||teamSnapshot||[];
          if(useLegacy){
            page=await dbRequest("rabota_members?select=user_id,email,role,active,master_name&order=created_at.desc,user_id.asc&limit=200&offset="+offset,"GET");
            if(!isOwner(scope))return [];
            if(pending!==teamRead)return teamRead||teamSnapshot||[];
            if(Array.isArray(page))page=page.map(row=>({...row,kind:"member",status:row.active?"active":"pending"}));
          }
          if(!Array.isArray(page))throw Error("Не удалось загрузить сотрудников.");
          rows.push(...page);
          if(page.length<200)break;
        }
        legacy=useLegacy;teamSnapshot=rows.filter(row=>row.role!=="owner");teamUpdatedAt=Date.now();
        const validInvitations=new Set(rows.filter(row=>invited(row)&&accountStatus(row)==="invited").map(row=>row.id));
        for(const id of generatedInvites.keys())if(!validInvitations.has(id))generatedInvites.delete(id);
        renderTeam();showNotice(elements.status,"");
        const names=rows.filter(member=>!invited(member)&&member.active&&member.role==="master")
          .map(member=>String(member.master_name||"").trim()).filter(Boolean);
        if(JSON.stringify(names)!==JSON.stringify(activeMasterNames)){
          const initial=activeMasterNames===null&&!afterWrite;
          activeMasterNames=names;
          onMastersChange({initial});
        }
        const currentInvite=detailEntry?.invitation;
        if(currentInvite){
          const latest=rows.find(row=>invited(row)&&row.id===currentInvite.id);
          if(!latest){
            renderInvitation(detailEntry,{...currentInvite,status:"accepted"},"Приглашение больше не действует. Обновите список сотрудников.");
          }else if(latest.status!==currentInvite.status)renderInvitation(detailEntry,latest);
        }
        return teamSnapshot;
      })().catch(error=>{
        if(teamRead===pending&&isOwner(scope))showNotice(elements.status,teamSnapshot
          ?"Список сотрудников может быть устаревшим. Нажмите «Обновить»."
          :"Не удалось загрузить сотрудников. Нажмите «Обновить».");
        throw error;
      }).finally(()=>{if(teamRead===pending)teamRead=null;});
      teamRead=pending;
      return pending;
    }
    elements.refresh.addEventListener("click",()=>{void loadTeam({force:true}).catch(onError);});
    return {loadTeam,reset,showMember,getActiveMasterNames:()=>activeMasterNames};
  }
  if(typeof module==="object"&&module.exports)module.exports={createStaffModule,matchesRow,internationalPhone,invitationUrl};
  else root.__rdCreateStaffModule=createStaffModule;
})(typeof window!=="undefined"?window:null);
