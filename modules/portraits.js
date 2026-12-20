/* Photos are resolved by the server for order IDs, never by client-supplied authors.
   Only active-session thumbnails live here. The original belongs to the editor. */
"use strict";
(function(root){
  const uuid=value=>typeof value==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const selector="[data-portrait-order]";
  let session=null;
  function paint(node,url){
    if(url)node.style.setProperty("--order-portrait",'url("'+url+'")');
    else node.style.removeProperty("--order-portrait");
    node.classList.toggle("has-order-portrait",Boolean(url));
  }
  function thumbnail(value){
    if(typeof value!=="string"||value.length>225000||!value.startsWith("/9j/"))return null;
    try{
      const data=Uint8Array.from(atob(value),c=>c.charCodeAt(0));
      return URL.createObjectURL(new Blob([data],{type:"image/jpeg"}));
    }catch{return null;}
  }
  function setAvatar(url){
    const target=document.getElementById("rdProfileTrigger");
    const previous=target.querySelector(".rd-personal-avatar");
    if(previous?.src===url)return;
    previous?.remove();
    if(!url)return;
    const image=document.createElement("img");
    image.alt="";image.className="rd-personal-avatar";
    image.onerror=()=>image.remove();
    image.src=url;
    target.append(image);
  }
  function clearImages(s){
    for(const node of document.querySelectorAll(selector))paint(node,null);
    setAvatar(null);
    for(const url of s.urls.values())URL.revokeObjectURL(url);
    s.urls.clear();s.orders.clear();s.avatar=null;
  }
  function reset(){
    const s=session;
    if(!s)return;
    session=null;
    clearTimeout(s.timer);
    clearInterval(s.interval);
    s.button?.remove();
    root.__rdPortraitEditor?.close();
    clearImages(s);
    for(const node of document.querySelectorAll(selector))delete node.dataset.portraitOrder;
  }
  function refresh(s,all=false){
    if(s!==session)return;
    if(all)s.force=true;
    if(s.loading||s.timer){s.repeat=true;return;}
    s.timer=setTimeout(()=>{
      s.timer=null;
      if(s===session&&!document.hidden)void resolve(s);
    },50);
  }
  function card(node,id){
    const s=session;
    if(!s||!uuid(id)){
      if(node.hasAttribute("data-portrait-order")){
        delete node.dataset.portraitOrder;paint(node,null);
      }
      return;
    }
    node.dataset.portraitOrder=id;
    paint(node,s.urls.get(s.orders.get(id)));
    if(!s.orders.has(id))refresh(s);
  }
  function paintVisible(s){
    const attached=new Set();
    for(const node of document.querySelectorAll(selector)){
      const id=node.dataset.portraitOrder;
      attached.add(id);
      paint(node,s.urls.get(s.orders.get(id)));
    }
    for(const id of s.orders.keys())if(!attached.has(id))s.orders.delete(id);
    const used=new Set(s.orders.values());
    used.add(s.avatar);
    for(const [key,url] of s.urls){
      if(used.has(key))continue;
      URL.revokeObjectURL(url);s.urls.delete(key);
    }
    setAvatar(s.urls.get(s.avatar));
  }
  async function resolve(s){
    s.loading=true;s.repeat=false;
    const force=s.force,epoch=s.epoch;
    s.force=false;
    const ids=[...new Set(Array.from(document.querySelectorAll(selector),node=>node.dataset.portraitOrder))]
      .filter(id=>uuid(id)&&(force||!s.orders.has(id)));
    try{
      for(let offset=0;offset<ids.length||(!offset&&force);offset+=150){
        const batch=ids.slice(offset,offset+150);
        const data=await s.request("rpc/rabota_portraits_v1","POST",{
          p_orders:batch,p_known:[...s.urls.keys()].slice(-150)
        });
        if(session!==s||s.epoch!==epoch)return;
        if(!data?.photos||!data.orders)throw Error("Не удалось получить фотографии.");
        function obtain(key,field){
          if(!uuid(key))return null;
          if(!s.urls.has(key)){
            const url=thumbnail(data.photos[key]?.[field]);
            if(!url)return null;
            s.urls.set(key,url);
          }
          return key;
        }
        s.avatar=obtain(data.avatar,"avatar");
        for(const id of batch)s.orders.set(id,obtain(data.orders[id],"banner"));
        paintVisible(s);
      }
    }catch{
      if(session===s&&epoch===s.epoch)clearImages(s);
    }finally{
      s.loading=false;
      if(session===s&&s.repeat)refresh(s);
    }
  }
  function button(member,name){
    const s=session,target=member||s?.id;
    if(!s||!uuid(target)||target!==s.id&&!s.owner)return null;
    const control=document.createElement("button");
    control.type="button";control.className="rd-portrait-button";
    control.textContent="Фото профиля и заказов";
    control.setAttribute("aria-haspopup","dialog");
    control.onclick=()=>{
      if(s!==session)return;
      const trigger=control.closest("#rdProfileMenu")?document.getElementById("rdProfileTrigger"):control;
      root.__rdCloseProfile?.();
      let previous=null;
      function check(){
        if(session!==s)throw Error("Сеанс изменился. Откройте профиль заново.");
      }
      root.__rdPortraitEditor.open({
        trigger,targetName:name||"Мой профиль",
        async load(){
          check();
          const result=await s.request("rpc/rabota_portrait_edit_v1","POST",{p_member:target});
          check();
          return result;
        },
        async save(photo,version){
          check();
          // Retry with the same id only when the user explicitly resubmits the same crop.
          const payload=JSON.stringify(photo);
          if(!previous||previous.payload!==payload||previous.version!==version)
            previous={payload,version,id:crypto.randomUUID()};
          const result=await s.request("rpc/rabota_portrait_save_v1","POST",{
            p_member:target,p_version:version,p_photo:photo,p_request_id:previous.id
          });
          check();
          if(!result?.ok||!uuid(result.version))throw Error("Сервер не подтвердил изменение фото.");
          previous=null;
          s.epoch++;
          clearImages(s);
          refresh(s,true);
          return result;
        }
      });
    };
    return control;
  }
  function start(access,request){
    if(access?.portrait_api!==1||!uuid(access.user_id)){reset();return;}
    if(session?.id===access.user_id)return;
    reset();
    const s=session={id:access.user_id,owner:access.role==="owner",request,
      epoch:0,orders:new Map(),urls:new Map()};
    s.button=button(null,document.getElementById("rdProfileName").textContent);
    document.getElementById("logoutBtn").before(s.button);
    refresh(s,true);
    s.interval=setInterval(()=>{if(!document.hidden)refresh(s,true);},45000);
  }
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden&&session)refresh(session,true);
  });
  root.addEventListener("pageshow",event=>{
    if(event.persisted&&session)refresh(session,true);
  });
  root.addEventListener("pagehide",()=>{
    if(session){session.epoch++;clearImages(session);}
  });
  root.__rdPortraits=Object.freeze({start,reset,button,card});
})(window);
