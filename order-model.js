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
      if(!Number.isSafeInteger(number)||number<1||number>99999)return "";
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
  const scheduleFields=["appointment_date","appointment_time","master","assigned_user_id","status"];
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
    return payableAmount(order?.price)===null?null:payableAmount(orderCustomerTotal(order));
  }
  function travelOutcomeLabel(order){
    if(order.status!=="Отменён")return "";
    if(order.travelTaken===true)return "поездка состоялась";
    return order.travelTaken===false?"поездки не было":"";
  }
  // Common read policy: the server is authoritative, and every client view
  // applies the same assignment boundary as an additional safeguard.
  function canReadOrder(order,role,userId){
    return Boolean(order)&&(["owner","manager"].includes(role)||
      (role==="master"&&Boolean(userId)&&order.assignedUserId===userId));
  }
  function visibleOrders(rows,role,userId){
    return (Array.isArray(rows)?rows:[]).filter(order=>canReadOrder(order,role,userId));
  }
  function selectOrderView(rows,{role,userId,tab,date,unified=false,status="",now,compareUpcoming}){
    const source=visibleOrders(rows,role,userId);
    const ownSchedule=role==="master";
    const byTime=(a,b)=>String(a.time||"").localeCompare(String(b.time||""));
    const newest=(a,b)=>String(b.date||"").localeCompare(String(a.date||""))||byTime(b,a);
    const cancelledForDay=unified&&tab==="calendar"&&!status?
      source.filter(order=>order.date===date&&order.status==="Отменён"):[];
    const completedForDay=ownSchedule&&tab==="calendar"?
      source.filter(order=>order.date===date&&order.status==="Выполнен"):[];
    let shown;
    if(tab==="history"){
      shown=source.filter(order=>order.status==="Выполнен").sort((a,b)=>
        newest(a,b)||String(b.completedAt||"").localeCompare(String(a.completedAt||"")));
    }else if(tab==="all"){
      shown=source.sort(ownSchedule?(a,b)=>compareUpcoming(a,b,now.date,now.minutes):newest);
    }else{
      shown=source.filter(order=>order.date===date&&
        (!unified||status||order.status!=="Отменён")&&
        (!ownSchedule||(order.status!=="Выполнен"&&
          (order.status!=="Отменён"||(unified&&status==="Отменён"))))).sort(byTime);
    }
    return {shown,completedForDay,cancelledForDay};
  }
  // Common scheduling facts for the picker, quick suggestions and saving.
  const masterKey=value=>String(value||"").trim().toLocaleLowerCase("ru");
  function bookingMinutes(value){
    const match=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value||""));
    return match?Number(match[1])*60+Number(match[2]):null;
  }
  function inspectBooking(rows,{date,time,master,excludeId,gap=200}){
    const key=masterKey(master),target=bookingMinutes(time);
    let conflict=false,unknown=false;
    const tight=[];
    for(const order of rows||[]){
      if(!order||order.status==="Отменён"||order.date!==date||masterKey(order.master)!==key||
         (excludeId!=null&&String(order.id)===String(excludeId)))continue;
      if(order.time===time)conflict=true;
      if(!key||!date||target===null)continue;
      const booked=bookingMinutes(order.time);
      if(booked===null){unknown=true;continue;}
      if(booked===target)conflict=true;
      if(Math.abs(target-booked)<gap)tight.push(order);
    }
    const state=!key||!date||target===null?"unknown":
      conflict?"busy":unknown?"unknown":tight.length?"tight":"available";
    return {conflict,tight,state};
  }
  const orderPolicy={canReadOrder,visibleOrders,selectOrderView,masterKey,inspectBooking};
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
    const getBookingGapMinutes=deps.getBookingGapMinutes||(()=>200);
    const writeIntents=deps.writeIntents||root?.__rdCreateWriteIntents?.("order-create");
    const paymentAttempts=new Map(),unconfirmedPayments=new Set(),confirmedPayments=new Map();
    const refundAttempts=new Map();
    let paymentGeneration=0;

function readOrder(row) {
      return {
        id: row.id, orderNumber:row.order_number??null,
        referenceCode:orderReference.code(row.order_number), createdAt: row.created_at, leadId:row.lead_id||null,
        updatedAt:row.updated_at,
        completedAt: row.completed_at, legacyId: row.legacy_id,
        name:row.name || "",phone:row.phone || "",address:row.address || "",
        clientSource:row.client_source || "",
        radiatorType:row.radiator_type || "",radiators:row.radiators == null ? "" : row.radiators,
        floorLoops:row.floor_loops == null ? "" : row.floor_loops,
        master:row.master || "",date:row.appointment_date || "",
        time:row.appointment_time ? row.appointment_time.slice(0,5) : "",
        price:row.price == null ? null : Number(row.price),assignedUserId:row.assigned_user_id || null,
        travelAmount:Number(row.travel_amount??0),travelTaken:typeof row.travel_taken==="boolean"?row.travel_taken:null,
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
      const obj = {
        name:String(order.name || "").trim(),phone:String(order.phone || "").trim(),
        address:String(order.address || ""),client_source:String(order.clientSource || "").slice(0,40),
        radiator_type:order.radiatorType || "",
        radiators:order.radiators === "" || order.radiators == null ? null : Number(order.radiators),
        floor_loops:order.floorLoops === "" || order.floorLoops == null ? null : Number(order.floorLoops),
        master:order.master || "", appointment_date:order.date || null,
        appointment_time:order.time || null,
        price:order.price === "" || order.price == null ? null : Number(order.price),
        travel_amount:travel,travel_taken:travel>0&&status==="Отменён"?order.travelTaken:null,
        paid:Boolean(order.paid),status,
        details:order.details || "",completed_at:order.completedAt || null
      };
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
      if(beforeWrite&&!beforeWrite(id)){
        if(!intent.reused)await finishWriteIntent(writeIntents,intent);
        return null;
      }
      if(attempt)attempt.intent=intent;
      let error;
      try {
        sameAccount();
        const rows=await dbRequest("rabota_orders","POST",{...data,id});
        sameAccount();
        if(validReceipt(rows)&&rows[0].created_by===actor)return confirmed();
      }catch(cause){sameAccount();error=cause;}
      const rejected=error?.status>=400&&error.status<500&&error.status!==408;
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
    async function updateOrder(order,{base,statusOnly,beforeWrite,resolution}){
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
        if(Array.isArray(rows)&&rows.length===1&&rows[0]?.id===id)return true;
        if(Array.isArray(rows)&&!rows.length)return false;
        throw new Error("Не удалось подтвердить изменение заказа. Проверьте его в списке.");
      };
      const keys=Object.keys(changes);
      if(!keys.length)return id;
      if(beforeWrite&&keys.some(key=>scheduleFields.includes(key))&&!beforeWrite(id))return null;
      if(await patch(base?base.updatedAt:order.updatedAt,changes))return id;
      if(!base)throw conflict();

      const rows=await dbRequest(path+"&select=*&limit=1","GET");
      if(!Array.isArray(rows)||rows.length!==1||rows[0]?.id!==id)throw conflict();
      const latest=readOrder(rows[0]);
      const current=serializeOrder(latest);
      const remaining=changedFields(current,changes);
      const local=Object.keys(remaining);
      if(!local.length)return id; // The requested fields already have these values.
      if(orderHasFinancialHistory(latest))throw conflict(["paid"],current);
      const remote=Object.keys(changedFields({...snapshot,assigned_user_id:base.assignedUserId},
        {...current,assigned_user_id:latest.assignedUserId})).filter(key=>current[key]!==wanted[key]||!Object.hasOwn(changes,key));
      const overlaps=new Set(local.filter(key=>remote.includes(key)));
      for(const group of linkedFields){
        if(local.some(key=>group.includes(key)))
          remote.filter(key=>group.includes(key)).forEach(key=>overlaps.add(key));
      }
      if(overlaps.size){
        const fields=[...overlaps];
        const canResolve=wanted.status!=="Выполнен"&&fields.every(key=>local.includes(key)&&resolvableFields.has(key));
        const reviewed=resolution?.version===latest.updatedAt&&resolution.fields?.length===fields.length&&
          fields.every(key=>resolution.fields.includes(key));
        if(!canResolve||!reviewed)throw conflict(fields,current,latest.updatedAt,canResolve);
        if(resolution.keepCurrent)for(const key of fields)delete remaining[key];
      }
      if(Object.keys(remaining).length&&!await patch(latest.updatedAt,remaining))throw conflict();
      return id;
    }
    async function persistOrder(order,{refresh=true,statusOnly=false,attempt,beforeWrite,base,resolution,createChoice}={}) {
      let orderId;
      if(order.id){
        orderId=await updateOrder(order,{base,statusOnly,beforeWrite,resolution});
      }else{
        orderId=await createOrder(serializeOrder(order),{attempt,beforeWrite,createChoice});
      }
      if(!orderId)return null;
      if(!refresh)return {orderId,refreshError:null};
      // A rejected read after an acknowledged write can only fail the refresh.
      try{
        await reloadOrders();
        return {orderId,refreshError:null};
      }catch(refreshError){
        return {orderId,refreshError};
      }
    }

    // A single status transition entry point. The role policy determines the
    // permitted transition and which existing server contract must enforce it.
    async function changeOrderStatus(order,status,options={}){
      const actor=getCurrentUserId(),role=deps.getCurrentRole?.(),scope=getScope();
      if(!actor||!order?.id||!canReadOrder(order,role,actor)||!STATUSES.includes(status))
        throw new Error("Нет доступа к изменению заказа.");
      if(orderHasFinancialHistory(order))throw new Error("Записанная оплата защищена от изменения.");
      if(role==="master"){
        const action=order.status==="Записан"&&status==="В работе"?"accept":
          order.status==="В работе"&&status==="Выполнен"?"complete":null;
        if(!action)throw new Error("Недопустимый переход статуса мастера.");
        await dbRequest("rpc/rabota_master_action","POST",{p_order_id:order.id,p_action:action});
        if(scope!==getScope()||actor!==getCurrentUserId())return null;
        try{
          await reloadOrders();
          return {orderId:order.id,refreshError:null};
        }catch(refreshError){
          return {orderId:order.id,refreshError};
        }
      }
      const next={...order,status,completedAt:status==="Выполнен"?
        (order.completedAt||new Date().toISOString()):null};
      if(Object.hasOwn(options,"travelTaken"))next.travelTaken=options.travelTaken;
      return persistOrder(next,{base:order,statusOnly:true});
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

    function resetPaymentAttempts(){
      paymentGeneration++;
      paymentAttempts.clear();
      unconfirmedPayments.clear();
      confirmedPayments.clear();
      refundAttempts.clear();
    }
    function recordFullPayment(order,{amount,method},receiver){
      const id=String(order?.id??""),expected=payableOrderTotal(order),actor=getCurrentUserId();
      if(!id||!actor)throw new Error("Перед оплатой сохраните заказ и войдите в CRM.");
      if(order.status==="Отменён")throw new Error("Отменённый заказ нельзя оплатить.");
      if(expected===null||payableAmount(amount)!==expected)
        throw new Error("Оплатить можно только полную сохранённую стоимость заказа.");
      if(!["cash","card"].includes(method)||!["company","master"].includes(receiver))
        throw new Error("Не указан допустимый способ или получатель оплаты.");
      const key=JSON.stringify([actor,expected,method,receiver]);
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
          "rabota_orders?select=id,status,price,travel_amount,paid,payment_amount,payment_method,payment_received_by,paid_by&id=eq."+
          encodeURIComponent(id)+"&limit=1","GET");
        ensureAccount();
        const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
        if(!row||String(row.id)!==id)throw new Error("Не удалось проверить запись оплаты.");
        if(row.paid===false&&row.payment_amount==null)return false;
        if(row.paid===true&&row.status==="Выполнен"&&payableOrderTotal({price:row.price,travelAmount:row.travel_amount})===expected&&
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
            p_order_id:id,p_amount:expected,p_method:method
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

    function hasConflict(date,time,master,excludeId){
      return inspectBooking(getOrders(),{date,time,master,excludeId,gap:getBookingGapMinutes()}).conflict;
    }
    function findTightBookings(date,time,master,excludeId){
      return inspectBooking(getOrders(),{date,time,master,excludeId,gap:getBookingGapMinutes()}).tight;
    }

    return {readOrder,serializeOrder,orderHasFinancialHistory,persistOrder,importUnpaidLegacyOrders,recordFullPayment,recordFullRefund,
      resetPaymentAttempts,hasConflict,findTightBookings,changeOrderStatus};
  }

  if(root){
    root.__rdCreateOrdersModel=createOrdersModel;root.__rdOrderReference=orderReference;root.__rdOrderPolicy=orderPolicy;
    root.__rdPayableOrderAmount=payableAmount;
    root.__rdTravelAmount=travelAmount;
    root.__rdOrderCustomerTotal=orderCustomerTotal;
    root.__rdTravelOutcomeLabel=travelOutcomeLabel;
    root.__rdPayableOrderTotal=payableOrderTotal;
  }
  if(typeof module!=="undefined"&&module.exports)
    module.exports={createOrdersModel,orderReference,orderPolicy,payableAmount,travelAmount,orderCustomerTotal,payableOrderTotal,travelOutcomeLabel};
})(typeof window!=="undefined"?window:null);
