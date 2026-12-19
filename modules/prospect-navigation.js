/* The badge is shared by the desktop and both mobile navigation bars.
   The list supplies its own total, independent of filters. */
"use strict";
(function(root){
  function createProspectNavigation({make,request,withDeadline,canRead,master}){
    let inflight, hideTimer;
    function badge(count){
      for(const icon of document.querySelectorAll(
        '[data-page="prospects"] .rd-icon,[data-mw-page="prospects"] .mw-icon')){
        let counter=icon.querySelector(".rd-reminder-badge");
        if(!count){counter?.remove();continue;}
        if(!counter){
          counter=make("span","rd-reminder-badge");
          icon.append(counter);
        }
        counter.textContent=String(count);
        counter.setAttribute("aria-label","Перезвонить сегодня и просрочено — "+count);
      }
    }
    function toast(message){
      const status=document.getElementById("rdProspectStatus");
      clearTimeout(hideTimer);
      status.textContent=message;
      status.hidden=!message;
      if(message)hideTimer=setTimeout(()=>toast(""),4000);
    }
    function reset(){
      inflight?.abort();
      inflight=null;
      badge(0);
      toast("");
      root.__rdProspects?.reset();
      root.__rdProspectPush?.reset();
    }
    async function refresh(total){
      if(!canRead()||document.hidden)return;
      if(Number.isSafeInteger(total)&&total>=0){
        inflight?.abort();
        inflight=null;
        badge(total);
        return;
      }
      if(inflight||navigator.onLine===false)return;
      const controller=inflight=new AbortController();
      try{
        const result=await withDeadline(signal=>{
          signal.addEventListener("abort",()=>controller.abort(),{once:true});
          const path="rpc/rabota_prospect_read?p_query="+encodeURIComponent(JSON.stringify({action:"count"}));
          return request(path,"GET",undefined,{signal:controller.signal});
        },8000);
        if(inflight===controller&&canRead()&&Number.isSafeInteger(result?.count)&&result.count>=0)badge(result.count);
      }catch(error){
        if(inflight===controller&&[401,403].includes(error.status))reset();
      }finally{
        if(inflight===controller)inflight=null;
      }
    }
    function open(id){
      if(!canRead()||!id)return false;
      if(master())root.__rdMasterNavigate?.("prospects",true);
      else root.__rdNavigate?.("prospects");
      if(root.__rdCurrentPage!=="prospects")return false;
      void root.__rdProspects.open(id);
      return true;
    }
    function resume(){
      root.__rdProspectPush?.resume();
      if(!canRead())return;
      if(root.__rdCurrentPage!=="prospects")void refresh();
    }
    return {reset,refresh,open,resume,toast};
  }
  root.__rdCreateProspectNavigation=createProspectNavigation;
})(window);
