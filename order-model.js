/* CRM «Работа»: модель заявок и записи в Supabase.
 * Extracted from index.html in stage 3, without business-rule changes.
 * Database authorization and final booking constraints remain in Supabase.
 */
"use strict";
(function(root){
  // Display-only rendering of the database-assigned unique order_number.
  // UUID remains the relational key for RPCs, payments and authorization.
  const orderReference={
    code(orderNumber){
      if(orderNumber==null||orderNumber==="")return "";
      const number=Number(orderNumber);
      if(!Number.isSafeInteger(number)||number<1||number>99999999)return "";
      return "№"+String(number).padStart(5,"0");
    },
    normalize(query){
      return String(query||"").trim().replace(/^[№#]\s*/,"").toLocaleLowerCase("ru-RU");
    },
    createRow(orderNumber,doc){
      const code=this.code(orderNumber);
      if(!code||!doc)return null;
      const row=doc.createElement("div");
      row.className="rd-order-reference-row";
      const value=doc.createElement("span");
      value.className="rd-order-reference-value";
      value.textContent="Код заказа "+code;
      const copy=doc.createElement("button");
      copy.type="button";
      copy.className="rd-order-reference-copy";
      copy.textContent="Копировать";
      copy.setAttribute("aria-label","Скопировать код заказа "+code);
      copy.addEventListener("click",async()=>{
        if(copy.disabled)return;
        copy.disabled=true;
        try{
          if(!navigator.clipboard?.writeText)throw new Error("Clipboard unavailable");
          await navigator.clipboard.writeText(code);
          copy.textContent="Скопировано";
        }catch(error){
          copy.textContent="Не удалось скопировать";
        }finally{copy.disabled=false;}
      });
      row.append(value,copy);
      return row;
    }
  };
  const serviceLabels=Object.freeze({flush:"Промывка",diagnostic:"Диагностика"});
  const isDiagnostic=order=>order?.serviceType==="diagnostic";
  const isFreeDiagnostic=order=>isDiagnostic(order)&&orderCustomerTotal(order)===0;
  const orderServices=Object.freeze({
    isDiagnostic,isFreeDiagnostic,
    label:order=>serviceLabels[order?.serviceType]||serviceLabels.flush,
    workSummary(order){
      if(isDiagnostic(order))return serviceLabels.diagnostic+(order.serviceMinutes?" · "+order.serviceMinutes+" мин":"");
      const work=[];
      if(order.radiators!==""&&order.radiators!=null)work.push("Радиаторы: "+order.radiators);
      if(Number(order.floorLoops)>0)work.push("Тёплый пол: "+order.floorLoops+" конт.");
      return work.join(" · ");
    }
  });
  const scheduleFields=["service_type","appointment_date","appointment_time","master","assigned_user_id","status"];
  const timingFields=[...scheduleFields,"address","travel_amount","radiators","floor_loops"];
  const serviceFields=["service_type","price","radiator_type","radiators","floor_loops"];
  const linkedFields=[scheduleFields,
    ["status","completed_at","price","travel_amount","travel_taken","paid","payment_amount","payment_method","payment_received_by","paid_at","paid_by"],
    ["phone","lead_id"]];
  const resolvableFields=new Set(["name","phone","address","client_source","radiator_type",
    "radiators","floor_loops","price","travel_amount","travel_taken","details"]);
  function changedFields(base,target){
    return Object.fromEntries(Object.entries(target).filter(([key,value])=>base[key]!==value));
  }
  function moneyAmount(value){
    if((typeof value!=="number"&&typeof value!=="string")||String(value).trim()==="")return null;
    const amount=Number(value);
    const cents=Math.round(amount*100);
    return Number.isSafeInteger(cents)&&amount>=0&&cents/100===amount?amount:null;
  }
  function payableAmount(value){
    const amount=moneyAmount(value);
    return amount>0&&amount<=10000000?amount:null;
  }
  function travelAmount(value){
    if(value==null||value==="")return 0;
    const amount=moneyAmount(value);
    return amount===null||amount>10000000?null:amount;
  }
  function orderCustomerTotal(order){
    const wash=moneyAmount(order?.price),travel=travelAmount(order?.travelAmount);
    if(wash===null||travel===null)return null;
    const cents=Math.round(wash*100)+Math.round(travel*100);
    return Number.isSafeInteger(cents)?cents/100:null;
  }
  function payableOrderTotal(order){
    return isDiagnostic(order)||payableAmount(order?.price)!==null?payableAmount(orderCustomerTotal(order)):null;
  }
  function travelOutcomeLabel(order){
    if(order.status!=="Отменён")return "";
    if(order.travelTaken===true)return "поездка состоялась";
    return order.travelTaken===false?"поездки не было":"";
  }
  function createOrdersModel(deps){
    if(!deps||!Array.isArray(deps.statuses)||
       typeof deps.dbRequest!=="function"||typeof deps.reloadOrders!=="function"||
       typeof deps.getOrders!=="function"||typeof deps.getCurrentUserId!=="function"||
       typeof deps.getFinanceOperations!=="function"){
      throw new TypeError("Неверные зависимости модуля заказов");
    }
    const STATUSES=deps.statuses;
    const dbRequest=deps.dbRequest;
    const reloadOrders=deps.reloadOrders;
    const getOrders=deps.getOrders;
    const getCurrentUserId=deps.getCurrentUserId;
    const getScope=deps.getScope||getCurrentUserId;
    const getFinanceOperations=deps.getFinanceOperations;
    const writeIntents=deps.writeIntents||root?.__rdCreateWriteIntents?.("order-create");
    const paymentAttempts=new Map(),unconfirmedPayments=new Set(),confirmedPayments=new Map();
    const refundAttempts=new Map();
    let paymentGeneration=0;

function readOrder(row) {
      return {
        id: row.id, orderNumber:row.order_number??null,
        referenceCode:orderReference.code(row.order_number), createdAt: row.created_at, createdBy:row.created_by||null, leadId:row.lead_id||null,
        updatedAt:row.updated_at,
        serviceType:row.service_type??"flush",serviceMinutes:row.service_minutes??null,
        serviceRevision:row.service_revision??null,
        completedAt: row.completed_at, legacyId: row.legacy_id,
        name:row.name || "",phone:row.phone || "",address:row.address || "",
        clientSource:row.client_source || "",
        radiatorType:row.radiator_type || "",radiators:row.radiators == null ? "" : row.radiators,
        floorLoops:row.floor_loops == null ? "" : row.floor_loops,
        master:row.master || "",date:row.appointment_date || "",
        time:row.appointment_time ? row.appointment_time.slice(0,5) : "",
        price:row.price == null ? null : Number(row.price),assignedUserId:row.assigned_user_id || null,
        travelAmount:Number(row.travel_amount??0),
        travelAmountKnown:row.travel_amount!=null&&String(row.travel_amount).trim()!=="",
        travelTaken:typeof row.travel_taken==="boolean"?row.travel_taken:null,
        paid:Boolean(row.paid),status:row.status || "Записан",details:row.details || "",
        paymentMethod:row.payment_method||"",paymentAmount:row.payment_amount==null?null:Number(row.payment_amount),
        paymentReceivedBy:row.payment_received_by||"",paidAt:row.paid_at||null,paidBy:row.paid_by||null
      };
    }

function serializeOrder(order) {
      const travel=travelAmount(order.travelAmount);
      const status=STATUSES.includes(order.status)?order.status:"Записан";
      if(travel===null)throw new Error("Укажите стоимость дороги от 0 до 10 000 000 ₽ с точностью до копеек.");
      if(travel>0&&orderCustomerTotal(order)>10000000)
        throw new Error("Стоимость заказа вместе с дорогой не может превышать 10 000 000 ₽.");
      if(travel>0&&status==="Отменён"&&typeof order.travelTaken!=="boolean")
        throw new Error("Укажите, состоялась ли поездка.");
      const serviceType=order.serviceType??"flush";
      if(!Object.hasOwn(serviceLabels,serviceType))throw new Error("Неизвестная услуга. Обновите CRM.");
      const diagnostic=isDiagnostic(order);
      if(diagnostic&&(moneyAmount(order.price)===null||orderCustomerTotal(order)>10000000))
        throw new Error("Проверьте стоимость диагностики и дороги.");
      const obj = {
        service_type:serviceType,
        name:String(order.name || "").trim(),phone:String(order.phone || "").trim(),
        address:String(order.address || ""),client_source:String(order.clientSource || "").slice(0,40),
        radiator_type:diagnostic?"":order.radiatorType || "",
        radiators:diagnostic || order.radiators === "" || order.radiators == null ? null : Number(order.radiators),
        floor_loops:diagnostic || order.floorLoops === "" || order.floorLoops == null ? null : Number(order.floorLoops),
        master:order.master || "", appointment_date:order.date || null,
        appointment_time:order.time || null,
        price:order.price === "" || order.price == null ? null : Number(order.price),
        travel_amount:travel,travel_taken:travel>0&&status==="Отменён"?order.travelTaken:null,
        paid:Boolean(order.paid),status,
        details:order.details || "",completed_at:order.completedAt || null
      };
      if(diagnostic&&order.serviceRevision!=null)obj.service_revision=order.serviceRevision;
      if (order.paymentMethod && order.paid) {
        obj.payment_method=order.paymentMethod;
        obj.payment_amount=order.paymentAmount??payableOrderTotal(order);
        obj.payment_received_by=order.paymentReceivedBy||"company";
        obj.paid_at=order.paidAt||new Date().toISOString();
        obj.paid_by=order.paidBy||getCurrentUserId();
      }
      if (order.legacyId) obj.legacy_id = order.legacyId;
      if (order.leadId) obj.lead_id = order.leadId;
      return obj;
    }

function orderHasFinancialHistory(order){
      if(!order)return false;
      return Boolean(order.paid||order.paymentMethod||order.paymentAmount!=null||
        order.paymentReceivedBy||order.paidAt||order.paidBy||
        getFinanceOperations().some(row=>String(row.order_id)===String(order.id)));
    }

    function createPayload(data){
      // Completion time is generated by the form. It is not part of the user's input.
      const {completed_at,travel_amount,travel_taken,...payload}=data;
      if(payload.service_type==="flush")delete payload.service_type;
      // Preserve the identity of unresolved writes from before the surcharge existed.
      return travel_amount>0?{...payload,travel_amount,travel_taken}:payload;
    }
    async function finishWriteIntent(intents,intent){
      try{await intents.finish(intent);}
      catch(error){console.warn("Could not clear the local order operation identifier",error);}
    }
    async function createOrder(data,{attempt,beforeWrite,createChoice}){
      const actor=getCurrentUserId(),scope=getScope();
      if(!actor||!writeIntents)throw new Error("Сохранение заказа недоступно. Обновите CRM.");
      const sameAccount=()=>{
        if(actor!==getCurrentUserId()||scope!==getScope())
          throw new Error("Сеанс изменился. Проверьте заказ после входа.");
      };
      const payload=createPayload(data);
      const pending=await writeIntents.find(actor,payload);
      const selected=attempt?.intent||createChoice?.previous;
      let intent;
      if(selected){
        intent=pending.find(item=>item.key===selected.key&&item.requestId===selected.requestId);
        if(!intent)throw new Error("Проверьте предыдущую операцию перед изменением реквизитов.");
      }else if(pending.length&&!createChoice?.separate){
        throw Object.assign(new Error("Есть попытка сохранения заказа с такими же данными. Выберите действие."),
          {code:"ORDER_CREATE_PENDING",pending});
      }else{
        // Persist the retry identifier before any request can send this order.
        sameAccount();
        intent=await writeIntents.begin(actor,payload);
      }
      sameAccount();
      const id=intent.requestId;
      const validReceipt=rows=>Array.isArray(rows)&&rows.length===1&&rows[0]?.id===id;
      const lookup=async()=>{
        let rows;
        try {rows=await dbRequest("rabota_orders?select=*&id=eq."+encodeURIComponent(id)+"&limit=1","GET");}
        catch(error){sameAccount();return undefined;}
        sameAccount();
        if(!validReceipt(rows))return Array.isArray(rows)&&!rows.length?null:undefined;
        const row=rows[0];
        if(row.created_by!==actor||JSON.stringify(createPayload(serializeOrder(readOrder(row))))!==JSON.stringify(payload))
          throw new Error("Заказ с этим номером уже сохранён или изменился. Проверьте его в списке заказов.");
        return row.id;
      };
      const confirmed=async()=>{
        await finishWriteIntent(writeIntents,intent);
        sameAccount();
        if(attempt)delete attempt.intent;
        return id;
      };
      if(intent.reused){
        if(attempt)attempt.intent=intent;
        if(await lookup())return confirmed();
      }
      let prospect;
      if(attempt&&deps.prospectOrders){
        try{
          prospect=await deps.prospectOrders.prepare(data,attempt,id);
          sameAccount();
        }catch(error){
          if(!intent.reused)await finishWriteIntent(writeIntents,intent);
          throw error;
        }
      }
      if(beforeWrite&&!beforeWrite(id)){
        if(!intent.reused)await finishWriteIntent(writeIntents,intent);
        return null;
      }
      if(attempt)attempt.intent=intent;
      let error;
      try {
        sameAccount();
        const rows=prospect?await deps.prospectOrders.insert({...data,id},prospect):
          await dbRequest("rabota_orders","POST",{...data,id});
        sameAccount();
        if(validReceipt(rows)&&rows[0].created_by===actor)return confirmed();
      }catch(cause){sameAccount();error=cause;}
      const rejected=error?.code==="40001"||error?.status>=400&&error.status<500&&error.status!==408;
      if(rejected&&!intent.reused&&error.code!=="23505"){
        await finishWriteIntent(writeIntents,intent);
        if(attempt)delete attempt.intent;
        throw error;
      }
      const receipt=await lookup();
      if(receipt)return confirmed();
      if(rejected&&!intent.reused&&receipt===null){
        await finishWriteIntent(writeIntents,intent);
        if(attempt)delete attempt.intent;
      }
      if(rejected&&receipt===null)throw error;
      throw new Error("Сохранение заказа не подтверждено. Повторите сохранение с теми же данными после восстановления связи.",{cause:error});
    }
    async function updateOrder(order,{base,statusOnly,beforeWrite,resolution,receipt}){
      const id=order.id,path="rabota_orders?id=eq."+encodeURIComponent(id);
      const snapshot=base?serializeOrder(base):null;
      const data=serializeOrder(order);
      const wanted=statusOnly?{status:data.status,completed_at:data.completed_at}:data;
      if(statusOnly&&data.travel_amount>0)wanted.travel_taken=data.travel_taken;
      const changes=base?changedFields(snapshot,wanted):wanted;
      const conflict=(fields=[],current={},version=null,canResolve=false)=>Object.assign(new Error(
        "Заказ не обновлён. Он изменился на другом устройстве или стал недоступен. Ваш черновик сохранён в форме."
      ),{code:"ORDER_EDIT_CONFLICT",fields,current,version,canResolve});
      const patch=async(expected,fields)=>{
        if(expected!==null&&(typeof expected!=="string"||!expected))
          throw new Error("Нет версии заказа. Обновите список и откройте заказ заново.");
        const version=expected===null?"is.null":"eq."+encodeURIComponent(expected);
        const rows=await dbRequest(path+"&updated_at="+version,"PATCH",fields);
        if(Array.isArray(rows)&&rows.length===1&&rows[0]?.id===id){
          // Only the original conditional PATCH can replace this exact local version.
          // Rebased edits need a full reconciliation with the concurrently changed row.
          if(base&&expected===base.updatedAt&&Object.keys(fields).every(key=>Object.hasOwn(rows[0],key)))
            receipt.row=rows[0];
          return true;
        }
        if(Array.isArray(rows)&&!rows.length)return false;
        throw new Error("Не удалось подтвердить изменение заказа. Проверьте его в списке.");
      };
      const keys=Object.keys(changes);
      if(!keys.length)return id;
      if(beforeWrite&&keys.some(key=>timingFields.includes(key))&&!beforeWrite(id))return null;
      if(await patch(base?base.updatedAt:order.updatedAt,changes))return id;
      if(!base)throw conflict();

      const rows=await dbRequest(path+"&select=*&limit=1","GET");
      if(!Array.isArray(rows)||rows.length!==1||rows[0]?.id!==id)throw conflict();
      const latest=readOrder(rows[0]);
      const current=serializeOrder(latest);
      const remaining=changedFields(current,changes);
      const local=Object.keys(remaining);
      if(!local.length)return id; // The requested fields already have these values.
      if(orderHasFinancialHistory(latest)||isFreeDiagnostic(latest)&&latest.status==="Выполнен")throw conflict(["paid"],current);
      const remote=Object.keys(changedFields({...snapshot,assigned_user_id:base.assignedUserId},
        {...current,assigned_user_id:latest.assignedUserId})).filter(key=>current[key]!==wanted[key]||!Object.hasOwn(changes,key));
      const overlaps=new Set(local.filter(key=>remote.includes(key)));
      const groups=isDiagnostic(order)||isDiagnostic(base)||isDiagnostic(latest)?
        [...linkedFields,timingFields]:linkedFields;
      if(local.includes("service_type")||remote.includes("service_type"))groups.push(serviceFields);
      for(const group of groups){
        if(local.some(key=>group.includes(key)))
          remote.filter(key=>group.includes(key)).forEach(key=>overlaps.add(key));
      }
      if(overlaps.size){
        const fields=[...overlaps];
        const canResolve=wanted.status!=="Выполнен"&&fields.every(key=>local.includes(key)&&resolvableFields.has(key));
        const reviewed=resolution&&resolution.version===latest.updatedAt&&resolution.fields?.length===fields.length&&
          fields.every(key=>resolution.fields.includes(key));
        if(!canResolve||!reviewed)throw conflict(fields,current,latest.updatedAt,canResolve);
        if(resolution.keepCurrent)for(const key of fields)delete remaining[key];
      }
      if(Object.keys(remaining).length&&!await patch(latest.updatedAt,remaining))throw conflict();
      return id;
    }
    async function persistOrder(order,{refresh=true,statusOnly=false,attempt,beforeWrite,base,resolution,createChoice}={}) {
      const scope=getScope(),receipt={};
      let orderId;
      if(order.id){
        orderId=await updateOrder(order,{base,statusOnly,beforeWrite,resolution,receipt});
      }else{
        orderId=await createOrder(serializeOrder(order),{attempt,beforeWrite,createChoice});
      }
      if(!orderId)return null;
      if(!refresh||scope!==getScope())return {orderId,refreshError:null};
      if(receipt.row&&!statusOnly&&deps.acceptEdit){
        try{
          if(deps.acceptEdit(receipt.row,base,scope))return {orderId,refreshError:null};
        }catch{
          // The write is confirmed even if local application failed. Re-read only.
        }
      }
      // A rejected read after an acknowledged write can only fail the refresh.
      try{
        await reloadOrders();
        return {orderId,refreshError:null};
      }catch(refreshError){
        return {orderId,refreshError};
      }
    }

    async function importUnpaidLegacyOrders(orders){
      const scope=getScope();
      const existingIds=new Set(getOrders().map(order=>order.legacyId).filter(Boolean));
      const totals={imported:0,skipped:0,paidSkipped:0,interrupted:false};
      for(const [index,order] of orders.entries()){
        if(scope!==getScope())return {...totals,interrupted:true};
        if(!order||!String(order.name||"").trim()){totals.skipped++;continue;}
        if(order.paid){totals.skipped++;totals.paidSkipped++;continue;}
        const legacyId="rabota-local-"+String(order.id??index);
        if(existingIds.has(legacyId)){totals.skipped++;continue;}
        try{
          const record=serializeOrder({...order,legacyId,
            radiators:order.radiators??"",floorLoops:order.floorLoops??"",
            completedAt:order.status==="Выполнен"?order.completedAt||order.createdAt||new Date().toISOString():null});
          const rows=await dbRequest("rabota_orders","POST",record);
          if(scope!==getScope())return {...totals,interrupted:true};
          if(!Array.isArray(rows)||rows.length!==1||rows[0]?.legacy_id!==legacyId||!rows[0]?.id)
            throw new Error("Сервер не подтвердил перенос заказа.");
          existingIds.add(legacyId);
          totals.imported++;
        }catch(error){
          if(scope!==getScope())return {...totals,interrupted:true};
          totals.skipped++;
        }
      }
      return totals;
    }

    // New RPC stores its receipt against request_id. Only read/check after an
    // ambiguous response. Re-sending a write requires another explicit submit.
    const moneyIntents=deps.moneyIntents||root?.__rdCreateWriteIntents?.("order-money-v1");
    const moneyAttempts=new Map();
    function moneyScope(){
      const actor=getCurrentUserId(),scope=getScope(),generation=paymentGeneration;
      if(!actor)throw Error("Войдите в CRM.");
      return {actor,check(){
        if(actor!==getCurrentUserId()||scope!==getScope()||generation!==paymentGeneration)
          throw Error("Сеанс изменился. Откройте заказ заново.");
      }};
    }
    const moneyRequest=(name,payload)=>deps.moneyRequest?.(name,payload)??dbRequest("rpc/"+name,"POST",payload);
    async function paymentInfo(order){
      const session=moneyScope();
      const info=await moneyRequest("rabota_order_money_info_v1",{p_order_id:order.id});
      session.check();
      if(typeof info?.wallet!=="boolean"||!order.updatedAt||info.version!==order.updatedAt)
        throw Error("Заказ изменился. Обновите список и откройте заказ заново.");
      return info;
    }
    async function draftPaymentPolicy(order){
      const session=moneyScope();
      const policy=await moneyRequest("rabota_payment_draft_v1",{p_master:order.assignedUserId||null});
      session.check();
      if(typeof policy?.wallet!=="boolean"||typeof policy.can_choose!=="boolean"||
        !["master","company"].includes(policy.receiver)||typeof policy.can_backdate!=="boolean")
        throw Error("Не удалось проверить получателя оплаты. Обновите заказ.");
      const {wallet,can_choose,receiver,can_backdate,backdate_days,server_now,
        till_opened_at,wallet_started_at,can_reconcile_opening}=policy;
      return {wallet,can_choose,receiver,can_backdate,backdate_days,server_now,
        till_opened_at,wallet_started_at,can_reconcile_opening};
    }
    async function confirmDraftPayment(order,decision){
      const session=moneyScope();
      // The order form first persists the appointment. Use the resulting
      // revision only when the terms reviewed by the operator still match.
      const rows=await dbRequest("rabota_orders?select=*&id=eq."+encodeURIComponent(order.id)+"&limit=1","GET");
      session.check();
      if(rows?.length!==1||rows[0].id!==order.id)throw Error("Не удалось проверить сохранённый заказ.");
      const saved=readOrder(rows[0]);
      const info=await paymentInfo(saved);
      session.check();
      if(!info.can_pay||saved.paid||saved.status==="Отменён"||saved.serviceType!==order.serviceType||
        saved.price!==order.price||saved.travelAmount!==order.travelAmount||
        !isDiagnostic(saved)&&(Number(saved.radiators)!==Number(order.radiators)||Number(saved.floorLoops)!==Number(order.floorLoops))||
        info.wallet!==decision.wallet||!info.can_choose&&info.receiver!==decision.moneyData.receiver||
        decision.moneyData.paid_at&&info.can_backdate!==true||
        order.assignedUserId&&saved.assignedUserId!==order.assignedUserId)
        throw Error("Условия заказа изменились. Проверьте сумму и получателя в сохранённой карточке.");
      return recordFullPayment(saved,decision,info.receiver);
    }
    function recordOrderMoney(order,action,data){
      const session=moneyScope(),id=order?.id;
      if(!id||!order.updatedAt||!moneyIntents||!["pay","correct","refund"].includes(action))
        throw Error("Не удалось проверить заказ. Обновите данные.");
      if(action==="pay"?order.paid||order.status==="Отменён":!order.paid||order.status!=="Выполнен")
        throw Error("Состояние заказа изменилось. Обновите данные.");
      const validSum=value=>Number.isSafeInteger(value)&&value>=0&&value<=1000000000;
      if(!validSum(data.total)||!data.total)throw Error("Проверьте итоговую сумму.");
      if(action==="refund"){
        if(data.total!==Math.round(payableOrderTotal(order)*100)||data.total!==Math.round(order.paymentAmount*100)||
          ("refund_cash" in data||"refund_card" in data)&&
            (!validSum(data.refund_cash)||!validSum(data.refund_card)||data.refund_cash+data.refund_card!==data.total)||
          data.allocation==="custom"&&(!validSum(data.company)||!validSum(data.master)||data.master+data.company!==data.total))
          throw Error("Допустим только полный возврат.");
      }else if(!validSum(data.cash)||!validSum(data.card)||!validSum(data.service)||!validSum(data.travel)||
        data.cash+data.card!==data.total||data.service+data.travel!==data.total||
        !["master","company"].includes(data.receiver))throw Error("Проверьте разбивку оплаты и получателя.");
      const payload={p_order_id:id,p_version:order.updatedAt,p_action:action,p_data:{...data}};
      const key=JSON.stringify(payload),pending=moneyAttempts.get(id);
      if(pending){
        if(pending.key===key)return pending.promise;
        throw Error("Дождитесь проверки предыдущего действия по заказу.");
      }
      const attempt={key};
      attempt.promise=(async()=>{
        const intent=await moneyIntents.get(session.actor,payload);
        session.check();
        const body={...payload,p_request_id:intent.requestId};
        const read=()=>moneyRequest("rabota_order_money_v1",{...body,p_action:"check",p_data:{action}});
        const matches=receipt=>receipt?.ok===true&&receipt.order_id===id&&payableAmount(receipt.amount)===data.total/100&&
          (action==="refund"||receipt.receiver===data.receiver&&
            receipt.method===(data.cash===0?"card":data.card===0?"cash":"mixed"));
        let receipt;
        if(intent.reused){
          receipt=await read();
          session.check();
          if(receipt!=null&&!matches(receipt))throw Error("Реквизиты операции не совпадают. Проверьте карточку.");
        }
        if(!receipt){
          try{
            receipt=await moneyRequest("rabota_order_money_v1",body);
            session.check();
          }catch(error){
            session.check();
            if(error.status>=400&&error.status<500&&error.status!==408){
              if(!intent.reused&&error.code!=="23505")await finishWriteIntent(moneyIntents,intent);
              throw error;
            }
          }
        }
        if(!matches(receipt)){
          receipt=await read().catch(()=>null);
          session.check();
          if(!matches(receipt))throw Error("Операция пока не подтверждена. Обновите заказ перед повтором с теми же данными.");
        }
        await finishWriteIntent(moneyIntents,intent);
        session.check();
        return receipt;
      })().finally(()=>{if(moneyAttempts.get(id)===attempt)moneyAttempts.delete(id);});
      moneyAttempts.set(id,attempt);
      return attempt.promise;
    }

    function resetPaymentAttempts(){
      moneyAttempts.clear();
      paymentGeneration++;
      paymentAttempts.clear();
      unconfirmedPayments.clear();
      confirmedPayments.clear();
      refundAttempts.clear();
    }
    function recordFullPayment(order,{amount,method,moneyData},receiver){
      if(moneyData)return recordOrderMoney(order,"pay",moneyData);
      const id=String(order?.id??""),expected=payableOrderTotal(order),actor=getCurrentUserId();
      if(!id||!actor)throw new Error("Перед оплатой сохраните заказ и войдите в CRM.");
      if(order.status==="Отменён")throw new Error("Отменённый заказ нельзя оплатить.");
      if(expected===null||payableAmount(amount)!==expected)
        throw new Error("Оплатить можно только полную сохранённую стоимость заказа.");
      if(!["cash","card"].includes(method)||!["company","master"].includes(receiver))
        throw new Error("Не указан допустимый способ или получатель оплаты.");
      const serviceType=order.serviceType??"flush",price=moneyAmount(order.price);
      const key=JSON.stringify([actor,expected,method,receiver,serviceType,price]);
      if(confirmedPayments.has(id)){
        if(confirmedPayments.get(id)===key)return Promise.resolve();
        throw new Error("Оплата уже записана с другими реквизитами.");
      }
      const pending=paymentAttempts.get(id);
      if(pending){
        if(pending.key===key)return pending.promise;
        throw new Error("Подождите завершения предыдущей операции с оплатой.");
      }
      const generation=paymentGeneration;
      const ensureAccount=()=>{
        if(generation!==paymentGeneration||actor!==getCurrentUserId())
          throw new Error("Сеанс изменился. Проверьте оплату в заказе.");
      };
      const readReceipt=async()=>{
        const rows=await dbRequest(
          "rabota_orders?select=id,status,price,travel_amount,paid,payment_amount,payment_method,payment_received_by,paid_by,service_type&id=eq."+
          encodeURIComponent(id)+"&limit=1","GET");
        ensureAccount();
        const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
        if(!row||String(row.id)!==id)throw new Error("Не удалось проверить запись оплаты.");
        if(row.paid===false&&row.payment_amount==null)return false;
        if(row.paid===true&&row.status==="Выполнен"&&(row.service_type??"flush")===serviceType&&
          moneyAmount(row.price)===price&&payableOrderTotal({serviceType:row.service_type,price:row.price,travelAmount:row.travel_amount})===expected&&
          payableAmount(row.payment_amount)===expected&&row.payment_method===method&&
          row.payment_received_by===receiver&&row.paid_by===actor)return true;
        throw new Error("В заказе уже есть платёж с другими реквизитами. Проверьте карточку.");
      };
      const attempt={key,promise:null};
      attempt.promise=(async()=>{
        if(unconfirmedPayments.has(id)){
          const recorded=await readReceipt();
          unconfirmedPayments.delete(id);
          if(recorded){
            confirmedPayments.set(id,key);
            return;
          }
        }
        try{
          const result=await dbRequest("rpc/rabota_record_order_payment","POST",{
            p_order_id:id,p_amount:expected,p_method:method,p_service_type:serviceType,p_price:price
          });
          ensureAccount();
          if(result?.ok!==true)throw new Error("Сервер не подтвердил запись оплаты.");
          confirmedPayments.set(id,key);
        }catch(error){
          ensureAccount();
          // A 4xx rejection is conclusive except for a request timeout.
          if(error.status>=400&&error.status<500&&error.status!==408)throw error;
          unconfirmedPayments.add(id);
          if(await readReceipt()){
            unconfirmedPayments.delete(id);
            confirmedPayments.set(id,key);
            return;
          }
          throw new Error("Запись оплаты не подтверждена. Проверьте заказ перед повтором.");
        }
      })().finally(()=>{
        if(paymentAttempts.get(id)===attempt)paymentAttempts.delete(id);
      });
      paymentAttempts.set(id,attempt);
      return attempt.promise;
    }

    const refundIntents=deps.refundIntents||root?.__rdCreateWriteIntents?.("order-refund");
    function recordFullRefund(order,note,travelTaken){
      const id=String(order?.id??""),amount=payableAmount(order?.paymentAmount),actor=getCurrentUserId();
      if(!id||!actor||order.paid!==true||order.status!=="Выполнен"||
        amount===null||amount!==payableOrderTotal(order))
        throw new Error("Можно учесть только полный возврат по завершённому и полностью оплаченному заказу.");
      const withTravel=travelAmount(order.travelAmount)>0;
      if(withTravel&&typeof travelTaken!=="boolean")throw new Error("Укажите, состоялась ли поездка.");
      const trip=withTravel?travelTaken:null;
      note=String(note??"").trim();
      if(!note||Array.from(note).length>240)throw new Error("Укажите причину возврата до 240 символов.");
      let attempt=refundAttempts.get(id);
      if(attempt){
        if(attempt.actor!==actor||attempt.note!==note||attempt.amount!==amount||attempt.trip!==trip)
          throw new Error("Повторите проверку возврата с теми же реквизитами.");
        if(attempt.receipt)return Promise.resolve(attempt.receipt);
        if(attempt.promise)return attempt.promise;
      }else{
        attempt={actor,note,amount,trip,promise:null,receipt:null};
        refundAttempts.set(id,attempt);
      }
      const generation=paymentGeneration;
      const payload={p_order_id:id,p_amount:amount,p_note:note};
      if(withTravel)payload.p_travel_taken=trip;
      const ensureAccount=()=>{
        if(generation!==paymentGeneration||actor!==getCurrentUserId())
          throw new Error("Сеанс изменился. Проверьте возврат в заказе.");
      };
      attempt.promise=Promise.resolve().then(async()=>{
        if(!refundIntents)throw new Error("Не удалось создать номер операции возврата.");
        ensureAccount();
        const intent=await refundIntents.get(actor,payload);
        ensureAccount();
        try{
          const receipt=await dbRequest("rpc/rabota_payroll_refund_v3","POST",{
            ...payload,p_request_id:intent.requestId
          });
          ensureAccount();
          if(String(receipt?.order_id)!==id||payableAmount(receipt.amount)!==amount||
             typeof receipt.refunded_at!=="string"||!Number.isFinite(Date.parse(receipt.refunded_at))||
             typeof receipt.replayed!=="boolean")
            throw new Error("Сервер пока не подтвердил возврат. Проверьте его с теми же реквизитами.");
          await finishWriteIntent(refundIntents,intent);
          ensureAccount();
          attempt.receipt=receipt;
          return receipt;
        }catch(error){
          if(generation===paymentGeneration&&error.status>=400&&error.status<500&&error.status!==408){
            if(!intent.reused&&error.code!=="23505")await finishWriteIntent(refundIntents,intent);
            refundAttempts.delete(id);
          }
          throw error;
        }
      }).finally(()=>{attempt.promise=null;});
      return attempt.promise;
    }

function hasConflict(date, time, master, excludeId) {
      const selectedMaster=String(master||"").trim().toLocaleLowerCase("ru");
      return getOrders().some(order => String(order.id) !== String(excludeId) &&
        order.status !== "Отменён" && order.date === date && order.time === time &&
        String(order.master||"").trim().toLocaleLowerCase("ru") === selectedMaster);
    }

    return {readOrder,serializeOrder,orderHasFinancialHistory,persistOrder,importUnpaidLegacyOrders,recordFullPayment,recordFullRefund,
      paymentInfo,draftPaymentPolicy,confirmDraftPayment,recordOrderMoney,resetPaymentAttempts,hasConflict};
  }

  if(root){
    root.__rdOrderServices=orderServices;
    root.__rdCreateOrdersModel=createOrdersModel;root.__rdOrderReference=orderReference;
    root.__rdPayableOrderAmount=payableAmount;
    root.__rdTravelAmount=travelAmount;
    root.__rdOrderCustomerTotal=orderCustomerTotal;
    root.__rdTravelOutcomeLabel=travelOutcomeLabel;
    root.__rdPayableOrderTotal=payableOrderTotal;
  }
  if(typeof module!=="undefined"&&module.exports)
    module.exports={createOrdersModel,orderServices,orderReference,payableAmount,travelAmount,orderCustomerTotal,payableOrderTotal,travelOutcomeLabel};
})(typeof window!=="undefined"?window:null);
