/* Only confirmed bookings cross the boundary between the two workspaces.
 * The ordinary editor owns the draft, retry key, slot and payment checks. */
"use strict";
(function(root){
  function createProspectOrders({
    request, normalizePhone, canAccess, canCreateOrder, canOpenOrder, openOrder,
    startDraft, currentDraft, controls, scope, confirm, onCancellation, refresh
  }){
    const canCreate=()=>canAccess()&&canCreateOrder()&&root?.__rdCan?.("prospects.book",true)!==false;
    const canView=id=>canAccess()&&canOpenOrder(id);
    const match=item=>({inquiryId:item.inquiry_id,version:item.version});
    function open(item,onDismiss){
      if(!canCreate()||item?.status!=="active"||!item.inquiry_id||!item.version||!normalizePhone(item.phone))
        return false;
      const draft=startDraft();
      if(!draft)return false;
      draft.prospect={...match(item),phone:normalizePhone(item.phone)};
      // The outcome sheet can transfer its contact lock to the editor.
      // A successful insert releases it on the server in the same transaction.
      draft.releaseContact=onDismiss;
      controls.name.value=item.name||"";
      controls.phone.value=item.phone;
      controls.source.value=item.source;
      return true;
    }

    async function lookup(query){
      const result=await request("rpc/rabota_prospect_read","POST",{p_query:{action:"lookup",...query}});
      if(!result||!Object.hasOwn(result,"item"))throw new Error("Сервер не подтвердил проверку обращения.");
      return result.item;
    }

    // Called after the order model has checked an uncertain write by its UUID.
    // Replaying the same request must not create a second booking or silently
    // switch its target to a more recent inquiry with the same phone.
    async function prepare(data,draft,requestId){
      const generation=scope();
      const check=()=>{
        if(generation!==scope()||draft!==currentDraft()||!canCreateOrder())
          throw new Error("Форма заказа или права изменились. Откройте заказ заново.");
      };
      check();
      const previous=draft.prospectDecision;
      if(!canCreate()){
        if(draft.prospect||previous?.link)throw new Error("Доступ к обращению отключён.");
        return null;
      }
      if(previous?.requestId===requestId)return previous.link;
      const phone=normalizePhone(data.phone);
      let link=null;
      if(draft.prospect){
        if(data.status==="Отменён")throw new Error("Для записи клиента выберите действующий статус заказа.");
        if(phone!==draft.prospect.phone)
          throw new Error("Номер изменился. Для записи на другой номер сначала исправьте его в карточке потенциального клиента.");
        link=draft.prospect;
      }else if(data.status!=="Отменён"&&phone){
        let item;
        try{item=await lookup({phone});}
        catch(error){
          check();
          // A temporary outage of the optional workspace must not block a
          // regular booking. Saving without a link needs an explicit choice.
          if(!confirm("Не удалось проверить потенциальных клиентов. Сохранить заказ без связи с обращением?"))
            throw new Error("Заказ не отправлен. Повторите проверку обращения.",{cause:error});
        }
        check();
        if(canAccess()&&item?.status==="active"&&item.inquiry_id&&item.version&&
           normalizePhone(item.phone)===phone&&confirm("Этот клиент есть в потенциальных. Связать с обращением?"))
          link=match(item);
      }
      draft.prospectDecision={requestId,link};
      return link;
    }

    // The RPC inserts through the same order RLS policies and links the
    // inquiry in one transaction. A rejected link also rolls back the insert.
    function insert(order,link){
      return request("rpc/rabota_prospect_order","POST",{
        p_order:order,p_inquiry_id:link.inquiryId,p_version:link.version
      });
    }

    async function cancelled(orderId){
      if(!canAccess())return;
      const generation=scope();
      try{
        const item=await lookup({order_id:orderId});
        if(generation!==scope()||!canAccess()||item?.status!=="cancelled")return;
        if(!currentDraft())onCancellation(item,orderId);
        await refresh();
      }catch{
        // The cancellation is already committed. Its pending decision is
        // durable and the module will offer it again when opened.
      }
    }
    function booked(draft){
      delete draft.releaseContact;
      if((draft.prospect||draft.prospectDecision?.link)&&canAccess())
        void Promise.resolve().then(refresh).catch(()=>{});
    }
    return {canCreate,open,prepare,insert,cancelled,booked,canOpenOrder:canView,openOrder:id=>canView(id)&&openOrder(id)};
  }
  if(root)root.__rdCreateProspectOrders=createProspectOrders;
  if(typeof module!=="undefined"&&module.exports)module.exports={createProspectOrders};
})(typeof window==="undefined"?null:window);
