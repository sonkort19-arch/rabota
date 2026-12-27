/* CRM «Работа»: компактная фоновая проверка обновлений заказов.
 * Первичная загрузка и действия пользователя по-прежнему получают полный список.
 * История не скрывается, удаления обнаруживаются по набору ID.
 */
"use strict";
(()=>{
  const PAGE_SIZE=1000;
  const MAX_OFFSET=100000;
  const FULL_RECONCILE_MS=5*60*1000;
  const MAX_PARALLEL=3;
  const revision=row=>String(row.updated_at||"");
  const changed=()=>new Error("Список заказов изменился во время загрузки. Повторите обновление.");
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  // Match the database's canonical UTC timestamp without dropping the last
  // three digits. An unsupported wire format falls back to the original read.
  function utcRevision(value){
    if(value==="")return "";
    const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if(!match)return null;
    let second=match.slice(1,7).join("");
    if(match[8]!=="Z"&&match[8]!=="+00:00"){
      const instant=Date.parse(value.slice(0,19)+match[8]);
      if(!Number.isFinite(instant))return null;
      second=new Date(instant).toISOString().slice(0,19).replace(/\D/g,"");
    }
    return second+(match[7]||"").padEnd(6,"0");
  }
  async function snapshotVersion(revisions,isCurrent,updates){
    if(!globalThis.crypto?.subtle||typeof TextEncoder==="undefined")return null;
    const entries=[];
    for(const [id,value] of revisions){
      const timestamp=utcRevision(updates?.get(id)??value);
      if(!uuid.test(id)||timestamp===null)return null;
      entries.push(id+"@"+timestamp);
      if(entries.length%2048===0){
        await new Promise(resolve=>setTimeout(resolve,0));
        if(!isCurrent())return null;
      }
    }
    const input=new TextEncoder().encode(entries.sort().join(","));
    const bytes=await globalThis.crypto.subtle.digest("SHA-256",input);
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
  }
  function createOrderSync({now=()=>Date.now(),reconcileMs=FULL_RECONCILE_MS}={}){
    let lastFullAt=0;
    let revisions=null,columns=[];
    let fingerprint=null,summaryAvailable=true;
    let account=0;
    let latestRead=null;
    return {
      reset(){
        lastFullAt=0;revisions=null;columns=[];
        fingerprint=null;summaryAvailable=true;
        account++;latestRead?.controller.abort();latestRead=null;
      },
      runRead(background,load){
        if(background&&latestRead?.pending)return latestRead.promise;
        const generation=account;
        if(latestRead?.pending)latestRead.controller.abort();
        const read={pending:true,promise:null,controller:new AbortController()};
        latestRead=read;
        const isCurrent=()=>latestRead===read;
        // A foreground read after a write needs its own authoritative result.
        // Older callers may wait for that result within the same account.
        const newerRead=()=>generation===account?latestRead?.promise:undefined;
        read.promise=Promise.resolve()
          .then(()=>{if(isCurrent())return load(isCurrent,read.controller.signal);})
          .then(
            result=>isCurrent()?result:newerRead(),
            error=>{
              if(isCurrent())throw error;
              return newerRead();
            }
          )
          .finally(()=>{read.pending=false;});
        return read.promise;
      },
      acceptEdit(row,base){
        // A pending reader could publish pre-write data. Let a fresh full read
        // supersede it. Never advance the five-minute reconciliation clock here.
        if(latestRead?.pending||!revisions||!base?.updatedAt||row.id!==base.id||
            revisions.get(String(row.id))!==base.updatedAt||!row.updated_at||
            row.updated_at===base.updatedAt||!columns.every(key=>Object.hasOwn(row,key)))return false;
        revisions.set(String(row.id),revision(row));
        fingerprint=null;
        return true;
      },
      rememberFull(rows){
        if(!Array.isArray(rows))throw new TypeError("Неверный список заказов");
        const next=new Map();
        for(const row of rows){
          const id=String(row?.id??"");
          if(!id||next.has(id))throw changed();
          next.set(id,revision(row));
        }
        // All editable rows come from the same select=* projection. A truncated
        // reply may never replace a record and silently clear omitted fields.
        columns=Object.keys(rows[0]||{});
        revisions=next;fingerprint=null;
        lastFullAt=now();
      },
      // null means use the legacy metadata path. false requires a full
      // authoritative read. A small delta must explain the ENTIRE fingerprint,
      // including permissions, deletes and older changes outside the recent set.
      async probe(actor,loadSummary,loadRows,isCurrent=()=>true){
        const expected=revisions,age=now()-lastFullAt;
        if(!expected||age<0||age>=reconcileMs)return false;
        if(!summaryAvailable||!uuid.test(actor)||expected.size<64)return null;
        const valid=()=>isCurrent()&&expected===revisions;
        if(!fingerprint){
          const value=await snapshotVersion(expected,valid).catch(()=>null);
          if(!valid())return false;
          if(!value)return null;
          fingerprint=value;
        }
        let info;
        try{info=await loadSummary();}
        catch(error){
          if(!valid())return false;
          if(!["PGRST202","42883"].includes(error?.code))throw error;
          summaryAvailable=false;
          return null;
        }
        if(!valid()||info?.actor!==actor||info.total!==expected.size||
           !/^[0-9a-f]{64}$/.test(info.version)||!Number.isFinite(Date.parse(info.as_of)))return false;
        if(info.version===fingerprint)return true;
        if(!Array.isArray(info.recent)||info.recent.length>8)return false;
        const updates=new Map();
        for(const row of info.recent){
          if(!expected.has(row?.id)||!row.updated_at||updates.has(row.id))return false;
          if(expected.get(row.id)!==row.updated_at)updates.set(row.id,row.updated_at);
        }
        if(!updates.size)return false;
        const candidate=await snapshotVersion(expected,valid,updates).catch(()=>null);
        if(!valid()||candidate!==info.version)return false;
        const rows=await loadRows([...updates.keys()]);
        if(!valid()||!Array.isArray(rows)||rows.length!==updates.size)return false;
        for(const row of rows){
          if(!updates.has(row?.id)||updates.get(row.id)!==row.updated_at||!row.created_at||
              !columns.every(key=>Object.hasOwn(row,key)))return false;
          updates.delete(row.id);
        }
        return rows;
      },
      acceptDelta(rows){
        for(const row of rows)revisions.set(row.id,revision(row));
        fingerprint=null;
        // A delta does not extend the mandatory reconciliation deadline.
      },
      async isUnchanged(loadPage,isCurrent=()=>true){
        const age=now()-lastFullAt;
        const expected=revisions;
        if(!expected || age<0 || age>=reconcileMs)return false;
        const seen=new Set();
        for(let offset=0;offset<MAX_OFFSET;offset+=PAGE_SIZE){
          const page=await loadPage(offset,PAGE_SIZE);
          if(!isCurrent()||expected!==revisions)return false;
          if(!Array.isArray(page)||page.length>PAGE_SIZE)throw new Error("Не удалось проверить изменения заказов");
          // A single discrepancy requires a full read. Only a complete, unique
          // set of matching revisions can suppress one, including after deletes.
          for(const row of page){
            const id=String(row?.id??"");
            if(!id||seen.has(id)||expected.get(id)!==revision(row))return false;
            seen.add(id);
          }
          if(page.length<PAGE_SIZE)return seen.size===expected.size;
        }
        // Never trust an incomplete list as unchanged.
        return false;
      },
      async readFull(loadPage,isCurrent=()=>true,{countFirst=false}={}){
        const rows=[],ids=new Set();
        let total=null,size=PAGE_SIZE;
        while(isCurrent()){
          // Count on the first request when the caller must detect a server
          // cap below PAGE_SIZE. Keep legacy readers compatible.
          const first=Math.max(0,rows.length-1);
          const offsets=[first];
          for(let offset=first+size-1;offsets.length<MAX_PARALLEL&&total!==null&&
              offset+1<total&&offset<MAX_OFFSET;offset+=size-1)offsets.push(offset);
          const pages=await Promise.all(offsets.map(async offset=>{
            const limit=Math.min(size,MAX_OFFSET+1-offset);
            const onCount=offset===(countFirst?0:PAGE_SIZE-1)?count=>{
              if(!Number.isSafeInteger(count)||count<0||count>MAX_OFFSET)throw changed();
              total=count;
            }:undefined;
            return {limit,page:await loadPage(offset,limit,onCount)};
          }));
          if(!isCurrent())return null;
          for(const [index,{limit,page}] of pages.entries()){
            if(!Array.isArray(page)||page.length>limit)throw new Error("Неверный ответ базы данных.");
            // Adjacent pages share one sentinel. An insertion/deletion
            // that shifts a boundary must not silently skip an order.
            const overlap=rows.length>0;
            if(overlap&&(page[0]?.id!==rows.at(-1).id||revision(page[0])!==revision(rows.at(-1))))throw changed();
            for(let i=overlap?1:0;i<page.length;i++){
              const row=page[i],id=String(row?.id??"");
              if(!id||ids.has(id))throw changed();
              if(rows.length===MAX_OFFSET)throw new Error("Превышен предел загрузки заказов.");
              ids.add(id);rows.push(row);
            }
            if(countFirst&&!overlap&&page.length<limit&&total>page.length){
              if(page.length<2)throw changed();
              size=page.length;
              continue;
            }
            if(countFirst&&rows.length===total&&index===pages.length-1)return rows;
            if(page.length<limit){
              if(index!==pages.length-1||total!==null&&total!==rows.length)throw changed();
              return rows;
            }
          }
        }
        return null;
      }
    };
  }
  if(typeof window!=="undefined")window.__rdOrderSync=createOrderSync();
  if(typeof module!=="undefined"&&module.exports){
    module.exports={createOrderSync,snapshotVersion};
  }
})();
