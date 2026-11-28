"use strict";
(function(root){
  function createStaffModule({elements,make,dbRequest,getRole,getScope,getPage,getActiveElement,
    reloadOrders,friendlyError,confirm,alert,onMastersChange,onError}){
    let teamSnapshot=null,teamRead=null,teamRendered=null,teamUpdatedAt=0,activeMasterNames=null;
    function reset(){
      teamSnapshot=null;teamRead=null;teamRendered=null;teamUpdatedAt=0;activeMasterNames=null;
      elements.requests.replaceChildren();
      elements.members.replaceChildren();
      setTeamStatus("");
    }
    function setTeamStatus(message){
      const node=elements.status;
      node.textContent=message;
      node.hidden=!message;
    }
    function renderTeam(rows){
      if(teamRendered===rows||getPage()!=="settings")return;
      teamRendered=rows;
      const requests=elements.requests;
      const active=elements.members;
      const focused=requests.contains(getActiveElement())?getActiveElement():null;
      const previous=new Map([...requests.querySelectorAll("[data-member-id]")].map(row=>[row.dataset.memberId,row]));
      requests.replaceChildren();active.replaceChildren();
      const pending=rows.filter(m=>!m.active);
      requests.append(make("div","team-title","Запросы на доступ: "+pending.length));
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
      const workers=rows.filter(m=>m.active&&m.role==="master");
      active.append(make("div","team-title","Подключённые мастера: "+workers.length));
      workers.forEach(member=>{
        const wrap=make("div","team-item");
        wrap.append(make("strong","",member.master_name||"Мастер"));
        wrap.append(make("div","muted",member.email||member.user_id));
        active.append(wrap);
      });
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
    return {loadTeam,reset,getActiveMasterNames:()=>activeMasterNames};
  }
  if(typeof module==="object"&&module.exports)module.exports={createStaffModule};
  else root.__rdCreateStaffModule=createStaffModule;
})(typeof window!=="undefined"?window:null);
