/* Photos are resolved by the server for order IDs, never by client-supplied authors.
   Only active-session thumbnails live here. The original belongs to the editor. */
"use strict";
(function(root){
  const uuid=value=>typeof value==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const selector="[data-portrait-order]";
  const batchSize=150; // Maximum number of order IDs accepted by rabota_portraits_v1.
  // 900 × 330 RGBA is the editor's banner size. The speculative cache may
  // use up to 8 MiB of estimated decoded pixels. Displayed cards take priority.
  const warmLimit=Math.floor(8*1024*1024/(900*330*4));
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
    s.urls.clear();s.orders.clear();s.recent.clear();s.avatar=null;
  }
  function reset(){
    const s=session;
    if(!s)return;
    session=null;
    clearTimeout(s.timer);
    clearTimeout(s.avatarFallback);
    clearInterval(s.interval);
    s.reveal?.disconnect();
    s.button?.remove();
    root.__rdPortraitEditor?.close();
    clearImages(s);
    for(const node of document.querySelectorAll(selector))delete node.dataset.portraitOrder;
  }
  function refresh(s,all=false){
    if(s!==session)return;
    if(all)s.force=true;
    if(s.loading){s.repeat=true;return;}
    if(s.timer)return;
    s.timer=setTimeout(()=>{
      s.timer=null;
      if(s===session&&!document.hidden)void resolve(s);
    },0);
  }
  // Only the IDs and dates from the current authorized order snapshot. A
  // matching author is never enough to show a photo on a different order.
  function syncOrders(orders,date){
    const s=session;
    if(!s)return;
    clearTimeout(s.avatarFallback);
    const first=!s.days;
    s.days=new Map();
    // Index each distinct ISO day only once per confirmed snapshot. Neither a
    // periodic lookup nor a calendar jump should copy and sort all order IDs.
    const groups=new Map();
    for(const order of orders)if(uuid(order.id)){
      let group=groups.get(order.date);
      if(!group){
        group={day:Date.parse(order.date),ids:[]};
        groups.set(order.date,group);
      }
      s.days.set(order.id,group.day);
      if(group.ids.length<batchSize)group.ids.push(order.id);
    }
    s.calendar=[...groups.values()].filter(g=>Number.isFinite(g.day)).sort((a,b)=>a.day-b.day);
    s.day=Date.parse(date);
    for(const id of s.recent)if(!s.days.has(id))s.recent.delete(id);
    let removed=false;
    for(const id of s.orders.keys())if(!s.days.has(id)){
      s.orders.delete(id);
      removed=true;
    }
    if(removed)paintVisible(s);
    refresh(s,first);
  }
  function allowed(s,id){
    return uuid(id)&&(!s.days||s.days.has(id));
  }
  function card(node,id){
    const s=session;
    if(!s||!allowed(s,id)){
      if(node.hasAttribute("data-portrait-order")){
        delete node.dataset.portraitOrder;paint(node,null);
      }
      return;
    }
    node.dataset.portraitOrder=id;
    paint(node,s.urls.get(s.orders.get(id)));
    if(s.days){
      s.recent.delete(id);
      s.recent.add(id);
      if(s.recent.size>32)s.recent.delete(s.recent.values().next().value);
    }
    if(!s.orders.has(id))refresh(s);
  }
  function displayed(s){
    const ids=new Set(),hidden=new Set();
    s.reveal?.disconnect();
    for(const node of document.querySelectorAll(selector)){
      const container=node.closest?.("[hidden]");
      if(container){hidden.add(container);continue;}
      const id=node.dataset.portraitOrder;
      if(allowed(s,id))ids.add(id);
    }
    // Tabs and collapsed groups may reuse cards without calling card() again.
    // Observe just the hidden containers, not the entire document or scroll.
    for(const node of hidden)s.reveal?.observe(node,{attributeFilter:["hidden"]});
    return ids;
  }
  function targets(s,visible){
    if(!s.days||!visible.size||visible.size>=batchSize||root.__rdCanPreload?.({piggyback:true})===false)return visible;
    const ids=new Set(visible);
    // Fill unused space in the same RPC. Keep room for recently visited
    // cards when jumping between distant dates in a large archive.
    const active=s.days.get(ids.values().next().value);
    const anchor=Number.isFinite(active)?active:s.day;
    for(const id of [...s.recent].reverse()){
      ids.add(id);
      if(ids.size>=batchSize)return ids;
    }
    if(!Number.isFinite(anchor))return ids;
    const days=s.calendar;
    let right=0,end=days.length;
    while(right<end){
      const mid=Math.floor((right+end)/2);
      if(days[mid].day<anchor)right=mid+1;else end=mid;
    }
    let left=right-1;
    while(left>=0||right<days.length){
      const earlier=left>=0&&(right===days.length||anchor-days[left].day<=days[right].day-anchor);
      const group=earlier?days[left--]:days[right++];
      for(const id of group.ids){
        ids.add(id);
        if(ids.size>=batchSize)return ids;
      }
    }
    return ids;
  }
  function paintVisible(s){
    for(const node of document.querySelectorAll(selector)){
      const id=node.dataset.portraitOrder;
      paint(node,s.urls.get(s.orders.get(id)));
    }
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
    const visible=displayed(s),wanted=targets(s,visible);
    const needed=force||[...visible].some(id=>!s.orders.has(id));
    const ids=needed?[...wanted].filter(id=>force||!s.orders.has(id)):[];
    // Drop old bindings before yielding. Newly rendered cards can then
    // schedule a fresh lookup even while a previous day's RPC is in flight.
    const retained=new Set();
    for(const id of s.orders.keys())if(!wanted.has(id))s.orders.delete(id);
    function retain(id,key){
      if(!key)return true;
      if(!visible.has(id)&&!retained.has(key)&&retained.size>=warmLimit)return false;
      retained.add(key);
      return true;
    }
    if(!force)for(const id of wanted)if(!retain(id,s.orders.get(id)))s.orders.delete(id);
    try{
      if(!ids.length&&!force){paintVisible(s);return;}
      for(let offset=0;offset<ids.length||(!offset&&force);offset+=batchSize){
        const batch=ids.slice(offset,offset+batchSize).filter(id=>allowed(s,id));
        const data=await s.request("rpc/rabota_portraits_v1","POST",{
          p_orders:batch,p_known:[...s.urls.keys()].slice(-1024)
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
        for(const id of batch)if(allowed(s,id)){
          const key=data.orders[id];
          // A skipped prefetch must still be looked up when the card appears.
          if(!retain(id,key))s.orders.delete(id);
          else s.orders.set(id,obtain(key,"banner"));
        }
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
      epoch:0,orders:new Map(),urls:new Map(),recent:new Set()};
    if(root.MutationObserver)s.reveal=new root.MutationObserver(changes=>{
      if(changes.some(change=>!change.target.hidden&&change.target.isConnected))refresh(s);
    });
    s.button=button(null,document.getElementById("rdProfileName").textContent);
    document.getElementById("logoutBtn").before(s.button);
    // With a full schedule, fetch the avatar and nearby days together as
    // soon as orders arrive. Profiles without a schedule get the avatar alone.
    if(access.rights?.["orders.full"])s.avatarFallback=setTimeout(()=>refresh(s,true),1000);
    else refresh(s,true);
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
  root.__rdPortraits=Object.freeze({start,reset,syncOrders,button,card});
})(window);
