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
  const inbox=make("div","push-work-list");
  inbox.hidden=true;
  roleMessage.after?.(inbox);
  const legacyMessage=roleMessage.textContent;
  const toggle=document.getElementById("pushToggle");
  const phoneHint=masterContent.querySelector?.(".push-setting-label span");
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
  const masterId=()=>currentRole==="master"&&window.__rdCan?.("settings.notifications",true)!==false?currentUser?.id||null:null;
  const ownsAccess=(version,account)=>version===accessVersion&&account===masterId()&&Boolean(account);
  let workRows=null,workRequest=null,workRevision=0;
  const salaryInbox=()=>window.__rdRights?.earningsEnabled?.()&&window.__rdCan("salary.enabled")&&
    (currentRole==="owner"||currentRole==="manager");
  const workAccount=()=>window.__rdRights?.hasWorkInbox?.()&&(window.__rdCan("orders.full")||salaryInbox())&&
    (currentRole==="owner"||currentRole==="manager"||masterId()&&window.__rdIsWalletMaster?.())
      ?currentUser?.id:null;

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
    roleMessage.hidden=master||!inbox.hidden;
    roleMessage.textContent=workRows?"Новых уведомлений нет":legacyMessage;
    if(phoneHint){
      phoneHint.textContent=master&&window.__rdIsWalletMaster?.()&&window.__rdCan("wallet.enabled")
        ?"О заказах, выездах и кассе":"О новых заказах";
      toggle.setAttribute("aria-label","Уведомления на телефон. "+phoneHint.textContent);
    }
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
    if(show)return refreshNotices().catch(()=>{});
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
    const total=(unread?.length||0)+(workRows?.length||0);
    counter.textContent=total?(total>99?"99+":String(total)):"";
    counter.hidden=total===0;
    bell.setAttribute("aria-label","Открыть уведомления"+(total?". Непрочитанных: "+total:""));
  }
  function openSalary(row){
    if(!row?.member_id||!salaryInbox())return false;
    if(currentRole==="owner")return window.__rdNavigate?.("payments",true,row.member_id,"staff");
    if(row.member_id===currentUser?.id)return window.__rdNavigate?.("salary");
    return false;
  }
  // The link contains only the event ID. Never take the order or the
  // member identifier from a URL, a notification payload or cached data.
  function followLink(param,rows){
    if(!window.location||!window.history||document.getElementById("appScreen")?.hidden)return;
    const url=new URL(window.location.href),event=url.searchParams.get(param);
    if(!event)return;
    const record=rows.find(item=>String(item.id)===event);
    if(record?.member_id&&salaryInbox()&&!window.__rdNavigate)return;
    url.searchParams.delete(param);
    window.history.replaceState(window.history.state,"",url);
    if(record?.member_id){openSalary(record);return;}
    if(record?.order_id&&window.__rdCan("orders.full"))
      window.__rdOrdersWorkspace?.show({orderId:record.order_id});
  }
  function workTitle(row){
    if(row.event==="transfer"){
      if(row.status==="pending")return "Вам передают деньги";
      return row.status==="confirmed"?"Компания приняла деньги":"Передача отклонена";
    }
    if(row.event==="expense")return row.status==="confirmed"?"Расход подтверждён":"Расход отклонён";
    return ({void:"Расход отменён",move:"Визит перенесён",cancel:"Заказ отменён",
      change:"Заказ изменён",correction:"Расчёт по заказу исправлен",
      departure:"Скоро выезд",earn_payday:"День выплаты",earn_request:"Запрос на выплату",
      earn_issued:"Подтвердите получение денег",earn_adjusted:"Сумма выплаты исправлена",
      earn_dispute:"Расхождение при получении",earn_rejected:"Заявка на выплату отклонена",
      earn_confirmed:"Сотрудник подтвердил получение",earn_unpaid:"Оплата не отмечена",
      earn_backdated:"Оплата внесена позже"})[row.event]||"Уведомление";
  }
  function renderWork(){
    inbox.replaceChildren();
    inbox.hidden=!workRows?.length;
    updateRole();updateBadge();
    if(inbox.hidden)return;
    const account=workAccount(),version=accessVersion;
    const valid=()=>account&&account===workAccount()&&version===accessVersion;
    for(const entry of workRows){
      const card=make("div","push-notice");
      const ref=entry.order_number?" · №"+String(entry.order_number).padStart(5,"0"):"";
      card.append(make("strong","",workTitle(entry)+ref));
      if(entry.event==="earn_backdated"&&entry.paid_at&&Number.isFinite(Date.parse(entry.paid_at))){
        const time=new Intl.DateTimeFormat("ru-RU",{timeZone:"Europe/Moscow",day:"2-digit",
          month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(entry.paid_at));
        card.append(make("span","","Дата оплаты — "+time+" · МСК"));
        if(entry.recorded_by)card.append(make("span","","Внёс оплату — "+entry.recorded_by));
      }else if(entry.visit_date)card.append(make("span","",
        [formatDate(entry.visit_date),entry.visit_time?.slice(0,5)].filter(Boolean).join(" · ")));
      if(Number.isSafeInteger(entry.amount)&&currentRole==="owner")
        card.append(make("span","",(entry.event==="earn_payday"?"К выплате ":"Сумма ")+
          (entry.amount/100).toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽"));
      if(entry.reason)card.append(make("span","",entry.reason));
      const actions=make("div","push-work-actions");
      const open=make("button","secondary",entry.member_id?"Открыть выплаты":
        entry.order_id?"Открыть заказ":"Открыть кассу");
      open.type="button";
      open.addEventListener("click",()=>{
        if(!valid()||!workRows?.includes(entry))return;
        if(entry.member_id){
          pop(false);openSalary(entry);
        }else if(entry.order_id&&window.__rdCan("orders.full")){
          pop(false);
          window.__rdOrdersWorkspace?.show({orderId:entry.order_id});
        }else if(window.__rdCan("wallet.enabled")&&window.__rdIsWalletMaster?.()){
          pop(false);
          const url=new URL(window.location.href);
          url.searchParams.set("view","wallet");url.searchParams.set("wallet_event",entry.id);
          window.history.replaceState(window.history.state,"",url);
          window.__rdMasterNavigate?.("wallet");
          void window.__rdWallet?.refresh();
        }
      });
      const read=make("button","secondary","Прочитано");
      read.type="button";
      read.addEventListener("click",async()=>{
        if(!valid()||read.disabled||!workRows?.includes(entry))return;
        read.disabled=true;
        await loadWork(entry.id);
        if(valid())read.disabled=false;
      });
      actions.append(open,read);card.append(actions);inbox.append(card);
    }
  }
  async function loadWork(read=null){
    const account=workAccount(),version=accessVersion;
    if(!account)return;
    if(!read&&workRequest)return workRequest;
    // Let an earlier mark finish first. A late response cannot show another
    // read event again. The expired account must never acknowledge a new one.
    while(workRequest&&version===accessVersion&&account===workAccount())await workRequest;
    if(version!==accessVersion||account!==workAccount()||read&&!workRows?.some(row=>row.id===read))return;
    const revision=++workRevision;
    const valid=()=>revision===workRevision&&version===accessVersion&&account===workAccount();
    workRequest=sharedServices.withRequestDeadline(signal=>
      read?dbRequest("rpc/rabota_raul_inbox_read_v1","POST",{p_read:read},{signal}):
        dbRequest("rpc/rabota_raul_inbox_v1","GET",undefined,{signal}),
      9000,"Не удалось обновить уведомления.").then(result=>{
        if(!valid())return;
        if(result?.user_id!==account||!Array.isArray(result.notices))throw Error("Некорректный список уведомлений.");
        if(JSON.stringify(workRows)!==JSON.stringify(result.notices)){
          workRows=result.notices;
          renderWork();
        }
        followLink("work_event",workRows);
      }).catch(()=>{
        if(!valid())return;
        workRows=null;
        renderWork();
        inbox.hidden=false;updateRole();
        inbox.append(make("div","push-empty","Не удалось загрузить уведомления. Откройте их ещё раз."));
      }).finally(()=>{if(valid())workRequest=null;});
    return workRequest;
  }
  function refreshNotices(){return Promise.all([loadUnread(),loadWork()]);}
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
      if(record.order_id){
        const open=make("button","secondary","Открыть заказ");
        open.type="button";
        open.addEventListener("click",()=>{
          if(!ownsAccess(version,account)||!unread?.includes(record))return;
          pop(false);
          window.__rdOrdersWorkspace?.show({orderId:record.order_id});
        });
        const actions=make("div","push-work-actions");
        actions.append(open,read);row.append(actions);
      }else row.append(read);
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
        const rows=await dbRequest("rabota_order_notifications?select=id,order_id,client_name,visit_date,visit_time,created_at&read_at=is.null&order=created_at.desc,id.desc&limit=500&offset="+offset,"GET");
        if(!ownsAccess(access,account)||version!==unreadVersion)return;
        if(!Array.isArray(rows))throw new Error("Не удалось загрузить новые заявки.");
        for(const row of rows)records.set(row.id,row);
        if(rows.length<500)break;
      }
      const next=[...records.values()];
      followLink("assignment",next);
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
  async function getSubscription(){
    if(!("serviceWorker" in navigator))return null;
    const registration=await navigator.serviceWorker.getRegistration("/");
    return registration?.pushManager?.getSubscription()||null;
  }
  async function syncToggle(){
    const account=masterId(),version=accessVersion;
    if(!account||busy)return;
    toggle.disabled=true;
    try{
      if(!window.isSecureContext||!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window)){
        state(false);
        feedback("На этом устройстве push не поддерживаются.",true);
        return;
      }
      const sub=await getSubscription();
      if(!ownsAccess(version,account))return;
      let enabled=false;
      if(sub&&Notification.permission==="granted"){
        const registrations=await dbRequest("rabota_push_subscriptions?select=active&endpoint=eq."+encodeURIComponent(sub.endpoint)+"&limit=1","GET");
        enabled=Array.isArray(registrations)&&registrations.some(x=>x.active);
      }
      if(ownsAccess(version,account))state(enabled);
    }catch(err){if(ownsAccess(version,account))feedback("Ошибка проверки уведомлений: "+friendlyError(err),true);}
    finally{if(ownsAccess(version,account))toggle.disabled=false;}
  }
  function vapidBytes(encoded){
    const base64=(encoded+"=".repeat((4-encoded.length%4)%4)).replace(/-/g,"+").replace(/_/g,"/");
    return Uint8Array.from(atob(base64),x=>x.charCodeAt(0));
  }
  async function subscribeDevice(stillCurrent){
    if(!PUSH_PUBLIC_KEY)throw new Error("Уведомления для компании пока не настроены.");
    if(!window.isSecureContext||!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))
      throw new Error("Для уведомлений нужен поддерживаемый браузер и установленное приложение.");
    const isIOS=/iPad|iPhone|iPod/i.test(navigator.userAgent);
    const installed=window.matchMedia("(display-mode: standalone)").matches||navigator.standalone===true;
    if(isIOS&&!installed)throw new Error("На iPhone откройте Safari → Поделиться → На экран «Домой», затем включите уведомления в установленном приложении.");
    // Permission prompt is deliberately the first async operation after a user's switch action.
    const permission=await Notification.requestPermission();
    if(permission!=="granted")throw new Error("Разрешите уведомления в настройках телефона.");
    if(!stillCurrent())return;
    const reg=window.__rdPwa?await window.__rdPwa.ready():
      await navigator.serviceWorker.register("/sw.js",{scope:"/",updateViaCache:"none"}).then(()=>navigator.serviceWorker.ready);
    let sub=await reg.pushManager.getSubscription();
    if(!stillCurrent())return;
    if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:vapidBytes(PUSH_PUBLIC_KEY)});
    if(stillCurrent())return sub;
  }
  window.__rdPushDevice={getSubscription,subscribeDevice};
  async function enablePush(version,account){
    const sub=await subscribeDevice(()=>ownsAccess(version,account));
    if(!sub||!ownsAccess(version,account))return;
    await dbRequest("rpc/rabota_register_push_subscription","POST",{p_subscription:sub.toJSON()});
  }
  async function disablePush(version=accessVersion,account=masterId()){
    if(!account)return;
    const sub=await getSubscription();
    if(!sub||!ownsAccess(version,account))return;
    await dbRequest("rabota_push_subscriptions?endpoint=eq."+encodeURIComponent(sub.endpoint),"DELETE");
    if(!ownsAccess(version,account))return;
    // One PushManager subscription per origin. Keep the other channel alive
    // even when we cannot confirm its state during a connection interruption.
    if(await window.__rdProspectPush?.enabled(sub.endpoint).catch(()=>true))return;
    if(!ownsAccess(version,account))return;
    if(!await sub.unsubscribe())throw new Error("Не удалось отключить уведомления в браузере.");
  }
  toggle.addEventListener("change",async()=>{
    const account=masterId(),version=accessVersion;
    if(!account||busy)return;
    const wanted=toggle.checked;
    busy=true;toggle.disabled=true;
    try{
      if(wanted)await enablePush(version,account);
      else await disablePush(version,account);
      if(!ownsAccess(version,account))return;
      state(wanted);
      feedback(wanted?"Уведомления на этот телефон включены. Звук зависит от настроек телефона.":"Уведомления на этот телефон выключены.");
    }catch(err){
      if(ownsAccess(version,account)){state(confirmed);feedback("Не удалось "+(wanted?"включить":"отключить")+": "+friendlyError(err),true);}
    }finally{if(ownsAccess(version,account)){busy=false;toggle.disabled=false;}}
  });
  test.addEventListener("click",async()=>{
    const account=masterId(),version=accessVersion;
    if(!account||test.disabled)return;
    test.disabled=true;
    try{
      await ensureSession();
      if(!ownsAccess(version,account))return;
      const delivered=await sharedServices.withRequestDeadline(async signal=>{
        const response=await fetch(SUPABASE_URL+"/functions/v1/rabota-push",{
          method:"POST",signal,
          headers:{"Content-Type":"application/json",apikey:SUPABASE_KEY,Authorization:"Bearer "+session.access_token},
          body:JSON.stringify({action:"test"})
        });
        const data=await response.json().catch(()=>null);
        return response.ok&&data?.delivered;
      },12000,"Сервис уведомлений не ответил. Проверьте телефон перед повторной отправкой.");
      if(!ownsAccess(version,account))return;
      if(!delivered)throw new Error("Проверочное уведомление не доставлено.");
      feedback("Проверочное уведомление отправлено на телефон.");
    }catch(err){if(ownsAccess(version,account))feedback(friendlyError(err),true);}
    finally{if(ownsAccess(version,account))test.disabled=false;}
  });
  function reset(){
    accessVersion++;unreadVersion++;
    workRevision++;workRequest=null;workRows=null;inbox.replaceChildren();inbox.hidden=true;
    unmountSettings();
    unread=null;unreadRequest=null;unreadError="";reviewKey=null;initializedUser=null;
    busy=false;marking.clear();state(false);toggle.disabled=true;test.disabled=false;
    reviewList.replaceChildren();reviewList.hidden=true;
    feedback("");pop(false);updateRole();updateBadge();renderUnread();
  }
  window.__rdRefreshMasterNotices=refreshNotices;
  window.addEventListener?.("rd:orders-synced",()=>{
    if(currentRole!=="master"&&!document.getElementById("appScreen")?.hidden)void loadWork();
  });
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
    void loadWork();
    if(!account||initializedUser===account)return;
    initializedUser=account;
    syncToggle();
    loadUnread().catch(()=>{});
  };
  // In case login completed before this external script loaded.
  if(document.getElementById("appScreen")?.hidden===false)window.__rdInitMasterPush();
})();
