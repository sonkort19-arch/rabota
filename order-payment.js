/* Заказ, фактические работы и полный возврат. Денежные поля RPC в копейках. */
"use strict";
(function(root){
  const max=1000000000;
  const fmt=value=>Number(value).toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽";
  const amount=cents=>cents==null?"—":fmt(cents/100);
  const inputValue=cents=>String(cents/100).replace(".",",");
  const count=value=>value==null||value===""?0:Number(value);
  function cents(value){
    const match=/^(\d{1,8})(?:[.,](\d{1,2}))?$/.exec(String(value??"").trim());
    if(!match)return null;
    const result=Number(match[1])*100+Number((match[2]||"").padEnd(2,"0"));
    return result<=max?result:null;
  }
  function split(total,method,cashInput){
    if(!Number.isInteger(total)||total<=0||total>max)return null;
    if(method==="cash")return {cash:total,card:0};
    if(method==="card")return {cash:0,card:total};
    const cash=cents(cashInput);
    return method==="mixed"&&cash!=null&&cash<=total?{cash,card:total-cash}:null;
  }
  // An unchanged quantity keeps the agreed price even after a tariff change.
  function quote(base,fields,estimate){
    const diagnostic=base.diagnostic;
    const radiators=diagnostic?null:count(fields.radiators);
    const loops=diagnostic?null:count(fields.loops);
    if(!diagnostic&&![radiators,loops].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=500))
      return {error:"Проверьте количество радиаторов и контуров."};
    const changed=!diagnostic&&(radiators!==count(base.radiators)||loops!==count(base.loops));
    const list=changed?cents(estimate(radiators,loops)):fields.list!==undefined?cents(fields.list):base.list;
    if(list===null)return {error:changed?"Проверьте объём работ и тарифы.":"Укажите стоимость услуги в заказе."};
    const discount=cents(fields.discount);
    if(discount===null||discount>list||!diagnostic&&discount===list)
      return {error:"Проверьте скидку. Она применяется только к стоимости услуги."};
    const service=list-discount,travel=fields.travel!==undefined?cents(fields.travel):base.travel,total=service+travel;
    if(travel==null||total<=0||total>max)return {error:"Проверьте итоговую стоимость заказа."};
    return {changed,list,total,discount,radiators,loops,service,travel};
  }
  if(typeof module!=="undefined"&&module.exports)module.exports={cents,split,quote};
  if(!root)return;
  const paymentsEnabled=()=>root.__rdRights?.paymentsEnabled?.()===true;
  // Use Moscow dates from the payment RPC, even when the device is travelling.
  // "Сейчас" deliberately sends no timestamp. The server stamps the payment.
  function paymentTime(form,info,warn){
    const {payWhen,paidDay,paidTime,receiver,opening}=form.elements;
    const days=info?.backdate_days,start=Date.parse(info?.server_now);
    if(info?.can_backdate!==true||!Number.isFinite(start)||!(days===null||days===7)){
      return ()=>({});
    }
    const startTick=performance.now();
    const now=()=>start+Math.max(0,performance.now()-startTick);
    const moscowDay=(ms,offset=0)=>new Date(ms+10800000+offset*86400000).toISOString().slice(0,10);
    const dateTime=form.querySelector("#rdPayDateTime"),note=form.querySelector("#rdPayDateNote");
    const verification=form.querySelector("#rdPayOpening"),warning=form.querySelector("#rdPayEarly");
    const timestamp=()=>paidDay.value+"T"+paidTime.value+":00+03:00";
    const needsVerification=()=>{
      if(payWhen.value==="now"||!paidDay.value||!paidTime.value)return false;
      const at=Date.parse(timestamp());
      return receiver.value==="company"&&at<Date.parse(info.till_opened_at)||
        info.wallet&&at<Date.parse(info.wallet_started_at);
    };
    const checkOpening=()=>{
      const early=needsVerification();
      verification.hidden=!early||info.can_reconcile_opening!==true;
      warning.hidden=!early||!verification.hidden;
      opening.checked=false;
      verification.querySelector("span").textContent=receiver.value==="company"?
        "Эти деньги уже учтены в начальном остатке кассы":"Я уже получил долю компании до начала учёта";
    };
    form.addEventListener("input",event=>{if(event.target!==opening)checkOpening();});
    const sync=()=>{
      const current=now(),yesterday=payWhen.value==="yesterday";
      dateTime.hidden=payWhen.value==="now";
      paidDay.max=moscowDay(current);
      if(days!==null)paidDay.min=moscowDay(current,-days);
      paidDay.value=yesterday?moscowDay(current,-1):"";
      paidDay.disabled=yesterday||dateTime.hidden;
      paidTime.disabled=dateTime.hidden;
      paidTime.value="";
      checkOpening();
      note.textContent=days===null?"Укажите время получения денег по Москве.":
        "Можно выбрать сегодня или один из предыдущих 7 дней. Время московское.";
      if(!dateTime.hidden)dateTime.scrollIntoView({block:"nearest"});
    };
    payWhen.addEventListener("change",sync);
    form.querySelector("#rdPayWhen").hidden=false;
    sync();
    return ()=>{
      if(payWhen.value==="now")return {};
      const current=now(),day=paidDay.value,time=paidTime.value;
      if(payWhen.value==="yesterday"&&day!==moscowDay(current,-1))
        return warn("Сменился день. Выберите дату оплаты заново.",payWhen);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||day>moscowDay(current)||
         days!==null&&day<moscowDay(current,-days))
        return warn("Проверьте дату получения денег.",paidDay);
      if(!/^\d{2}:\d{2}$/.test(time))return warn("Укажите время получения денег.",paidTime);
      const paid_at=timestamp(),stamp=Date.parse(paid_at);
      if(!Number.isFinite(stamp)||stamp>current)
        return warn("Укажите фактическое время оплаты. Оно не может быть в будущем.",paidTime);
      if(!needsVerification())return {paid_at};
      if(info.can_reconcile_opening!==true)return warn(warning.textContent,payWhen);
      if(!opening.checked)return warn("Подтвердите, что расчёт уже учтён.",opening);
      return {paid_at,before_opening:true};
    };
  }
  let cancelActive=null;
  function show(order,title,fields,setup){
    if(cancelActive)return Promise.resolve(null);
    return new Promise((resolve,reject)=>{
      const overlay=document.createElement("div");
      overlay.className="rd-pay-overlay";
      overlay.innerHTML=`
        <section class="rd-pay-dialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="rdPayTitle">
          <header class="rd-pay-head">
            <div><h2 id="rdPayTitle"></h2><p id="rdPayClient"></p></div>
            <button class="rd-pay-close" type="button" aria-label="Закрыть окно оплаты">×</button>
          </header>
          <form id="rdPayForm" novalidate>
            <div class="rd-pay-sum-card">
              <div class="rd-pay-sum-top"><span>Полная стоимость заказа</span></div>
              <div class="rd-pay-sum-view"><strong id="rdPaySumValue"></strong></div>
              <p class="rd-pay-breakdown" hidden></p>
            </div>
            <p class="rd-pay-adjust" id="rdPayAdjust"></p>
            ${fields}
            <div class="rd-pay-footer"><div class="rd-pay-error" role="alert" aria-live="polite"></div>
              <button class="rd-pay-confirm" type="submit"></button>
              <button class="rd-pay-unpaid" type="button" hidden>Завершить без оплаты</button>
              <button class="rd-pay-cancel" type="button">Отмена</button>
            </div>
          </form>
        </section>`;
      const $=selector=>overlay.querySelector(selector);
      const dialog=$(".rd-pay-dialog"),form=$("#rdPayForm"),error=$(".rd-pay-error");
      const confirm=$(".rd-pay-confirm");
      $("#rdPayTitle").textContent=title;
      $("#rdPayClient").textContent=order.name||"Клиент";
      document.body.append(overlay);
      let release;
      const finish=value=>{
        if(cancelActive!==cancel)return;
        cancelActive=null;
        overlay.remove();
        release?.();
        resolve(value);
      };
      const cancel=()=>finish(null);
      cancelActive=cancel;
      try{
        const warn=(message,field)=>{
          if(field){field.focus();field.scrollIntoView({block:"center"});}
          error.textContent=message;
        };
        const {update,submit,unpaid}=setup({$,form,confirm,warn});
        const refresh=()=>{error.textContent="";update();};
        form.addEventListener("input",refresh);
        form.addEventListener("submit",event=>{
          event.preventDefault();
          if(confirm.disabled)return;
          const value=submit();
          if(value)finish(value);
        });
        if(unpaid){
          const button=$(".rd-pay-unpaid");
          button.hidden=false;
          button.onclick=()=>finish({kind:"unpaid"});
        }
        overlay.onclick=event=>{if(event.target===overlay)cancel();};
        $(".rd-pay-close").onclick=$(".rd-pay-cancel").onclick=cancel;
        refresh();
        release=root.__rdFocusModal(overlay,dialog,cancel);
      }catch(error){
        cancelActive=null;overlay.remove();release?.();reject(error);
      }
    });
  }
  const paymentFields=`
    <button class="rd-pay-change" type="button" hidden>Изменить данные</button>
    <div class="rd-pay-fields" id="rdPayDetails" hidden>
      <div class="rd-pay-pair" id="rdPayCounts">
        <label>Радиаторы<input name="radiators" inputmode="numeric" maxlength="4"></label>
        <label>Контуры<input name="loops" inputmode="numeric" maxlength="4"></label>
      </div>
      <div id="rdPayCorrectionPrice" hidden>
        <label>Услуга до скидки, ₽<input name="list" inputmode="decimal" maxlength="11"></label>
        <label>Дорога, ₽<input name="travel" inputmode="decimal" maxlength="11"></label>
      </div>
      <label>Скидка на услугу, ₽<input name="discount" inputmode="decimal" maxlength="11"></label>
      <label hidden>Причина скидки<select name="discountReason">
        <option value="">Выберите причину</option>
        <option value="regular">Постоянный клиент</option>
        <option value="volume">Большой объём работ</option>
        <option value="agreement">Договорённость с клиентом</option>
        <option value="owner">Скидка по разрешению владельца</option>
        <option value="other">Другое</option>
      </select></label>
      <label hidden>Комментарий к скидке<input name="comment" maxlength="240"></label>
    </div>
    <div class="rd-pay-fields" id="rdPayReceiver" hidden>
      <label>Деньги получил<select name="receiver"><option value="master">Мастер</option><option value="company">Компания</option></select></label>
    </div>
    <div class="rd-pay-fields" id="rdPayWhen" hidden>
      <label class="rd-pay-when">Когда оплатили<select name="payWhen">
        <option value="now">Сейчас</option>
        <option value="yesterday">Вчера</option>
        <option value="date">Выбрать дату и время</option>
      </select></label>
      <div id="rdPayDateTime" hidden>
        <div class="rd-pay-pair">
          <label>Дата<input type="date" name="paidDay"></label>
          <label>Время, МСК<input type="time" name="paidTime"></label>
        </div>
        <p id="rdPayDateNote" class="rd-pay-adjust"></p>
        <p id="rdPayEarly" class="rd-pay-adjust" hidden>Оплату до начала учёта может внести только владелец.</p>
        <label id="rdPayOpening" hidden><input type="checkbox" name="opening"><span></span></label>
      </div>
    </div>
    <fieldset><legend>Способ оплаты</legend>
      <div class="rd-pay-methods">
        <label class="rd-pay-method"><input type="radio" name="rdPayMethod" value="cash"><span>Наличные</span></label>
        <label class="rd-pay-method"><input type="radio" name="rdPayMethod" value="card"><span>Карта / перевод</span></label>
        <label class="rd-pay-method"><input type="radio" name="rdPayMethod" value="mixed"><span>Наличные + карта</span></label>
      </div>
    </fieldset>
    <div class="rd-pay-fields" id="rdPayMixed" hidden>
      <label>Наличными, ₽<input name="cash" inputmode="decimal" maxlength="11"></label>
      <output id="rdPayCard"></output>
    </div>
    <div class="rd-pay-fields" id="rdPayCorrection" hidden>
      <label>Причина исправления<input name="reason" maxlength="240"></label>
    </div>`;
  function promptPayment(order,{complete=true,canUnpaid=true,canPay=true,info=null,correct=false}={}){
    const services=root.__rdOrderServices;
    if(services.isFreeDiagnostic(order))return Promise.resolve(complete&&canUnpaid?{kind:"unpaid"}:null);
    if(paymentsEnabled())canUnpaid=false;
    const diagnostic=services.isDiagnostic(order);
    const title=correct?"Исправление оплаты":complete?"Завершение заказа":"Получение оплаты";
    return show(order,title,paymentFields,({$,form,confirm,warn})=>{
      const f=form.elements;
      const editable=canPay&&info?.wallet&&(correct?info.can_correct:info.can_edit);
      const settings=root.__rdBusinessSettings;
      const rules=settings?.ready("pricing")?settings.value("pricing"):null;
      const estimate=(r,l)=>rules?root.__rdBusinessSettingsModel.estimatePrice(r,l,rules):null;
      const base={diagnostic,radiators:order.radiators,loops:order.floorLoops,
        list:cents(order.price),travel:cents(root.__rdTravelAmount(order.travelAmount))};
      if(correct&&base.list!=null)base.list+=info.discount;
      const methods=settings?.value("payments")?.methods??["cash","card"];
      const prior=correct?(info.cash>0&&info.card>0?"mixed":info.cash>0?"cash":"card"):null;
      for(const field of form.querySelectorAll('input[name="rdPayMethod"]')){
        const available=field.value==="mixed"?info&&methods.includes("cash")&&methods.includes("card"):methods.includes(field.value);
        if(!available&&field.value!==prior)field.closest("label").remove();
      }
      const initial=prior?$('input[value="'+prior+'"]'):$('input[name="rdPayMethod"]');
      if(initial)initial.checked=true;
      if(info)$('input[value="card"] + span')?.replaceChildren("Карта");
      const master=info?.wallet?"Рауль":order.master?.trim()||"мастер";
      f.receiver.options[0].textContent=master;
      f.receiver.value=info?.receiver??"company";
      $("#rdPayReceiver").hidden=!info?.can_choose||correct;
      const when=paymentTime(form,canPay&&!correct?info:null,warn);
      const details=$("#rdPayDetails"),edit=$(".rd-pay-change");
      edit.hidden=!editable||correct;
      edit.onclick=()=>{
        details.hidden=false;edit.hidden=true;
        details.scrollIntoView({block:"nearest"});
      };
      $("#rdPayCounts").hidden=diagnostic;
      f.radiators.value=base.radiators??"";
      f.loops.value=base.loops??"";
      f.discount.value=inputValue(correct?info.discount:0);
      if(correct){
        details.hidden=!editable;
        $("#rdPayCorrectionPrice").hidden=false;
        f.list.value=inputValue(base.list);
        f.travel.value=inputValue(base.travel);
        f.discountReason.value=info.discount_reason||"";
        f.comment.value=info.comment||"";
        if(prior==="mixed")f.cash.value=inputValue(info.cash);
        $("#rdPayCorrection").hidden=false;
      }
      f.cash.addEventListener("focus",()=>requestAnimationFrame(()=>{
        if(f.cash.isConnected&&document.activeElement===f.cash)$("#rdPayMixed").scrollIntoView({block:"nearest"});
      }));
      const priced=()=>quote(base,{
        radiators:editable?f.radiators.value:base.radiators,loops:editable?f.loops.value:base.loops,
        list:correct?f.list.value:undefined,travel:correct?f.travel.value:undefined,
        discount:editable?f.discount.value:correct?inputValue(info.discount):0
      },estimate);
      const method=()=>$('input[name="rdPayMethod"]:checked')?.value;
      function update(){
        const q=priced(),breakdown=$(".rd-pay-breakdown"),mixed=method()==="mixed";
        f.list.parentElement.hidden=correct&&!diagnostic&&(count(f.radiators.value)!==count(base.radiators)||count(f.loops.value)!==count(base.loops));
        $("#rdPaySumValue").textContent=q.error?"Сумма не указана":amount(q.total);
        const description=[services.label(order)+" "+amount(q.list),"Дорога "+amount(q.travel)];
        if(info){
          if(!diagnostic)description[0]=(q.changed?"По прайсу ":"Промывка ")+amount(q.list);
          if(!diagnostic)description.unshift("Радиаторы "+(q.radiators??"—"),"Контуры "+(q.loops??"—"));
          description.push("Скидка "+amount(q.discount));
        }
        breakdown.hidden=Boolean(q.error)||!info&&!diagnostic&&!base.travel;
        breakdown.textContent=description.join(" · ");
        const hint=[];
        if(!canPay)hint.push(info?.can_pay===false?"Недостаточно прав для оплаты.":"Не удалось обновить данные платежей. Обновите заказ.");
        else if(q.error)hint.push(q.error);
        else if(!info)hint.push("Подтвердите получение всей суммы. Чтобы изменить стоимость, сначала сохраните новую цену заказа.");
        else{
          if(correct)hint.push("Было "+amount(info.total)+". История оплаты сохранится.");
          if(!q.changed&&!diagnostic&&rules&&!correct){
            const list=estimate(q.radiators,q.loops);
            if(list!=null&&cents(list)!==q.list)hint.push("По прайсу "+fmt(list)+". Сохранена согласованная цена.");
          }
          if(!info.can_choose||correct)hint.push("Деньги получает "+(info.receiver==="company"?"компания":master)+".");
        }
        $("#rdPayAdjust").textContent=hint.join(" ");
        f.discountReason.parentElement.hidden=!(cents(f.discount.value)>0);
        f.comment.parentElement.hidden=f.discountReason.parentElement.hidden||f.discountReason.value!=="other";
        $("#rdPayMixed").hidden=!mixed;
        const parts=split(q.total,method(),f.cash.value);
        $("#rdPayCard").textContent="На карту — "+amount(parts?.card);
        confirm.textContent=correct?"Сохранить исправление":info?"Всё верно — принять оплату":
          q.error?"Укажите сумму":"Получено "+amount(q.total);
        confirm.disabled=!canPay||Boolean(q.error);
        $(".rd-pay-unpaid").hidden=!complete||!canUnpaid||correct||Boolean(q.changed||q.discount)||!details.hidden&&Boolean(q.error);
      }
      function submit(){
        const q=priced();
        if(!canPay||q.error)return;
        const discountReason=q.discount?f.discountReason.value:null;
        const comment=discountReason==="other"?f.comment.value.trim():null;
        if(q.discount&&!discountReason)return warn("Укажите причину скидки.",f.discountReason);
        if(discountReason==="other"&&!comment)return warn("Поясните причину скидки.",f.comment);
        const parts=split(q.total,method(),f.cash.value);
        if(!parts)return warn("Введите наличные от нуля до итоговой суммы с точностью до копейки.",f.cash);
        const result={kind:"paid",amount:q.total/100,method:parts.cash===0?"card":parts.card===0?"cash":"mixed"};
        if(!info)return result;
        const time=when();
        if(!time)return;
        const reason=correct?f.reason.value.trim():null;
        if(correct&&!reason)return warn("Укажите причину исправления.",f.reason);
        const {radiators,loops,service,travel,discount,total}=q;
        const receiver=info.can_choose&&!correct?f.receiver.value:info.receiver;
        if(correct&&total===info.total&&parts.cash===info.cash&&parts.card===info.card&&!q.changed&&discount===info.discount&&travel===base.travel)
          return warn("Сумма, объём и разбивка остались прежними.");
        return {...result,wallet:info.wallet,moneyData:{
          radiators,loops,service,travel,discount,discount_reason:discountReason,comment,total,...parts,receiver,reason,...time
        }};
      }
      return {update,submit,unpaid:complete&&canUnpaid&&!correct};
    });
  }

  const refundFields=`
    <div class="rd-pay-fields">
      <label>Кто вернул деньги<select name="payer">
        <option value="">Выберите плательщика</option>
        <option value="master">Рауль</option>
        <option value="company">Компания</option>
      </select></label>
      <label hidden>Как вернули деньги<select name="refundMethod">
        <option value="">Выберите способ возврата</option>
        <option value="cash">Наличные</option>
        <option value="card">Карта</option>
        <option value="mixed">Наличные + карта</option>
      </select></label>
      <div class="rd-pay-pair" id="rdRefundMixed" hidden>
        <label>Наличными, ₽<input name="refundCash" inputmode="decimal" maxlength="11"></label>
        <output id="rdRefundCard"></output>
      </div>
      <label>За чей счёт<select name="allocation">
        <option value="original">По первоначальным долям</option>
        <option value="half">Пополам</option>
        <option value="company">За счёт компании</option>
        <option value="master">За счёт Рауля</option>
        <option value="custom">Указать суммы</option>
      </select></label>
      <label hidden>За счёт компании, ₽<input name="company" inputmode="decimal" maxlength="11"></label>
      <output id="rdRefundMaster" hidden></output>
      <label>Поездка состоялась<select name="trip">
        <option value="">Укажите решение</option>
        <option value="yes">Да</option><option value="no">Нет</option>
      </select></label>
      <label>Невыплаченная комиссия менеджера<select name="manager">
        <option value="keep">Оставить</option><option value="cancel">Отменить</option>
      </select></label>
      <label>Причина возврата<input name="reason" maxlength="240"></label>
    </div>`;
  function promptRefund(order,info){
    return show(order,"Полный возврат",refundFields,({$,form,confirm,warn})=>{
      const f=form.elements,total=info.total;
      const withSplit=paymentsEnabled();
      $("#rdPaySumValue").textContent=amount(total);
      $("#rdPayAdjust").textContent=info.wallet?"Подтвердите только уже возвращённые клиенту деньги. Выплаченную комиссию сохраняем.":
        "Укажите, как компания уже вернула клиенту всю сумму.";
      if(!info.wallet){
        f.payer.value="company";
        for(const field of [f.payer,f.allocation,f.manager])field.parentElement.hidden=true;
      }
      f.refundMethod.parentElement.hidden=!withSplit;
      f.trip.parentElement.hidden=!info.travel;
      confirm.textContent="Учесть полный возврат";
      function update(){
        $("#rdRefundMixed").hidden=!withSplit||f.refundMethod.value!=="mixed";
        $("#rdRefundCard").textContent="На карту — "+amount(split(total,f.refundMethod.value,f.refundCash.value)?.card);
        const other=f.allocation.value==="custom",company=cents(f.company.value);
        f.company.parentElement.hidden=!other;
        const master=$("#rdRefundMaster");
        master.hidden=!other;
        master.textContent="За счёт Рауля — "+amount(company!=null&&company<=total?total-company:null);
      }
      function submit(){
        if(!f.payer.value)return warn("Кто вернул деньги клиенту?",f.payer);
        const data={payer:f.payer.value,total,reason:f.reason.value.trim(),travel_taken:info.travel?f.trip.value==="yes":null};
        if(info.wallet)Object.assign(data,{allocation:f.allocation.value,manager:f.manager.value});
        if(withSplit){
          if(!f.refundMethod.value)return warn("Выберите способ возврата.",f.refundMethod);
          const parts=split(total,f.refundMethod.value,f.refundCash.value);
          if(!parts)return warn("Проверьте сумму наличными. Она не может превышать сумму возврата.",f.refundCash);
          data.refund_cash=parts.cash;
          data.refund_card=parts.card;
        }
        if(data.allocation==="custom"){
          data.company=cents(f.company.value);
          if(data.company==null||data.company>total)return warn("Доля компании должна быть от нуля до суммы возврата.",f.company);
          data.master=total-data.company;
        }
        if(info.travel&&!f.trip.value)return warn("Укажите, состоялась ли поездка.",f.trip);
        if(!data.reason)return warn("Укажите причину возврата.",f.reason);
        return data;
      }
      return {update,submit};
    });
  }
  function incomePanel(order,income,{make,active}){
    const rub=value=>(value/100).toLocaleString("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2})+" ₽";
    const panel=make("details","rd-paid-income");
    const title=make("summary");
    title.append(make("span","","Мой заработок"),
      make("strong","",income.verified?rub(income.profit):"Нужна сверка"));
    panel.append(title);
    const body=make("div","rd-paid-income-body");
    const note=text=>body.append(make("small","",text));
    const row=(label,value)=>{
      const line=make("div","rd-paid-income-line");
      line.append(make("span","",label),make("span","",rub(value)));
      body.append(line);
    };
    const settlement=income.settlement;
    if(income.verified){
      row("Оплата клиента",income.revenue);
      if(income.master)row(order.travelAmount>0?"Мастер и дорога":"Мастер",-income.master);
      if(income.helper)row("Помощник",-income.helper);
      if(income.manager)row("Менеджер",-income.manager);
      if(income.expense)row("Все расходы по заказу",-income.expense);
      row("Итого",income.profit);
      if(income.receiver==="company")note("Оплату получила компания.");
      else if(income.receiver!=="master")note("Получателя оплаты нужно уточнить.");
      else if(!settlement)note("Оплату получил мастер.");
      else{
        note("Оплату получил Рауль.");
        if(settlement.prior_day){
          const day=settlement.prior_day.split("-").reverse().join(".");
          const marked=new Date(settlement.registered_at).toLocaleString("ru-RU",{
            timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"});
          note("Деньги получены "+day+". Расчёт закрыт до открытия кассы.");
          note("Оплату отметили "+marked+" МСК.");
        }
        if(settlement.confirmed_at){
          const date=new Date(settlement.confirmed_at).toLocaleString("ru-RU",{
            timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"});
          note("Учтено в передаче "+date+" МСК.");
        }
        if(settlement.pending!=null)note("В передаче на подтверждении · "+rub(settlement.pending));
        if(settlement.open>0)note("К передаче от Рауля · "+rub(settlement.open));
        if(settlement.open<0)note("В пользу Рауля · "+rub(-settlement.open));
      }
    }else note("Проверьте оплату и начисления по заказу. Заработок пока не рассчитан.");
    if(typeof root.__rdPayments?.openOrderHistory==="function"){
      const link=make("button","rd-paid-history","Открыть в «Платежах»");
      link.type="button";
      link.addEventListener("click",()=>{
        if(!active()||!paymentsEnabled())return;
        root.__rdCloseOrderDetail?.();
        root.__rdPayments.openOrderHistory(order.id,settlement?.transfer_ids||[]);
      });
      body.append(link);
    }
    panel.append(body);
    panel.addEventListener("toggle",()=>{
      if(panel.open&&panel.isConnected&&active())panel.scrollIntoView({block:"nearest"});
    });
    return panel;
  }
  // Both entry points confirm the same full payment and current revision.
  async function performPaidAction(order,action,element,options,live=options.active){
    const {orderModel,active,owner,legacyRefund,refresh}=options;
    const info=await orderModel.paymentInfo(order);
    if(!live())return false;
    if(action==="refund"? !info.can_refund : !info.wallet||!info.can_correct)
      throw Error("Действие больше недоступно. Проверьте права и статус передачи.");
    if(action==="refund"&&!info.wallet&&!(owner&&paymentsEnabled()))return legacyRefund(order,element,true);
    if(info.total!==cents(order.paymentAmount))throw Error("Изменилась сумма. Обновите заказ.");
    const data=action==="refund"?await promptRefund(order,info):
      (await promptPayment(order,{complete:false,canUnpaid:false,info,correct:true}))?.moneyData;
    if(!active()||!data)return false;
    await orderModel.recordOrderMoney(order,action,data);
    if(!active())return false;
    await refresh(action);
    return true;
  }
  // Load a single order on demand, never a payroll or wallet snapshot.
  // Refresh authorization and freeze status again when opening an action.
  function paidActions(order,container,options){
    const {orderModel,make,active,notifyError,owner}=options;
    const panel=make("div","rd-paid-actions");
    container.append(panel);
    const live=()=>active()&&panel.isConnected;
    const hint=message=>panel.append(make("small","",message));
    const button=(text,handler)=>{
      const element=make("button","secondary",text);
      element.type="button";
      element.addEventListener("click",async()=>{
        if(element.disabled||!live())return;
        element.disabled=true;
        try{await handler(element);}
        catch(error){if(active())notifyError(error);}
        finally{element.disabled=false;}
      });
      panel.append(element);
    };
    const perform=(action,element)=>performPaidAction(order,action,element,options,live);
    async function load(){
      const info=await orderModel.paymentInfo(order);
      if(!live())return;
      panel.replaceChildren();
      const income=owner&&paymentsEnabled()&&info.income;
      if(income)panel.append(incomePanel(order,income,options));
      if(info.backdated===true&&Number.isFinite(Date.parse(info.paid_at))&&Number.isFinite(Date.parse(info.recorded_at))){
        const stamp=new Intl.DateTimeFormat("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"});
        hint("Клиент оплатил "+stamp.format(new Date(info.paid_at))+" МСК. Внесено в CRM "+
          stamp.format(new Date(info.recorded_at))+" МСК.");
      }
      if(info.cash>0&&info.card>0)hint("Наличные "+amount(info.cash)+" · карта "+amount(info.card));
      if(!income&&info.wallet&&info.receiver)hint(info.receiver==="master"?"Деньги получил Рауль":"Деньги получила компания");
      if(info.discount>0)hint("В стоимости учтена скидка "+amount(info.discount));
      if(info.wallet&&info.can_correct)button("Исправить оплату",node=>perform("correct",node));
      if(info.can_refund)button("Учесть полный возврат",node=>perform("refund",node));
    }
    load().catch(()=>{
      if(!live())return;
      hint("Не удалось проверить оплату.");
      button("Проверить ещё раз",load);
    });
  }
  root.__rdPaidActions=paidActions;
  root.__rdRunFullRefund=(order,trigger,options)=>performPaidAction(order,"refund",trigger,options);
  root.__rdPaymentPrompt=promptPayment;
  root.__rdRefundPrompt=promptRefund;
  root.__rdClosePaymentPrompt=()=>cancelActive?.();
})(typeof window==="undefined"?null:window);
