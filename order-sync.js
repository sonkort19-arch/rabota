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
  function createOrderSync({now=()=>Date.now(),reconcileMs=FULL_RECONCILE_MS}={}){
    let lastFullAt=0;
    let revisions=null;
    let account=0;
    let latestRead=null;
    return {
      reset(){
        lastFullAt=0;revisions=null;
        account++;latestRead=null;
      },
      runRead(background,load){
        if(background&&latestRead?.pending)return latestRead.promise;
        const generation=account;
        const read={pending:true,promise:null};
        latestRead=read;
        const isCurrent=()=>latestRead===read;
        // A foreground read after a write needs its own authoritative result.
        // Older callers may wait for that result within the same account.
        const newerRead=()=>generation===account?latestRead?.promise:undefined;
        read.promise=Promise.resolve()
          .then(()=>{if(isCurrent())return load(isCurrent);})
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
      rememberFull(rows){
        if(!Array.isArray(rows))throw new TypeError("Неверный список заказов");
        const next=new Map();
        for(const row of rows){
          const id=String(row?.id??"");
          if(!id||next.has(id))throw changed();
          next.set(id,revision(row));
        }
        revisions=next;
        lastFullAt=now();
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
      async readFull(loadPage,isCurrent=()=>true){
        const rows=[],ids=new Set();
        let total=null;
        while(isCurrent()){
          // Only ask for a count on the second page. Small lists need no
          // extra database work. Without Content-Range, keep reading serially.
          const first=Math.max(0,rows.length-1);
          const offsets=[first];
          for(let offset=first+PAGE_SIZE-1;offsets.length<MAX_PARALLEL&&total!==null&&
              offset+1<total&&offset<MAX_OFFSET;offset+=PAGE_SIZE-1)offsets.push(offset);
          const pages=await Promise.all(offsets.map(async offset=>{
            const limit=Math.min(PAGE_SIZE,MAX_OFFSET+1-offset);
            const onCount=offset===PAGE_SIZE-1?count=>{total=count;}:undefined;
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
    module.exports={createOrderSync};
  }
})();
