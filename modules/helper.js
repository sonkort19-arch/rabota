/* Helper role: scoped reads, explicit participation and the existing shared payroll UI. */
"use strict";
(function(root){
 const roleModules=["home","orders","wallet","salary","settings"];
 const labels={wallet:"Касса Рауля",home:"Главная",orders:"Заказы",salary:"Зарплата",settings:"Настройки",notices:"Уведомления"};
 const validMoney=n=>typeof n==="number"&&Number.isFinite(n)&&Number.isSafeInteger(Math.round(n*100))&&Math.abs(n*100-Math.round(n*100))<1e-5;
 const validStamp=n=>typeof n==="string"&&Number.isFinite(Date.parse(n));
 const round=n=>Math.round(n*100)/100;
 const sum=(rows,key)=>rows.reduce((t,r)=>t+Math.round(r[key]*100),0)/100;
 const money=n=>new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2}).format(n)+" ₽";
 const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
 function normalizeHelperPayroll(data,employeeId,actorId,owner=false){
   if(data?.employee_id!==employeeId||typeof data.employee_name!=="string"||!data.employee_name.trim()||
     data.fee!==1500||!/^\d{4}-\d{2}-\d{2}$/.test(data.today??"")||!Array.isArray(data.accruals)||!Array.isArray(data.payouts))
     throw Error("Не удалось проверить зарплату помощника.");
   const ids=new Set(),paidIds=new Set();
   const accruals=data.accruals.map(row=>{
     if(!uuid(row.order_id)||typeof row.id!=="string"||ids.has(row.id)||!Number.isInteger(row.order_number)||row.order_number<=0||
       !["order","refund"].includes(row.kind)||row.amount!==(row.kind==="order"?1500:-1500)||!validStamp(row.occurred_at))
       throw Error("Некорректное начисление помощника.");
     ids.add(row.id);
     return {orderId:row.order_id,reference:"№"+String(row.order_number).padStart(5,"0"),kind:row.kind,
       earned:row.amount,earnedAt:row.occurred_at};
   });
   const payouts=data.payouts.map(row=>{
     if(!uuid(row.id)||paidIds.has(row.id)||!validMoney(row.amount)||row.amount<=0||
       !["cash","card"].includes(row.method)||typeof row.note!=="string"||!validStamp(row.occurred_at))
       throw Error("Некорректная выплата помощника.");
     paidIds.add(row.id);
     return {id:row.id,amount:row.amount,method:row.method,note:row.note,occurredAt:row.occurred_at};
   });
   if(!["earned","paid","due","overpaid"].every(k=>validMoney(data[k]))||
     data.earned<0||data.paid<0||sum(accruals,"earned")!==data.earned||sum(payouts,"amount")!==data.paid||
     data.due!==Math.max(0,round(data.earned-data.paid))||data.overpaid!==Math.max(0,round(data.paid-data.earned)))
     throw Error("Баланс помощника не сходится.");
   return {helperPayroll:true,employeeId,actorId,employeeName:data.employee_name,configured:true,active:true,ready:true,
     canPay:owner,fee:1500,today:data.today,earned:data.earned,paid:data.paid,due:data.due,overpaid:data.overpaid,accruals,payouts};
 }
 async function readPayroll(request,employeeId,actorId,{owner=false,signal}={}){
   const data=await request("rpc/rabota_helper_payroll_v1","POST",{p_member:owner?employeeId:null},{signal});
   return normalizeHelperPayroll(data,employeeId,actorId,owner);
 }
 function normalizeOrders(rows){
   if(!Array.isArray(rows))throw Error("Не удалось проверить расписание.");
   const seen=new Set();
   return rows.map(row=>{
     if(!uuid(row?.id)||seen.has(row.id)||!Number.isInteger(row.number)||row.number<=0||
       !/^\d{4}-\d{2}-\d{2}$/.test(row.date??"")||typeof row.time!=="string"||
       !["Записан","В работе","Выполнен","Отменён"].includes(row.status)||
       typeof row.confirmed!=="boolean"||typeof row.reported!=="boolean"||typeof row.paid!=="boolean"||
       !validStamp(row.changed_at))throw Error("Некорректное расписание помощника.");
     seen.add(row.id);
     // Keep only the explicit projection; ignore any extra keys from the transport.
     return {id:row.id,number:row.number,date:row.date,time:row.time.slice(0,5),status:row.status,
       clientSource:typeof row.client_source==="string"?row.client_source:"",
       address:typeof row.address==="string"?row.address:"",master:typeof row.master==="string"?row.master:"",
       radiators:row.radiators,floor_loops:row.floor_loops,radiator_type:row.radiator_type,
       confirmed:row.confirmed,reported:row.reported,paid:row.paid,changed_at:row.changed_at};
   });
 }
 function normalizeControls(data,orderId){
   if(data?.order_id!==orderId||!Number.isSafeInteger(data.revision)||data.revision<0||
     !(data.helper_id===null||uuid(data.helper_id))||typeof data.confirmed!=="boolean"||
     typeof data.reported!=="boolean"||!Array.isArray(data.helpers))throw Error("Не удалось проверить назначение.");
   const seen=new Set();
   const helpers=data.helpers.map(h=>{
     if(!uuid(h?.id)||seen.has(h.id)||typeof h.name!=="string"||!h.name.trim())throw Error("Не удалось проверить помощников.");
     seen.add(h.id);return {id:h.id,name:h.name};
   });
   return {id:orderId,revision:data.revision,helperId:data.helper_id,helperName:data.helper_name,confirmed:data.confirmed,
     reported:data.reported,canAssign:data.can_assign===true,canConfirm:data.can_confirm===true,canRemove:data.can_remove===true,helpers};
 }
 if(typeof module==="object"&&module.exports){
   module.exports={normalizeHelperPayroll,normalizeOrders,normalizeControls,readPayroll};return;
 }
 if(!root)return;
 const el=(tag,cls="",value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n};
 const div=(cls,...children)=>{const n=el("div",cls);n.append(...children);return n};
 const button=(title,fn,cls="secondary")=>{const b=el("button",cls,title);b.type="button";if(fn)b.addEventListener("click",fn);return b};
 const formatDate=s=>{const d=new Date(s+"T12:00:00Z");return Number.isFinite(+d)?new Intl.DateTimeFormat("ru-RU",{dateStyle:"medium",timeZone:"UTC"}).format(d):s};
 const paths={wallet:"M3 9 V6 A3 3 0 0 1 6 3 H18 V6 H3 V21 H21 V6 H18 M21 12 H15 V16 H21",home:"M3 10 12 3 21 10 V21 H15 V14 H9 V21 H3 Z",orders:"M5 3 H19 V21 H5 Z M8 8 H16 M8 12 H16 M8 16 H14",salary:"M3 5 H21 V19 H3 Z M3 9 H21 M15 14 H18",settings:"M12 3 V5 M12 19 V21 M3 12 H5 M19 12 H21 M5 5 7 7 M17 17 19 19 M19 5 17 7 M7 17 5 19 M12 7 A5 5 0 1 0 12 17 A5 5 0 1 0 12 7",notices:"M18 8 A6 6 0 0 0 6 8 C6 15 3 15 3 18 H21 C21 15 18 15 18 8 M10 21 H14"};
 function icon(key){const ns="http://www.w3.org/2000/svg";const svg=document.createElementNS(ns,"svg");svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("fill","none");svg.setAttribute("stroke","currentColor");svg.setAttribute("stroke-width","1.8");svg.setAttribute("stroke-linecap","round");svg.setAttribute("stroke-linejoin","round");svg.setAttribute("aria-hidden","true");const p=document.createElementNS(ns,"path");p.setAttribute("d",paths[key]);svg.append(p);return svg;}
 function orderPanel(order,{request,getScope}){
   if(!uuid(order?.id))return null;
   const scope=getScope(),node=el("details","rd-helper-assignment");
   node.dataset.orderId=order.id;node.dataset.orderPaid=String(Boolean(order.paid));
   node.hidden=true;
   const summary=el("summary","","Помощник"),body=div("rd-helper-assignment-body");
   node.append(summary,body);
   let state=null,loading=false;
   const valid=()=>scope===getScope()&&node.isConnected;
   function render(){
     if(!valid()||!state)return;
     node.hidden=!state.helperId&&!state.canAssign;
     if(!state.helperId&&!state.helpers.length)node.hidden=true;
     summary.textContent=state.helperId?"Помощник · "+(state.helperName||"Назначен"):"Назначить помощника";
     body.replaceChildren(el("p","rd-helper-muted",state.helperId?
       (state.confirmed?"Участие подтверждено":state.reported?"Помощник отметил участие — подтвердите":"Участие не подтверждено"):
       "Без помощника. Доплата за заказ остаётся мастеру."));
     if(root.__rdCan?.("orders.helper",true)!==false&&state.canAssign&&state.helpers.length){
       const picker=el("select","rd-helper-control");picker.setAttribute("aria-label","Помощник заказа");
       const empty=el("option","","Выбрать помощника");empty.value="";picker.append(empty);
       for(const h of state.helpers){const op=el("option","",h.name);op.value=h.id;picker.append(op);}
       picker.value=state.helperId&&state.helpers.some(h=>h.id===state.helperId)?state.helperId:"";
       const assign=button("Назначить",()=>void change("assign",picker.value),"primary");
       assign.disabled=!picker.value||picker.value===state.helperId||loading;
       picker.disabled=loading;
       picker.addEventListener("change",()=>{assign.disabled=!picker.value||picker.value===state.helperId||loading;});
       body.append(div("rd-helper-actions",picker,assign));
     }
     if(root.__rdCan?.("orders.confirm_helper",true)!==false&&state.canConfirm&&!state.confirmed)body.append(button("Подтвердить участие",()=>{
       if(root.confirm("Подтвердить фактическое участие помощника в заказе?"))void change("confirm");
     },"primary"));
     if(root.__rdCan?.("orders.helper",true)!==false&&state.canRemove)body.append(button("Снять назначение",()=>{
       if(root.confirm("Убрать помощника из этого заказа?"))void change("remove");
     }));
     if(state.helperId)body.append(el("small","rd-helper-muted","1 500 ₽ помощнику после полной оплаты заказа; сумма вычитается из доплаты мастера."));
     for(const b of body.querySelectorAll("button"))if(loading)b.disabled=true;
   }
   async function load(){
     if(!valid()||loading)return;
     try{
       const enabled=await request("rpc/rabota_helper_ready_v1","GET");
       if(enabled!==true||!valid())return;
       const data=await request("rpc/rabota_helper_order_v1?p_order="+encodeURIComponent(order.id),"GET");
       if(valid()){state=normalizeControls(data,order.id);render();}
     }catch{
       if(valid()&&node.open){body.replaceChildren(el("p","rd-helper-muted","Не удалось загрузить назначение."),button("Повторить",load));}
     }
   }
   async function change(action,id=null){
     if(!valid()||!state||loading)return;
     loading=true;render();
     try{
       const data=await request("rpc/rabota_helper_assign_v1","POST",{p_order:order.id,p_revision:state.revision,p_action:action,p_helper:id});
       if(valid())state=normalizeControls(data,order.id);
     }catch{
       // A lost response is ambiguous; reload and never repeat a stale revision blindly.
       if(valid()){state=null;body.replaceChildren(el("p","rd-helper-muted","Изменение не подтверждено. Обновите назначение."),button("Обновить",load));}
     }finally{loading=false;if(state)render();}
   }
   node.addEventListener("toggle",()=>{if(node.open)void load();});
   Promise.resolve().then(load);
   return node;
 }
 const noticeLabels={assigned:"Новый заказ",removed:"Назначение снято",confirmed:"Участие подтверждено",changed:"Заказ изменён",payout:"Зарплата выплачена"};
 function mount(rootNode,{request,getScope,employeeId,name,email,hidden=[],setTitle,logout,embedded=false,initial="home"}){
   const scope=getScope(),valid=()=>!disposed&&scope===getScope();
   let disposed=false,page=initial,controller=null,report=null,allowed=new Set(),busy=false;
   // Preview data belongs to this mount and expires after one background refresh interval.
   let schedule=null,balance=null,homeNotices=null,payrollRead=null,balanceTimer=null;
   const maxAge=30000;
   const snapshot=value=>value==null?null:{value,at:Date.now()};
   const recent=entry=>{
     const age=entry&&Date.now()-entry.at;
     return entry&&age>=0&&age<maxAge?entry.value:null;
   };
   function clearBalance(){
     clearTimeout(balanceTimer);balanceTimer=null;balance=null;
   }
   function resetPayroll(){
     clearTimeout(payrollRead?.timeout);
     payrollRead?.controller.abort();payrollRead=null;clearBalance();
   }
   // Home and salary share one request. Navigation cancels only the departing
   // view's rendering, while a permissions change cancels the underlying read.
   function loadBalance(){
     if(!valid()||!allowed.has("salary"))return Promise.reject(Error("Нет доступа к зарплате."));
     if(payrollRead)return payrollRead.promise;
     const read={controller:new AbortController()};
     payrollRead=read;
     const {signal}=read.controller;
     read.timeout=setTimeout(()=>read.controller.abort(),8000);
     read.promise=readPayroll(request,employeeId,employeeId,{signal}).then(model=>{
       if(!valid()||payrollRead!==read||signal.aborted)throw new DOMException("Запрос отменён.","AbortError");
       clearBalance();
       balance=snapshot(model);balanceTimer=setTimeout(clearBalance,maxAge);
       return model;
     }).catch(error=>{
       if(payrollRead===read&&([401,403].includes(error?.status)||error?.code==="42501")){
         clearBalance();root.__rdCancelModuleSwipe?.();
       }
       throw error;
     }).finally(()=>{
       clearTimeout(read.timeout);
       if(payrollRead===read)payrollRead=null;
     });
     return read.promise;
   }
   const content=div("rd-helper-content"),nav=el("nav","rd-helper-nav");nav.setAttribute("aria-label","Основные разделы приложения");
   const bell=button("",()=>open("notices"),"rd-helper-bell");bell.setAttribute("aria-label","Уведомления помощника");bell.append(icon("notices"));
   const header=document.getElementById("rdHeaderActions");
   if(!embedded&&root.__rdCan?.("settings.notifications",true)!==false)header?.prepend(bell);
   const wallet=embedded?null:document.getElementById("rdWallet");
   const holder=wallet&&document.createComment("helper wallet");
   wallet?.before(holder);
   if(embedded)rootNode.replaceChildren(content);else rootNode.replaceChildren(content,nav);
   if(wallet)rootNode.insertBefore(wallet,nav);
   function disposeReport(){report?.dispose?.();report=null;}
   function makeNoticeList(rows){
     const card=el("section","rd-helper-card");card.append(el("h3","","Уведомления"));
     if(!Array.isArray(rows))throw Error("Не удалось проверить уведомления.");
     const list=rows.filter(n=>Object.hasOwn(noticeLabels,n?.kind)&&validStamp(n.created_at));
     if(!list.length)card.append(el("p","rd-helper-muted","Новых уведомлений нет."));
     for(const n of list){
       const title=noticeLabels[n.kind]+(Number.isInteger(n.order_number)?" · №"+String(n.order_number).padStart(5,"0"):"");
       card.append(div("rd-helper-notice",el("strong","",title),el("small","rd-helper-muted",new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Moscow"}).format(new Date(n.created_at)))));
     }
     return card;
   }
   function orderCard(o,key,interactive){
     const card=el("article","rd-helper-card");
     card.append(div("rd-helper-row",el("strong","",formatDate(o.date)+" · "+o.time),el("span","rd-helper-status",o.status)),
       el("h3","","Заказ №"+String(o.number).padStart(5,"0")),
       root.__rdOrderSource(el("p","",o.address||"Адрес не указан"),o),
       el("small","rd-helper-muted",o.master?"Мастер: "+o.master:"Мастер назначен"),
       el("p","rd-helper-muted",[
         Number.isInteger(o.radiators)?o.radiators+" радиатор(ов)":"",
         typeof o.radiator_type==="string"?o.radiator_type:"",
         Number.isInteger(o.floor_loops)?o.floor_loops+" контур(ов) пола":""
       ].filter(Boolean).join(" · ")),
       el("small","rd-helper-muted",o.confirmed?"Участие подтверждено":o.reported?"Участие отмечено, ожидает подтверждения":"Участие не подтверждено"));
     if(root.__rdCan?.("orders.report_helper",true)!==false&&key==="orders"&&!o.reported&&!o.confirmed&&!o.paid&&["В работе","Выполнен"].includes(o.status)){
       const btn=button("Отметить участие",interactive?async()=>{
         if(!valid()||btn.disabled)return;btn.disabled=true;
         schedule=null;
         try{const ok=await request("rpc/rabota_helper_report_v1","POST",{p_order:o.id});if(ok!==true)throw Error();
           if(valid())void refresh();
         }catch{if(valid()){btn.disabled=false;card.append(el("p","rd-helper-muted","Не удалось подтвердить отметку. Повторите после обновления."));}}
       }:null,"primary");card.append(btn);
     }
     root.__rdPortraits?.card(card,o.id);
     return card;
   }
   function settingsCard(interactive){
     return div("rd-helper-card",el("h3","","Личные данные"),el("strong","",name),
       el("p","rd-helper-muted","Помощник мастера"),el("p","",email||""),button("Выйти",interactive?logout:null));
   }
   function renderSchedule(target,key,rows,model,updates){
     const home=key==="home",interactive=target===content;
     if(home&&allowed.has("salary")){
       target.append(div("rd-helper-balance",el("small","","Осталось получить · за всё время"),
         el("strong","",model?money(model.due):"—"),el("small","","Оплата за заказ — 1 500 ₽")));
     }
     const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
     const selected=rows&&(home?rows.filter(o=>o.date===today):rows);
     target.append(div("rd-helper-row",el("h2","",home?"Заказы сегодня":"Мои заказы"),button("Обновить",interactive?refresh:null)));
     if(!selected)target.append(el("p","rd-helper-muted","Не удалось загрузить расписание."));
     else if(!selected.length)target.append(el("p","rd-helper-muted","Назначенных заказов нет."));
     else for(const row of selected)target.append(orderCard(row,key,interactive));
     if(home&&updates)target.append(makeNoticeList(updates));
   }
   nav.rdSwipePreview=key=>{
     if(!valid()||!allowed.has(key))return null;
     if(key==="wallet"){
       if(!wallet?.hidden||!root.__rdCan?.("wallet.enabled"))return null;
       root.__rdWallet.preview();
       return {node:wallet,scrollTop:0};
     }
     const node=div("rd-helper-content");
     if(key==="settings")node.append(settingsCard(false));
     else if(key==="salary"){
       if(!root.__rdPayrollReport?.previewSalary)return null;
       const salary=div("fp-master-payroll");
       root.__rdPayrollReport.previewSalary(salary,{employeeId,initialModel:recent(balance)});
       node.append(salary);
     }else{
       const rows=recent(schedule);
       if(!rows)return null;
       renderSchedule(node,key,rows,recent(balance),recent(homeNotices));
     }
     return {node,scrollTop:0};
   };
   function open(key){
     if(!valid()||(key==="notices"?root.__rdCan?.("settings.notifications",true)===false:!allowed.has(key)))return;
     if(page===key&&key==="salary"&&report)return;
     if(page!==key){
       if(!embedded)root.__rdCancelModuleSwipe?.();
       controller?.abort();controller=null;disposeReport();
     }
     page=key;setTitle(labels[key]||"Работа");
     for(const item of nav.querySelectorAll("button"))item.setAttribute("aria-current",item.dataset.page===key?"page":"false");
     rootNode.scrollTop=0;content.scrollTop=0;void refresh();
   }
   function renderNav(){
     if(embedded)return;
     nav.replaceChildren();
     for(const key of roleModules.filter(k=>allowed.has(k))){
       const b=button("",()=>open(key),"rd-helper-nav-button");b.dataset.page=key;
       b.setAttribute("aria-current",page===key?"page":"false");
       if(key==="wallet")b.setAttribute("aria-label",labels[key]);
       b.append(key==="wallet"?div("rd-icon",icon(key)):icon(key),el("span","",key==="wallet"?"Касса":labels[key]));nav.append(b);
     }
     nav.hidden=!allowed.size;
     nav.classList.toggle("rd-helper-nav-wallet",allowed.has("wallet"));
   }
   function setPermissions(values){
     if(!embedded)root.__rdCancelModuleSwipe?.();
     resetPayroll();schedule=homeNotices=null;
     allowed=new Set(roleModules.filter(k=>!values.includes(k)&&
       (k!=="wallet"||wallet&&root.__rdWallet&&root.__rdCan?.("wallet.enabled"))));
     if(page!=="notices"&&!allowed.has(page))page=roleModules.find(k=>allowed.has(k))||"";
     renderNav();bell.hidden=!allowed.has("home")&&!allowed.has("orders")&&!allowed.has("salary");
     setTitle(labels[page]||"Работа");
   }
   async function refresh(){
     if(!valid())return;
     if(!embedded)document.body.classList.toggle("rd-orders-open",page==="orders");
     content.hidden=page==="wallet";
     if(wallet)root.__rdWallet?.show(page==="wallet");
     if(content.hidden){content.replaceChildren();return;}
     // Keep the committed schedule frame in place until the live request settles.
     const preview=nav.rdSwipeCommit;
     if(preview){
       for(const child of preview.children)child.inert=true;
     }
     if(page==="salary"){
       if(report){void report.refresh?.();return;}
       if(!root.__rdPayrollReport?.mountManager){
         content.replaceChildren(el("p","rd-helper-muted","Загружаем зарплату…"),button("Обновить",refresh));return;
       }
       const salary=div("fp-master-payroll");content.replaceChildren(salary);
       report=root.__rdPayrollReport.mountManager(salary,{employeeId,owner:false,getScope,employeeRole:"helper",
         initialModel:recent(balance),load:loadBalance});
       return;
     }
     if(page==="settings"){
       content.replaceChildren(settingsCard(true));return;
     }
     if(!page){content.replaceChildren(el("p","rd-helper-muted","Владелец отключил все разделы."));return;}
     if(controller)return;
     const c=new AbortController();controller=c;const activePage=page;
     const timeout=setTimeout(()=>c.abort(),8000);
     const current=()=>valid()&&page===activePage&&controller===c;
     if(preview)content.replaceChildren(...preview.children);
     else content.replaceChildren(el("p","rd-helper-muted","Загружаем данные…"));
     try{
       if(page==="notices"){
         const notices=await request("rpc/rabota_helper_notices_v1","GET",undefined,{signal:c.signal});
         if(current())content.replaceChildren(makeNoticeList(notices));return;
       }
       const home=page==="home";
       schedule=null;
       if(home)homeNotices=null;
       const results=await Promise.allSettled([
         request("rpc/rabota_helper_orders_v1","GET",undefined,{signal:c.signal}).then(normalizeOrders),
         home&&allowed.has("salary")?loadBalance():Promise.resolve(null),
         home&&root.__rdCan?.("settings.notifications",true)!==false?request("rpc/rabota_helper_notices_v1","GET",undefined,{signal:c.signal}):Promise.resolve(null)
       ]);
       if(!current())return;
       content.replaceChildren();
       const rows=results[0].status==="fulfilled"?results[0].value:null;
       const model=results[1].status==="fulfilled"?results[1].value:null;
       const updates=Array.isArray(results[2].value)?results[2].value.slice(0,5):null;
       renderSchedule(content,page,rows,model,updates);
       schedule=snapshot(rows);
       if(home)homeNotices=snapshot(updates);
     }catch{if(current())content.replaceChildren(el("p","rd-helper-muted","Не удалось загрузить данные."),button("Повторить",refresh));}
     finally{clearTimeout(timeout);if(controller===c)controller=null;}
   }
   const late=()=>{if(valid()&&page==="salary"&&!report)void refresh();};
   root.addEventListener("rd:payroll-ready",late);
   setPermissions(hidden);
   if(allowed.has("wallet")&&new URLSearchParams(root.location.search).get("view")==="wallet")open("wallet");
   else void refresh();
   return {refresh,open,setPermissions(values){controller?.abort();controller=null;disposeReport();setPermissions(values);void refresh();},
     dispose(){
       if(holder){root.__rdWallet?.reset();holder.replaceWith(wallet);}
       disposed=true;resetPayroll();schedule=homeNotices=null;controller?.abort();disposeReport();root.removeEventListener("rd:payroll-ready",late);bell.remove();rootNode.replaceChildren();}};
 }
 root.__rdHelperModel={read:readPayroll,normalizeOrders,normalizeControls};
 root.__rdCreateHelperOrderPanel=orderPanel;
 root.__rdCompactHelper=()=>!root.__rdRights.ready()||
   !root.__rdCan("orders.full")&&!root.__rdCan("salary.payout")&&
   root.__rdRights.selection("salary","staff")===null&&!root.__rdCan("settings.whatsapp")&&
   !["payments","expenses","refunds","reports","business","growth","reminders","prospects"]
     .some(key=>root.__rdCan(key+".enabled"));
 root.__rdCreateHelperWorkspace=mount;
})(typeof window!=="undefined"?window:null);
