/* Operator-only settings. Keep links and email addresses out of browser storage. */
"use strict";
window.__rdCompanySection=function({request,make}){
  let panel,flight,companies=[],receipt=null,retry=null;
  const text=(tag,copy,cls)=>make(tag,cls,copy);
  const note=copy=>text("p",copy,"settings-tool-note");
  function button(label,run,cls){
    const b=text("button",label,cls);
    b.type="button";
    b.addEventListener("click",run);
    return b;
  }
  function card(title){
    const box=make("section","settings-tool-card company-card");
    box.append(text("h3",title));
    return box;
  }
  function reset(){
    flight?.abort();
    flight=null;
    companies=[];
    receipt=retry=null;
    panel?.replaceChildren();
  }
  function field(form,label,type,value,limit){
    const row=text("label",label),input=make("input");
    input.type=type;
    input.value=value||"";
    input.maxLength=limit;
    input.autocomplete="off";
    input.required=true;
    row.append(input);
    form.append(row);
    return input;
  }
  function invitation(box,link){
    const copy=button("Скопировать ссылку",async()=>{
      try{
        await navigator.clipboard.writeText(link);
        copy.textContent="Ссылка скопирована";
      }catch{
        const input=make("input");
        input.setAttribute("aria-label","Ссылка для владельца");
        input.readOnly=true;
        input.value=link;
        copy.replaceWith(input);
        input.select();
      }
    },"company-primary");
    box.append(note("Передайте ссылку только владельцу. После выхода из раздела понадобится новая ссылка."),copy);
  }
  function showCompany(company){
    const {status,name,email,origin,revision}=company;
    const free=status==="free",active=status==="active";
    const box=card(name|| (free?"Новая компания":"Кабинет недоступен"));
    box.append(note(new URL(origin).host));
    if(status==="unavailable"){
      box.append(note("Связь с кабинетом потеряна. Обновите список позже."));
      return box;
    }
    const form=make("form");
    if(!free){
      const label=active?"Подключена":status==="expired"?"Срок приглашения истёк":
        "Приглашение до "+new Date(company.expires_at).toLocaleString("ru-RU",{dateStyle:"short",timeStyle:"short"});
      box.append(text("strong",label,"company-status"),note(email));
      if(receipt?.company.origin===origin&&receipt.inviteUrl)invitation(box,receipt.inviteUrl);
      const edit=button(active?"Изменить название":"Заменить приглашение",()=>{
        edit.hidden=true;
        form.hidden=false;
        title.focus();
      });
      box.append(edit);
      form.hidden=true;
    }
    const title=field(form,"Название компании","text",name,80);
    const address=active?null:field(form,"Почта владельца","email",email,254);
    const submit=text("button",active?"Сохранить":free?"Создать приглашение":"Выдать новую ссылку","company-primary");
    submit.type="submit";
    form.append(submit);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      if(!title.value.trim()){title.focus();return;}
      if(!active&&!free&&!window.confirm("Предыдущая ссылка перестанет действовать. Выдать новую?"))return;
      const change={origin,revision,action:active?"rename":"invite",name:title.value.trim()};
      if(address)change.email=address.value.trim().toLowerCase();
      void save(change);
    });
    box.append(form);
    if(!active&&!free)box.append(button("Отозвать приглашение",()=>{
      if(window.confirm("Отозвать приглашение для "+email+"?"))void save({origin,revision,action:"revoke"});
    },"company-revoke"));
    return box;
  }
  function render(message="",focus=false){
    const header=card("Кабинеты компаний");
    header.append(note("В каждом кабинете свои сотрудники, клиенты, заказы и финансы."),
      button("Обновить список",()=>void load()));
    const status=note(message);
    status.setAttribute("role","status");
    status.tabIndex=-1;
    status.hidden=!message;
    header.append(status);
    if(companies.length&&!companies.some(row=>row.status==="free"))
      header.append(note("Для следующей компании потребуется ещё один свободный кабинет."));
    panel.replaceChildren(header,...companies.map(showCompany));
    if(focus){
      const destination=panel.querySelector(".company-card .company-primary[type=button]")||status;
      destination.focus();
    }
  }
  function save(change){
    const key=JSON.stringify(change);
    if(retry?.key!==key)retry={key,operation:crypto.randomUUID()};
    return load({...change,operation:retry.operation});
  }
  async function load(change){
    if(flight)return;
    const controller=flight=new AbortController();
    const timer=setTimeout(()=>controller.abort(),27000);
    if(!change){
      companies=[];
      receipt=retry=null;
      render("Загружаем компании…");
    }
    const status=panel.querySelector('[role="status"]');
    status.hidden=false;
    if(change)status.textContent="Сохраняем…";
    panel.setAttribute("aria-busy","true");
    for(const input of panel.querySelectorAll("button,input"))input.disabled=true;
    try{
      const data=await request(change,controller.signal);
      if(flight!==controller)return;
      if(change){
        receipt=data;
        companies=companies.map(c=>c.origin===change.origin?data.company:c);
        retry=null;
        render({invite:"Приглашение готово.",rename:"Название изменено.",revoke:"Приглашение отозвано."}[change.action],true);
      }else{
        companies=data.companies;
        render(companies.length?"":"Свободных кабинетов пока нет.");
      }
    }catch(error){
      if(flight!==controller)return;
      const messages={
        400:"Проверьте название компании и почту владельца.",
        401:"Сеанс истёк. Войдите заново.",
        403:"Управление компаниями доступно только создателю приложения.",
        409:"Данные изменились. Обновите список и проверьте состояние приглашения.",
        503:"Новые кабинеты пока не настроены. Для подключения нужна отдельная база и адрес входа."
      };
      const message=messages[error.status]||(change?
        "Нет подтверждения операции. Повторите с теми же данными или обновите список.":
        "Не удалось получить список. Проверьте соединение и повторите.");
      if([401,403,409,503].includes(error.status)){
        companies=[];
        receipt=retry=null;
        render(message);
      }else{
        status.textContent=message;
        status.focus();
      }
    }finally{
      clearTimeout(timer);
      if(flight===controller){
        flight=null;
        panel.removeAttribute("aria-busy");
        for(const input of panel.querySelectorAll("button,input"))input.disabled=false;
      }
    }
  }
  return {mount(target){panel=target;},enter:()=>void load(),leave:reset,reset};
};

// Initial assignment only, on a fresh instance. Never infer a cash holder
// from invitation order, a name or the currently signed-in account.
window.__rdCompanySetup=function({make,rights,readTeam,openTeam,bind,recheck}){
  let panel,revision=0;
  const allowed=()=>rights.ready()&&!rights.walletMasterId();
  function reset(){
    revision++;
    panel?.replaceChildren();
  }
  async function enter(){
    reset();
    if(!allowed())return;
    const generation=revision;
    const box=make("section","settings-tool-card company-card");
    const note=copy=>make("p","settings-tool-note",copy);
    function button(label,run,cls){
      const b=make("button",cls,label);
      b.type="button";
      b.addEventListener("click",run);
      return b;
    }
    const status=note("Проверяем список мастеров…");
    status.setAttribute("role","status");
    box.append(make("h3","","Первый запуск"),
      note("Пригласите мастера в разделе «Сотрудники». Когда он примет приглашение, вернитесь сюда и выберите, кто будет вести кассу."),
      button("Открыть сотрудников",openTeam),status);
    panel.append(box);
    const rows=await readTeam();
    if(generation!==revision)return;
    const masters=rows?.filter(row=>row.role==="master"&&row.active&&row.status==="active"&&row.user_id);
    if(!masters?.length){
      status.textContent=rows?"Пока нет подключённых мастеров.":"Список не загрузился. Проверьте соединение.";
      box.append(button("Проверить ещё раз",enter));
      return;
    }
    const label=make("label","","Ответственный за кассу"),select=make("select");
    select.append(new Option("Выберите мастера",""));
    const displayName=row=>row.full_name||row.master_name||row.email;
    const names=masters.map(displayName);
    for(const row of masters){
      const title=displayName(row);
      const duplicate=names.indexOf(title)!==names.lastIndexOf(title);
      select.append(new Option(title+(duplicate&&row.email?" · "+row.email:""),row.user_id));
    }
    label.append(select);
    const save=button("Подключить кассу",async()=>{
      const id=select.value;
      if(!id||!allowed()||generation!==revision)return;
      const master=masters.find(row=>row.user_id===id);
      if(!master)return;
      const identity=[...new Set([displayName(master),master.email].filter(Boolean))].join(" · ");
      if(!confirm("Подключить кассу мастеру «"+identity+"»? Изменить ответственного здесь будет нельзя."))return;
      select.disabled=save.disabled=true;
      status.textContent="Подключаем кассу…";
      try{
        const result=await bind(id);
        if(generation!==revision)return;
        if(result?.master_id!==id)throw Error();
        status.textContent="Касса подключена. Обновляем права…";
        await recheck();
        if(generation===revision)status.textContent="Касса подключена. Обновите страницу для проверки прав.";
      }catch(error){
        if(generation!==revision)return;
        if(error.code==="PT409"){
          status.textContent="Состав команды или условия учёта изменились. Обновите страницу и проверьте настройки.";
        }else if(error.code==="42501"){
          status.textContent="Нужен действующий сеанс владельца. Войдите заново.";
        }else{
          status.textContent="Ответ не получен. Повторите подключение для того же мастера.";
          save.disabled=false;
        }
      }
    },"company-primary");
    save.disabled=true;
    select.addEventListener("change",()=>{
      const master=masters.find(row=>row.user_id===select.value);
      status.textContent=master?.email||"";
      save.disabled=!master;
    });
    status.textContent="";
    box.append(label,status,note("Начальные условия для выбранного мастера — 50% и доплата 1 500 ₽. Назначить ответственного здесь можно один раз."),save);
  }
  return {mount(target){panel=target;},allowed,enter,leave:reset,reset};
};
