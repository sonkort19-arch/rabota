/* Работа — зарплата из общего финансового снимка. */
"use strict";
(()=>{
 let resetPayoutDialog=null,localIntent=null;
 const $=id=>document.getElementById(id);
 const el=(tag,cls="",txt)=>{const n=document.createElement(tag);n.className=cls;if(txt!==undefined)n.textContent=String(txt);return n};
 const div=(cls,...children)=>{const n=el("div",cls);n.append(...children);return n};
 const button=(label,cls,fn)=>{const n=el("button",cls,label);n.type="button";n.addEventListener("click",fn);return n};
 const preciseMoney=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
 const wholeMoney=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:0});
 const money=n=>preciseMoney.format(Number(n)||0)+" ₽";
 const displayMoney=n=>Number.isInteger(Number(n))?wholeMoney.format(Number(n))+" ₽":money(n);
 const dateFormat=timeZone=>new Intl.DateTimeFormat("ru-RU",{timeZone,day:"2-digit",month:"2-digit",year:"numeric"});
 const calendarDate=dateFormat("UTC"),moscowDate=dateFormat("Europe/Moscow");
 const localDate=s=>{if(!s)return "—";const d=new Date(String(s).length===10?s+"T12:00:00Z":s);
   return Number.isFinite(d.getTime())?(String(s).length===10?calendarDate:moscowDate).format(d):String(s)};
 const isPreview=()=>/^rabota-(?:git-[a-z0-9-]+-|[a-z0-9]{7,}-)sonkort19-6069s-projects\.vercel\.app$/i.test(String(window.location?.hostname||""));
 const isReady=m=>m?.ready ?? Boolean(m&&!m.loading&&!m.error);
 const isStale=m=>Boolean(m?.stale||m?.refreshError);
 const canPayout=m=>isReady(m)&&!isStale(m);
 const payroll=employeeId=>window.__rdMoneyUi?.payroll?.({employeeId});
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
   const close=force=>{
     if((dialog.busy&&force!==true)||dialog.closed)return;
     dialog.closed=true;
     if(modal.contains(document.activeElement))document.activeElement.blur?.();
     document.removeEventListener("keydown",onEscape);
     backdrop.remove();
     if(force!==true&&previous?.isConnected)previous.focus({preventScroll:true});
     if(resetPayoutDialog===reset)resetPayoutDialog=null;
     if(force!==true)onClose?.();
   };
   const reset=()=>close(true);
   resetPayoutDialog=reset;
   const onEscape=event=>{if(event.key==="Escape")close()};
   document.addEventListener("keydown",onEscape);
   backdrop.addEventListener("click",event=>{if(event.target===backdrop)close()});
   backdrop.append(modal);document.body.append(backdrop);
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
         const previousLimit=limit;
         limit=latest;balance.textContent=money(current.due);
         if(full&&latest>0&&cents===previousLimit)amount.value=Number(current.due).toFixed(2).replace(".",",");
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
 const monthName=new Intl.DateTimeFormat("ru-RU",{month:"long",timeZone:"UTC"});
 function monthLabel(value){
   const name=monthName.format(new Date(value+"-01T12:00:00Z"));
   return name[0].toUpperCase()+name.slice(1)+" "+value.slice(0,4);
 }
 function icon(name){
   const node=el("span","fp-icon");
   node.setAttribute("aria-hidden","true");
   if(window.__rdWorkspaceIcon)node.append(window.__rdWorkspaceIcon(name));
   return node;
 }
 function payrollMonth(stamp){
   if(!stamp)return "";
   const time=new Date(String(stamp).length===10?stamp+"T12:00:00Z":stamp);
   return Number.isFinite(+time)?historyMonth.format(time):"";
 }
 // The period selector, totals and history share each record's Moscow month.
 const rowMonths=new WeakMap();
 function rowMonth(row,dateKey){
   const stamp=row[dateKey],cached=rowMonths.get(row);
   if(cached&&cached.stamp===stamp)return cached.month;
   const month=payrollMonth(stamp);
   rowMonths.set(row,{stamp,month});
   return month;
 }
 const historyPageSize=50,historyPages=new WeakMap();
 function appendHistory(parent,entries,renderRow,view,filter){
   // Preserve the expanded list during a background refresh of the same view.
   const previous=historyPages.get(view);
   if(previous?.filter!==filter)historyPages.delete(view);
   const ledger=div("fp-ledger");
   let shown=0;
   function appendUntil(limit){
     const first=shown;
     while(shown<Math.min(limit,entries.length))ledger.append(renderRow(entries[shown++]));
     if(first){
       const next=ledger.children[first];
       next.tabIndex=-1;
       next.focus({preventScroll:true});
     }
   }
   appendUntil(historyPages.get(view)?.limit??historyPageSize);
   parent.append(ledger);
   if(shown===entries.length)return;
   const more=button("Показать ещё","fp-link fp-history-more",()=>{
     appendUntil(shown+historyPageSize);
     historyPages.set(view,{filter,limit:shown});
     if(shown===entries.length)more.remove();
   });
   parent.append(more);
 }
 // A payment from the customer can settle payroll directly. A later
 // reversal belongs to its own posting month and never rewrites a payout.
 function payoutHistory(m){
   const issued=m.payouts??[];
   const history=m.opening?[{...m.opening,opening:true,settlement:"Учтено до запуска кассы"},...issued]:issued;
   if(m.managerPayroll||m.helperPayroll)return history;
   const retained=m.heldEvents??[...(m.accruals??[]),...(m.refunds??[])]
     .filter(item=>item.held>0&&item.earnedAt)
     .map(item=>({...item,occurredAt:item.earnedAt,amount:item.held}));
   return [...history,
     ...retained.map(item=>({...item,settlement:item.amount<0?"Уменьшение выплаты из заказа":"Получено из заказа"})),
     ...(m.payrollReallocations??[]).map(item=>({...item,amount:-item.amount,
       settlement:item.amount>0?"Перенесено во взаиморасчёты":"Отмена переноса во взаиморасчёты"}))];
 }
 // A period filters the existing ledger, never the canonical amount payable.
 // Refunded orders are already excluded by the server's accrual projection.
 function payrollPeriod(m,period){
   if(period==="all")return {earned:m.earned,paid:m.paid,base:m.baseEarned??m.earned,travel:m.travelEarned??0};
   const sum=(rows,dateKey,amountKey)=>(rows??[]).reduce((total,row)=>
     rowMonth(row,dateKey)===period?total+Math.round(row[amountKey]*100):total,0);
   const base=sum(m.accruals,"earnedAt","earned"),travel=sum(m.travelHistory,"occurredAt","delta");
   return {earned:(base+travel)/100,paid:sum(payoutHistory(m),"occurredAt","amount")/100,base:base/100,travel:travel/100};
 }
 function periodOptions(models,current){
   const months=new Set([current]);
   for(const m of models){
     if(m?.opening)months.add(rowMonth(m.opening,"occurredAt"));
     for(const row of m?.managerMonths??[])months.add(row.month);
     for(const row of m?.accruals??[])months.add(rowMonth(row,"earnedAt"));
     for(const rows of [m?.travelHistory,m?.refunds,m?.payouts,m?.heldEvents,m?.payrollReallocations]){
       for(const row of rows??[])months.add(rowMonth(row,"occurredAt"));
     }
   }
   months.delete("");
   // Include quiet months even for a new employee, plus every historical ledger month.
   const date=new Date(current+"-01T12:00:00Z");
   for(let i=1;i<12;i++){
     date.setUTCMonth(date.getUTCMonth()-1);
     months.add(date.toISOString().slice(0,7));
   }
   return [["all","Все периоды"],...[...months].sort().reverse().map(key=>[key,monthLabel(key)])];
 }
 function periodSelect(options,value,change){
   const period=el("select","fp-period fp-summary-period");
   period.setAttribute("aria-label","Расчётный период");
   for(const [key,label] of options){
     const option=el("option","",label);option.value=key;period.append(option);
   }
   period.value=value;
   period.addEventListener("change",()=>change(period.value));
   const label=el("label","fp-period-header");
   label.append(icon("calendar"),el("span","","Период"),period,icon("chevron"));
   return label;
 }
 function periodSummary(earned,paid){
   const card=(glyph,label,amount)=>div("fp-person-summary-item",
     div("fp-summary-label",icon(glyph),el("span","",label)),el("strong","",amount));
   return div("fp-person-summary",card("layers","Начислено",earned),card("finance","Выплачено",paid));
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
 function managerPeriodCard(m,period){
   const value=m.managerMonths?.find(row=>row.month===period);
   if(value?.fixed!=null){
     const section=el("section","fp-guarantee");
     section.append(div("fp-forecast-head",icon("growth"),el("h3","","Оплата с "+localDate(value.workFrom)),
       el("strong","fp-forecast-value",displayMoney(value.fixed))),
       el("p","fp-hint","За первый месяц согласована фиксированная сумма. Начисления за заказы уже входят в неё."));
     return section;
   }
   if(value?.guarantee!=null){
     const section=el("section","fp-guarantee");
     const detail=(label,amount)=>div("fp-forecast-detail",el("span","",label),el("strong","",displayMoney(amount)));
     section.append(div("fp-forecast-head",icon("growth"),el("h3","","Начислено за месяц"),
       el("strong","fp-forecast-value",displayMoney(Math.round((value.earned+value.topup)*100)/100))),
       div("fp-forecast-details",detail("Бонусы",value.earned),detail("Доплата до гарантии",value.topup)),
       el("p","fp-hint","Гарантия "+displayMoney(value.guarantee)+(value.unpaid?" · Дней без оплаты "+value.unpaid:"")));
     return section;
   }
   if(!value||value.minimum<=0)return null;
   const progress=el("progress","fp-guarantee-progress");
   progress.max=value.minimum;
   progress.value=Math.max(0,Math.min(value.minimum,value.earned));
   progress.setAttribute("aria-label","Начислено относительно гарантированного минимума");
   progress.setAttribute("aria-valuetext",displayMoney(value.earned)+" из "+displayMoney(value.minimum));
   const percent=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:1}).format(progress.value/value.minimum*100)+"%";
   const forecast=Math.round((value.earned+value.topup)*100)/100;
   const section=el("section","fp-guarantee");
   const detail=(label,amount)=>div("fp-forecast-detail",el("span","",label),el("strong","",displayMoney(amount)));
   section.append(div("fp-forecast-head",icon("growth"),el("h3","",value.closed?"Итого за месяц":"Ожидаемая зарплата"),
       el("strong","fp-forecast-value",displayMoney(forecast))),
     div("fp-progress-caption",progress,el("strong","",percent)),
     div("fp-forecast-details",forecast>value.minimum?detail("Минимум",value.minimum):detail("Заработано",value.earned),
       detail(value.closed?"Начислена доплата":"Доплата",value.topup)));
   return section;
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
     div("fp-guarantee-line",el("span","","Промывка менее "+displayMoney(t.threshold1)),el("strong","",displayMoney(t.fee1))),
     div("fp-guarantee-line",el("span","","От "+displayMoney(t.threshold1)+" до "+displayMoney(t.threshold2)+" (не включая)"),el("strong","",displayMoney(t.fee2))),
     div("fp-guarantee-line",el("span","","От "+displayMoney(t.threshold2)),el("strong","",displayMoney(t.fee3))),
     el("p","fp-hint","За платную диагностику начисляется фиксированная сумма. Бесплатная диагностика и дорога не оплачиваются менеджеру."),
     el("p","fp-hint","Начисление после выполнения и полной оплаты заказа."));
   return details;
 }
 function balanceHero(amount,owner=false,name){
   const hero=el("section","fp-balance-hero fp-v3-balance");
   hero.setAttribute("aria-label","Баланс к выплате за всё время");
   const headline=div("fp-balance-headline");
   if(owner)headline.append(el("h2","fp-balance-name",name));
   headline.append(el(owner?"span":"h2","fp-balance-label","Баланс к выплате"),
     amount==null?el("span","fp-balance-placeholder"):el("strong","fp-balance-value",displayMoney(amount)));
   hero.append(headline);
   return hero;
 }
 function loadingPayroll(){
   const shell=el("section","fp-screen fp-v3-payroll fp-loading");
   shell.setAttribute("role","status");
   shell.setAttribute("aria-label","Загружаем зарплату");
   const period=div("fp-period-header",icon("calendar"),el("span","","Период"),div("fp-period-placeholder"));
   shell.append(balanceHero(null),period,periodSummary("",""),div("fp-loading-rows"));
   return shell;
 }
 function v3Payroll(m,owner,state,redraw,getPayroll,writePayout,reload){
   const wrap=el("section","fp-screen fp-v3-payroll");
   const name=m.employeeName||"Рауль";
   const current=m.today?.slice(0,7)??payrollMonth(new Date());
   const options=periodOptions([m],current);
   if(!options.some(([key])=>key===state.month))state.month=current;
   const periodControl=periodSelect(options,state.month,value=>{
     state.month=value;redraw(".fp-summary-period");
   });
   const periodTotals=payrollPeriod(m,state.month);
   const hero=balanceHero(m.due,owner,name);
   if(m.held>0)hero.append(el("p","fp-hint","Уже получено из оплат клиентов "+displayMoney(m.held)+
     ". Эта сумма учтена в выплатах."));
   if(m.reallocated>0)hero.append(el("p","fp-hint","Во взаиморасчёты перенесено "+displayMoney(m.reallocated)+
     ". Выплаты в этом расчёте уменьшены на эту сумму."));
   if(m.overpaid>0){
     const overpayment=el("p","fp-hint fp-travel-overpayment","Переплата "+displayMoney(m.overpaid)+
       ". Учтём в следующих начислениях.");
     hero.append(overpayment);
   }
   if(owner&&m.employeeId){
     const pending=savedIntent(m);
     const actions=el("div","fp-v3-actions");
     const pay=button("","fp-balance-payout",()=>payoutV3(getPayroll(),!pending,redraw,getPayroll,writePayout,reload));
     pay.append(icon("wallet"),el("span","",pending?"Продолжить выплату":"Выплата"));
     pay.disabled=pending?!allowV3Payout(m):!canStartV3Payout(m);
     actions.append(pay);
     hero.append(actions);
   }
   wrap.append(hero,periodControl,periodSummary(displayMoney(periodTotals.earned),displayMoney(periodTotals.paid)));
   if(m.managerPayroll){
     const forecast=managerPeriodCard(m,state.month);
     if(forecast)wrap.append(forecast);
   }
   wrap.append(div("fp-title-row fp-history-title",el("h3","","История операций")));
   const tabs=el("div","fp-subtabs");
   const views=[["accruals","Начисления"],["payments","Выплаты"]];
   if(m.refunds?.length)views.push(["refunds","Возвраты"]);
   else if(state.view==="refunds")state.view="accruals";
   for(const [key,label] of views){
     const active=state.view===key;
     const tab=button(label,"fp-subtab"+(active?" active":""),()=>{
       if(state.view===key)return;
       state.view=key;redraw('.fp-subtab[aria-pressed="true"]');
     });
     tab.setAttribute("aria-pressed",String(active));tabs.append(tab);
   }
   wrap.append(tabs);
   const accruals=state.view==="accruals",refunds=state.view==="refunds";
   const orderTitle=item=>[item.reference,item.reference&&item.title==="Заказ"?"":item.title].filter(Boolean).join(" · ")||"Заказ";
   const selected=[];
   function collect(items,dateKey,describe){
     for(const item of items??[]){
       if(state.month==="all"||rowMonth(item,dateKey)===state.month)
         selected.push({stamp:item[dateKey],item,describe});
     }
   }
   if(accruals){
     const travelOrders=new Set((m.travelHistory??[]).map(item=>item.orderId));
     function serviceDetail(item){
       if(m.helperPayroll)return "";
       const amount=item.actualPaid;
       const service=window.__rdOrderServices?.isDiagnostic(item)?"Диагностика":
         travelOrders.has(item.orderId)?"Промывка":"Заказ";
       return amount==null?service:service+" на "+displayMoney(amount);
     }
     collect(m.accruals,"earnedAt",item=>({
       title:item.hidden?(item.kind==="refund"?"Корректировка бонуса":"Бонус за заказ"):
         item.fixed?"Оплата за первый месяц":item.kind==="minimum"?"Доплата до минимума":item.kind==="refund"?"Корректировка · "+orderTitle(item):orderTitle(item),
       detail:item.hidden?"Сведения о заказе скрыты":item.guarantee?"Доплата с учётом бонусов":
         item.fixed?"Фиксированная сумма":item.kind==="minimum"?"Автоматическое закрытие месяца":
         item.kind==="refund"?"Изменение начисления по заказу":
         serviceDetail(item),
       amount:item.earned
     }));
     collect(m.travelHistory,"occurredAt",item=>({
       title:"Дорога · "+(item.reference||window.__rdOrderReference?.code(item.orderNumber)||
         (item.orderNumber==null?"Заказ":"№"+String(item.orderNumber).padStart(5,"0"))),
       detail:item.delta<0?"Корректировка начисления за дорогу":"Доплата за дорогу",
       amount:item.delta,travel:true
     }));
   }else if(refunds){
     collect(m.refunds,"occurredAt",item=>({
       title:orderTitle(item),
       detail:[item.amount==null?"Сторно начисления":"Возвращено клиенту "+displayMoney(item.amount),
         item.earnedAt?"Начисление от "+localDate(item.earnedAt):"",
         owner&&item.refundedBy?(item.refundedBy==="master"?"Вернул мастер":"Вернула компания"):"",
         owner&&item.company!=null&&item.master!=null?"За счёт компании "+displayMoney(item.company)+
           " · за счёт мастера "+displayMoney(item.master):""].filter(Boolean).join(" · "),
       amount:item.earnedReversed
     }));
   }else{
     collect(payoutHistory(m),"occurredAt",item=>{
       if(item.opening)return {title:item.settlement,amount:item.amount,detail:"Начальная сверка без списания из кассы"};
       if(item.settlement)return {title:item.settlement+" · "+orderTitle(item),amount:item.amount,
         detail:"Учтено в расчёте зарплаты без отдельной выдачи денег"};
       const method=item.method==="cash"?"Наличные":item.method==="card"?"Карта":"";
       const details=[item.kind==="legacy_on_behalf"?"Учтено по исторической сверке":"",method,
         owner&&item.held>0?"Из исходной выплаты на сверке "+displayMoney(item.held):""].filter(Boolean);
       return {title:item.note||"Выплата зарплаты",detail:details.join(" · ")||"Способ не указан",amount:item.amount};
     });
   }
   selected.sort((a,b)=>String(b.stamp??"").localeCompare(String(a.stamp??"")));
   if(!selected.length){
     historyPages.delete(state);
     const empty=el("section","fp-empty-history");
     empty.append(el("strong","",accruals?"Начислений пока нет":refunds?"Возвратов пока нет":"Выплат пока нет"));
     wrap.append(empty);
   }
   else {
     appendHistory(wrap,selected,({stamp,item,describe})=>{
       const row=describe(item);
       const positive=accruals?row.amount>=0:!refunds&&row.amount<0;
       const amount=row.amount==null?"—":(Number(row.amount)===0?"":positive?"+":"−")+displayMoney(Math.abs(row.amount));
       return div("fp-ledger-row"+(row.travel?" fp-travel-row":""),
         icon(positive?"tick":accruals||refunds?"history":"wallet"),
         div("fp-ledger-description",el("strong","",row.title),
           div("fp-ledger-meta",el("span","fp-date",localDate(stamp)),el("small","",row.detail?" · "+row.detail:""))),
         el("strong",positive?"fp-positive":"fp-negative",amount));
     },state,state.view+":"+state.month);
   }
   if(m.managerPayroll||m.helperPayroll){
     const terms=m.helperPayroll?el("details","fp-terms-card"):managerTermsCard(m,state);
     if(m.helperPayroll){
       terms.append(el("summary","","Условия оплаты"),el("p","fp-hint",displayMoney(m.fee)+" за подтверждённое участие в выполненном и полностью оплаченном заказе."));
     }
     const refresh=button("Обновить","fp-refresh",()=>void reload?.());
     wrap.append(div("fp-footer",...(terms?[terms]:[]),refresh));
   }
   if(owner&&m.holds?.length)wrap.append(cutoverReview(m.holds));
   return wrap;
 }
 function mount(root,{onBack,master=false,embedded=false,getPayroll=payroll,initialMonth=null,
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
     const redraw=focus=>{
       const m=getPayroll();
       const allowed=Boolean(m&&(m.active&&m.employeeId||m.loading||m.error));
       if(master&&embedded&&!onBack&&m?.loading&&!isReady(m)&&!m.error){
         state.hidden=true;
         if(!content.querySelector(".fp-loading"))content.replaceChildren(loadingPayroll());
         rendered=null;
         return;
       }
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
       const renderKey=()=>JSON.stringify([version,m.employeeId,v3State.view,v3State.month,pending?.requestId]);
       if(rendered===renderKey()){
         if(!master){
           const disabled=pending?!allowV3Payout(m):!canStartV3Payout(m);
           for(const control of content.querySelectorAll?.(".fp-v3-actions button")??[])control.disabled=disabled;
         }
         return;
       }
       content.replaceChildren(v3Payroll(m,!master,v3State,redraw,getPayroll,writePayout,reload));
       rendered=renderKey();
       if(typeof focus==="string")content.querySelector(focus)?.focus({preventScroll:true});
     };
     redraw();
     return {render:redraw};
 }
 // Only normalized reads survive navigation. Never reuse a previous result to authorize a write.
 let readScope=null;
 const recent=new Map(),pendingReads=new Map();
 const payrollKey=(role,id)=>role+":"+id;
 function forget(key){
   clearTimeout(recent.get(key)?.timer);
   recent.delete(key);
   pendingReads.get(key)?.controller.abort();
   pendingReads.delete(key);
 }
 function resetReads(){
   for(const key of recent.keys())forget(key);
   for(const key of pendingReads.keys())forget(key);
   readScope=null;
 }
 function useScope(scope){
   if(scope!==readScope){resetReads();readScope=scope;}
 }
 function lastRead(key){
   const entry=recent.get(key);
   if(!entry)return null;
   const age=Date.now()-entry.at;
   return age>=0&&age<30000?entry.value:null;
 }
 function remember(key,value){
   clearTimeout(recent.get(key)?.timer);
   recent.set(key,{value,at:Date.now(),timer:setTimeout(()=>recent.delete(key),30000)});
 }
 function readEmployee(scope,role,id,load){
   const key=payrollKey(role,id);
   const running=pendingReads.get(key);
   if(running)return running.promise;
   const controller=new AbortController();
   const timer=setTimeout(()=>controller.abort(),8000);
   const request={controller};
   pendingReads.set(key,request);
   request.promise=(async()=>{
     try{
       const model=await load(id,controller.signal);
       if(controller.signal.aborted||readScope!==scope||model?.employeeId!==id)throw Error("Расчёт недоступен.");
       remember(key,model);
       return model;
     }catch(error){
       if(pendingReads.get(key)===request){
         forget(key);
         if([401,403].includes(error?.status)||error?.code==="42501")window.__rdCancelModuleSwipe?.();
       }
       throw error;
     }finally{
       clearTimeout(timer);
       if(pendingReads.get(key)===request)pendingReads.delete(key);
     }
   })();
   return request.promise;
 }
 // A drag must not start a read, renew the snapshot or expose owner controls.
 function previewSalary(root,{employeeId,scope,initialModel}){
   const model=scope!=null&&scope===readScope?lastRead(payrollKey("manager",employeeId)):initialModel;
   if(!model||model.employeeId!==employeeId||model.actorId!==employeeId||!isReady(model)||isStale(model)){
     root.replaceChildren(loadingPayroll());
   }else if(!model.configured){
     root.replaceChildren(el("p","fp-hint","Условия оплаты ещё не настроены владельцем."));
   }else{
     mount(root,{master:true,embedded:true,initialMonth:model.today.slice(0,7),getPayroll:()=>model,reload:null});
   }
 }
 function mountManager(root,{employeeId,owner=false,load,writePayout,onPayout,getScope=()=>null,employeeRole="manager",initialModel}){
   const status=el("p","fp-status-text","Загружаем зарплату…");status.setAttribute("role","status");
   const retry=button("Обновить","secondary fp-retry",refresh);
   const reportRoot=div("fp-master-payroll");
   const indicator=div("fp-data-status fp-manager-refresh",status,retry);
   root.replaceChildren(indicator,reportRoot);
   const scope=getScope(),key=payrollKey(employeeRole,employeeId);
   // The helper workspace already shares its own read with the home screen.
   const shared=scope!=null&&(owner||employeeRole!=="helper");
   if(shared)useScope(scope);
   let disposed=false,controller=null,model=shared?lastRead(key):initialModel,report=null;
   const valid=()=>!disposed&&scope===getScope();
   function render(){
     if(!model.configured){
       report=null;reportRoot.replaceChildren(el("p","fp-hint","Условия оплаты ещё не настроены владельцем."));
     }else if(!report){
       report=mount(reportRoot,{master:!owner,embedded:true,initialMonth:model.today.slice(0,7),
         getPayroll:()=>valid()?model:null,writePayout:async intent=>{
           if(!valid()||!owner||!model?.canPay)throw Error("Сеанс изменился.");
           if(shared)forget(key);
           const receipt=await writePayout(intent);
           if(shared&&scope===readScope)forget(key);
           if(valid()){
             model=null;report=null;reportRoot.replaceChildren();
             await refresh();onPayout?.();
           }
           return receipt;
         },reload:refresh});
     }else report.render();
   }
   async function refresh(){
     if(!valid()||controller)return;
     const c=new AbortController();controller=c;retry.disabled=retry.hidden=true;
     const timer=scope==null?setTimeout(()=>c.abort(),8000):null;
     reportRoot.setAttribute("aria-busy","true");
     indicator.hidden=!owner||Boolean(model?.configured);
     if(model?.configured){
       if(owner||isStale(model))model={...model,canPay:false,stale:false,refreshError:""};
       render();
     }else if(!owner)reportRoot.replaceChildren(loadingPayroll());
     status.textContent=indicator.hidden?"":"Загружаем зарплату…";
     try{
       const result=await (shared?readEmployee(scope,employeeRole,employeeId,load):load(employeeId,c.signal));
       if(!valid()||controller!==c)return;
       model=result;
       render();
       indicator.hidden=true;status.textContent="";
     }catch(error){
       if(!valid()||controller!==c)return;
       const denied=[401,403].includes(error?.status)||error?.code==="42501";
       if(model?.configured&&!denied){
         model={...model,canPay:false,stale:true,refreshError:"Не удалось обновить зарплату."};
         indicator.hidden=true;report?.render();
       }else{
         model=null;report=null;reportRoot.replaceChildren();
         if(denied)resetPayoutDialog?.();
         status.textContent=denied?"Нет доступа к зарплате.":"Не удалось загрузить зарплату. Повторите запрос.";
         indicator.hidden=retry.hidden=false;
       }
     }finally{
       clearTimeout(timer);
       if(controller===c){
         controller=null;retry.disabled=false;
         reportRoot.setAttribute("aria-busy","false");
       }
     }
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
     ["fee3","Вознаграждение от второго порога, ₽"],["minimum","Гарантированный минимум, ₽"],["first_day","Первый день напоминания о выплате"]];
   const inputs=new Map();
   for(const [key,label] of fields){
     const row=el("label","fp-label",label),input=el("input","fp-input");
     input.type="number";input.min=key.startsWith("threshold")||key==="first_day"?"1":"0";
     input.max=key==="first_day"?"28":"10000000";input.step=key==="first_day"?"1":"0.01";input.required=true;
     input.setAttribute("aria-label",label);row.append(input);form.append(row);inputs.set(key,input);
   }
   form.append(el("p","fp-hint","Выплачивать можно в любой день. Второе напоминание приходит в конце месяца, если осталась сумма к выплате. Новые ставки действуют на будущие оплаты. Минимум и день напоминания меняются со следующего месяца."));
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
   refreshMaster=()=>window.__rdMoneyUi?.reloadPayroll?.({onOpen:true})}){
   const scope=getScope(), valid=()=>!disposed&&scope===getScope();
   useScope(scope);
   let disposed=false,controller=null,roster=lastRead("team"),managerModels=new Map(),failed=new Set(),
     rosterError=false,busy=false,employeeFilter="all",month=payrollMonth(new Date().toISOString()),
     rendered=null;
   for(const member of roster??[]){
     const model=lastRead(payrollKey(member.role,member.user_id));
     if(model)managerModels.set(member.user_id,model);
   }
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
       return m?.employeeId===member.user_id&&m.actorId===getActor()?m:null;
     }
     const m=getMaster(member.user_id);
     return m?.active&&m.employeeId===member.user_id&&m.actorId===getActor()
       ?{...m,employeeName:nameOf(member),canPay:m.canPay&&member.active===true}:null;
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
     const periods=periodOptions(all.map(row=>row.model),payrollMonth(new Date()));
     if(!periods.some(([key])=>key===month))month=payrollMonth(new Date());
     if(employeeFilter!=="all"&&!all.some(({member})=>member.user_id===employeeFilter))employeeFilter="all";
     const selected=all.filter(({member})=>employeeFilter==="all"||member.user_id===employeeFilter);
     const verified=selected.filter(({model})=>ready(model));
     const complete=!rosterError&&selected.every(({model:m})=>ready(m));
     const totals=verified.map(({model})=>payrollPeriod(model,month));
     // Never flash a partial total (often zero) while an initial salary is still pending.
     const showTotal=complete||(!busy&&!rosterError&&verified.length>0);
     const total=get=>showTotal?money(get()):"—";
     const employees=picker("Сотрудник",[["all","Все сотрудники"],...all.map(({member})=>[member.user_id,nameOf(member)])],employeeFilter,v=>employeeFilter=v);
     const period=periodSelect(periods,month,value=>{
       month=value;draw(true);content.querySelector(".fp-summary-period")?.focus({preventScroll:true});
     });
     const hero=el("section","fp-balance-hero fp-v3-balance fp-owner-total");
     hero.append(div("fp-balance-headline",el("span","fp-balance-label",
       complete?"Баланс к выплате":"Баланс по доступным расчётам"),
       el("strong","fp-balance-value",total(()=>sum(verified,({model})=>model.due)))));
     const summary=periodSummary(total(()=>sum(totals,row=>row.earned)),total(()=>sum(totals,row=>row.paid)));
     if(!complete&&!busy)hero.append(el("p","fp-hint","Итог неполный: расчёт доступен не для всех выбранных сотрудников."));
     const cards=el("section","fp-owner-cards");
     cards.append(el("h3","","Сотрудники"));
     for(const {member,model:m} of selected){
       const name=nameOf(member), confirmed=ready(m)&&!rosterError, pending=m&&savedIntent(m);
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
       const details=button("Подробнее","secondary",()=>{if(valid())openEmployee(member.user_id);});
       details.disabled=!window.__rdStaffPayroll?.isEmployeeId(member.user_id);
       const pay=button(pending?"Продолжить выплату":"Выплатить","fp-balance-payout",()=>{
         const current=modelFor(member);
         if(!valid()||busy||rosterError||!current)return;
         if(!(savedIntent(current)?allowV3Payout(current):canStartV3Payout(current)))return;
         const getCurrent=()=>valid()&&!busy&&!rosterError?modelFor(member):null;
         const write=async intent=>{
           if(!valid()||intent.employeeId!==member.user_id)throw Error("Сеанс изменился.");
           const key=payrollKey(member.role,member.user_id);
           forget(key);
           const receipt=await (member.role==="manager"?writeManager(intent):member.role==="helper"?writeHelper(intent):writeMaster(intent));
           if(scope===readScope)forget(key);
           if(valid()){
             managerModels.delete(member.user_id);
             void refresh(true);
           }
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
     const entries=verified.flatMap(({member,model})=>payoutHistory(model).filter(row=>month==="all"||rowMonth(row,"occurredAt")===month)
       .map(entry=>({entry,member}))).sort((a,b)=>String(b.entry.occurredAt).localeCompare(String(a.entry.occurredAt)));
     if(entries.length){
       appendHistory(history,entries,({entry,member})=>{
         const method=entry.method==="cash"?"Наличные":entry.method==="card"?"Карта":"Способ не указан";
         const description=entry.settlement?[entry.settlement,entry.reference].filter(Boolean).join(" · "):
           method+" · "+(entry.note||"Выплата зарплаты");
         return div("fp-ledger-row",el("span","fp-date",localDate(entry.occurredAt)),
           div("fp-ledger-description",el("strong","",nameOf(member)),el("small","",description)),
           el("strong",entry.amount<0?"fp-positive":"fp-negative",(entry.amount<0?"+":"−")+money(Math.abs(entry.amount))));
       },content,employeeFilter+":"+month);
     }else{
       historyPages.delete(content);
       history.append(el("p","fp-hint",complete?"Выплат за выбранный период нет.":"Нет подтверждённых записей за выбранный период."));
     }
     if(!complete)history.append(el("p","fp-hint","Показаны только доступные подтверждённые записи."));
     content.replaceChildren(employees,hero,period,summary,cards,history);
   }
   async function refresh(withMaster=false){
     if(!valid()||controller)return;
     const c=new AbortController();controller=c;busy=true;rosterError=false;draw();
     const timer=setTimeout(()=>c.abort(),12000);
     const masterTask=withMaster?Promise.resolve().then(refreshMaster).catch(()=>{}):Promise.resolve();
     // Recheck recent employees alongside the roster. Only display responses for current members of the same role.
     const reads=new Map();
     function check(member){
       const {role,user_id:id}=member,key=payrollKey(role,id);
       if(!reads.has(key))reads.set(key,readEmployee(scope,role,id,role==="helper"?loadHelper:loadManager).catch(()=>{
         // Do not wait for slower colleagues' reports to remove a revoked balance.
         if(valid()&&controller===c&&managerModels.delete(id))draw();
         return null;
       }));
       return reads.get(key);
     }
     try{
       const team=loadTeam();
       for(const member of members())if(managerModels.has(member.user_id))check(member);
       const rows=await team;
       if(!valid()||controller!==c)return;
       if(c.signal.aborted||!Array.isArray(rows))throw Error("Нет списка сотрудников.");
       const ids=new Set();
       const next=rows.filter(row=>row.kind!=="invitation"&&["manager","master","helper"].includes(row.role)&&
         typeof row.user_id==="string"&&(row.active===true||row.activated_at||["blocked","archived"].includes(row.status))&&
         !ids.has(row.user_id)&&ids.add(row.user_id))
         .map(({user_id,role,active,full_name,master_name})=>({user_id,role,active,full_name,master_name}));
       let removed=false;
       for(const member of members()){
         if(!next.some(row=>row.user_id===member.user_id&&row.role===member.role)){
           forget(payrollKey(member.role,member.user_id));managerModels.delete(member.user_id);removed=true;
         }
       }
       roster=next;
       if(removed)draw();
       remember("team",roster);
       const managers=roster.filter(row=>row.role==="manager"||row.role==="helper");
       const result=await Promise.all(managers.map(check));
       if(!valid()||controller!==c)return;
       managerModels=new Map();failed=new Set();
       result.forEach((value,i)=>{
         const id=managers[i].user_id;
         if(value)managerModels.set(id,value);else failed.add(id);
       });
       await masterTask;
     }catch{
       if(valid()&&controller===c){
         rosterError=true;managerModels.clear();roster=null;resetReads();useScope(scope);
       }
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
 function mountStaff(root,{employeeId,load,mountManager:mountManagerReport,mountHelper:mountHelperReport,onBack,getScope=()=>null}){
   const status=el("p","fp-status-text");
   status.setAttribute("role","status");
   const retry=button("Повторить","secondary fp-retry",start);
   const indicator=div("fp-data-status",status,retry);
   const content=div("");
   const back=onBack?button("‹ Все сотрудники","fp-link fp-payroll-back",onBack):null;
   root.replaceChildren(...(back?[back]:[]),indicator,content);
   let report=null,request=null,disposed=false;
   const scope=getScope();
   if(scope!=null)useScope(scope);
   const member=scope!=null&&lastRead("team")?.find(row=>row.user_id===employeeId);
   if(member){
     const cached=lastRead(payrollKey(member.role,employeeId));
     if(cached?.configured){
       content.inert=true;
       mount(content,{embedded:true,getPayroll:()=>({...cached,canPay:false})});
     }
   }
   function start(){
     if(request||disposed)return;
     const controller=new AbortController();
     request=controller;
     status.textContent="Загружаем зарплату сотрудника…";
     retry.hidden=true;
     const deadline=setTimeout(()=>controller.abort(),8000);
     void Promise.resolve().then(()=>load(employeeId,controller.signal)).then(info=>{
       if(disposed||scope!==getScope()||request!==controller)return;
       indicator.hidden=true;content.inert=false;
       if(info.employeeRole==="helper"&&mountHelperReport){
         report=mountHelperReport(content,employeeId);
       }else if(info.employeeRole==="manager"&&mountManagerReport){
         report=mountManagerReport(content,employeeId);
       }else if(info.terms){
         report=mount(content,{embedded:true,getPayroll(){
           const current=payroll(info.employeeId);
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
       if(disposed||scope!==getScope()||request!==controller)return;
       if(member)forget(payrollKey(member.role,employeeId));
       content.inert=false;content.replaceChildren();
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
 window.__rdPayrollReport={resetReads,previewSalary,mount,mountStaff,mountManager,mountManagerSettings,mountOwnerOverview};
 window.__rdClosePayrollDialog=()=>resetPayoutDialog?.();
 window.__rdResetPayrollUi=()=>{
   resetReads();
   resetPayoutDialog?.();
   localIntent=null;
   $("rdSalaryReport")?.replaceChildren();
 };
 window.__rdOwnerPayrollUpdated?.();
 if(typeof window.dispatchEvent==="function"&&typeof Event==="function")window.dispatchEvent(new Event("rd:payroll-ready"));
})();
