/* The header bell uses existing master notifications and Web Push delivery. */
"use strict";
(()=>{
  const root=document.getElementById("masterPushPanel");
  if(!root)return;
  const bell=document.getElementById("pushBellBtn");
  const popup=document.getElementById("pushPopover");
  const close=document.getElementById("closePushPopover");
  const masterContent=document.getElementById("pushMasterContent");
  const roleMessage=document.getElementById("pushRoleMessage");
  const toggle=document.getElementById("pushToggle");
  const counter=document.getElementById("pushUnreadCount");
  const list=document.getElementById("recentNotificationList");
  const reviewList=document.getElementById("masterStatusReviewList");
  const test=document.getElementById("testPushBtn");
  const toggleText=document.getElementById("pushToggleText");
  const status=document.getElementById("pushStatus");
  let busy=false,confirmed=false,initializedUser=null,accessVersion=0;
  let unread=null,unreadRequest=null,unreadVersion=0,reviewKey=null,unreadError="";
  let settingsMount=null;
  const marking=new Set();
  const masterId=()=>currentRole==="master"?currentUser?.id||null:null;
  const ownsAccess=(version,account)=>version===accessVersion&&account===masterId()&&Boolean(account);

  function feedback(message,error=false){
    status.textContent=message||"";
    status.classList.toggle("is-error",!!error);
  }
  function state(on){
    confirmed=!!on;
    toggle.checked=confirmed;
    toggleText.textContent=confirmed?"Вкл":"Выкл";
    test.hidden=!confirmed;
  }
  function updateRole(){
    const master=Boolean(masterId());
    masterContent.hidden=!master;
    roleMessage.hidden=master;
  }
  function pop(open,restoreFocus=false){
    const show=typeof open==="boolean"?open:popup.hidden;
    if(show){
      window.__rdCloseProfile?.();
      updateRole();
    }
    popup.hidden=!show;
    bell.setAttribute("aria-expanded",String(show));
    if(restoreFocus)bell.focus({preventScroll:true});
    if(show)return loadUnread().catch(()=>{});
  }
  bell.addEventListener("click",event=>{
    const opening=popup.hidden;
    const pending=pop();
    if(opening&&event.detail===0)close.focus({preventScroll:true});
    return pending;
  });
  close.addEventListener("click",()=>pop(false,true));
  document.addEventListener("pointerdown",event=>{
    if(!popup.hidden&&!root.contains(event.target))pop(false);
  });
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"&&!popup.hidden)pop(false,true);
  });
  function unmountSettings(){
    if(!settingsMount)return;
    for(const {node,placeholder} of settingsMount.controls)placeholder.replaceWith(node);
    settingsMount.target.classList.remove("rd-push-phone-settings");
    settingsMount=null;
  }
  function mountSettings(target){
    if(!target||!masterId()||window.__rdCanShowModule?.("orders")===false||
        window.__rdCanShowModule?.("settings")===false)return false;
    if(settingsMount?.target===target)return true;
    const row=toggle.closest(".push-setting-row");
    if(!row)return false;
    unmountSettings();
    pop(false);
    const controls=[row,status,test].map(node=>{
      const placeholder=document.createComment("phone notification control");
      node.before(placeholder);
      return {node,placeholder};
    });
    settingsMount={target,controls};
    target.classList.add("rd-push-phone-settings");
    target.append(row,status,test);
    return true;
  }

  function refreshStatusReviews(){
    const reviews=window.__rdMasterStatusReview?.()||[];
    const key=JSON.stringify(reviews.map(({id,name,date,time,status})=>[id,name,date,time,status]));
    if(reviewKey===key)return;
    reviewKey=key;
    reviewList.replaceChildren();
    reviewList.hidden=reviews.length===0;
    if(!reviews.length)return;
    reviewList.append(make("div","push-list-heading push-review-heading",
      "Проверить статус · "+reviews.length));
    for(const order of [...reviews].sort((a,b)=>
      String(b.date||"").localeCompare(String(a.date||""))||
      String(b.time||"").localeCompare(String(a.time||""))).slice(0,30)){
      const action=make("button","push-review-order");
      action.type="button";
      action.append(make("strong","","Проверить: "+(order.name||"Клиент")),
        make("span","",(order.date?formatDate(order.date):"Без даты")+
          " · "+(order.time||"Без времени")+" · "+(order.status||"Записан")));
      action.addEventListener("click",()=>{
        pop(false);
        window.__rdOpenMasterOrder?.(order.id);
      });
      reviewList.append(action);
    }
    if(reviews.length>30)reviewList.append(make("div","push-empty","Показаны первые 30 заказов."));
  }
  function updateBadge(){
    const total=unread?.length||0;
    counter.textContent=total?(total>99?"99+":String(total)):"";
    counter.hidden=total===0;
    bell.setAttribute("aria-label","Открыть уведомления"+(total?". Непрочитанных: "+total:""));
  }
  function renderUnread(){
    const account=masterId(),version=accessVersion;
    list.replaceChildren();
    if(!unread){
      list.append(make("div","push-empty","Загружаем новые заявки…"));
      return;
    }
    if(unread.length===0){
      list.append(make("div","push-empty","Новых заявок нет"));
      return;
    }
    for(const record of unread.slice(0,30)){
      const row=make("div","push-notice");
      row.append(make("strong","","Новая заявка: "+(record.client_name||"Клиент")));
      row.append(make("span","",(record.visit_date?formatDate(record.visit_date):"Дата уточняется")+" в "+(record.visit_time?String(record.visit_time).slice(0,5):"время уточняется")));
      const read=make("button","secondary","Прочитано");
      read.type="button";
      read.disabled=marking.has(record.id);
      read.addEventListener("click",async()=>{
        if(!ownsAccess(version,account)||marking.has(record.id))return;
        marking.add(record.id);
        read.disabled=true;
        try{
          const updated=await dbRequest("rabota_order_notifications?id=eq."+encodeURIComponent(record.id)+"&read_at=is.null","PATCH",{read_at:new Date().toISOString()});
          if(!ownsAccess(version,account))return;
          if(!Array.isArray(updated)||updated.length!==1)throw new Error("Не удалось отметить заявку прочитанной.");
          unreadVersion++;
          if(unread)unread=unread.filter(item=>item.id!==record.id);
          updateBadge();
          renderUnread();
          await loadUnread();
        }catch(err){if(ownsAccess(version,account))feedback(friendlyError(err),true);}
        finally{
          if(ownsAccess(version,account)){
            marking.delete(record.id);
            read.disabled=false;
            if(!read.isConnected&&unread?.some(item=>item.id===record.id))renderUnread();
          }
        }
      });
      row.append(read);
      list.append(row);
    }
    if(unread.length>30)list.append(make("div","push-empty","Показаны первые 30. Отметьте просмотренные для остальных."));
  }
  async function loadUnread(){
    const account=masterId(),access=accessVersion,version=unreadVersion;
    if(!account)return;
    refreshStatusReviews();
    if(unreadRequest?.account===account&&unreadRequest.version===version)return unreadRequest.promise;
    const request={account,version};
    request.promise=(async()=>{
      const records=new Map();
      for(let offset=0;offset<100000;offset+=500){
        const rows=await dbRequest("rabota_order_notifications?select=id,client_name,visit_date,visit_time,created_at&read_at=is.null&order=created_at.desc,id.desc&limit=500&offset="+offset,"GET");
        if(!ownsAccess(access,account)||version!==unreadVersion)return;
        if(!Array.isArray(rows))throw new Error("Не удалось загрузить новые заявки.");
        for(const row of rows)records.set(row.id,row);
        if(rows.length<500)break;
      }
      const next=[...records.values()];
      if(!unread||JSON.stringify(unread)!==JSON.stringify(next)){
        unread=next;
        updateBadge();
        renderUnread();
      }
      if(unreadError&&status.textContent===unreadError)feedback("");
      unreadError="";
    })().catch(error=>{
      if(!ownsAccess(access,account)||version!==unreadVersion)return;
      if(error.status===401||error.status===403||error.code==="42501"){
        unread=null;updateBadge();
      }
      if(!unread){
        list.replaceChildren(make("div","push-empty","Не удалось загрузить новые заявки."));
      }
      unreadError="Не удалось обновить уведомления: "+friendlyError(error);
      feedback(unreadError,true);
      throw error;
    }).finally(()=>{if(unreadRequest===request)unreadRequest=null;});
    unreadRequest=request;
    return request.promise;
  }

  async function getSubscription(){return null}
  function syncToggle(){
    state(false);toggle.disabled=true;test.disabled=true;
    feedback("Доставка на телефон отключена. Ниже показаны уведомления внутри тестовой CRM.");
  }
  async function disablePush(){}
  function reset(){
    accessVersion++;unreadVersion++;
    unmountSettings();
    unread=null;unreadRequest=null;unreadError="";reviewKey=null;initializedUser=null;
    busy=false;marking.clear();state(false);toggle.disabled=true;test.disabled=false;
    reviewList.replaceChildren();reviewList.hidden=true;
    feedback("");pop(false);updateRole();updateBadge();renderUnread();
  }
  window.__rdRefreshMasterNotices=loadUnread;
  window.__rdClosePushPopover=()=>pop(false);
  window.__rdMasterNotificationSettings={mount:mountSettings,unmount:unmountSettings};
  window.__rdDisableMasterPush=disablePush;
  window.__rdRemovePushOnLogout=async(erase,isCurrent)=>{
    const subscription=await getSubscription();
    if(!subscription||!isCurrent())return;
    await erase(subscription.endpoint);
    if(isCurrent())await subscription.unsubscribe();
  };
  window.__rdResetMasterNotices=reset;
  window.__rdInitMasterPush=()=>{
    const account=masterId();
    updateRole();
    if(!account||initializedUser===account)return;
    initializedUser=account;
    syncToggle();
    loadUnread().catch(()=>{});
  };
  // In case login completed before this external script loaded.
  if(document.getElementById("appScreen")?.hidden===false)window.__rdInitMasterPush();
})();
