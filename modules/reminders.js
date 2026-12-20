/* One queue and one screen for the office and the master workspace. */
"use strict";
(function(global){
  function createReminders({root,make,request,withDeadline,canRead,today,icon,draft}){
    let snapshot=null,readDay=null,reading=null,interval=null,generation=0;
    const writing=new Set();

    function badges(count){
      for(const emblem of document.querySelectorAll(
        '[data-page="reminders"] .rd-icon,[data-mw-page="reminders"] .mw-icon')){
        let badge=emblem.querySelector(".rd-reminder-badge");
        if(!count){badge?.remove();continue;}
        if(!badge){
          badge=make("span","rd-reminder-badge");
          emblem.append(badge);
        }
        badge.textContent=String(count);
        badge.setAttribute("aria-label","Не обработано "+count);
      }
    }
    function render(){
      const {total}=snapshot;
      const pending=snapshot.pending.filter(row=>!writing.has(row.id));
      badges(pending.length);
      const focused=document.activeElement;
      const previous=[...root.querySelectorAll(".rd-reminder-wa")].indexOf(focused);
      const count=make("p","rd-reminder-count","Клиентов на завтра");
      count.append(make("strong","",total));
      const list=make("ul","rd-reminder-list");
      for(const order of pending){
        const row=make("li","rd-reminder-row");
        const wa=make("button","rd-reminder-wa");
        wa.type="button";
        wa.setAttribute("aria-label","WhatsApp — "+order.name);
        wa.append(icon("whatsapp"));
        wa.addEventListener("click",()=>{
          if(!wa.isConnected||root.hidden||!canRead()||global.__rdCan?.("reminders.process",true)===false)return;
          if(readDay!==today()){void refresh();return;}
          let url;
          try{url=draft(order);}
          catch(error){
            wa.setAttribute("aria-label",error.message);
            wa.title=error.message;
            return;
          }
          void handle(order);
          window.open(url,"_blank","noopener,noreferrer");
        });
        row.append(make("span","",order.name));
        if(global.__rdCan?.("reminders.process",true)!==false)row.append(wa);
        list.append(row);
      }
      if(pending.length)root.replaceChildren(count,list);
      else {
        const status=make("p","rd-reminder-empty");
        status.setAttribute("role","status");
        if(total){
          status.classList.add("rd-reminder-done");
          status.append(icon("check"),"Все напоминания обработаны");
        }else status.textContent="На завтра нет заказов";
        root.replaceChildren(count,status);
      }
      if(previous>=0){
        const buttons=list.querySelectorAll("button");
        const target=buttons[Math.min(previous,buttons.length-1)]||document.getElementById("appTitle");
        target.focus({preventScroll:true});
      }
    }
    function cancelRead(){
      reading?.abort();
      reading=null;
    }
    async function refresh(){
      if(!canRead()||document.hidden||reading||writing.size)return;
      const day=today();
      if(snapshot&&day!==readDay){
        snapshot=null;
        badges(0);
        root.replaceChildren();
      }
      const controller=reading=new AbortController();
      try{
        const data=await withDeadline(deadline=>{
          deadline.addEventListener("abort",()=>controller.abort(),{once:true});
          return request("rpc/rabota_reminders","GET",undefined,{signal:controller.signal});
        },8000);
        if(reading!==controller||!canRead())return;
        if(!Number.isSafeInteger(data?.total)||!Array.isArray(data.pending)||data.total<data.pending.length)
          throw Error("Неверный ответ");
        if(JSON.stringify(snapshot)===JSON.stringify(data))return;
        readDay=day;
        snapshot=data;
        render();
      }catch(error){
        if(reading!==controller)return;
        if([401,403].includes(error.status)){snapshot=null;badges(0);}
        if(!snapshot)root.replaceChildren(make("p","rd-reminder-empty","Не удалось загрузить напоминания"));
      }finally{
        if(reading===controller)reading=null;
      }
    }
    async function handle(order){
      const scope=generation;
      cancelRead();
      writing.add(order.id);
      let saved=false;
      render();
      const payload={p_order_id:order.id,p_version:order.version};
      // A lost response can be retried with the same version, without opening another draft.
      try{
        for(let attempt=0;attempt<2;attempt++){
          try{
            const ok=await withDeadline(signal=>request("rpc/rabota_handle_reminder","POST",payload,{signal,keepalive:true}),8000);
            if(typeof ok==="boolean"){saved=ok;break;}
            if(scope!==generation)break;
          }catch(error){
            if(scope!==generation||error.status<500)break;
          }
        }
      }finally{
        if(scope===generation){
          writing.delete(order.id);
          if(saved)snapshot.pending=snapshot.pending.filter(row=>row.id!==order.id);
          else render();
          void refresh();
        }
      }
    }
    function show(active){
      root.hidden=!active;
      // The master dock can mount after the first response.
      if(snapshot)badges(snapshot.pending.length-writing.size);
      clearInterval(interval);
      if(active){
        void refresh();
        interval=setInterval(refresh,5000);
      }
    }
    function reset(){
      generation++;
      show(false);
      cancelRead();
      writing.clear();
      snapshot=null;
      badges(0);
      root.replaceChildren();
    }
    return {show,refresh,reset};
  }
  global.__rdCreateReminders=createReminders;
})(window);
