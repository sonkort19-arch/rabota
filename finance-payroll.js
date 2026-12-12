/* Работа — зарплата из общего финансового снимка. */
"use strict";
(()=>{
 let resetPayoutDialog=null,localIntent=null;
 const $=id=>document.getElementById(id);
 const el=(tag,cls="",txt)=>{const n=document.createElement(tag);n.className=cls;if(txt!==undefined)n.textContent=String(txt);return n};
 const div=(cls,...children)=>{const n=el("div",cls);n.append(...children);return n};
 const button=(label,cls,fn)=>{const n=el("button",cls,label);n.type="button";n.addEventListener("click",fn);return n};
 const money=n=>new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(n)||0)+" ₽";
 const displayMoney=n=>Number.isInteger(Number(n))?new Intl.NumberFormat("ru-RU",{maximumFractionDigits:0}).format(Number(n))+" ₽":money(n);
 const localDate=s=>{if(!s)return "—";const d=new Date(String(s).length===10?s+"T12:00:00Z":s);
   return Number.isFinite(d.getTime())?new Intl.DateTimeFormat("ru-RU",{timeZone:String(s).length===10?"UTC":"Europe/Moscow",day:"2-digit",month:"2-digit",year:"numeric"}).format(d):String(s)};
 const isPreview=()=>/^rabota-(?:git-[a-z0-9-]+-|[a-z0-9]{7,}-)sonkort19-6069s-projects\.vercel\.app$/i.test(String(window.location?.hostname||""));
 const isReady=m=>m?.ready ?? Boolean(m&&!m.loading&&!m.error);
 const isStale=m=>Boolean(m?.stale||m?.refreshError);
 const canPayout=m=>isReady(m)&&!isStale(m);
 const payroll=()=>window.__rdMoneyUi?.payroll?.();
 const centsFromText=text=>{
   const raw=text.trim().replace(/[\s\u00a0\u202f]/g,"").replace(",",".");
   if(!/^\d+(?:\.\d{1,2})?$/.test(raw))return null;
   const cents=Math.round(Number(raw)*100);
   return Number.isSafeInteger(cents)?cents:null;
 };
 function payoutDialog(onClose){
   const backdrop=el("div","fp-backdrop"),modal=el("section","fp-modal");
   modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");
   modal.setAttribute("aria-labelledby","fp-modal-title");modal.tabIndex=-1;
   const dialog={modal,busy:false,closed:false};
   const previous=document.activeElement;
   const viewport=window.visualViewport;
   const syncViewport=()=>{
     if(dialog.closed)return;
     backdrop.style.top=(viewport?.offsetTop||0)+"px";
     backdrop.style.height=(viewport?.height||window.innerHeight)+"px";
     backdrop.style.bottom="auto";
   };
   const close=force=>{
     if((dialog.busy&&force!==true)||dialog.closed)return;
     dialog.closed=true;
     if(modal.contains(document.activeElement))document.activeElement.blur?.();
     document.removeEventListener("keydown",onEscape);
     viewport?.removeEventListener("resize",syncViewport);
     viewport?.removeEventListener("scroll",syncViewport);
     backdrop.remove();
     if(force!==true&&previous?.isConnected)previous.focus({preventScroll:true});
     if(resetPayoutDialog===reset)resetPayoutDialog=null;
     if(force!==true)onClose?.();
   };
   const reset=()=>close(true);
   resetPayoutDialog=reset;
   const onEscape=event=>{if(event.key==="Escape")close()};
   document.addEventListener("keydown",onEscape);
   viewport?.addEventListener("resize",syncViewport);
   viewport?.addEventListener("scroll",syncViewport);
   backdrop.addEventListener("click",event=>{if(event.target===backdrop)close()});
   backdrop.append(modal);document.body.append(backdrop);
   syncViewport();
   dialog.close=close;
   return dialog;
 }
 function intentKey(snapshot){
   if(!snapshot?.actorId||!snapshot.employeeId)return "";
   return "rabota-payroll-v3."+encodeURIComponent(snapshot.actorId)+"."+encodeURIComponent(snapshot.employeeId);
 }
 function savedIntent(snapshot){
   const key=intentKey(snapshot);
   if(!key)return null;
   if(localIntent?.key===key)return localIntent.value;
   try{
     const value=JSON.parse(window.sessionStorage.getItem(key));
     if(value?.employeeId===snapshot.employeeId&&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.requestId)&&
        typeof value.amount==="number"&&Number.isSafeInteger(Math.round(value.amount*100))&&value.amount>0&&
        ["cash","card"].includes(value.method)&&typeof value.note==="string")return value;
   }catch{}
   return null;
 }
 function setIntent(snapshot,value){
   const key=intentKey(snapshot);
   if(!key)return;
   localIntent={key,value};
   try {
     if(value)window.sessionStorage.setItem(key,JSON.stringify(value));
     else window.sessionStorage.removeItem(key);
   }catch{}
 }
 function clearIntent(snapshot,intent){
   if(savedIntent(snapshot)?.requestId===intent.requestId)setIntent(snapshot,null);
 }
 function allowV3Payout(snapshot){
   return snapshot?.active&&snapshot.canPay!==false&&Boolean(intentKey(snapshot));
 }
 function canStartV3Payout(snapshot){
   return allowV3Payout(snapshot)&&canPayout(snapshot)&&snapshot.due>0;
 }
 function payoutV3(snapshot,full,onClose,getPayroll,writePayout,reload){
   const initial=savedIntent(snapshot);
   if(!allowV3Payout(snapshot)||!initial&&(!canPayout(snapshot)||!(snapshot.due>0)))return;
   const dialog=payoutDialog(onClose),{modal,close}=dialog;
   const name=snapshot.employeeName||"Рауль";
   const title=el("h2","","Выплата — "+name);title.id="fp-modal-title";
   const cancel=button("Отмена","fp-secondary",close);
   modal.append(div("fp-modal-heading",title,button("×","fp-close",close)));
   const balance=el("strong","",money(snapshot.due));
   modal.append(div("fp-modal-balance",el("span","","Доступно к выплате"),balance));
   const amountLabel=el("label","fp-label","Сумма выплаты, ₽");
   const amount=el("input","fp-input");amount.type="text";amount.inputMode="decimal";amount.autocomplete="off";
   amount.setAttribute("aria-label","Сумма выплаты в рублях");
   amount.value=initial?initial.amount.toFixed(2).replace(".",","):full?Number(snapshot.due).toFixed(2).replace(".",","):"";
   amountLabel.append(amount);
   const methodLabel=el("label","fp-label","Способ выплаты");
   const method=el("select","fp-input");
   for(const [value,label] of [["cash","Наличные"],["card","Карта"]]){
     const option=el("option","",label);option.value=value;method.append(option);
   }
   method.value=initial?.method??"cash";methodLabel.append(method);
   const noteLabel=el("label","fp-label","Комментарий");
   const note=el("textarea","fp-input");note.rows=1;note.maxLength=240;
   note.value=initial?.note??"Выплата зарплаты";noteLabel.append(note);
   const error=el("p","fp-error");error.setAttribute("role","status");
   const remainder=el("strong");
   let intent=initial,limit=Math.round(snapshot.due*100);
   const confirmButton=button("Подтвердить выплату","fp-primary",submit);
   function syncInputs(){
     amount.disabled=note.disabled=method.disabled=Boolean(intent)||dialog.busy;
     confirmButton.textContent=intent?"Повторить отправку":"Подтвердить выплату";
     cancel.disabled=dialog.busy;
     cancel.textContent=intent?"Закрыть":"Отмена";
     validate();
   }
   function validate(){
     const cents=centsFromText(amount.value),valueValid=cents!==null&&cents>0&&cents<=limit;
     remainder.textContent=valueValid&&!intent?money((limit-cents)/100):"—";
     confirmButton.disabled=dialog.busy||!intent&&(!valueValid||!note.value.trim());
     if(intent)return;
     error.textContent=cents!==null&&cents>limit?"Сумма больше остатка":
       !valueValid&&amount.value.trim()?"Укажите корректную сумму":
       valueValid&&!note.value.trim()?"Добавьте комментарий":"";
   }
   async function submit(){
     if(dialog.busy||confirmButton.disabled)return;
     const current=getPayroll();
     if(!allowV3Payout(current)||intentKey(current)!==intentKey(snapshot))return;
     if(isPreview()){error.textContent="Предпросмотр: выплата не записана в Supabase.";return;}
     if(!intent){
       if(!canPayout(current)){error.textContent="Обновите данные зарплаты перед выплатой.";return;}
       const cents=centsFromText(amount.value),latest=Math.round(current.due*100);
       if(latest!==limit){
         limit=latest;balance.textContent=money(current.due);
         if(full&&latest>0)amount.value=Number(current.due).toFixed(2).replace(".",",");
         validate();
         error.textContent="Остаток изменился. Проверьте сумму перед подтверждением.";
         return;
       }
       if(cents===null||cents<=0||cents>limit)return;
       if(typeof writePayout!=="function")return;
       if(typeof window.crypto?.randomUUID!=="function"){
         error.textContent="Не удалось создать безопасный номер выплаты.";
         return;
       }
       intent={employeeId:current.employeeId,amount:cents/100,method:method.value,note:note.value.trim(),
         requestId:window.crypto.randomUUID()};
       setIntent(current,intent);
     }
     dialog.busy=true;syncInputs();
     confirmButton.textContent="Сохраняем…";
     error.textContent="";
     try{
       const result=await writePayout(intent);
       const receipt=result?.receipt??result;
       if(!receipt?.id||!Number.isFinite(Number(receipt.due)))throw Error("Нет подтверждения финансовой базы.");
       clearIntent(snapshot,intent);
       if(dialog.closed)return;
       dialog.busy=false;
       const heading=el("h2","","Выплата проведена");heading.id="fp-modal-title";
       const notice=div("fp-success",el("strong","fp-success-amount",money(receipt.amount)),
         el("span","",name+" · "+(intent.method==="cash"?"наличные":"карта")));
       const overpaid=Math.max(0,Number(receipt.overpaid)||-Number(receipt.due));
       const updated=div("fp-modal-balance",
         el("span","",overpaid?"Переплата":result.refreshError?"Остаток по квитанции":"Осталось выплатить"),
         el("strong","",money(overpaid||Math.max(0,Number(receipt.due)))));
       modal.replaceChildren(div("fp-modal-heading",heading,button("×","fp-close",close)),notice,updated);
       if(result.refreshError)modal.append(el("p","fp-hint","Выплата записана. Обновите отчёт, чтобы сверить текущий остаток."));
       modal.append(div("fp-actions",button("Закрыть","fp-primary",close)));
       modal.scrollTop=0;
     }catch(failure){
       if(dialog.closed)return;
       dialog.busy=false;
       if(failure?.code==="23514"){
         clearIntent(snapshot,intent);intent=null;syncInputs();
         error.textContent=failure.message||"База отклонила выплату. Обновите остаток и проверьте сумму.";
         void reload?.();
       }else{
         syncInputs();
         error.textContent="Подтверждение не получено. Повторная отправка проверит тот же запрос.";
       }
     }
   }
   amount.addEventListener("input",validate);note.addEventListener("input",validate);
   const done=button("Готово","fp-done",()=>{
     document.activeElement?.blur?.();
     confirmButton.focus({preventScroll:true});
   });
   modal.append(amountLabel,methodLabel,noteLabel,div("fp-keyboard-actions",done),
     div("fp-after",el("span","","Остаток после выплаты"),remainder),error,
     div("fp-actions",cancel,confirmButton));
   syncInputs();
   if(intent)error.textContent="Ожидается подтверждение выплаты. Можно повторить тот же запрос.";
   modal.focus({preventScroll:true});
 }
 const historyMonth=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit"});
 const monthLabel=new Intl.DateTimeFormat("ru-RU",{year:"numeric",month:"long",timeZone:"UTC"});
 function payrollMonth(stamp){
   if(!stamp)return "";
   const time=new Date(String(stamp).length===10?stamp+"T12:00:00Z":stamp);
   return Number.isFinite(+time)?historyMonth.format(time):"";
 }
 // A period filters the existing ledger, never the canonical amount payable.
 // Refunded orders are already excluded by the server's accrual projection.
 function payrollPeriod(m,period){
   if(period==="all")return {earned:m.earned,paid:m.paid,base:m.baseEarned??m.earned,travel:m.travelEarned??0};
   const sum=(rows,dateKey,amountKey)=>(rows??[]).reduce((total,row)=>
     payrollMonth(row[dateKey])===period?total+Math.round(row[amountKey]*100):total,0);
   const base=sum(m.accruals,"earnedAt","earned"),travel=sum(m.travelHistory,"occurredAt","delta");
   return {earned:(base+travel)/100,paid:sum(m.payouts,"occurredAt","amount")/100,base:base/100,travel:travel/100};
 }
 function periodSelect(m,state,redraw){
   const current=m.today?.slice(0,7)??payrollMonth(new Date().toISOString());
   const months=[...new Set([current,...(m.managerMonths??[]).map(row=>row.month),...(m.accruals??[]).map(row=>payrollMonth(row.earnedAt)),
     ...(m.travelHistory??[]).map(row=>payrollMonth(row.occurredAt)),
     ...(m.refunds??[]).map(row=>payrollMonth(row.occurredAt)),
     ...(m.payouts??[]).map(row=>payrollMonth(row.occurredAt))].filter(Boolean))].sort().reverse();
   if(state.month!=="all"&&!months.includes(state.month))state.month="all";
   const period=el("select","fp-period fp-summary-period");period.setAttribute("aria-label","Расчётный период");
   for(const value of ["all",...months]){
     const label=value==="all"?"Все периоды":monthLabel.format(new Date(value+"-01T12:00:00Z"));
     const option=el("option","",label);option.value=value;period.append(option);
   }
   period.value=state.month;
   period.addEventListener("change",()=>{state.month=period.value;redraw();});
   const index=months.indexOf(state.month);
   const shift=step=>{const target=months[index+step];if(index>=0&&target){state.month=target;redraw();}};
   const prev=button("‹","fp-period-arrow",()=>shift(1));
   const next=button("›","fp-period-arrow",()=>shift(-1));
   prev.setAttribute("aria-label","Предыдущий месяц");
   next.setAttribute("aria-label","Следующий месяц");
   prev.disabled=index<0||index>=months.length-1;
   next.disabled=index<=0;
   return div("fp-period-header",prev,period,next);
 }
 function cutoverReview(holds){
   const review=el("details","fp-cutover-review");
   review.append(el("summary","","Архив сверки · "+holds.length+" заказов"),
     el("p","fp-hint","Здесь сохранены спорные операции прежней системы. Они не увеличивают доступный остаток зарплаты."));
   const list=el("ul","fp-cutover-list");
   for(const hold of holds){
     const title=hold.reference||(hold.orderNumber!=null?"№"+String(hold.orderNumber).padStart(5,"0"):"Заказ");
     const item=el("li","");
     item.append(el("strong","",title),el("span","",hold.reason));
     if(hold.payrollOnHold) item.append(el("small","","Начисление на сверке "+money(hold.earned)+
       (hold.credited?" · подтверждено выплат "+money(hold.credited):"")+
       (hold.linkedRecorded?" · в старом журнале по заказу "+money(hold.linkedRecorded):"")));
     if(hold.cashOnHold) item.append(el("small","","Получено от клиента "+money(hold.paymentAmount)+" · историческая запись на сверке"));
     list.append(item);
   }
   review.append(list);return review;
 }
 function managerPeriodCard(m,period,periodTotals){
   const month=period==="all"?m.today?.slice(0,7):period;
   const value=m.managerMonths?.find(row=>row.month===month);
   if(!value)return null;
   const progress=el("progress","fp-guarantee-progress");
   progress.max=Math.max(1,value.minimum);progress.value=value.minimum===0?1:Math.max(0,Math.min(value.minimum,value.earned));
   progress.setAttribute("aria-label","Начислено относительно гарантированного минимума");
   const last=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate();
   const firstDate=month+"-"+String(value.firstDay).padStart(2,"0"),lastDate=month+"-"+last;
   // Forecast and payable balance deliberately remain separate. Only hide duplicate
   // display values when they represent the same open, selected month's earnings.
   const forecast=Math.round((value.earned+value.topup)*100)/100;
   const sameMoney=(a,b)=>Math.round(a*100)===Math.round(b*100);
   const minimumIsForecast=value.minimum>0&&sameMoney(forecast,value.minimum);
   const alreadyShown=period!=="all"&&!value.closed&&sameMoney(periodTotals.earned,value.earned);
   const section=el("section","fp-guarantee");
   const forecastHead=div("fp-forecast-head",el("h3","",value.closed?"Итого за месяц":"Ожидаемая зарплата за месяц"),
     el("strong","fp-forecast-value",displayMoney(forecast)));
   section.append(forecastHead);
   if(period==="all")section.append(el("small","fp-forecast-month",monthLabel.format(new Date(month+"-01T12:00:00Z"))));
   if(minimumIsForecast)section.append(el("small","fp-forecast-month","Гарантированный минимум включён в сумму выше"));
   else section.append(div("fp-guarantee-line",el("span","","Гарантированный минимум"),el("strong","",displayMoney(value.minimum))));
   if(!alreadyShown)section.append(div("fp-guarantee-line",el("span","","По заказам с учётом возвратов"),el("strong","",displayMoney(value.earned))));
   if(value.minimum>0){
     const percent=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:1}).format(progress.value/value.minimum*100)+"%";
     progress.setAttribute("aria-valuetext",displayMoney(value.earned)+" по заказам с учётом возвратов из "+displayMoney(value.minimum));
     section.append(div("fp-guarantee-line fp-progress-caption",el("span","","Заработано от минимума"),el("strong","",percent)),progress);
   }
   section.append(div("fp-guarantee-line",el("span","",value.closed?"Начислена доплата":"Ожидаемая доплата"),el("strong","",displayMoney(value.topup))),
     el("p","fp-hint",value.closed?"Месяц закрыт.":"Доплата начисляется при закрытии месяца."));
   const schedule=el("section","fp-payday-card");
   const dateShort=new Intl.DateTimeFormat("ru-RU",{month:"short",day:"numeric",timeZone:"UTC"});
   const row=(date,title,description)=>div("fp-payday-row",
     el("time","fp-payday-date",dateShort.format(new Date(date+"T12:00:00Z"))),
     div("fp-payday-copy",el("strong","",title),el("small","",description)));
   const past=firstDate<m.today, today=firstDate===m.today;
   schedule.append(el("h3","","График выплат"),
     row(firstDate,"Первая выплата",value.closed||past?"Плановая дата прошла":today?"Плановая дата сегодня":"Сумма заранее не определена"),
     row(lastDate,"Окончательный расчёт",value.closed?"Месяц закрыт":lastDate<m.today?"Плановая дата прошла":"Закрытие месяца"),
     el("p","fp-hint","Даты плановые, выплаты подтверждает владелец."));
   return [section,schedule];
 }
 function managerTermsCard(m,state){
   const t=m.managerTerms;
   if(!t)return null;
   const details=el("details","fp-terms-card");
   details.open=Boolean(state.termsOpen);
   details.addEventListener("toggle",()=>{state.termsOpen=details.open;});
   const heading=el("summary","","Как формируется зарплата");
   details.append(heading,
     el("p","fp-hint","Действующие условия. Ранее начисленные суммы не пересчитываются."),
     div("fp-guarantee-line",el("span","","Заказ менее "+displayMoney(t.threshold1)),el("strong","",displayMoney(t.fee1))),
     div("fp-guarantee-line",el("span","","От "+displayMoney(t.threshold1)+" до "+displayMoney(t.threshold2)+" (не включая)"),el("strong","",displayMoney(t.fee2))),
     div("fp-guarantee-line",el("span","","От "+displayMoney(t.threshold2)),el("strong","",displayMoney(t.fee3))),
     el("p","fp-hint","Начисление после выполнения и полной оплаты заказа."));
   return details;
 }
 function v3Payroll(m,owner,state,redraw,getPayroll,writePayout,reload){
   const wrap=el("section","fp-screen fp-v3-payroll");
   const name=m.employeeName||"Рауль";
   const periodControl=periodSelect(m,state,redraw);
   const periodTotals=payrollPeriod(m,state.month);
   const hero=el("section","fp-balance-hero fp-v3-balance");
   hero.append(div("fp-balance-headline",
     el("h2","fp-balance-label",owner?name:"Осталось получить"),
     ...(owner?[el("span","fp-balance-eyebrow","Осталось выплатить")]:[]),
     el("strong","fp-balance-value",displayMoney(m.due)),
     el("small","fp-balance-scope","Баланс за всё время")));
   if(m.overpaid>0){
     const overpayment=el("p","fp-hint fp-travel-overpayment","Переплата "+displayMoney(m.overpaid)+
       ". Учтём в следующих начислениях.");
     hero.append(overpayment);
   }
   if(owner&&m.employeeId){
     const pending=savedIntent(m);
     const actions=el("div","fp-v3-actions");
     if(pending){
       const resume=button("Продолжить выплату","fp-balance-payout",()=>payoutV3(getPayroll(),false,redraw,getPayroll,writePayout,reload));
       resume.disabled=!allowV3Payout(m);actions.append(resume);
     }else{
       const full=button("Выплатить всё","fp-balance-payout",()=>payoutV3(getPayroll(),true,redraw,getPayroll,writePayout,reload));
       const partial=button("Частичная выплата","secondary fp-v3-partial",()=>payoutV3(getPayroll(),false,redraw,getPayroll,writePayout,reload));
       full.disabled=partial.disabled=!canStartV3Payout(m);
       actions.append(full,partial);
     }
     hero.append(actions);
   }
   const summary=div("fp-person-summary",
     div("fp-person-summary-item",el("span","",state.month==="all"?"Начислено за всё время":"Начислено за месяц"),el("strong","",displayMoney(periodTotals.earned))),
     div("fp-person-summary-item",el("span","",state.month==="all"?"Выплачено за всё время":"Выплачено за месяц"),el("strong","",displayMoney(periodTotals.paid))));
   if(m.travelHistory?.length){
     summary.append(
       div("fp-person-summary-item",el("span","","Начислено за промывку"),el("strong","",displayMoney(periodTotals.base))),
       div("fp-person-summary-item",el("span","","Начислено за дорогу"),el("strong","",displayMoney(periodTotals.travel))));
   }
   hero.append(summary);
   wrap.append(periodControl,hero);
   if(m.managerPayroll){
     const cards=managerPeriodCard(m,state.month,periodTotals);if(cards)wrap.append(...cards);
     const terms=managerTermsCard(m,state);if(terms)wrap.append(terms);
   }
   if(m.helperPayroll)wrap.append(div("fp-guarantee",el("h3","","Условия оплаты"),el("strong","fp-forecast-value",displayMoney(m.fee)),el("p","fp-hint","За подтверждённое участие в выполненном и полностью оплаченном заказе.")));
   if(owner&&m.holds?.length)wrap.append(cutoverReview(m.holds));
   wrap.append(div("fp-title-row fp-history-title",el("h3","","История операций")));
   const tabs=el("div","fp-subtabs");
   const views=[["accruals","Начисления"],["payments","Выплаты"]];
   if(m.refunds?.length)views.push(["refunds","Возвраты"]);
   else if(state.view==="refunds")state.view="accruals";
   for(const [key,label] of views){
     const active=state.view===key;
     const tab=button(label,"fp-subtab"+(active?" active":""),()=>{
       if(state.view===key)return;
       state.view=key;redraw();
     });
     tab.setAttribute("aria-pressed",String(active));tabs.append(tab);
   }
   wrap.append(tabs);
   const accruals=state.view==="accruals",refunds=state.view==="refunds";
   const orderTitle=item=>[item.reference,item.title].filter(Boolean).join(" · ")||"Заказ";
   const travelOrders=new Set((m.travelHistory??[]).map(item=>item.orderId));
   const items=accruals?(m.accruals??[]).map(item=>({
     stamp:item.earnedAt,title:item.kind==="minimum"?"Доплата до минимума":item.kind==="refund"?"Возврат · "+orderTitle(item):orderTitle(item),
     detail:item.kind==="minimum"?"Автоматическое закрытие месяца":
       item.kind==="refund"?"Корректировка начисления при возврате":
       m.helperPayroll?"Участие подтверждено, заказ оплачен":
       (travelOrders.has(item.orderId)?"Промывка оплачена клиентом ":"Оплачено клиентом ")+displayMoney(item.actualPaid),
     amount:item.earned
   })).concat((m.travelHistory??[]).map(item=>({
     stamp:item.occurredAt,title:"Дорога · "+(item.reference||window.__rdOrderReference?.code(item.orderNumber)||
       (item.orderNumber==null?"Заказ":"№"+String(item.orderNumber).padStart(5,"0"))),
     detail:item.delta<0?"Корректировка начисления за дорогу":"Доплата за дорогу",
     amount:item.delta,travel:true
   }))):refunds?m.refunds.map(item=>({
     stamp:item.occurredAt,title:orderTitle(item),
     detail:"Возвращено клиенту "+displayMoney(item.amount)+(item.earnedAt?" · Начисление от "+localDate(item.earnedAt):""),
     amount:item.earnedReversed
   })):(m.payouts??[]).map(item=>{
     const method=item.method==="cash"?"Наличные":item.method==="card"?"Карта":"";
     const details=[item.kind==="legacy_on_behalf"?"Учтено по исторической сверке":"",method,
       owner&&item.held>0?"Из исходной выплаты на сверке "+displayMoney(item.held):""].filter(Boolean);
     return {stamp:item.occurredAt,title:item.note||"Выплата зарплаты",
       detail:details.join(" · ")||"Способ не указан",amount:item.amount};
   });
   const rows=items.map(item=>({...item,month:payrollMonth(item.stamp)}));
   const heading=accruals?"Начисления по заказам":refunds?"Возвраты и вычет начислений":"История выплат";
   wrap.append(div("fp-title-row",el("h3","",heading)));
   const selected=rows.filter(row=>state.month==="all"||row.month===state.month)
     .sort((a,b)=>String(b.stamp??"").localeCompare(String(a.stamp??"")));
   if(!selected.length){
     const empty=el("section","fp-empty-history");
     empty.append(el("strong","",accruals?"Начислений пока нет":refunds?"Возвратов пока нет":"Выплат пока нет"),
       el("p","fp-hint","Записей за выбранный период нет."));
     wrap.append(empty);
   }
   else {
     const ledger=el("div","fp-ledger");
     for(const row of selected){
       const positive=accruals&&row.amount>=0;
       const amount=row.amount==null?"—":(Number(row.amount)===0?"":positive?"+":"−")+displayMoney(Math.abs(row.amount));
       ledger.append(div("fp-ledger-row"+(row.travel?" fp-travel-row":""),
         div("fp-ledger-description",el("strong","",row.title),
           div("fp-ledger-meta",el("span","fp-date",localDate(row.stamp)),el("small",""," · "+row.detail))),
         el("strong",positive?"fp-positive":"fp-negative",amount)));
     }
     wrap.append(ledger);
   }
   return wrap;
 }
 function mount(root,{onBack,master=false,embedded=false,getPayroll=payroll,initialMonth="all",
   writePayout=intent=>window.__rdMoneyUi?.payrollPayout?.(intent),reload=()=>window.__rdMoneyUi?.reloadPayroll?.()}){
     const v3State={view:"accruals",month:initialMonth,termsOpen:false};
     const status=el("p","fp-status-text"),content=el("div","");
     const retry=button("Повторить","secondary fp-retry",()=>void reload?.());
     const state=div("fp-data-status",status,retry);
     const children=[state,content];
     if(!embedded){
       const back=button("Назад","fp-link fp-report-back",()=>onBack?.());
       back.setAttribute("aria-label","Назад к отчётам");
       const heading=el("header","fp-report-head");
       heading.append(back,el("h2","fp-report-title","Зарплата"));
       children.unshift(heading);
     }
     root.replaceChildren(...children);
     let rendered=null;
     const redraw=()=>{
       const m=getPayroll();
       const allowed=Boolean(m&&(m.active&&m.employeeId||m.loading||m.error));
       const stale=isStale(m);
       const warning=m?.error||m?.refreshError;
       const message=!allowed?(master?"Данные зарплаты для этого мастера не подключены.":
         "Зарплата доступна только владельцу."):
         m.error?"Финансовые данные недоступны. "+m.error:
         !isReady(m)?"Загружаем данные зарплаты…":
         stale?"Показаны последние расчёты зарплаты. Обновите их перед выплатой."+ (warning?" "+warning:""):"";
       state.hidden=!message;retry.hidden=!(allowed&&(m.error||stale));
       if(status.textContent!==message)status.textContent=message;
       status.setAttribute("role",warning?"alert":"status");
       if(!allowed||!isReady(m)){
         if(content.firstChild)content.replaceChildren();
         rendered=null;
         return;
       }
       const version=m.revision??JSON.stringify(m);
       const pending=!master?savedIntent(m):null;
       const key=JSON.stringify([version,m.employeeId,v3State.view,v3State.month,pending?.requestId]);
       if(rendered===key){
         if(!master){
           const disabled=pending?!allowV3Payout(m):!canStartV3Payout(m);
           for(const control of content.querySelectorAll?.(".fp-v3-actions button")??[])control.disabled=disabled;
         }
         return;
       }
       rendered=key;
       content.replaceChildren(v3Payroll(m,!master,v3State,redraw,getPayroll,writePayout,reload));
     };
     redraw();
     return {render:redraw};
 }
 function mountManager(root,{employeeId,owner=false,load,writePayout,onPayout,getScope=()=>null}){
   const status=el("p","fp-status-text","Загружаем зарплату…");status.setAttribute("role","status");
   const retry=button("Обновить","secondary fp-retry",refresh);
   const reportRoot=div("fp-master-payroll");
   root.replaceChildren(div("fp-data-status fp-manager-refresh",status,retry),reportRoot);
   const scope=getScope();let disposed=false,controller=null,model=null,report=null;
   const valid=()=>!disposed&&scope===getScope();
   async function refresh(){
     if(!valid()||controller)return;
     const c=new AbortController();controller=c;retry.disabled=true;
     const timer=setTimeout(()=>c.abort(),8000);
     if(model){model={...model,stale:true};report?.render();}
     status.parentElement?.classList.remove("fp-refresh-success");
     status.textContent="Загружаем зарплату…";
     try{
       const result=await load(employeeId,c.signal);
       if(!valid()||controller!==c)return;
       model=result;
       if(!model.configured){
         report=null;reportRoot.replaceChildren(el("p","fp-hint","Условия оплаты ещё не настроены владельцем."));
       }else{
         if(!report)report=mount(reportRoot,{master:!owner,embedded:true,initialMonth:model.today.slice(0,7),
           getPayroll:()=>model,writePayout:async intent=>{
             if(!valid()||!owner)throw Error("Сеанс изменился.");
             const receipt=await writePayout(intent);
             if(valid()){await refresh();onPayout?.();}
             return receipt;
           },reload:refresh});
         else report.render();
       }
       status.textContent="Данные обновлены";status.parentElement?.classList.add("fp-refresh-success");
     }catch(error){
       if(!valid()||controller!==c)return;
       if(model?.configured){model={...model,stale:true,refreshError:"Не удалось обновить зарплату."};report?.render();}
       else reportRoot.replaceChildren();
       status.textContent="Не удалось загрузить зарплату. Повторите запрос.";
     }finally{clearTimeout(timer);if(controller===c){controller=null;retry.disabled=false;}}
   }
   void refresh();
   return {render:()=>report?.render(),refresh,dispose(){disposed=true;controller?.abort();model=null;report=null;root.replaceChildren();}};
 }
 function mountManagerSettings(root,{employeeId,load,save,valid=()=>true}){
   const card=div("fp-manager-settings");
   const status=el("p","fp-status-text","Загружаем условия оплаты…");status.setAttribute("role","status");
   const form=el("form","fp-manager-form");form.hidden=true;
   const fields=[["threshold1","Первый порог заказа, ₽"],["threshold2","Второй порог заказа, ₽"],
     ["fee1","Вознаграждение ниже первого порога, ₽"],["fee2","Вознаграждение между порогами, ₽"],
     ["fee3","Вознаграждение от второго порога, ₽"],["minimum","Гарантированный минимум, ₽"],["first_day","Первый день выплаты"]];
   const inputs=new Map();
   for(const [key,label] of fields){
     const row=el("label","fp-label",label),input=el("input","fp-input");
     input.type="number";input.min=key.startsWith("threshold")||key==="first_day"?"1":"0";
     input.max=key==="first_day"?"28":"10000000";input.step=key==="first_day"?"1":"0.01";input.required=true;
     input.setAttribute("aria-label",label);row.append(input);form.append(row);inputs.set(key,input);
   }
   form.append(el("p","fp-hint","Вторая выплата — последний день месяца. Новые ставки действуют на будущие оплаты; минимум и дата первой выплаты — со следующего месяца, кроме первого подключения."));
   const submit=el("button","fp-primary","Сохранить условия");submit.type="submit";form.append(submit);
   const retry=button("Повторить загрузку","secondary",read);retry.hidden=true;
   card.append(status,form,retry);root.append(card);
   let revision=0,intent=null,busy=false;
   const active=()=>valid()&&card.isConnected;
   function apply(model){
     revision=model.managerTerms.revision;
     for(const [key,input] of inputs)input.value=String(model.managerTerms[key]);
     form.hidden=false;status.textContent=model.configured?"Условия оплаты менеджера":"Настройте условия оплаты менеджера";
   }
   async function read(){
     if(busy||!active())return;busy=true;retry.hidden=true;
     try{const model=await load(employeeId);if(active())apply(model);}
     catch{if(active()){status.textContent="Не удалось загрузить условия.";retry.hidden=false;}}
     finally{busy=false;}
   }
   form.addEventListener("submit",async event=>{
     event.preventDefault();if(busy||!active())return;
     if(!intent){
       const values=Object.fromEntries([...inputs].map(([key,input])=>[key,Number(input.value)]));
       if(values.threshold2<=values.threshold1){status.textContent="Второй порог должен быть больше первого.";return;}
       if(!window.confirm("Сохранить новые условия оплаты? Уже начисленные суммы не изменятся."))return;
       intent={revision,values,requestId:window.crypto.randomUUID()};
     }
     busy=true;submit.disabled=true;for(const input of inputs.values())input.disabled=true;
     status.textContent="Сохраняем условия…";
     try{
       const model=await save(employeeId,intent);
       if(active()){intent=null;apply(model);status.textContent="Условия сохранены.";}
     }catch(error){
       if(active()){
         if(["22023","23514","40001","42501"].includes(error?.code)){
           intent=null;status.textContent="Настройки отклонены. Проверьте значения или откройте карточку заново.";
         }else status.textContent="Ответ не получен. Повторите тот же запрос.";
       }
     }finally{busy=false;submit.disabled=false;submit.textContent=intent?"Повторить сохранение":"Сохранить условия";
       for(const input of inputs.values())input.disabled=Boolean(intent);}
   });
   // The staff panel may be constructed before it is attached.
   Promise.resolve().then(read);
 }

 // Owner overview uses the same server-backed ledgers and payout dialog as employee detail.
 // A selected month filters movements, never the canonical, all-time payable balance.
 function mountOwnerOverview(root,{loadTeam,loadManager,writeManager,loadHelper,writeHelper,openEmployee,getScope,getActor,
   getMaster=payroll,writeMaster=intent=>window.__rdMoneyUi?.payrollPayout?.(intent),
   refreshMaster=()=>window.__rdMoneyUi?.reloadPayroll?.()}){
   const scope=getScope(), valid=()=>!disposed&&scope===getScope();
   let disposed=false,controller=null,roster=null,managerModels=new Map(),failed=new Set(),
     rosterError=false,busy=false,employeeFilter="all",month=payrollMonth(new Date().toISOString()),
     rendered=null;
   const content=div("fp-owner-content fp-v3-payroll"), status=el("p","fp-status-text");
   status.setAttribute("role","status");
   const retry=button("Обновить","fp-owner-refresh secondary",()=>void refresh(true));
   const header=div("fp-owner-heading",el("h2","","Зарплата сотрудников"),retry);
   const indicator=div("fp-data-status",status);
   indicator.hidden=true;
   root.replaceChildren(header,indicator,content);
   const cents=n=>Math.round(Number(n)*100);
   const sum=(rows,get)=>rows.reduce((total,row)=>total+cents(get(row)),0)/100;
   const nameOf=member=>member.full_name?.trim()||member.master_name?.trim()||
     (member.role==="master"?"Мастер":member.role==="helper"?"Помощник":"Менеджер");
   const members=()=>roster??[];
   function modelFor(member){
     if(!valid())return null;
     if(member.role==="manager"||member.role==="helper"){
       const m=managerModels.get(member.user_id);
       return m?.employeeId===member.user_id?m:null;
     }
     const m=getMaster();
     return m?.active&&m.employeeId===member.user_id&&m.actorId===getActor()
       ?{...m,employeeName:nameOf(member),canPay:m.canPay&&member.active===true}:null;
   }
   function nextDate(m){
     const day=m?.today;
     const row=m?.managerMonths?.find(x=>x.month===day?.slice(0,7));
     if(!day||!row)return "";
     const prefix=day.slice(0,7),last=new Date(Date.UTC(+prefix.slice(0,4),+prefix.slice(5,7),0)).getUTCDate();
     const first=prefix+"-"+String(row.firstDay).padStart(2,"0");
     return day<=first?first:prefix+"-"+last;
   }
   const ready=m=>Boolean(m?.active&&isReady(m)&&!isStale(m)&&[m.earned,m.paid,m.due].every(Number.isFinite));
   function picker(label,options,value,change){
     const input=el("select","fp-owner-filter");
     input.setAttribute("aria-label",label);
     for(const [key,title] of options){const option=el("option","",title);option.value=key;input.append(option);}
     input.value=value;
     input.addEventListener("change",()=>{change(input.value);draw(true);content.querySelectorAll("select").forEach(control=>{if(control.getAttribute("aria-label")===label)control.focus({preventScroll:true});});});
     return input;
   }
   function draw(force=false){
     if(!valid())return;
     const all=members().map(member=>({member,model:modelFor(member)}));
     const key=JSON.stringify([busy,rosterError,employeeFilter,month,all,[...failed]]);
     if(!force&&rendered===key)return;
     rendered=key;retry.disabled=busy;
     const warning=rosterError?"Не удалось обновить список сотрудников. Повторите запрос.":
       busy?"Обновляем начисления и выплаты…":failed.size?"Не все расчёты доступны. Неизвестные суммы не включены в итог.":"";
     indicator.hidden=!warning;status.textContent=warning;
     if(roster===null){content.replaceChildren();return;}
     const months=[...new Set([payrollMonth(new Date().toISOString()),...all.flatMap(({model:m})=>[
       ...(m?.managerMonths??[]).map(row=>row.month),...(m?.accruals??[]).map(row=>payrollMonth(row.earnedAt)),
       ...(m?.travelHistory??[]).map(row=>payrollMonth(row.occurredAt)),...(m?.payouts??[]).map(row=>payrollMonth(row.occurredAt))
     ])].filter(Boolean))].sort().reverse();
     if(!months.includes(month)&&month!=="all")month=months[0];
     if(employeeFilter!=="all"&&!all.some(({member})=>member.user_id===employeeFilter))employeeFilter="all";
     const selected=all.filter(({member})=>employeeFilter==="all"||member.user_id===employeeFilter);
     const verified=selected.filter(({model})=>ready(model));
     const complete=!busy&&!rosterError&&selected.every(({model:m})=>ready(m));
     const totals=verified.map(({model})=>payrollPeriod(model,month));
     const showTotal=!busy&&!rosterError&&(verified.length>0||complete);
     const total=get=>showTotal?money(get()):"—";
     const filters=div("fp-owner-filters",
       picker("Сотрудник",[["all","Все сотрудники"],...all.map(({member})=>[member.user_id,nameOf(member)])],employeeFilter,v=>employeeFilter=v),
       picker("Расчётный период",[["all","Все периоды"],...months.map(value=>[value,monthLabel.format(new Date(value+"-01T12:00:00Z"))])],month,v=>month=v));
     const hero=el("section","fp-balance-hero fp-v3-balance fp-owner-total");
     hero.append(div("fp-balance-headline",el("span","fp-balance-eyebrow",
       complete?"Общая задолженность по зарплате":"Задолженность по доступным расчётам"),
       el("strong","fp-balance-value",total(()=>sum(verified,({model})=>model.due))),
       el("small","fp-balance-scope","За всё время · без ожидаемых доплат")),
       div("fp-person-summary",div("fp-person-summary-item",el("span","","Начислено за период"),
         el("strong","",total(()=>sum(totals,row=>row.earned)))),
       div("fp-person-summary-item",el("span","","Выплачено за период"),el("strong","",total(()=>sum(totals,row=>row.paid))))));
     if(!complete&&!busy)hero.append(el("p","fp-hint","Итог неполный: расчёт доступен не для всех выбранных сотрудников."));
     const cards=el("section","fp-owner-cards");
     cards.append(el("h3","","Сотрудники"));
     for(const {member,model:m} of selected){
       const name=nameOf(member), confirmed=ready(m)&&!busy&&!rosterError, pending=m&&savedIntent(m);
       const balance=confirmed?money(m.due):m?.configured===false?"Не настроено":"—";
       const card=el("article","fp-owner-employee");
       const role=(member.role==="master"?"Мастер":member.role==="helper"?"Помощник":"Менеджер")+(member.active===false?" · Неактивен":"");
       card.append(div("fp-owner-person",el("span","fp-owner-avatar",name.charAt(0).toUpperCase()),
         div("fp-owner-name",el("strong","",name),el("small","",role)),
         div("fp-owner-due",el("small","","К выплате"),el("strong","",balance))));
       if(confirmed){
         const t=payrollPeriod(m,month);
         card.append(div("fp-owner-period",div("",el("small","","Начислено за период"),el("strong","",money(t.earned))),
           div("",el("small","","Выплачено за период"),el("strong","",money(t.paid)))));
       }
       if(m?.configured===false)card.append(el("p","fp-hint","Настройте условия оплаты в карточке сотрудника."));
       else if(!confirmed)card.append(el("p","fp-hint",busy?"Обновляем расчёт…":"Расчёт недоступен. Откройте подробности или обновите данные."));
       if(member.role==="manager"&&member.active&&confirmed){
         const date=nextDate(m);
         if(date)card.append(el("p","fp-payday-note",date===m.today?"Сегодня плановая выплата · "+localDate(date):
           "Ближайшая плановая выплата — "+localDate(date)));
       }
       const details=button("Подробнее","secondary",()=>{if(valid())openEmployee(member.user_id);});
       details.disabled=!window.__rdStaffPayroll?.isEmployeeId(member.user_id);
       const pay=button(pending?"Продолжить выплату":"Выплатить","fp-balance-payout",()=>{
         const current=modelFor(member);
         if(!valid()||busy||rosterError||!current)return;
         if(!(savedIntent(current)?allowV3Payout(current):canStartV3Payout(current)))return;
         const getCurrent=()=>valid()&&!busy&&!rosterError?modelFor(member):null;
         const write=async intent=>{
           if(!valid()||intent.employeeId!==member.user_id)throw Error("Сеанс изменился.");
           const receipt=await (member.role==="manager"?writeManager(intent):member.role==="helper"?writeHelper(intent):writeMaster(intent));
           if(valid())void refresh(true);
           return receipt;
         };
         payoutV3(current,true,()=>draw(true),getCurrent,write,()=>refresh(true));
       });
       pay.disabled=busy||rosterError||!m||(pending?!allowV3Payout(m):!canStartV3Payout(m));
       card.append(div("fp-owner-actions",details,pay));cards.append(card);
     }
     if(!selected.length)cards.append(el("p","fp-hint","Нет подключённых сотрудников."));
     const history=el("section","fp-owner-history");
     history.append(el("h3","","Общая история выплат"));
     const entries=verified.flatMap(({member,model})=>(model.payouts??[]).filter(row=>month==="all"||payrollMonth(row.occurredAt)===month)
       .map(row=>({...row,employee:nameOf(member)}))).sort((a,b)=>String(b.occurredAt).localeCompare(String(a.occurredAt)));
     if(entries.length){
       const ledger=el("div","fp-ledger");
       for(const entry of entries){
         const method=entry.method==="cash"?"Наличные":entry.method==="card"?"Карта":"Способ не указан";
         ledger.append(div("fp-ledger-row",el("span","fp-date",localDate(entry.occurredAt)),
           div("fp-ledger-description",el("strong","",entry.employee),el("small","",method+" · "+(entry.note||"Выплата зарплаты"))),
           el("strong","fp-negative","−"+money(entry.amount))));
       }
       history.append(ledger);
     }else history.append(el("p","fp-hint",complete?"Выплат за выбранный период нет.":"Нет подтверждённых записей за выбранный период."));
     if(!complete)history.append(el("p","fp-hint","Показаны только доступные подтверждённые записи."));
     content.replaceChildren(filters,hero,cards,history);
   }
   async function refresh(withMaster=false){
     if(!valid()||controller)return;
     const c=new AbortController();controller=c;busy=true;rosterError=false;draw();
     const timer=setTimeout(()=>c.abort(),12000);
     const masterTask=withMaster?Promise.resolve().then(refreshMaster).catch(()=>{}):Promise.resolve();
     try{
       const rows=await loadTeam();
       if(!valid()||controller!==c)return;
       if(c.signal.aborted||!Array.isArray(rows))throw Error("Нет списка сотрудников.");
       const ids=new Set();
       roster=rows.filter(row=>row.kind!=="invitation"&&["manager","master","helper"].includes(row.role)&&
         typeof row.user_id==="string"&&(row.active===true||row.activated_at||["blocked","archived"].includes(row.status))&&
         !ids.has(row.user_id)&&ids.add(row.user_id));
       const managers=roster.filter(row=>row.role==="manager"||row.role==="helper");
       const result=await Promise.allSettled(managers.map(async row=>
         [row.user_id,await (row.role==="helper"?loadHelper:loadManager)(row.user_id,c.signal)]));
       if(!valid()||controller!==c)return;
       managerModels=new Map();failed=new Set();
       result.forEach((value,i)=>{if(value.status==="fulfilled")managerModels.set(...value.value);else failed.add(managers[i].user_id);});
       await masterTask;
     }catch{
       if(valid()&&controller===c){rosterError=true;managerModels=new Map();}
     }finally{
       clearTimeout(timer);
       if(controller===c){controller=null;busy=false;draw(true);}
     }
   }
   const interval=setInterval(()=>{if(valid()&&!document.hidden)void refresh(true);},60000);
   void refresh();
   return {render:draw,refresh:()=>refresh(true),dispose(){
     disposed=true;controller?.abort();clearInterval(interval);roster=null;managerModels.clear();root.replaceChildren();
   }};
 }
 function mountStaff(root,{employeeId,load,mountManager:mountManagerReport,mountHelper:mountHelperReport,onBack}){
   const status=el("p","fp-status-text");
   status.setAttribute("role","status");
   const retry=button("Повторить","secondary fp-retry",start);
   const indicator=div("fp-data-status",status,retry);
   const content=div("");
   const back=onBack?button("‹ Все сотрудники","fp-link fp-payroll-back",onBack):null;
   root.replaceChildren(...(back?[back]:[]),indicator,content);
   let report=null,request=null,disposed=false;
   function start(){
     if(request||disposed)return;
     const controller=new AbortController();
     request=controller;
     status.textContent="Загружаем зарплату сотрудника…";
     retry.hidden=true;
     const deadline=setTimeout(()=>controller.abort(),8000);
     void Promise.resolve().then(()=>load(employeeId,controller.signal)).then(info=>{
       if(disposed||request!==controller)return;
       indicator.hidden=true;
       if(info.employeeRole==="helper"&&mountHelperReport){
         report=mountHelperReport(content,employeeId);
       }else if(info.employeeRole==="manager"&&mountManagerReport){
         report=mountManagerReport(content,employeeId);
       }else if(info.terms){
         report=mount(content,{embedded:true,getPayroll(){
           const current=payroll();
           if(!current?.employeeId&&current&&(current.loading||current.error||!isReady(current)))
             return {loading:!current.error,error:current.error,ready:false};
           if(current?.employeeId!==info.employeeId)
             return {error:"Расчёт для этого сотрудника недоступен. Обновите финансовые данные.",ready:false};
           return {...current,employeeName:info.employeeName,canPay:current.canPay&&info.activeMaster};
         }});
       }else{
         const history=el("section","fp-screen");
         history.append(el("h2","fp-balance-label",info.employeeName),
           el("p","fp-hint",window.__rdStaffPayroll.formatTerms(info.terms)),
           el("h3","","История выплат"));
         const ledger=el("div","fp-ledger");
         for(const payout of info.payouts){
           const label=payout.method==="cash"?"Наличные":payout.method==="card"?"Карта":"Способ не указан";
           const detail=(payout.voidedAt?"Отменена "+localDate(payout.voidedAt)+" · ":"")+label;
           ledger.append(div("fp-ledger-row",el("span","fp-date",localDate(payout.occurredAt)),
             div("fp-ledger-description",el("strong","",payout.note||"Выплата зарплаты"),el("small","",detail)),
             el("strong",payout.voidedAt?"":"fp-negative",money(payout.amount))));
         }
         history.append(info.payouts.length?ledger:el("p","fp-hint","В CRM нет записей о выплатах сотруднику."));
         content.replaceChildren(history);
       }
     }).catch(()=>{
       if(disposed||request!==controller)return;
       indicator.hidden=false;
       status.textContent="Не удалось загрузить зарплату сотрудника. Проверьте подключение и повторите.";
       retry.hidden=false;
     }).finally(()=>{
       clearTimeout(deadline);
       if(request===controller)request=null;
     });
   }
   start();
   return {render:()=>report?.render(),dispose(){disposed=true;request?.abort();report?.dispose?.();}};
 }
 window.__rdPayrollReport={mount,mountStaff,mountManager,mountManagerSettings,mountOwnerOverview};
 window.__rdClosePayrollDialog=()=>resetPayoutDialog?.();
 window.__rdResetPayrollUi=()=>{
   resetPayoutDialog?.();
   localIntent=null;
   $("rdSalaryReport")?.replaceChildren();
 };
 window.__rdOwnerPayrollUpdated?.();
 if(typeof window.dispatchEvent==="function"&&typeof Event==="function")window.dispatchEvent(new Event("rd:helper-payroll-ready"));
})();
