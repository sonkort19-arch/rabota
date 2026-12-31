/* CRM «Работа» — общие сервисы, этап 9.
 * Supabase transport, write retry keys and display/error helpers.
 * Session lifecycle, token refresh and business decisions live in the callers.
 */
"use strict";
(function(root){
  function phoneForDisplay(phone){return String(phone||"").trim();}
  function normalizePhone(phone){
    let number=String(phone||"").replace(/\D/g,"");
    if(number.length===11&&number[0]==="8")number="7"+number.slice(1);
    if(number.length===10)number="7"+number;
    return number.length>=10&&number.length<=15?number:"";
  }
  function normalizeRussianPhone(phone){
    const digits=normalizePhone(phone);
    return /^7\d{10}$/.test(digits)?digits:null;
  }
  function friendlyError(error){
    if(error&&error.code==="23505")return "В это время у выбранного мастера уже есть заказ либо запись дублируется.";
    return error instanceof Error?error.message:String(error);
  }
  function authClaims(token){
    try{
      const payload=token.split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
      return JSON.parse(atob(payload));
    }catch(error){return null;}
  }
  function authTokenSubject(session){
    const subject=authClaims(session?.access_token)?.sub;
    return typeof subject==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(subject)
      ?subject:null;
  }
  function sameAuthSession(previous,next){
    const oldToken=previous?.access_token,newToken=next?.access_token;
    if(!oldToken||!newToken)return false;
    if(oldToken===newToken)return true;
    // Claims identify a token rotation here. Permission checks use server responses.
    function identity(token){
      const {sub,session_id}=authClaims(token)||{};
      return typeof sub==="string"&&sub&&typeof session_id==="string"&&session_id
        ?JSON.stringify([sub,session_id]):null;
    }
    const previousIdentity=identity(oldToken);
    return Boolean(previousIdentity&&previousIdentity===identity(newToken));
  }
  function createWriteIntents(namespace,{getStorage=()=>root?.sessionStorage,crypto=root?.crypto}={}){
    const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    async function storageKey(actor,payload){
      if(!actor||!crypto?.subtle||typeof crypto.randomUUID!=="function")
        throw new Error("Не удалось создать номер операции.");
      const bytes=new TextEncoder().encode(JSON.stringify([actor,payload]));
      const digest=await crypto.subtle.digest("SHA-256",bytes);
      const fingerprint=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
      return "rabota-write-intent-v2."+namespace+"."+fingerprint;
    }
    function withStorage(work){
      try{return work(getStorage());}
      catch(cause){
        const error=new Error("Запись не отправлена. Не удалось сохранить номер операции в этой вкладке. Освободите место и повторите.",{cause});
        error.code="WRITE_INTENT_STORAGE";
        throw error;
      }
    }
    function readIds(storage,key){
      const saved=storage.getItem(key);
      if(saved===null||saved===undefined)return [];
      const ids=JSON.parse(saved);
      if(!Array.isArray(ids)||ids.some(id=>typeof id!=="string"||!uuid.test(id)))
        throw Error("Invalid write intent record");
      return ids;
    }
    function add(storage,key,ids){
      const requestId=crypto.randomUUID();
      const saved=JSON.stringify([...ids,requestId]);
      storage.setItem(key,saved);
      if(storage.getItem(key)!==saved)throw Error("Write intent was not persisted");
      return {key,requestId,reused:false};
    }
    async function find(actor,payload){
      const key=await storageKey(actor,payload);
      return withStorage(storage=>readIds(storage,key).map(requestId=>({key,requestId,reused:true})));
    }
    async function begin(actor,payload){
      const key=await storageKey(actor,payload);
      return withStorage(storage=>add(storage,key,readIds(storage,key)));
    }
    async function get(actor,payload,{expectedKey}={}){
      const key=await storageKey(actor,payload);
      if(expectedKey&&expectedKey!==key)
        throw new Error("Проверьте предыдущую операцию перед изменением реквизитов.");
      return withStorage(storage=>{
        const ids=readIds(storage,key);
        if(ids.length)return {key,requestId:ids[0],reused:true};
        return add(storage,key,ids);
      });
    }
    async function finish({key,requestId}){
      const storage=getStorage();
      const ids=readIds(storage,key);
      const remaining=ids.filter(id=>id!==requestId);
      if(remaining.length===ids.length)return;
      if(remaining.length)storage.setItem(key,JSON.stringify(remaining));
      else storage.removeItem(key);
    }
    return {get,find,begin,finish};
  }
  function focusModal(overlay,dialog,onCancel,{opener=dialog.ownerDocument.activeElement,initial=dialog}={}){
    const doc=dialog.ownerDocument;
    const backdrop=Array.from(doc.body.children).filter(node=>
      node!==overlay&&!node.inert&&node.getClientRects().length);
    for(const node of backdrop)node.inert=true;

    function onKey(event){
      if(event.key!=="Escape"&&event.key!=="Tab")return;
      const focused=doc.activeElement;
      // The order form can open a separate payment dialog above it.
      if(!dialog.contains(focused)&&focused?.closest('[aria-modal="true"],dialog[open]'))return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if(event.key==="Escape"){onCancel();return;}

      const controls=Array.from(dialog.querySelectorAll("button,a[href],input,select,textarea,summary,[tabindex]"))
        .filter(node=>node.tabIndex>=0&&!node.matches(":disabled")&&node.getClientRects().length&&
          doc.defaultView.getComputedStyle(node).visibility==="visible");
      const stops=controls.filter(node=>{
        if(node.type!=="radio"||!node.name)return true;
        const group=controls.filter(control=>control.type==="radio"&&control.name===node.name&&control.form===node.form);
        return node===(group.find(radio=>radio.checked)||group[0]);
      });
      const index=stops.indexOf(focused);
      const next=event.shiftKey?(index<=0?stops.length-1:index-1):(index+1)%stops.length;
      (stops[next]||dialog).focus();
    }

    doc.addEventListener("keydown",onKey,true);
    initial.focus({preventScroll:true});
    return (restoreFocus=true)=>{
      doc.removeEventListener("keydown",onKey,true);
      for(const node of backdrop)node.inert=false;
      if(restoreFocus&&opener?.isConnected&&opener.getClientRects().length)
        opener.focus({preventScroll:true});
    };
  }
  async function withRequestDeadline(work, milliseconds, message){
    const controller=new AbortController();
    let timer;
    try{
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>{
          const error=new Error(message);
          error.code="REQUEST_TIMEOUT";
          reject(error);
          controller.abort();
        },milliseconds);
      });
      return await Promise.race([deadline,work(controller.signal)]);
    }catch(error){
      controller.abort();
      throw error;
    }finally{clearTimeout(timer);}
  }
  // Local and opt-in. Route names and phases are closed sets: no request URL,
  // database contents, user identifier or error text can enter the samples.
  const bundle=/\/crm-core-([a-f0-9]{20})\.js(?:\?|$)/.exec(root?.document?.currentScript?.src||"")?.[1];
  const moduleNames=new Set(["startup","home","orders","calendar","clients","prospects","reminders",
    "wallet","finance","payments","salary","payroll","reports","settings","expenses","growth","helper","staff"]);
  const phases=new Set(["open","ready","save","render","input","sync","auth","read","write","shared"]);
  const skip=()=>{};
  function createDiagnostics(now){
    let enabled=false,generation=0;
    const groups=new Map();
    function clear(){generation++;groups.clear();}
    function start(name,phase){
      if(!enabled||!phases.has(phase))return skip;
      const key=(moduleNames.has(name)?name:"other")+"."+phase;
      const since=now(),epoch=generation;
      let done=false;
      return (outcome="ok",bytes)=>{
        if(done||epoch!==generation)return;
        done=true;
        let data=groups.get(key);
        if(!data){
          data={calls:0,errors:0,aborted:0,knownBytes:0,knownSizes:0,samples:[]};
          groups.set(key,data);
        }
        data.samples[data.calls++%128]=Math.max(0,now()-since);
        if(outcome==="aborted")data.aborted++;
        if(outcome==="error")data.errors++;
        if(Number.isSafeInteger(bytes)&&bytes>=0){data.knownBytes+=bytes;data.knownSizes++;}
      };
    }
    function snapshot(){
      const metrics={};
      for(const [key,{samples,...counts}] of groups){
        const sorted=samples.slice().sort((a,b)=>a-b);
        const percentile=p=>Math.round(sorted[Math.ceil(sorted.length*p)-1]);
        metrics[key]={...counts,windowSize:sorted.length,p50Ms:percentile(.5),p95Ms:percentile(.95)};
      }
      return {enabled,bundle:bundle||"source",metrics};
    }
    return Object.freeze({enable(value){enabled=value===true;if(!enabled)clear();},start,clear,snapshot});
  }
  const aborted=()=>new DOMException("Запрос отменён.","AbortError");
  // Only short, explicitly shareable GETs enter this coordinator. Requests are
  // shared until settlement, never cached. Every subscriber owns its deadline.
  function createReadQueue(getScope,getSession,send,diagnostics,getModule){
    const pending=new Set();
    let backgroundCount=0,epoch=0,draining=false;
    function settle(job,error,value){
      if(!pending.delete(job))return;
      if(job.started&&job.background)backgroundCount--;
      let first=true;
      for(const listener of job.listeners){
        listener.cleanup();
        try{
          if(error)throw error;
          if(job.scope!==getScope())throw aborted();
          if(job.total!==undefined)listener.onCount?.(job.total);
          // Keep the original API's independent JSON values, even when a
          // consumer modifies a row or sorts a list in place.
          listener.resolve(first?value:typeof structuredClone==="function"
            ?structuredClone(value):JSON.parse(JSON.stringify(value)));
          first=false;
        }catch(reason){listener.reject(reason);}
      }
      job.listeners.clear();
      drain();
    }
    function drain(){
      if(draining)return;
      draining=true;
      try{
        for(const job of pending){
          if(job.started||job.background&&backgroundCount>=2)continue;
          if(job.scope!==getScope()){settle(job,aborted());continue;}
          job.started=true;
          if(job.background)backgroundCount++;
          send(job.path,"GET",undefined,{
            signal:job.controller.signal,priority:job.background?"background":"user",
            onCount:job.counted?count=>{job.total=count;}:undefined
          }).then(value=>settle(job,null,value),error=>settle(job,error));
        }
      }finally{draining=false;}
    }
    function read(path,{signal,onCount,priority}){
      const scope=getScope(),session=getSession(),background=priority==="background";
      if(signal.aborted)return Promise.reject(aborted());
      let job;
      for(const candidate of pending){
        if(candidate.path===path&&candidate.scope===scope&&candidate.session===session&&
           candidate.epoch===epoch&&candidate.counted===Boolean(onCount)){
          job=candidate;
          if(!background&&!job.started)job.background=false;
          diagnostics.start(getModule(),"shared")();
          break;
        }
      }
      if(!job){
        job={scope,session,path,epoch,counted:Boolean(onCount),background,
          controller:new AbortController(),listeners:new Set(),started:false};
        pending.add(job);
      }
      return new Promise((resolve,reject)=>{
        const cleanup=()=>signal.removeEventListener("abort",cancel);
        const listener={resolve,reject,onCount,cleanup};
        function cancel(){
          cleanup();
          job.listeners.delete(listener);
          reject(aborted());
          if(!job.listeners.size){
            job.controller.abort();
            settle(job,aborted());
          }
        }
        signal.addEventListener("abort",cancel,{once:true});
        job.listeners.add(listener);
        drain();
      });
    }
    function reset(){
      epoch++;
      draining=true;
      try{
        for(const job of pending){
          job.controller.abort();
          settle(job,aborted());
        }
      }finally{draining=false;}
    }
    return {read,reset,invalidate(){epoch++;}};
  }
  function createSharedServices(deps){
    if(!deps||typeof deps.url!=="string"||!deps.url.startsWith("https://")||
      typeof deps.key!=="string"||
      typeof deps.getSession!=="function"||
      typeof deps.ensureSession!=="function"||
      typeof deps.fetch!=="function")
      throw new TypeError("Неверные зависимости сетевого сервиса");
    const SUPABASE_URL=deps.url;
    const SUPABASE_KEY=deps.key;
    const requestFetch=deps.fetch;
    const getSession=deps.getSession;
    const ensureSession=deps.ensureSession;
    const getScope=deps.getScope||(()=>null);
    const now=deps.now||(()=>performance.now());
    const diagnostics=createDiagnostics(now);
    if(root)root.__rdPerformance=diagnostics;
    const getModule=deps.getModule||(()=>root?.__rdCurrentPage||"startup");
    const reads=createReadQueue(getScope,getSession,sendDbRequest,diagnostics,getModule);
    let busy=0,slow=0,fast=0,economy=false;
    // A few adjacent portrait IDs can ride on the request for visible IDs.
    // This exception must not start another request while the network is busy.
    function canPreload({piggyback=false}={}){
      return (!busy||piggyback===true)&&!economy&&!root?.document?.hidden&&root?.navigator?.onLine!==false&&
        !root?.navigator?.connection?.saveData;
    }
    function resetReads(){
      slow=fast=0;economy=false;
      reads.reset();
      diagnostics.clear();
    }
    async function measured(phase,work,observe=false){
      const end=diagnostics.start(getModule(),phase);
      const scope=getScope(),since=observe?now():0;
      let bytes;
      busy++;
      try{
        const result=await work(response=>{
          const length=response.headers?.get?.("content-length");
          if(length!=null)bytes=Number(length);
        });
        if(observe&&scope===getScope()){
          const ms=now()-since;
          slow=ms>800?slow+1:0;
          fast=ms<400?fast+1:0;
          if(slow>=3)economy=true;
          if(fast>=5)economy=false;
        }
        end("ok",bytes);
        return result;
      }catch(error){
        const cancelled=error?.name==="AbortError";
        end(cancelled?"aborted":"error",bytes);
        if(observe&&!cancelled&&scope===getScope()){fast=0;economy=true;}
        throw error;
      }finally{busy--;}
    }

    function authRequest(path,method,payload,authenticated,options){
      return measured("auth",size=>sendAuth(path,method,payload,authenticated,options,size));
    }
    async function sendAuth(path,method,payload,authenticated,{session=getSession(),signal}={},size){
      const headers={apikey:SUPABASE_KEY,"Content-Type":"application/json"};
      if(authenticated&&session&&session.access_token)
        headers.Authorization="Bearer "+session.access_token;
      const response=await requestFetch(SUPABASE_URL+"/auth/v1/"+path,{
        method:method||"GET",headers,body:payload?JSON.stringify(payload):undefined,
        ...(signal?{signal}:{})
      });
      size(response);
      const value=await response.json().catch(()=>({}));
      if(!response.ok){
        const error=new Error(value?.msg||value?.error_description||value?.message||value?.error||"Ошибка авторизации");
        error.status=response.status;
        throw error;
      }
      return value;
    }
    async function dbRequest(path,method,payload,options={}){
      if(method!=="GET"){
        // A post-write reader must not join an earlier snapshot, even after
        // losing the response. Writes are never queued, merged or retried.
        reads.invalidate();
        try{return await sendDbRequest(path,method,payload,options);}
        finally{reads.invalidate();}
      }
      if(!options.signal)return withRequestDeadline(
        signal=>dbRequest(path,method,payload,{...options,signal}),12000,"Сервер не ответил. Повторите попытку."
      );
      if(options.coalesce===true&&!options.keepalive&&!options.fresh&&payload===undefined&&deps.getScope)
        return reads.read(path,options);
      return sendDbRequest(path,method,payload,options);
    }
    function sendDbRequest(path,method,payload,options){
      const read=method==="GET";
      return measured(read?"read":"write",size=>sendDb(path,method,payload,options,size),
        read&&options.priority!=="background");
    }
    async function sendDb(path,method,payload,{signal,onCount,keepalive,priority,fresh},size){
      const scope=getScope();
      if(signal?.aborted)throw new DOMException("Запрос отменён.","AbortError");
      await ensureSession();
      if(signal?.aborted)throw new DOMException("Запрос отменён.","AbortError");
      const session=getSession();
      if(scope!==getScope()||!session?.access_token)
        throw new Error("Сеанс изменился. Повторите действие.");
      const headers={apikey:SUPABASE_KEY,Authorization:"Bearer "+session.access_token,Accept:"application/json"};
      if(payload!==undefined)headers["Content-Type"]="application/json";
      if(method!=="GET")headers.Prefer="return=representation";
      else if(onCount)headers.Prefer="count=exact";
      const response=await requestFetch(SUPABASE_URL+"/rest/v1/"+path,{
        method,headers,body:payload===undefined?undefined:JSON.stringify(payload),
        ...(method==="GET"&&fresh?{cache:"no-store"}:{}),
        ...(method==="GET"&&priority==="background"?{priority:"low"}:{}),
        ...(keepalive?{keepalive:true}:{}),
        ...(signal?{signal}:{})
      });
      size(response);
      const value=await response.json().catch(()=>null);
      if(scope!==getScope())throw new Error("Сеанс изменился. Повторите действие.");
      if(!response.ok){
        const err=new Error(value&&(value.message||value.error)||"Ошибка базы данных ("+response.status+")");
        err.code=value&&value.code;
        err.status=response.status;
        throw err;
      }
      if(method==="GET"&&onCount){
        const range=response.headers?.get("content-range");
        const count=Number(/^(?:\d+-\d+|\*)\/(\d+)$/.exec(range)?.[1]);
        if(Number.isSafeInteger(count))onCount(count);
      }
      return value;
    }
    async function removePushSubscription(session,endpoint,signal){
      const response=await requestFetch(SUPABASE_URL+"/rest/v1/rabota_push_subscriptions?endpoint=eq."+encodeURIComponent(endpoint),{
        method:"DELETE",signal,headers:{apikey:SUPABASE_KEY,Authorization:"Bearer "+session.access_token}
      });
      if(!response.ok)throw new Error("Не удалось отключить подписку на уведомления.");
    }
    async function companyRequest(change,signal){
      const scope=getScope();
      await ensureSession();
      const session=getSession();
      if(!session?.access_token||getScope()!==scope||signal.aborted)throw Error("Сеанс изменился.");
      const headers={Authorization:"Bearer "+session.access_token};
      if(change)headers["Content-Type"]="application/json";
      const response=await requestFetch("/api/companies",{
        method:change?"POST":"GET",headers,signal,mode:"same-origin",credentials:"omit",
        redirect:"error",referrerPolicy:"origin",cache:"no-store",body:change?JSON.stringify(change):undefined
      });
      if(!response.ok)throw Object.assign(Error("Ошибка управления компаниями"),{status:response.status});
      const result=await response.json();
      if(getScope()!==scope||signal.aborted)throw Error("Сеанс изменился.");
      return result;
    }
    return {authRequest,dbRequest,companyRequest,removePushSubscription,withRequestDeadline,phoneForDisplay,
      normalizePhone,friendlyError,sameAuthSession,authTokenSubject,diagnostics,canPreload,resetReads,invalidateReads:reads.invalidate};
  }
  if(root){
    root.__rdCreateSharedServices=createSharedServices;
    root.__rdCreateWriteIntents=createWriteIntents;
    root.__rdFocusModal=focusModal;
    root.__rdNormalizePhone=normalizePhone;
    root.__rdNormalizeRussianPhone=normalizeRussianPhone;
  }
  if(typeof module!=="undefined"&&module.exports)
    module.exports={createSharedServices,createWriteIntents,withRequestDeadline,phoneForDisplay,normalizePhone,normalizeRussianPhone,friendlyError,sameAuthSession,authTokenSubject};
})(typeof window!=="undefined"?window:null);
