/* Explicit, per-device consent. The CRM uses one PushManager subscription
   for both order assignments and prospect reminders, independently enabled. */
"use strict";
(()=>{
  let control=null;
  const allowed=()=>Boolean(currentUser?.id&&["owner","manager","master"].includes(currentRole)&&
    window.__rdCanShowModule?.("prospects")&&window.__rdCan?.("settings.notifications",true)!==false);
  const supported=()=>window.isSecureContext&&navigator.serviceWorker&&window.PushManager&&
    window.Notification&&window.__rdPushDevice;
  const current=view=>control===view&&view.actor===currentUser?.id&&allowed();

  async function device(action,data){
    const state=await sharedServices.withRequestDeadline(
      signal=>dbRequest("rpc/rabota_prospect_push_device","POST",{p_action:action,p_device:data},{signal}),
      8000,"Сервер не ответил. Проверьте подключение и повторите.");
    if(typeof state!=="boolean")throw Error("Не удалось проверить подписку телефона.");
    return state;
  }
  async function enabled(endpoint){
    return allowed()&&device("status",{endpoint});
  }
  function display(view,on,message=""){
    if(!current(view))return;
    view.on=on;
    view.button.disabled=false;
    view.button.classList.toggle("is-enabled",on===true);
    view.button.setAttribute("aria-pressed",String(on===true));
    view.caption.textContent=on===null?"Проверить":on?"Вкл":"Выкл";
    view.status.textContent=message;
    view.status.hidden=!message;
  }
  async function sync(view){
    if(!current(view)||view.busy)return;
    view.busy=true;
    view.button.disabled=true;
    try{
      const sub=supported()&&Notification.permission==="granted"&&await window.__rdPushDevice.getSubscription();
      if(current(view))display(view,sub?await enabled(sub.endpoint):false);
    }catch(error){
      display(view,null,friendlyError(error));
    }finally{view.busy=false;}
  }
  async function toggle(view){
    if(!current(view)||view.busy)return;
    if(view.on===null)return sync(view);
    if(!supported()){
      display(view,false,/iPad|iPhone|iPod/i.test(navigator.userAgent)
        ?"Добавьте CRM на экран «Домой» в Safari и откройте с иконки."
        :"Браузер не поддерживает уведомления на этом устройстве.");
      return;
    }
    const turnOn=!view.on;
    view.busy=true;
    view.button.disabled=true;
    let saving=false;
    try{
      const sub=turnOn?await window.__rdPushDevice.subscribeDevice(()=>current(view))
        :await window.__rdPushDevice.getSubscription();
      if(!current(view))return;
      if(!sub){display(view,false);return;}
      saving=true;
      const on=await device(turnOn?"enable":"disable",turnOn?sub.toJSON():{endpoint:sub.endpoint});
      if(on!==turnOn)throw Error("Проверьте состояние уведомлений.");
      display(view,on);
    }catch(error){
      display(view,saving?null:view.on,friendlyError(error));
    }finally{view.busy=false;}
  }
  function render(container,preview=false){
    if(!container||!allowed())return;
    if(control?.container===container&&control.actor===currentUser.id&&container.contains(control.button))return;
    const button=make("button","secondary prospect-push-button");
    button.type="button";
    button.setAttribute("aria-label","Уведомления о моих звонках на этом телефоне");
    const bell=document.querySelector("#pushBellBtn svg")?.cloneNode(true);
    if(bell)button.append(bell);
    const caption=make("span","",supported()&&Notification.permission==="granted"?"…":"Выкл");
    button.append("Push",caption);
    // Reserve the same space on first swipe without checking a subscription.
    if(preview){
      button.disabled=true;
      container.replaceChildren(button);
      return;
    }
    const status=make("div","prospect-push-message");
    status.hidden=true;
    status.setAttribute("role","status");
    container.replaceChildren(button,status);
    const view=control={container,actor:currentUser.id,button,caption,status,on:null,busy:false};
    button.addEventListener("click",()=>void toggle(view));
    void sync(view);
  }
  function reset(){
    control?.container.replaceChildren();
    control=null;
  }
  function resume(){
    // The fragment never reaches the host or the shared public shell cache.
    // Wait for authentication, then consume once even if access was revoked.
    const match=/^#prospect=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(window.location.hash);
    if(!match||!currentUser?.id||!currentRole||document.getElementById("appScreen")?.hidden)return;
    window.history.replaceState(window.history.state,"",window.location.pathname+window.location.search);
    if(allowed())window.__rdOpenProspect?.(match[1]);
  }
  window.__rdProspectPush={render,enabled,reset,resume};
  window.addEventListener("hashchange",resume);
  window.addEventListener("online",()=>{if(control?.on===null)void sync(control);});
  document.addEventListener("visibilitychange",()=>{
    if(control&&document.visibilityState==="visible"&&control.button.getClientRects().length)void sync(control);
  });
  if(document.getElementById("appScreen")?.hidden===false)resume();
})();
