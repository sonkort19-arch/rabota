"use strict";
(function(root){
  function createStaffModule({elements,make,dbRequest,getRole,getScope,getPage,getActiveElement,
    reloadOrders,friendlyError,confirm,alert,onMastersChange,onError,moduleVisibility,withRequestDeadline,
    navigateToMember}){
    let teamSnapshot=null,teamRead=null,teamRendered=null,teamUpdatedAt=0,activeMasterNames=null;
    let selectedMember=null;
    const memberDetails=new Map();
    function reset(){
      teamSnapshot=null;teamRead=null;teamRendered=null;teamUpdatedAt=0;activeMasterNames=null;
      elements.requests.replaceChildren();
      elements.members.replaceChildren();
      if(elements.rosterTitle)elements.rosterTitle.textContent="Подключённые";
      showMember(null);
      memberDetails.clear();
      elements.detail?.replaceChildren();
      setTeamStatus("");
    }
    function setTeamStatus(message){
      const node=elements.status;
      node.textContent=message;
      node.hidden=!message;
    }
    function createVisibilityEditor(member,options){
      const editor=make("section","team-visibility");
      const title=make("h2","team-visibility-title","Видимость модулей");
      const fields=make("fieldset","team-visibility-fields");
      fields.append(make("legend","","Показывать сотруднику"),
        make("p","muted","Роль ограничивает доступ к данным. Выключение продаж закрывает доступ к лидам, а выключение заказов блокирует их создание и изменение."));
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
    const isWorker=member=>member.active&&["master","manager"].includes(member.role);
    const workerRole=member=>member.role==="master"?"Мастер":"Менеджер";
    const workerName=member=>member.master_name?.trim()||workerRole(member);
    const workerMeta=member=>workerRole(member)+" · "+(member.email||member.user_id);
    function showMember(id){
      const list=elements.list,detail=elements.detail;
      if(!list||!detail)return null;
      if(id===null){
        selectedMember=null;
        detail.hidden=true;
        list.hidden=false;
        return null;
      }
      if(getRole()!=="owner")return null;
      const member=teamSnapshot?.find(row=>row.user_id===id&&isWorker(row));
      if(!member)return teamSnapshot?false:null;
      let entry=memberDetails.get(id);
      if(entry?.role!==member.role){
        entry?.panel.remove();
        const panel=make("div","team-member-detail");
        const meta=make("p","team-member-meta muted",workerMeta(member));
        const options=moduleVisibility?.optionsFor(member.role);
        const visibility=options?.length?createVisibilityEditor(member,options):null;
        panel.append(meta);
        if(visibility)panel.append(visibility.editor);
        entry={panel,meta,visibility,role:member.role};
        memberDetails.set(id,entry);
        detail.append(panel);
      }
      selectedMember=id;
      for(const row of memberDetails.values())row.panel.hidden=row!==entry;
      list.hidden=true;
      detail.hidden=false;
      entry.visibility?.open();
      return workerName(member);
    }
    function renderTeam(rows){
      if(teamRendered===rows||getPage()!=="settings")return;
      teamRendered=rows;
      const requests=elements.requests;
      const active=elements.members;
      const focus=getActiveElement();
      const focused=requests.contains(focus)||active.contains(focus)?focus:null;
      const previous=new Map([...requests.querySelectorAll("[data-member-id]")].map(row=>[row.dataset.memberId,row]));
      const previousWorkers=new Map([...active.querySelectorAll("[data-settings-member]")]
        .map(row=>[row.dataset.settingsMember,row]));
      requests.replaceChildren();active.replaceChildren();
      const pending=rows.filter(m=>!m.active);
      requests.append(make("h2","team-title","Запросы на доступ: "+pending.length));
      if(!pending.length) requests.append(make("div","team-empty","Новых запросов нет"));
      pending.forEach(member=>{
        const existing=previous.get(member.user_id);
        if(existing){
          existing.firstElementChild.textContent=member.email||"Аккаунт "+member.user_id;
          requests.append(existing);
          return;
        }
        const wrap=make("div","team-item");
        wrap.dataset.memberId=member.user_id;
        wrap.append(make("div","muted",member.email||"Аккаунт "+member.user_id));
        const name=make("input","team-name");
        name.type="text";name.maxLength=100;
        name.placeholder="Имя мастера";
        name.setAttribute("aria-label","Имя мастера для "+(member.email||member.user_id));
        const btn=make("button","primary team-approve","Подтвердить мастера");
        btn.type="button";
        btn.addEventListener("click",async()=>{
          if(btn.disabled)return;
          const masterName=name.value.trim();
          if(!masterName){alert("Введите имя мастера.");name.focus();return;}
          if(!confirm("Открыть доступ для "+(member.email||member.user_id)+" как мастеру «"+masterName+"»?")) return;
          btn.disabled=true;
          const scope=getScope();
          try{
            await dbRequest("rpc/rabota_approve_master","POST",{p_user_id:member.user_id,p_master_name:masterName});
          }catch(error){
            if(scope===getScope()){alert(friendlyError(error));btn.disabled=false;}
            return;
          }
          if(scope!==getScope())return;
          setTeamStatus("Доступ подтверждён. Обновляем список…");
          try {
            await loadTeam({afterWrite:true});
            if(scope===getScope())await reloadOrders();
          }catch(error){
            if(scope===getScope())setTeamStatus("Доступ подтверждён. Не удалось обновить данные.");
          }
        });
        wrap.append(name,btn);requests.append(wrap);
      });
      const workers=rows.filter(isWorker);
      elements.rosterTitle.textContent="Подключённые · "+workers.length;
      workers.forEach(member=>{
        const name=workerName(member);
        const existing=previousWorkers.get(member.user_id);
        const row=existing||make("button","team-item team-member-button");
        if(!existing){
          row.type="button";
          row.dataset.settingsMember=member.user_id;
          row.setAttribute("aria-controls","teamMemberDetail");
          const copy=make("span","team-member-copy");
          copy.append(make("strong"),make("span","muted"));
          const chevron=make("span","team-member-chevron","›");
          chevron.setAttribute("aria-hidden","true");
          row.append(copy,chevron);
          row.addEventListener("click",event=>navigateToMember(member.user_id,event.detail===0));
        }
        row.firstElementChild.children[0].textContent=name;
        row.firstElementChild.children[1].textContent=name===workerRole(member)
          ?member.email||member.user_id:workerMeta(member);
        active.append(row);
      });
      const workersById=new Map(workers.map(member=>[member.user_id,member]));
      for(const [id,entry] of memberDetails){
        const member=workersById.get(id);
        if(member?.role===entry.role)entry.meta.textContent=workerMeta(member);
        else{
          entry.panel.remove();
          memberDetails.delete(id);
        }
      }
      if(selectedMember!==null&&!memberDetails.has(selectedMember)){
        showMember(null);
        navigateToMember(null);
      }
      if(focused?.isConnected)focused.focus({preventScroll:true});
    }
    function loadTeam({force=false,afterWrite=false}={}){
      if(getRole()!=="owner")return Promise.resolve([]);
      if(teamSnapshot)renderTeam(teamSnapshot);
      if(teamRead&&!afterWrite)return teamRead;
      if(!force&&!afterWrite&&teamSnapshot&&Date.now()-teamUpdatedAt<30000)
        return Promise.resolve(teamSnapshot);
      if(afterWrite)teamUpdatedAt=0;
      if(!teamSnapshot)setTeamStatus("Загружаем сотрудников…");
      const generation=getScope();
      const pending=(async()=>{
        const rows=[];
        for(let offset=0;;offset+=200){
          const page=await dbRequest("rabota_members?select=user_id,email,role,active,master_name&order=created_at.desc,user_id.asc&limit=200&offset="+offset,"GET");
          if(generation!==getScope())return [];
          if(pending!==teamRead)return teamRead||teamSnapshot||[];
          if(!Array.isArray(page))throw Error("Не удалось загрузить сотрудников.");
          rows.push(...page);
          if(page.length<200)break;
        }
        teamUpdatedAt=Date.now();
        if(JSON.stringify(rows)!==JSON.stringify(teamSnapshot))teamSnapshot=rows;
        renderTeam(teamSnapshot);
        setTeamStatus("");
        const names=teamSnapshot.filter(member=>member.active&&member.role==="master")
          .map(member=>String(member.master_name||"").trim()).filter(Boolean);
        if(JSON.stringify(names)!==JSON.stringify(activeMasterNames)){
          activeMasterNames=names;
          onMastersChange();
        }
        return teamSnapshot;
      })().catch(error=>{
        if(teamRead===pending&&generation===getScope())
          setTeamStatus(teamSnapshot?"Список сотрудников может быть устаревшим. Нажмите «Обновить».":"Не удалось загрузить сотрудников. Нажмите «Обновить».");
        throw error;
      }).finally(()=>{
        if(teamRead===pending)teamRead=null;
      });
      teamRead=pending;
      return pending;
    }
    elements.refresh.addEventListener("click",()=>{
      void loadTeam({force:true}).catch(onError);
    });
    return {loadTeam,reset,showMember,getActiveMasterNames:()=>activeMasterNames};
  }
  if(typeof module==="object"&&module.exports)module.exports={createStaffModule};
  else root.__rdCreateStaffModule=createStaffModule;
})(typeof window!=="undefined"?window:null);
