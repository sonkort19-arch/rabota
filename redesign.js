
/* Presentation-only upgrade. Navigation and presentation for the main CRM shell. */
"use strict";
(()=>{
const app=document.getElementById("appScreen");
const body=document.body;
body.classList.add("rd");
const $=id=>document.getElementById(id);
const makeNode=(tag,className,text)=>{const n=document.createElement(tag);if(className)n.className=className;if(text!=null)n.textContent=String(text);return n};
const staffShell=()=>currentRole==="manager"||currentRole==="helper"&&window.__rdRights?.ready();
const sections=["home","orders","expenses","calendar","clients","prospects","wallet","reminders","finance","reports","growth","settings"];
const managerSections=sections.map(key=>key==="finance"?"payments":key).concat("salary","refunds","assignments","notices");
const titles={assignments:"Мои назначения",notices:"Уведомления",refunds:"Возвраты",wallet:"Касса Рауля",home:"Главная",orders:"Заказы",expenses:"Расходы",calendar:"Календарь",clients:"Клиенты",prospects:"Потенциальные клиенты",reminders:"Напоминания",finance:"Финансы",payments:"Платежи",reports:"Аналитика и отчёты",growth:"Развитие MOBA",settings:"Настройки",salary:"Зарплата"};
const managerRestrictedSections=new Set(["expenses","payments","growth"]);
const moduleRoots={expenses:"exMain",growth:"gwMain"};
const ownerModules=new Map();
let helperDuties=null;
const ownerPayments=()=>window.__rdPayments?.enabled()===true;
function myEarnings(){
 return currentRole==="manager"&&window.__rdRights?.paymentsEnabled?.()&&window.__rdCan("salary.enabled")&&
   (window.__rdRights.selection("salary","staff")?.includes(currentUser?.id)??true);
}
function pageTitle(key){
 if(ownerPayments()&&key==="finance")return "Платежи";
 if(myEarnings()&&key==="salary")return "Мой заработок";
 return titles[key];
}
function pageKey(key){
 if(staffShell()&&key==="finance")return "payments";
 if(currentRole==="owner"&&key==="payments")return "finance";
 return key;
}
function canOpen(key){
 if(key==="wallet")return window.__rdCanShowModule?.(key)===true;
 if(currentRole==="owner")return key==="payroll"||sections.includes(key);
 if(!staffShell()||!managerSections.includes(key))return false;
 if(key==="assignments")return currentRole==="helper"&&window.__rdCan("orders.full")&&window.__rdCan("orders.report_helper");
 if(key==="notices")return currentRole==="helper"&&window.__rdCan("settings.notifications");
 if(window.__rdRights?.ready())return window.__rdCanShowModule(key);
 if(key==="refunds")return false;
 // Personal payroll needs no company finance permission, but respect a fully disabled account menu.
 if(key==="salary")return managerSections.some(section=>section!=="salary"&&canOpen(section));
 const allowed=window.__rdCanShowModule?.(key);
 if(key==="reports")return allowed===true&&canOpen("orders");
 return managerRestrictedSections.has(key)?allowed===true:allowed!==false;
}
function defaultPage(){
 return canOpen("orders")?"orders":managerSections.find(key=>key!=="calendar"&&canOpen(key))||null;
}
function locationPage(){
 const query=new URLSearchParams(window.location.search);
 let key=pageKey(query.get("view"));
 const financeSection=query.get("section");
 if(key==="finance"&&["payroll","expenses"].includes(financeSection))key=financeSection;
 return canOpen(key)?key:defaultPage();
}
/* Consistent, accessible outline icons: no third-party library and no remote assets. */
const iconPaths={
 prospects:'<circle cx="9.5" cy="6.8" r="4"/><path d="M2.5 21v-1a7 7 0 0 1 8.5-6.8"/><circle cx="17.3" cy="16.9" r="5.1"/><path d="M17.3 14.3v2.9l1.9 1"/>',
 reminders:'<path d="M21.5 2.5 3 10.1a.7.7 0 0 0 .04 1.32L10 14l2.58 6.96a.7.7 0 0 0 1.32.04L21.5 2.5ZM10 14 21.5 2.5"/>',
 whatsapp:'<path d="M4.1 16.9A9.4 9.4 0 1 1 7.3 20L2 21.5Z"/><path fill="currentColor" stroke="none" d="M8.2 6.9c-.4 0-1.6 1-1.6 2.5 0 2.8 4.7 7.8 8.3 7.8 1.5 0 2.5-1 2.5-2.2 0-.3-.1-.4-.4-.6l-2.4-1.2c-.3-.1-.5-.1-.7.2l-1 1.2a8.6 8.6 0 0 1-3.6-3.2l.9-1.1c.2-.3.2-.5.1-.8l-1-2.3c-.1-.3-.5-.3-1.1-.3Z"/>',
 tick:'<path d="m4 12 5 5L20 6"/>',
 history:'<path d="M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l4 2"/>',
 sliders:'<path d="M2 7h5m6 0h9M2 17h10m6 0h4"/><circle cx="10" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
 bag:'<path d="M5 7h14l2 13H3L5 7Zm3 2V6a4 4 0 0 1 8 0v3"/>',
 chevron:'<path d="m9 5 7 7-7 7"/>',
 expenses:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7 8h10M7 12h6M7 16h6"/>',
 home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
 orders:'<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 7h6M9 12h6M9 17h4"/>',
 calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 14h2M14 14h2M8 18h2"/>',
 clients:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
 finance:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18M16 15h3"/>',
 reports:'<path d="M4 20V11h4v9M10 20V4h4v16M16 20v-7h4v7M3 21h18"/>',
 settings:'<circle cx="12" cy="12" r="3"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
 growth:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
 search:'<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 check:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
 alert:'<path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v5m0 3v.01"/>',
 salary:'<circle cx="12" cy="12" r="9.5"/><path d="M10 17V7h3.25a2.75 2.75 0 0 1 0 5.5H8M8 15h5"/>',
 wallet:'<rect x="3" y="6" width="18" height="15" rx="3"/><path d="M4 9V6a3 3 0 0 1 3-3h11M16 13h6v5h-6a2.5 2.5 0 0 1 0-5Z"/>',
 chart:'<path d="M3 20V4M3 20h18M7 16l4-5 4 3 5-8"/>',
 plus:'<path d="M12 4v16M4 12h16"/>',
  progress:'<path d="M9.11 5.02 L10.17 4.67 L10.37 2.74 L13.63 2.74 L13.83 4.67 L14.89 5.02 L14.89 5.02 L15.89 5.53 L17.39 4.3 L19.7 6.61 L18.47 8.11 L18.98 9.11 L18.98 9.11 L19.33 10.17 L21.26 10.37 L21.26 13.63 L19.33 13.83 L18.98 14.89 L18.98 14.89 L18.47 15.89 L19.7 17.39 L17.39 19.7 L15.89 18.47 L14.89 18.98 L14.89 18.98 L13.83 19.33 L13.63 21.26 L10.37 21.26 L10.17 19.33 L9.11 18.98 L9.11 18.98 L8.11 18.47 L6.61 19.7 L4.3 17.39 L5.53 15.89 L5.02 14.89 L5.02 14.89 L4.67 13.83 L2.74 13.63 L2.74 10.37 L4.67 10.17 L5.02 9.11 L5.02 9.11 L5.53 8.11 L4.3 6.61 L6.61 4.3 L8.11 5.53 L9.11 5.02Z"/><circle cx="12" cy="12" r="2.8"/>',
 pin:'<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
 radiator:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M11 5v14M15 5v14M19 5v14M3 9h18"/>',
 thermometer:'<path d="M10 14.5V5a3 3 0 0 0-6 0v9.5a5 5 0 1 0 6 0ZM7 9v8"/><circle cx="7" cy="18" r="1.5"/><path d="M13 6h3m-3 4h3m-3 4h3"/>',
 thermometerSnow:'<path d="M10 14.5V5a3 3 0 0 0-6 0v9.5a5 5 0 1 0 6 0ZM7 13v4"/><circle cx="7" cy="18" r="1.5"/><path d="M18 3v12m-5-9 10 6m-10 0 10-6"/>',
 thermometerSun:'<path d="M10 14.5V5a3 3 0 0 0-6 0v9.5a5 5 0 1 0 6 0ZM7 6v11"/><circle cx="7" cy="18" r="1.5"/><circle cx="18" cy="8" r="2.5"/><path d="M18 2v1m0 10v1m-6-6h1m10 0h1m-2-4-.7.7m-6.6 6.6-.7.7m8 0-.7-.7m-6.6-6.6-.7-.7"/>',
 floorHeat:'<path d="m3 13 9 5 9-5M3 17l9 5 9-5M5 10c-2-2 2-4 0-6m7 6c-2-2 2-4 0-6m7 6c-2-2 2-4 0-6"/>',
 floorSkip:'<path d="m3 13 9 5 9-5M3 17l9 5 9-5M5 10c-2-2 2-4 0-6m7 6c-2-2 2-4 0-6m7 6c-2-2 2-4 0-6M3 3l18 18"/>',
 circleHelp:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 2.8c-1 .4-1 1.2-1 2.2m0 3h.01"/>',
 close:'<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
 layers:'<path d="m3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 18l9 5 9-5"/>',
 building:'<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 7h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1M10 21v-3h4v3"/>',
 store:'<path d="M3 10V7l2-4h14l2 4v3M5 10v11h14V10M9 21v-6h6v6M3 10c0 3 4 3 4 0 0 3 5 3 5 0 0 3 5 3 5 0 0 3 4 3 4 0"/>',
 percent:'<circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/><path d="M5 19 19 5"/>',
 calculator:'<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M8 6h8v3H8zM8 13h1m3 0h1m3 0h.1M8 17h1m3 0h1m3 0h.1"/>',
 shieldCheck:'<path d="M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6l-8-3Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
 save:'<path d="M4 3h13l3 3v15H4zM8 3v6h8V3M8 21v-8h8v8"/>',
 heat:'<path d="M5 20c-3-5 4-6 1-11M11 20c-3-5 4-6 1-11M17 20c-3-5 4-6 1-11"/>',
 note:'<path d="M4 4h16v13H9l-5 4V4Z"/><path d="M8 9h8M8 13h6"/>',
 phone:'<path d="M6 3h4l1 5-2.5 2c1.3 2.7 2.8 4.2 5.5 5.5l2-2.5 5 1v4c0 1.5-1.5 2.5-3.2 2.2C9.7 19.3 4.7 14.3 3.8 6.2 3.5 4.5 4.5 3 6 3Z"/>',
 phoneIncoming:'<path d="M15 3v6h6M21 3l-6 6M6 3H4a2 2 0 0 0-2 2c0 9 8 17 17 17a2 2 0 0 0 2-2v-3l-5-2-2 3c-4-2-6-4-8-8l3-2-2-5Z"/>',
 phoneOutgoing:'<path d="M15 3h6v6M15 9l6-6M6 3H4a2 2 0 0 0-2 2c0 9 8 17 17 17a2 2 0 0 0 2-2v-3l-5-2-2 3c-4-2-6-4-8-8l3-2-2-5Z"/>',
 message:'<path d="M20 11.6A8.4 8.4 0 0 1 7.7 19L3 21l1.7-4.8A8.4 8.4 0 1 1 20 11.6Z"/><path d="M9 9c1 3 2 4 5 5"/>',
 pencil:'<path d="m4 20 4.5-1 11-11a2 2 0 0 0-3-3l-11 11L4 20ZM14.5 7.5l3 3"/>',
 location:'<path d="M3 20h18"/><path d="m5 17 7-12 7 12"/>'

};
function uiIcon(name,extra=""){
 const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
 svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("fill","none");
 svg.setAttribute("stroke","currentColor");svg.setAttribute("stroke-width","1.85");
 svg.setAttribute("stroke-linecap","round");svg.setAttribute("stroke-linejoin","round");
 svg.setAttribute("aria-hidden","true");svg.classList.add("rd-svgicon");
 if(extra)svg.classList.add(extra);
 svg.innerHTML=iconPaths[name]||iconPaths.orders;return svg;
}
let activePage="home",ready=false,lastOrderKey="",rdSearchTerm="",builtRole=null,calendarMode="week",calendarMaster="",calendarStatus="",calendarHideDone=false,calendarOpened=false;
let clientsView=null,dashboardView=null,settingsHub=null,financeWorkspace=null,analyticsWorkspace=null,managerSalaryReport=null;
let dashboardSnapshot=null;
function dashboardReady(preview=false){
 const d=dashboardSnapshot;
 return d&&d.scope===accessGeneration&&d.revision===window.__rdOrdersRevision&&
   d.orders.has(getOrders())&&d.loaded===ordersLoaded&&
      (preview?d.date===masterClock().date:d.minute===Math.floor(Date.now()/60000));
}
function drawDashboard(preview=false){
 if(!dashboardView||(!preview&&activePage!=="home")||dashboardReady())return;
 // The overdue counter is time-sensitive even if the order snapshot is unchanged.
 if(preview)dashboardView.preview();
 else dashboardView.draw();
 dashboardSnapshot={scope:accessGeneration,revision:window.__rdOrdersRevision,
   orders:new WeakSet([getOrders()]),loaded:ordersLoaded,date:masterClock().date,minute:Math.floor(Date.now()/60000)};
}
const payrollScope=()=>currentRole+":"+String(currentUser?.id??"")+":"+accessGeneration;
function writeManagerSalary(intent){
 if(currentRole!=="owner")return Promise.reject(Error("Выплата доступна владельцу."));
 return dbRequest("rpc/rabota_manager_payroll_payout_v1","POST",{
   p_member:intent.employeeId,p_amount:intent.amount,p_method:intent.method,p_note:intent.note,p_request:intent.requestId});
}
function mountManagerSalary(root,employeeId,owner=false){
 const actor=currentUser?.id;
 return window.__rdPayrollReport?.mountManager(root,{employeeId,owner,getScope:payrollScope,
   load:(id,signal)=>window.__rdManagerPayroll.read(dbRequest,id,actor,{owner,signal}),
   writePayout:writeManagerSalary,
   onPayout:()=>{if(currentRole==="owner"&&currentUser?.id===actor)void refreshFinance(true);}
 });
}
function writeHelperSalary(intent){
 if(currentRole!=="owner")return Promise.reject(Error("Выплата доступна владельцу."));
 return dbRequest("rpc/rabota_helper_payout_v1","POST",{
   p_member:intent.employeeId,p_amount:intent.amount,p_method:intent.method,p_note:intent.note,p_request:intent.requestId});
}
function mountHelperSalary(root,employeeId){
 const actor=currentUser?.id,scope=payrollScope();
 return window.__rdPayrollReport?.mountManager(root,{employeeId,owner:true,employeeRole:"helper",getScope:payrollScope,
   load:(id,signal)=>window.__rdHelperModel.read(dbRequest,id,actor,{owner:true,signal}),
   writePayout:intent=>scope===payrollScope()?writeHelperSalary(intent):Promise.reject(Error("Сеанс изменился.")),
   onPayout:()=>{if(currentRole==="owner"&&currentUser?.id===actor)void refreshFinance(true);}
 });
}
function mountOwnerPayroll(root){
 if(currentRole!=="owner"||!currentUser?.id)return null;
 const actor=currentUser.id,scope=payrollScope();
 return window.__rdPayrollReport?.mountOwnerOverview(root,{
   getScope:payrollScope,getActor:()=>currentUser?.id,
   loadTeam:()=>window.__rdLoadTeam({force:true}),
   loadManager:(id,signal)=>window.__rdManagerPayroll.read(dbRequest,id,actor,{owner:true,signal}),
   loadHelper:(id,signal)=>window.__rdHelperModel.read(dbRequest,id,actor,{owner:true,signal}),
   writeHelper:intent=>scope===payrollScope()?writeHelperSalary(intent):Promise.reject(Error("Сеанс изменился.")),
   writeManager:intent=>scope===payrollScope()?writeManagerSalary(intent):Promise.reject(Error("Сеанс изменился.")),
   openEmployee:id=>{if(scope===payrollScope())window.__rdOpenStaffPayroll(id);}
 });
}
window.__rdResetClientView=()=>{
 clientsView?.reset();
};

let calendarWeekCache="",calendarDetailCache="",calendarMastersCache="";
let calendarFiltersOpen=false;
const calendarExpandedOrders=new Set();
function selectCalendarDate(date,openDay=false){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date||"")))return;
 const mode=openDay?"day":calendarMode;
 if(selectedDate===date&&calendarMode===mode)return;
 selectedDate=date;calendarMode=mode;drawCalendar();
}
function switchCalendarMode(mode){
 if(!["week","day","list"].includes(mode)||calendarMode===mode)return;
 calendarMode=mode;drawCalendar();
}
function syncCalendarFilterUI(){
 const nav=$("rdCalendarNavigation"),board=$("rdCalendarBoard"),button=$("rdCalendarFilterToggle");
 if(!nav||!board||!button)return;
 nav.classList.toggle("is-filters-open",calendarFiltersOpen);
 board.classList.toggle("is-filters-open",calendarFiltersOpen);
 const count=Number(Boolean(calendarMaster))+Number(Boolean(calendarStatus))+Number(calendarHideDone);
 button.textContent=count?"Фильтры ("+count+")":"Фильтры";
 button.classList.toggle("has-filters",count>0);
 button.setAttribute("aria-expanded",String(calendarFiltersOpen));
}
const orderTabFilters={calendar:{master:"",status:"",search:""},all:{master:"",status:"",search:""},history:{master:"",status:"",search:""}};
let orderFiltersOpen=false;
let summaryFilter="";
function clearQuickFilter(){summaryFilter="";}
function syncOrderFiltersButton(){
 const btn=$("rdOrdersFilterToggle");if(!btn)return;
 const dateActive=currentTab==="history"?Boolean(orderHistoryDateFilter):
   currentTab==="all"?Boolean(orderListDateFilter):false;
 const count=Number(dateActive)+Number(Boolean($("rdMasterFilter")?.value))+
   Number(Boolean($("rdStatusFilter")?.value));
 btn.textContent=count?"Фильтры ("+count+")":"Фильтры";
 btn.classList.toggle("has-filters",count>0);
 btn.setAttribute("aria-expanded",String(orderFiltersOpen));
}
function storeOrderFilters(tab){
 const state=orderTabFilters[tab];if(!state)return;
 state.master=$("rdMasterFilter")?.value||"";
 state.status=$("rdStatusFilter")?.value||"";
 state.search=rdSearchTerm;
}
function restoreOrderFilters(tab){
 const state=orderTabFilters[tab];if(!state)return;
 const master=$("rdMasterFilter"),status=$("rdStatusFilter"),search=$("rdOrderSearch");
 if(master)master.value=state.master;
 if(status)status.value=state.status;
 rdSearchTerm=state.search;
 if(search)search.value=state.search;
}
window.__rdSwitchOrderFilters=(oldTab,newTab)=>{clearQuickFilter();storeOrderFilters(oldTab);restoreOrderFilters(newTab)};
window.__rdOrderRestoreFilters=restoreOrderFilters;
function todayMoscow(){return new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())}
function dateLong(day){if(!day)return "Дата не указана";return parseDate(day).toLocaleDateString("ru-RU",{day:"numeric",month:"long"})}
function cash(num){return new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2}).format(Number(num)||0)+" ₽"}
function smText(t){return String(t||"").trim()}
function boxText(tag,text,cls){return makeNode(tag,cls||"",text)}
function sectionView(id,title){
 const n=makeNode("section","rd-view");n.id=id;
 n.setAttribute("aria-label",title);
 return n;
}
function stats(node,items){
 const wrap=makeNode("div","rd-stats");
 items.forEach(item=>{
  const label=item.label;
  const kind=label==="В работе"?"progress":label==="Новые"?"clock":
   label==="Не оплачено"||label.includes("оплач")||label.includes("Оплач")||label.includes("оплат")?"wallet":
   label.includes("Выполнено")?"check":label.includes("Клиенты")?"clients":
   label.includes("сегодня")?"calendar":"orders";
  const card=makeNode(item.filter?"button":"div","rd-stat rd-stat-"+kind+(item.filter?" rd-stat-shortcut":""));
  if(item.filter){
   card.type="button";
   card.dataset.filter=item.filter;
   card.setAttribute("aria-label","Показать заказы: "+label+", "+item.value);
   card.setAttribute("aria-pressed",String(summaryFilter===item.filter));
   card.classList.toggle("is-selected",summaryFilter===item.filter);
   card.addEventListener("click",()=>applySummaryFilter(item.filter));
  }
  const icon=makeNode("span","rd-stat-icon");
  icon.setAttribute("aria-hidden","true");
  icon.append(uiIcon(kind));
  const heading=makeNode("div","rd-stat-heading");
  heading.append(icon,boxText("small",label));
  const statBody=makeNode("div","rd-stat-body");
  statBody.append(boxText("strong",item.value,"rd-accent"),boxText("span",item.hint,"rd-stat-hint"));
  card.append(heading,statBody);wrap.append(card);
 });
 node.append(wrap);
}
const shortTitles={wallet:"Касса",prospects:"Потенциальные",reports:"Отчёты",growth:"Развитие"};
function navButton(key,mobile){const btn=makeNode("button","rd-nav-btn");btn.type="button";btn.dataset.page=key;
 const emblem=makeNode("span","rd-icon");emblem.append(uiIcon(key==="payments"?"finance":key));
 const title=mobile?shortTitles[key]||pageTitle(key):pageTitle(key);
 const caption=boxText("span",title);
 if(title!==pageTitle(key))btn.setAttribute("aria-label",pageTitle(key));
 btn.append(emblem,caption);btn.addEventListener("click",()=>navigate(key));return btn}
const optionalManagerButtons=[];
function appendNavButton(nav,key){
 if(ownerPayments()&&key==="wallet")return;
 if(["refunds","wallet"].includes(key)&&!window.__rdRights?.ready())return;
 if(["assignments","notices"].includes(key)&&currentRole!=="helper")return;
 const button=navButton(key,nav.id==="rdMobileNav");
 if(staffShell()&&(key==="refunds"||key==="wallet"||key==="reports"||managerRestrictedSections.has(key))){
  // Keep the menu position when an optional module is removed and restored.
  const marker=document.createComment(key);
  nav.append(marker);
  optionalManagerButtons.push({key,button,marker});
 }else nav.append(button);
}
const sectionScroll=new Map();
// One optional, account-bound job. Only build immediate neighbours from
// data already held by the current role. Do not fetch records on a guess.
let preparation=null;
function* nearbyViews(nav){
 const buttons=Array.from(nav.querySelectorAll("button:not([hidden]):not(:disabled)"))
   .filter(button=>button.getClientRects().length);
 const index=buttons.findIndex(button=>button.getAttribute("aria-current")==="page");
 if(index<0)return;
 for(const button of [buttons[index-1],buttons[index+1]]){
  if(!button)continue;
  const key=button.dataset.page||button.dataset.mwPage;
  if(key==="prospects"&&window.__rdCanShowModule(key))window.__rdProspects.preview();
  else if(key==="home"||key==="clients")yield* nav.rdPrepareView(key);
  yield;
 }
}
function schedulePreparation(nav){
 preparation=null;
 if(!nav?.rdPrepareView||nav.hidden||document.hidden||app.hidden||!ordersLoaded||
    !currentUser?.id||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
 const generation=accessGeneration,revision=window.__rdOrdersRevision,orders=getOrders();
 const work=preparation=nearbyViews(nav);
 function schedule(){
  if(window.requestIdleCallback)requestIdleCallback(run);
  else requestAnimationFrame(()=>setTimeout(run,0));
 }
 function run(deadline){
  if(preparation!==work)return;
  if(generation!==accessGeneration||revision!==window.__rdOrdersRevision||orders!==getOrders()||
     document.hidden||app.hidden||nav.hidden){preparation=null;return;}
  if(window.__rdModuleSwipeActive?.()){
   const settled=window.__rdAfterSwipe?.();
   if(settled)settled.then(schedule);
   else requestAnimationFrame(schedule);
   return;
  }
  const end=performance.now()+4;
  do{
   if(work.next().done){preparation=null;return;}
  }while(performance.now()<end&&(!deadline||deadline.timeRemaining()>1));
  schedule();
 }
 schedule();
}
window.__rdPrepareSwipeNeighbors=schedulePreparation;
window.addEventListener("rd:orders-synced",()=>schedulePreparation($(currentRole==="master"?"mwMasterNav":"rdMobileNav")));
function syncManagerNav(){
 if(!staffShell())return;
 for(const {key,button,marker} of optionalManagerButtons){
  if(canOpen(key)){
   if(!button.parentNode)marker.after(button);
  }else if(button.parentNode){
   button.removeAttribute("aria-current");
   button.remove();
  }
 }
 const side=$("rdSideNav"),mobile=$("rdMobileNav");
 for(const root of [side,mobile]){
  for(const button of root.querySelectorAll(".rd-nav-btn[data-page]"))
   button.hidden=!canOpen(button.dataset.page);
 }
 mobile.hidden=app.hidden||!mobile.querySelector(".rd-nav-btn:not([hidden])");
}
function build(){
 if(ready)return;
 const side=makeNode("aside","rd-shell");side.id="rdSideNav";side.setAttribute("aria-label","Главное меню");
 const brand=makeNode("div","rd-brand");brand.append(boxText("span","▰","rd-logo"));
 const brandText=makeNode("div");brandText.append(boxText("strong","Работа"),boxText("small","CRM · промывка отопления"));brand.append(brandText);side.append(brand);
 const nav=makeNode("nav","rd-nav");
 const navSections=(staffShell()?managerSections:sections).filter(key=>
  key!=="calendar"&&(currentRole!=="owner"||key!=="expenses"));
 for(const key of navSections)appendNavButton(nav,key);
 side.append(nav);
 const search=makeNode("input","rd-inline-search");
 search.id="rdOrderSearch";search.type="search";search.placeholder="Поиск по заказам";
 search.setAttribute("aria-label","Поиск по заказам");
 search.addEventListener("input",()=>{
   clearQuickFilter();
   rdSearchTerm=window.__rdOrderReference.normalize(search.value);
   filterCards();
 });
 const mobile=makeNode("nav","rd-mobilebar");mobile.id="rdMobileNav";
 mobile.setAttribute("aria-label","Основные разделы приложения");
 const primaryMobileSections=currentRole==="owner"?
  ["home","orders","finance","clients","prospects","wallet","reminders"]:["orders","home","clients","prospects","wallet","salary","reminders"];
 const additional=navSections.filter(key=>!primaryMobileSections.includes(key));
 for(const key of [...primaryMobileSections,...additional])appendNavButton(mobile,key);
 body.append(side,mobile);
 const syncMobileNavigationVisibility=()=>{
  if(app.hidden)window.__rdCloseHeaderMenus?.();
  mobile.hidden=app.hidden||(staffShell()&&defaultPage()===null);
 };
 new MutationObserver(syncMobileNavigationVisibility).observe(app,{
  attributes:true,attributeFilter:["hidden"]
 });
 syncMobileNavigationVisibility();
 const home=sectionView("rdHome","Главная");
 dashboardView=window.__rdCreateDashboardView({
  root:home,makeNode,uiIcon,stats,getOrders,todayMoscow,parseDate,dateLong,cash,normalizePhone,customerAmount,
  isActive:()=>ready&&activePage==="home",
  isOrdersLoaded:()=>ordersLoaded,
  canOpenOrders:()=>canOpen("orders"),
  canAssignOrders:()=>canOpen("orders")&&window.__rdCan("orders.assign",true),
  canShowHistory:()=>currentRole==="manager"&&canOpen("orders"),
  overdueOrders:orders=>window.__rdOrdersWorkspace?.overdueOrders?.(orders)||[],
  openDashboardOrders,openAssignOrder:orderId=>navigate("orders")&&window.__rdOpenAssignOrder?.(orderId),
  getControls:()=>{
   const entries=[];
   if(currentRole==="owner"){
    entries.push({icon:"wallet",title:pageTitle("finance"),description:"Выручка, расходы и чистая прибыль",
     action:()=>currentRole==="owner"&&navigate("finance")});
    entries.push({icon:"clients",title:"Сотрудники",description:"Команда, права и рабочие показатели",
     action:()=>{if(currentRole==="owner"&&navigate("settings"))settingsHub?.openSection("staff");}});
   }
   return entries;
  }
 });
 const clients=sectionView("rdClients","Клиенты");
 clientsView=window.__rdCreateClientsView({
  section:clients,title:titles.clients,makeNode,uiIcon,todayMoscow,getOrders,hasLoadedOrders:()=>ordersLoaded,
  isActive:()=>ready&&activePage==="clients",getSearch:()=>rdSearchTerm,normalizePhone,
  canOpenOrder:()=>canOpen("orders"),
  openOrder:(order,opener)=>{
   if(!paidOrderLocked(order)&&canEditOrder()){openForm(order.id,opener);return;}
   const back=()=>{
    if(navigate("clients",false)&&opener.isConnected)opener.focus({preventScroll:true});
   };
   if(!window.__rdOrdersWorkspace?.show({orderId:order.id,onDismiss:back,updateHistory:false}))back();
  },
  setHeader:(...args)=>window.__rdSetScreenHeader?.(...args),
  focusHeaderBack:()=>$("rdScreenBack")?.focus({preventScroll:true}),
  verticalScrollPosition,restoreVerticalScroll,customerAmount,dateLong,cash
 });
 const calendar=sectionView("rdCalendarIntro","Действия календаря");
 calendar.classList.add("rd-calendar-intro");
 const quickCalendar=makeNode("button","rd-cal-slots","Подбор времени");
 quickCalendar.type="button";
 quickCalendar.addEventListener("click",()=>window.__rdQuickSlots?.open());
 calendar.append(quickCalendar);
 const calendarNav=makeNode("div","rd-toolbar");calendarNav.id="rdCalendarNavigation";
 const previous=makeNode("button","secondary rd-cal-step","‹");
 previous.type="button";previous.title="Предыдущая неделя";previous.setAttribute("aria-label","Предыдущая неделя");
 previous.addEventListener("click",()=>selectCalendarDate(addDays(selectedDate,-7)));
 const next=makeNode("button","secondary rd-cal-step","›");
 next.type="button";next.title="Следующая неделя";next.setAttribute("aria-label","Следующая неделя");
 next.addEventListener("click",()=>selectCalendarDate(addDays(selectedDate,7)));
 const todayBtn=makeNode("button","secondary rd-cal-today","Сегодня");
 todayBtn.type="button";todayBtn.addEventListener("click",()=>selectCalendarDate(todayMoscow()));
 const calendarDateField=makeNode("div","rd-cal-date-field");
 const calendarDateLabel=makeNode("span","rd-cal-date-label");calendarDateLabel.id="rdCalendarDateLabel";calendarDateLabel.setAttribute("aria-hidden","true");
 const calendarSelect=makeNode("input");calendarSelect.type="date";calendarSelect.id="rdCalendarDate";calendarSelect.setAttribute("aria-label","Выбрать дату в расписании");
 calendarDateField.append(calendarDateLabel,calendarSelect);
 calendarSelect.addEventListener("change",()=>selectCalendarDate(calendarSelect.value));
 const calendarMasterSelect=makeNode("select");calendarMasterSelect.id="rdCalendarMaster";
 calendarMasterSelect.setAttribute("aria-label","Показать мастера");
 calendarMasterSelect.addEventListener("change",()=>{calendarMaster=calendarMasterSelect.value;drawCalendar()});
 const calendarStatusSelect=makeNode("select");calendarStatusSelect.id="rdCalendarStatus";
 calendarStatusSelect.setAttribute("aria-label","Фильтр календаря по статусу");
 [["","Все статусы"],["Записан","Записан"],["В работе","В работе"],["Выполнен","Выполнен"]].forEach(([value,label])=>{
  const o=makeNode("option","",label);o.value=value;calendarStatusSelect.append(o)
 });
 calendarStatusSelect.addEventListener("change",()=>{calendarStatus=calendarStatusSelect.value;drawCalendar()});
 const calendarFilterToggle=makeNode("button","secondary rd-cal-filter-toggle","Фильтры");
 calendarFilterToggle.id="rdCalendarFilterToggle";calendarFilterToggle.type="button";
 calendarFilterToggle.setAttribute("aria-controls","rdCalendarMaster rdCalendarStatus rdCalendarHideDone");
 calendarFilterToggle.setAttribute("aria-expanded","false");
 calendarFilterToggle.addEventListener("click",()=>{
  calendarFiltersOpen=!calendarFiltersOpen;syncCalendarFilterUI();
 });
 calendarNav.append(previous,calendarDateField,next,todayBtn,calendarFilterToggle,
  calendarMasterSelect,calendarStatusSelect);
 const board=makeNode("section","rd-panel rd-view-area rd-calendar-panel");board.id="rdCalendarBoard";
 const boardHeading=makeNode("div","rd-calendar-heading");
 const weekHeading=boxText("h2","Расписание на неделю");weekHeading.id="rdCalendarWeekTitle";
 const modes=makeNode("div","rd-calendar-modes");modes.setAttribute("role","group");modes.setAttribute("aria-label","Режим просмотра календаря");
 [["week","Неделя"],["day","День"],["list","Список"]].forEach(([mode,label])=>{
  const btn=makeNode("button","rd-calendar-mode",label);btn.type="button";btn.dataset.mode=mode;
  btn.addEventListener("click",()=>switchCalendarMode(mode));modes.append(btn)
 });
 boardHeading.append(weekHeading,modes);
 const doneLabel=makeNode("label","rd-calendar-done-toggle");
 const doneCheck=makeNode("input");doneCheck.type="checkbox";doneCheck.id="rdCalendarHideDone";
 doneCheck.addEventListener("change",()=>{calendarHideDone=doneCheck.checked;drawCalendar()});
 doneLabel.append(doneCheck,boxText("span","Скрыть выполненные"));
 const weekGrid=makeNode("div","rd-week-grid"),weekStrip=makeNode("div","rd-week-strip"),dayDetail=makeNode("div","rd-selected-day");
 weekStrip.setAttribute("role","group");weekStrip.setAttribute("aria-label","Выберите день недели");
 dayDetail.setAttribute("aria-live","polite");
 board.append(boardHeading,weekGrid,weekStrip,makeNode("div","rd-calendar-divider"),dayDetail);
 boardHeading.append(doneLabel);
 const ordersTitle=sectionView("rdOrdersIntro","Действия по заказам");
 const ordersQuick=makeNode("button","rd-orders-quick-slots","Подбор времени");
 ordersQuick.type="button";
 ordersQuick.addEventListener("click",()=>window.__rdQuickSlots?.open());
 // Two optional manual WhatsApp actions for the owner/manager.
 const raulShareTools=makeNode("div","rd-raul-share-tools");
 const raulTomorrow=makeNode("button","rd-raul-share-tomorrow","Расписание на завтра");
 raulTomorrow.type="button";
 raulTomorrow.id="rdShareRaulTomorrow";
 raulTomorrow.title="Открыть готовое расписание Рауля на завтра в WhatsApp";
 raulTomorrow.addEventListener("click",()=>window.__rdShareTomorrowRaul?.());
 const raulPhone=makeNode("button","rd-raul-share-settings","Номер WhatsApp");
 raulPhone.id="rdRaulWhatsAppSettings";
 raulPhone.type="button";
 raulPhone.title="Установить или изменить номер WhatsApp Рауля на этом устройстве";
 raulPhone.addEventListener("click",()=>window.__rdWhatsApp?.configurePhone());
 raulShareTools.append(raulTomorrow,raulPhone);
 const orderStats=makeNode("div","");orderStats.id="rdOrderStats";
 const filterToggle=makeNode("button","rd-orders-filter-toggle","Фильтры");
 filterToggle.id="rdOrdersFilterToggle";filterToggle.type="button";
 filterToggle.setAttribute("aria-controls","rdOrderToolbar");
 filterToggle.setAttribute("aria-expanded","false");
 filterToggle.addEventListener("click",()=>{
  if(window.matchMedia("(max-width: 790px)").matches){
   openMobileOrderFilters();
   return;
  }
  orderFiltersOpen=!orderFiltersOpen;
  $("rdOrderToolbar").classList.toggle("is-open",orderFiltersOpen);
  syncOrderFiltersButton();
 });
 const orderTools=makeNode("div","rd-toolbar");orderTools.id="rdOrderToolbar";
 const orderDate=makeNode("input");orderDate.type="date";orderDate.id="rdOrderDate";orderDate.setAttribute("aria-label","Фильтр по дате");orderDate.addEventListener("change",()=>{
  if(filterDialog.open)return; // Mobile sheet applies changes only on confirmation.
  if(activePage==="orders"&&currentTab==="calendar"){
    clearQuickFilter();
    if(orderDate.value){selectedDate=orderDate.value;render()}
    return;
  }
  if(currentTab==="history")orderHistoryDateFilter=orderDate.value;
  else orderListDateFilter=orderDate.value;
  clearQuickFilter();filterCards();
});
 const dateWrap=makeNode("label","rd-date-filter");dateWrap.append(boxText("span","Дата"),orderDate);
 const masterSelect=makeNode("select");masterSelect.id="rdMasterFilter";masterSelect.setAttribute("aria-label","Фильтр по мастеру");masterSelect.addEventListener("change",()=>{if(filterDialog.open)return;clearQuickFilter();filterCards()});
 const statusSelect=makeNode("select");statusSelect.id="rdStatusFilter";statusSelect.setAttribute("aria-label","Фильтр по статусу");
 [["","Все статусы"],["Записан","Записан"],["В работе","В работе"],["Выполнен","Выполнен"],["Отменён","Отменён"],["unpaid","Ожидают оплаты"]].forEach(([value,label])=>{const opt=makeNode("option","",label);opt.value=value;statusSelect.append(opt)});
 statusSelect.addEventListener("change",()=>{if(filterDialog.open)return;clearQuickFilter();filterCards()});
 const clear=makeNode("button","secondary","Сбросить");clear.type="button";clear.addEventListener("click",()=>{
  if(filterDialog.open){
   orderDate.value="";masterSelect.value="";statusSelect.value="";
   return; // Clearing draft values does not change the list until Apply.
  }
  if(currentTab==="history")orderHistoryDateFilter="";
  else if(currentTab==="all")orderListDateFilter="";
  orderDate.value=currentTab==="calendar"?selectedDate:"";
  statusSelect.value="";masterSelect.value="";rdSearchTerm="";$("rdOrderSearch").value="";
  orderTabFilters[currentTab]={master:"",status:"",search:""};
  clearQuickFilter();render();
 });
 orderTools.append(dateWrap,masterSelect,statusSelect,clear);
 const orderToolbarHome=document.createComment("desktop orders toolbar position");
 // Native dialog is in the browser's top layer, so it cannot shift the orders list.
 const filterDialog=makeNode("dialog","rd-orders-filters-dialog");
 filterDialog.id="rdOrdersFilterDialog";
 filterDialog.setAttribute("aria-labelledby","rdOrdersFilterTitle");
 filterDialog.setAttribute("aria-modal","true");
 const sheetHeading=makeNode("div","rd-orders-filter-heading");
 const sheetTitle=makeNode("h2","rd-orders-filter-title","Фильтры заказов");
 sheetTitle.id="rdOrdersFilterTitle";
 const sheetClose=makeNode("button","rd-orders-filter-close","Закрыть");
 sheetClose.type="button";sheetClose.setAttribute("aria-label","Закрыть фильтры без применения");
 sheetHeading.append(sheetTitle,sheetClose);
 const sheetActions=makeNode("div","rd-orders-filter-actions");
 const sheetApply=makeNode("button","rd-orders-filter-apply","Применить");
 sheetApply.type="button";
 sheetActions.append(sheetApply);
 filterDialog.append(sheetHeading,sheetActions);
 body.append(filterDialog);
 let filterDraft=null;
 function closeMobileOrderFilters(apply=false){
  if(!filterDialog.open)return;
  filterDialog.close(apply?"apply":"cancel");
  finishMobileOrderFilters(); // Restore draft synchronously; 'close' event is queued.
 }
 function openMobileOrderFilters(){
  if(filterDialog.open)return;
  filterDraft={
   date:orderDate.value,master:masterSelect.value,status:statusSelect.value,
   tab:currentTab
  };
  filterDialog.insertBefore(orderTools,sheetActions);
  sheetActions.prepend(clear);
  filterDialog.returnValue="cancel";
  orderFiltersOpen=true;
  syncOrderFiltersButton();
  filterDialog.showModal();
  sheetClose.focus({preventScroll:true});
 }
 sheetClose.addEventListener("click",()=>closeMobileOrderFilters());
 sheetApply.addEventListener("click",()=>closeMobileOrderFilters(true));
 filterDialog.addEventListener("cancel",event=>{
  event.preventDefault();closeMobileOrderFilters();
 });
 filterDialog.addEventListener("click",event=>{
  if(event.target===filterDialog)closeMobileOrderFilters();
 });
 function finishMobileOrderFilters(){
  if(!filterDraft)return;
  const applied=filterDialog.returnValue==="apply"&&filterDraft.tab===currentTab;
  if(!applied&&filterDraft){
   orderDate.value=filterDraft.date;
   masterSelect.value=filterDraft.master;
   statusSelect.value=filterDraft.status;
  }
  if(orderToolbarHome.parentNode)
   orderToolbarHome.parentNode.insertBefore(orderTools,orderToolbarHome);
  orderTools.append(clear);
  orderFiltersOpen=false;
  orderTools.classList.remove("is-open");
  if(applied){
   if(currentTab==="history")orderHistoryDateFilter=orderDate.value;
   else if(currentTab==="all")orderListDateFilter=orderDate.value;
   clearQuickFilter();
   filterCards();
  }
  syncOrderFiltersButton();
  filterDraft=null;
  if(activePage==="orders")filterToggle.focus({preventScroll:true});
 }
 filterDialog.addEventListener("close",()=>{
  if(!filterDialog.open)finishMobileOrderFilters();
 });
 window.__rdCloseOrderFilters=closeMobileOrderFilters;
 window.addEventListener("resize",()=>{
  if(filterDialog.open&&window.innerWidth>790)closeMobileOrderFilters();
 });
 const reports=sectionView("rdReports",titles.reports);
 if(currentRole==="owner"||staffShell()){
   const reportsRoot=makeNode("div","rd-reports-root");
   reports.append(reportsRoot);
   analyticsWorkspace=window.__rdCreateAnalyticsWorkspace(reportsRoot,{
     makeNode,icon:uiIcon,owner:currentRole==="owner",
     financialData:{getOrders:()=>window.__rdOwnerReportOrders?.()??[],
       getOperations:()=>window.__rdOwnerReportOperations?.()??[],
       getRaulMasterId:()=>window.__rdReportMasterId?.(),
       getPayroll:()=>window.__rdPayrollSnapshot?.(),
       getFinanceStatus:()=>window.__rdFinanceStatus?.()},
     orderData:{getOrders,getReady:()=>ordersLoaded,getCustomerAmount:customerAmount,normalizePhone,
       getStale:()=>!navigator.onLine||($("syncStatus").classList.contains("sync-error")&&
         $("syncStatus").classList.contains("sync-connection"))},
     isActive:()=>canOpen("reports")&&activePage==="reports"&&!app.hidden,
     setHeader:(...args)=>window.__rdSetScreenHeader?.(...args),getHeaderBack:()=>$("rdScreenBack"),
     scrollToTop:()=>restoreVerticalScroll(0),
     getCompanyStatus:()=>currentRole==="owner"?window.__rdMoneyUi?.cashbookSnapshot?.():null,
     onLoadCompany:force=>currentRole==="owner"?window.__rdMoneyUi?.cashbook?.({force}):null,
     refreshFinance:refreshOwnerProfitIfStale,refreshProfit:retryOwnerProfitReport,
     openOrder:(orderId,restoreFocus)=>openDashboardOrders({orderId,onDismiss:()=>{
       if(activePage!=="orders")return;
       navigate("reports");
       restoreFocus();
     }}),
     updateReportLocation:(section,open)=>{
       const url=new URL(window.location.href);
       if(url.searchParams.get("view")!=="reports")return;
       const current=url.searchParams.get("section");
       if(open&&current!==section)url.searchParams.set("section",section);
       else if(!open&&current===section)url.searchParams.delete("section");
       else return;
       window.history.replaceState(window.history.state,"",url);
     }
   });
 }
 window.__rdOwnerProfitReportOpen=()=>currentRole==="owner"&&activePage==="reports"&&!app.hidden&&
   Boolean(analyticsWorkspace?.profitOpen());
 window.__rdReportUpdated=()=>{
   analyticsWorkspace?.render();
   ownerModules.get("expenses")?.refreshLinks();
 };
 window.__rdOwnerPayrollUpdated=()=>financeWorkspace?.renderPayroll();
 const settings=sectionView("rdSettings","Настройки");
 let whatsappSettings,systemSettings;

 settingsHub=window.__rdCreateSettingsHub(settings,{
  isActive:()=>activePage==="settings"&&!app.hidden,
  setHeader:(...args)=>window.__rdSetScreenHeader(...args),
  scrollToTop:()=>restoreVerticalScroll(0),back:$("rdScreenBack"),heading:$("appTitle"),
  sections:{
   ...(currentRole==="owner"&&window.__rdCompanySetup&&COMPANY_ORIGIN?
    {companySetup:window.__rdCompanySetup({
     make:makeNode,rights:window.__rdRights,readTeam:()=>window.__rdLoadTeam({force:true}),
     openTeam:()=>settingsHub.openSection("staff"),
     bind:id=>sharedServices.withRequestDeadline(signal=>dbRequest("rpc/rabota_company_wallet_v1","POST",
       {p_master_id:id},{signal}),12000,"Сервер не подтвердил подключение."),
     recheck:()=>checkAccess({foreground:true})
    })}:{}),
   ...(currentRole==="owner"&&window.__rdCompanySection&&!COMPANY_ORIGIN?
    {companies:window.__rdCompanySection({request:sharedServices.companyRequest,make:makeNode})}:{}),
   ...(currentRole==="owner"?{staff:{
    mount(panel){const team=$("teamPanel");team.hidden=false;panel.append(team);},
    enter:()=>void window.__rdLoadTeam().then(()=>settingsHub.activate()),
    member:(id,section)=>window.__rdShowSettingsMember(id,section)
   },
   ...(window.__rdCreateSystemSettings?{system:{
    mount(root){
     systemSettings=window.__rdCreateSystemSettings({root,async checkConnection(signal){
      const account=currentUser?.id;
      if(!account||currentRole!=="owner")throw Error("Требуется вход владельца.");
      const rows=await dbRequest("rabota_members?select=role&user_id=eq."+
        encodeURIComponent(account)+"&active=eq.true&limit=1","GET",undefined,{signal});
      if(currentUser?.id!==account||rows[0]?.role!=="owner")throw Error("Доступ владельца не подтверждён.");
      return true;
     }});
    },
    enter:()=>systemSettings?.activate(),
    reset:()=>systemSettings?.reset()
   }}:{})
   }:{}),
   ...window.__rdBusinessSections(currentRole==="owner"),
   ...(staffShell()&&window.__rdRights.ready()?{system:window.__rdEmployeeSystemSection()}:{}),
   account:window.__rdCreateAccountSettingsSection(window.__rdAccountSettings),
   schedule:{
    allowed:()=>canOpen("orders")&&window.__rdCan("settings.schedule",true),
    mount(panel){
     const card=makeNode("div","settings-tool-card");
     card.append(makeNode("p","settings-tool-note","Найдите свободное время и откройте форму заказа."),ordersQuick);
     panel.append(card);
    },
    leave:()=>window.__rdQuickSlots?.close()
   },
   whatsapp:{
    allowed:()=>window.__rdCan("settings.whatsapp",true),
    mount(panel){
     const tools=makeNode("section","settings-tool-card");
     tools.append(makeNode("h2","settings-tools-title","Рауль"),raulShareTools);
     panel.append(tools);
     whatsappSettings=window.__rdWhatsAppSettings?.mount(panel,{masterMessages:true});
    },
    enter:()=>whatsappSettings?.open(),canClose:()=>whatsappSettings?.canClose(),
    reset:()=>whatsappSettings?.reset()
   }
  }
 });
 window.__rdOpenPayrollSettings=()=>{
   if(currentRole==="owner"&&activePage==="settings")settingsHub.openSection("payrollRules");
 };
 window.__rdSettingsStaffNavigate=(id,keyboard,section)=>settingsHub.showMember(id,keyboard,section);
 window.__rdRefreshSettingsStaffHeader=()=>settingsHub.activate();
 app.insertBefore(settings,$("ordersArea"));
 app.insertBefore(reports,$("ordersArea"));
 app.insertBefore(home,$("ordersArea"));
 app.insertBefore(clients,$("ordersArea"));
 if(currentRole==="helper"){
   const assigned=sectionView("rdAssignments","Мои назначения");assigned.hidden=true;
   app.insertBefore(assigned,$("ordersArea"));
 }
 if(staffShell()){
   const salary=sectionView("rdManagerSalary","Моя зарплата");salary.classList.add("fp-master-payroll");salary.hidden=true;
   app.insertBefore(salary,$("ordersArea"));
 }
 $("ordersArea").prepend(search,ordersTitle,orderStats,orderTools,orderToolbarHome,calendar,calendarNav,board);
 if(currentRole==="owner"&&window.__rdCompanySetup&&COMPANY_ORIGIN){
   const setup=makeNode("section","panel company-start");
   setup.id="rdCompanyStart";
   const start=makeNode("button","primary","Настроить компанию");
   start.type="button";
   start.addEventListener("click",()=>{
     if(currentRole==="owner"&&navigate("settings"))settingsHub.openSection("companySetup");
   });
   setup.append(makeNode("strong","","Добро пожаловать!"),
    makeNode("p","","До первого заказа пригласите мастера и подключите кассу."),start);
   $("ordersArea").prepend(setup);
 }
 const listHead=$("ordersArea").querySelector(".list-head");
 const listActions=makeNode("div","rd-orders-list-actions");
 listActions.append($("orderCount"),filterToggle);
 listHead.append(listActions);
 if(currentRole==="owner"){
  const moduleRequest=async(path,method,payload)=>{
   if(currentRole!=="owner"||!currentUser?.id)throw Error("Раздел доступен только владельцу.");
   return dbRequest(path,method,payload);
  };
  ownerModules.set("expenses",window.__rdCreateExpenses({
   root:$(moduleRoots.expenses),dbRequest:moduleRequest,
   loadExpenses:()=>financeModel.readOperations(),
   getExpensesSnapshot:()=>financeSnapshotReady?financeOperations:null,
   getOrders,getPayroll:()=>window.__rdPayrollSnapshot?.(),classifyExpenses:window.__rdProfitReportModel.classifyExpenses,
   onExpenseChanged:refreshFinanceAfterExpense
  }));
  financeWorkspace=window.__rdCreateFinanceWorkspace($("financePanel"),{
   cash:$("financeContent"),expenses:$(moduleRoots.expenses),expenseButton:$("newExpenseBtn"),openSection:navigate,
   openCash:()=>window.__rdOpenFinanceView?.(),closeCash:()=>window.__rdCloseCashbookDialog?.(),
   openExpenses:actor=>ownerModules.get("expenses").open(actor),closeExpenses:()=>ownerModules.get("expenses").close(),
   mountPayroll:(panel,employeeId)=>employeeId
    ?window.__rdPayrollReport?.mountStaff(panel,{employeeId,getScope:payrollScope,onBack:()=>navigate("payroll"),
      load:(id,signal)=>window.__rdStaffPayroll.read(dbRequest,id,{history:true,signal}),
      mountManager:(root,id)=>mountManagerSalary(root,id,true),mountHelper:mountHelperSalary})
    :mountOwnerPayroll(panel),
   reloadPayroll:()=>window.__rdOwnerPayrollReload?.(),closePayroll:()=>window.__rdClosePayrollDialog?.()
  });
  ownerModules.set("growth",window.__rdCreateGrowth({
   root:$(moduleRoots.growth),dbRequest:moduleRequest,scrollToTop:()=>restoreVerticalScroll(0)
  }));
 }
 mobile.rdPrepareView=function*(key){
  if(!ready||activePage===key||!canOpen(key))return;
  if(key==="home"&&home.hidden&&(currentRole!=="helper"||window.__rdCan("orders.full")))drawDashboard(true);
  if(key==="clients")yield* clientsView.prepare();
 };
 mobile.rdSwipePreview=key=>{
  if(!ready||app.hidden||activePage===key||!canOpen(key))return null;
  if(key==="finance"&&ownerPayments())return window.__rdPayments.preview();
  if(currentRole==="helper"&&!window.__rdCan("orders.full")&&["home","orders"].includes(key))return null;
  const node={home,orders:$("ordersArea"),clients,prospects:$("rdProspects"),wallet:$("rdWallet"),
    reminders:$("rdReminders"),finance:$("financePanel"),settings,salary:$("rdManagerSalary"),
    reports,growth:$(moduleRoots.growth)}[key];
  if(!node?.hidden)return null;
  // Only borrow permission-filtered menus and the current owner's ready plan.
  // Opening subpages, fetching records and changing history wait for commit.
  if(key==="settings"&&!settingsHub.previewMenu())return null;
  if(key==="reports"&&!analyticsWorkspace?.previewMenu())return null;
  if(key==="growth"&&(currentRole!=="owner"||!ownerModules.get(key)?.canPreview(currentUser?.id)))return null;
  if(key==="prospects")window.__rdProspects.preview();
  if(key==="wallet")window.__rdWallet.preview();
  let cleanup;
  if(key==="salary"){
   if(myEarnings()||currentRole!=="manager"||!currentUser?.id||!window.__rdPayrollReport?.previewSalary)return null;
   window.__rdPayrollReport.previewSalary(node,{employeeId:currentUser.id,scope:payrollScope()});
   cleanup=()=>node.replaceChildren();
  }
  // A cancelled swipe must never group the whole directory or recompute
  // dashboard statistics. Cold views use the same titled panel as other tabs.
  if(key==="home"&&!dashboardReady(true))return null;
  if(key==="clients"&&!clientsView.canPreview?.())return null;
  if(key==="finance"){
   if(!window.__rdPreviewCashbook?.())return null;
   const cash=$("financeContent"),tab=node.querySelector('[data-finance-section="finance"]');
   cash.hidden=false;tab.setAttribute("aria-current","page");
   cleanup=()=>{cash.hidden=true;tab.removeAttribute("aria-current");};
  }
  return {node,scrollTop:sectionScroll.get(key)||0,cleanup};
 };
 builtRole=currentRole;ready=true;
 if("scrollRestoration" in window.history)window.history.scrollRestoration="manual";
 syncManagerNav();
 navigate(locationPage(),false);
}
function refreshOwnerProfitIfStale(){
 if(currentRole!=="owner")return;
 const finance=window.__rdFinanceStatus?.();
 if(finance?.stale||finance?.error)void window.__rdMoneyUi?.refreshFinance?.();
}
function retryOwnerProfitReport(){
 if(currentRole!=="owner")return;
 const money=window.__rdMoneyUi;
 const cashbook=money?.cashbookSnapshot?.();
 return Promise.all([money?.refreshFinance?.(),
   !cashbook?.ready||cashbook.stale?money?.cashbook?.():null]);
}
window.__rdWorkspaceIcon=uiIcon;
function navigate(key,updateHistory=true,employeeId=null,paymentTab=null){
 key=pageKey(key);
 const needsSetup=currentRole==="owner"&&["finance","expenses","payroll","wallet"].includes(key)&&
   companySetupPending();
 if(needsSetup)key="settings";
 const newMoney=ownerPayments()&&["finance","expenses","payroll","wallet"].includes(key);
 if(newMoney){
  paymentTab=key==="wallet"?"wallet":key==="payroll"?"staff":key==="expenses"?"cash":
    paymentTab||(updateHistory?window.__rdPayments.lastTab():new URLSearchParams(location.search).get("section"))||"cash";
  if(!updateHistory&&paymentTab==="staff")employeeId=window.history.state?.rabotaPayrollEmployee;
  key="finance";
 }
 const empty=key===null&&staffShell()&&defaultPage()===null;
 if(!ready||app.hidden||(!empty&&!canOpen(key)))return false;
 if(activePage==="finance"&&ownerPayments())window.__rdPayments.rememberScroll(verticalScrollPosition());
 const finishOpen=window.__rdPerformance?.start(key,"open");
 // History and keyboard navigation can arrive before a finger releases the borrowed panel.
 window.__rdCancelModuleSwipe?.();
 const restricted=staffShell()&&managerRestrictedSections.has(key)&&!window.__rdRights.ready();
 window.__rdCloseHeaderMenus?.();
 const financeSection=!newMoney&&currentRole==="owner"&&["finance","expenses","payroll"].includes(key)?key:null;
 if(financeSection==="payroll"&&!updateHistory)employeeId=window.history.state?.rabotaPayrollEmployee;
 if(financeSection!=="payroll"&&paymentTab!=="staff"||!window.__rdStaffPayroll?.isEmployeeId(employeeId))employeeId=null;
 if(newMoney&&updateHistory){
  const u=new URL(window.location.href);
  u.searchParams.set("view","payments");
  if(paymentTab==="cash")u.searchParams.delete("section");
  else u.searchParams.set("section",paymentTab);
  if(u.href!==location.href||(history.state?.rabotaPayrollEmployee??null)!==employeeId)
    history.pushState(employeeId?{rabotaPayrollEmployee:employeeId}:null,"",u);
 }
 if(!newMoney&&!empty&&updateHistory&&(locationPage()!==key||
    (financeSection==="payroll"&&(window.history.state?.rabotaPayrollEmployee??null)!==employeeId))){
  const url=new URL(window.location.href);
  url.searchParams.set("view",financeSection?"finance":key);
  if(financeSection&&financeSection!=="finance")url.searchParams.set("section",financeSection);
  else url.searchParams.delete("section");
  window.history.pushState(employeeId?{rabotaPayrollEmployee:employeeId}:null,"",url);
 }
 const requestedCalendar=key==="calendar";
 if(requestedCalendar)key="orders";
 if(financeSection)key="finance";
 if(key!=="orders"&&$("rdOrdersFilterDialog")?.open)
  window.__rdCloseOrderFilters?.();
 const changed=activePage!==key;
 const financeSectionChanged=Boolean(financeSection&&financeWorkspace?.activeSection()!==financeSection);
 if(changed&&activePage==="settings")settingsHub?.deactivate();
 if(changed&&activePage==="salary"){managerSalaryReport?.dispose();managerSalaryReport=null;window.__rdPaymentStaff?.reset();}
 if(!changed&&ownerModules.has(key))return true;
 // At startup "home" is only a placeholder. Reading scrollTop before the
 // first Orders view forces WebKit to lay out all the unfinished sections.
 const openingOrders=key==="orders"&&window.__rdCurrentPage===undefined;
 if(!openingOrders&&(changed||financeSectionChanged)){
  sectionScroll.set(financeWorkspace?.activeSection()||activePage,$("rdMobileNav").rdSwipeFromScroll??verticalScrollPosition());
 }
 if(activePage==="orders"&&key!=="orders"){
  window.__rdOrderReschedule?.close(false);
  window.__rdClosePaymentPrompt?.();
  window.__rdCloseOrderFormForNavigation?.();
  storeOrderFilters(currentTab);
 }
 const orderSearch=$("rdOrderSearch");
 if(orderSearch)orderSearch.hidden=key!=="orders"||Boolean(window.__rdOrdersWorkspace);
 if(key!=="orders")rdSearchTerm="";
 // Update navigation and section visibility together.
 activePage=key;window.__rdCurrentPage=key;
 if($("rdNoModules"))$("rdNoModules").hidden=!empty;
 if($("rdRestrictedModule"))$("rdRestrictedModule").hidden=!restricted;
 window.__rdSetScreenHeader?.(empty?"Работа":pageTitle(key));
 const duties=currentRole==="helper"&&(["assignments","notices"].includes(key)||
   !window.__rdCan("orders.full")&&["home","orders"].includes(key));
 const isOrders=!duties&&key==="orders",isCalendar=key==="calendar";
 // Initial calendar date must be Moscow today, not the date left in the Orders tab.
 // Revisiting calendar later keeps an explicitly selected date.
 if((isOrders||isCalendar)&&!calendarOpened){selectedDate=todayMoscow();calendarOpened=true;}
 $("ordersArea").hidden=!(isOrders||isCalendar);
 if($("rdCompanyStart"))$("rdCompanyStart").hidden=!isOrders||!window.__rdRights.ready()||Boolean(window.__rdRights.walletMasterId());
 const dismissedCashbook=financeSection?financeWorkspace?.show(financeSection,currentUser?.id,{employeeId}):financeWorkspace?.hide();
 $("rdHome").hidden=duties||key!=="home";
 if($("rdAssignments")){
  helperDuties?.dispose();helperDuties=null;
  $("rdAssignments").hidden=!duties;
  if(duties)helperDuties=window.__rdCreateHelperWorkspace($("rdAssignments"),{
   request:dbRequest,getScope:()=>accessGeneration,employeeId:currentUser.id,
   hidden:["settings","wallet",...(!canOpen("salary")||window.__rdEmployeeFinance?.visible("salary")?["salary"]:[])],
   setTitle:()=>{},embedded:true,initial:key==="assignments"?"orders":key
  });
 }
 window.__rdReminders.show(key==="reminders");
 window.__rdProspects.show(key==="prospects");
 if(newMoney)window.__rdPayments.show(paymentTab,employeeId);
 else{window.__rdPayments?.hide();window.__rdWallet?.show(key==="wallet");}
 $("rdClients").hidden=key!=="clients";
 $("rdSettings").hidden=key!=="settings";
 if($("rdManagerSalary"))$("rdManagerSalary").hidden=key!=="salary";
 $("rdReports").hidden=restricted||key!=="reports";
 for(const [section,id] of Object.entries(moduleRoots))
  if(section!=="expenses"||!financeWorkspace)$(id).hidden=restricted||key!==section;
 const selfSalary=key==="salary"&&myEarnings();
 const delegated=staffShell()&&window.__rdEmployeeFinance?.show(selfSalary?"":key,currentRole);
 if(delegated&&$("rdManagerSalary"))$("rdManagerSalary").hidden=true;
 $("rdOrdersIntro").hidden=!isOrders;
 $("rdOrderStats").hidden=!isOrders;
 $("rdOrderToolbar").hidden=!isOrders;
 $("rdCalendarIntro").hidden=!isCalendar;
 $("rdCalendarBoard").hidden=!isCalendar;
 $("rdCalendarNavigation").hidden=!isCalendar;
 $("calendarPanel").hidden=true;
 $("ordersArea").querySelector(".tabs").hidden=!isOrders;
 $("ordersArea").querySelector(".list-head").hidden=!isOrders;
 $("orders").hidden=!isOrders;
 $("newOrderBtn").hidden=!isOrders||!canCreateOrder();
 app.className=app.className.replace(/\brd-view-\S+/g,"").trim()+" rd-view-"+(restricted?"restricted":key||"empty");
 const desktopNav=$("rdSideNav");
 const mobileNav=$("rdMobileNav");
 const navSelector='.rd-nav-btn[data-page="'+key+'"]';
 window.__rdSetActiveNavItem(desktopNav,desktopNav.querySelector(navSelector));
 window.__rdSetActiveNavItem(mobileNav,mobileNav.querySelector(navSelector));
 if(isOrders||isCalendar){
  currentTab=requestedCalendar||isCalendar?"calendar":window.__rdOrdersWorkspace?.currentMode()||"calendar";
  if(isOrders)restoreOrderFilters(currentTab);
  // A borrowed list already contains this page, including its grouped rows.
  // Leave calendar rendering to the live schedule and availability model.
  if(mobileNav.rdSwipeCommit===$("ordersArea")&&window.__rdOrdersWorkspace?.canResumeList())window.__rdOrdersWorkspace.refresh();
  else render();
 }else if(key==="home"&&!duties){drawDashboard();}
 else if(key==="clients")clientsView?.draw();
 else if(key==="reports")analyticsWorkspace?.activate(new URLSearchParams(window.location.search).get("section"));
 else if(key==="salary"&&staffShell()&&!delegated)showManagerSalary();
 else if(!restricted)ownerModules.get(key)?.open(currentUser.id);
 if(!isOrders&&!isCalendar)window.__rdOrdersWorkspace?.refresh();
 const scrollTop=newMoney?window.__rdPayments.scrollTop():
   changed||financeSectionChanged?sectionScroll.get(financeSection||key)||0:0;
 // The dock stopped momentum on horizontal lock. Avoid forcing layout
 // between the panel handoff and the first paint of the committed view.
 if(scrollTop||mobileNav.rdSwipeFromScroll!==0)restoreVerticalScroll(scrollTop);
 if(key==="settings")settingsHub?.activate();
 if(needsSetup)settingsHub?.openSection("companySetup");
 if(dismissedCashbook)$("appTitle").focus({preventScroll:true});
 finishOpen?.();
 schedulePreparation(mobileNav);
 return true;
}
function showManagerSalary(){
 const root=$("rdManagerSalary");
 if(root&&!root.hidden&&!app.hidden&&activePage==="salary"&&myEarnings()){
  const actor=currentUser.id,scope=accessGeneration;
  const active=()=>currentUser?.id===actor&&scope===accessGeneration&&activePage==="salary"&&myEarnings();
  const refresh=()=>{
    if(!active())return;
    const otherStaff=window.__rdRights.selection("salary","staff")?.some(id=>id!==actor);
    const delegated=otherStaff&&window.__rdEmployeeFinance?.visible("salary")?()=>{
      if(!active()||!window.__rdEmployeeFinance.show("salary",currentRole))return;
      root.hidden=true;managerSalaryReport?.dispose();managerSalaryReport=null;
    }:null;
    window.__rdPaymentStaff.renderSelf(root,{userId:actor,actorId:actor,request:dbRequest,delegated,
      openOrder:canOpen("orders")?id=>openDashboardOrders({orderId:id,onDismiss:()=>navigate("salary")}):null});
  };
  if(!managerSalaryReport){
    managerSalaryReport={refresh,dispose:()=>window.__rdPaymentStaff.reset()};refresh();
  }
  return;
 }
 if(managerSalaryReport||!root||root.hidden||app.hidden||activePage!=="salary"||
    !staffShell()||!currentUser?.id||!canOpen("salary")||window.__rdEmployeeFinance?.visible("salary"))return;
 const actor=currentUser.id;
 managerSalaryReport=currentRole==="helper"?window.__rdPayrollReport?.mountManager(root,{
   employeeId:actor,employeeRole:"helper",owner:false,getScope:payrollScope,
   load:(id,signal)=>window.__rdHelperModel.read(dbRequest,id,actor,{owner:false,signal})
 }):mountManagerSalary(root,currentUser.id);
 if(!managerSalaryReport)root.replaceChildren(makeNode("p","fp-status-text","Загружаем зарплату…"));
}
window.addEventListener("rd:payroll-ready",showManagerSalary);
window.__rdNavigate=navigate;
window.__rdOpenStaffPayroll=id=>{
 if(currentRole!=="owner"||!window.__rdStaffPayroll?.isEmployeeId(id))return false;
 return navigate("payroll",true,id);
};
window.__rdOpenStaffOrder=id=>{
 if(currentRole!=="owner"||!navigate("orders"))return false;
 return Boolean(window.__rdOpenOrderDetail?.(String(id)));
};
window.addEventListener("popstate",()=>{
 const next=locationPage();
 if(next!=="settings"||activePage!=="settings")navigate(next,false);
});
function refreshVisibleModule(){
 window.__rdPayments?.refresh();
 if(!document.hidden&&!app.hidden)void helperDuties?.refresh();
 if(!document.hidden&&!app.hidden&&currentRole==="manager"&&activePage==="salary")void managerSalaryReport?.refresh();
 if(!document.hidden&&!app.hidden&&currentRole==="owner"){
  ownerModules.get(financeWorkspace?.activeSection()||activePage)?.refresh();
  financeWorkspace?.refreshPayroll();
  analyticsWorkspace?.render();
 }
}
window.addEventListener("rd:resume",refreshVisibleModule);
window.__rdResetOwnerModules=()=>{
 preparation=null;
 window.__rdPayments?.reset();
 settingsHub?.deactivate();
 settingsHub?.reset();
 window.__rdEmployeeFinance?.reset();
 helperDuties?.dispose();helperDuties=null;
 sectionScroll.clear();
 rdSearchTerm=summaryFilter="";
 for(const tab in orderTabFilters)orderTabFilters[tab]={master:"",status:"",search:""};
 calendarOpened=false;
 calendarExpandedOrders.clear();
 if($("rdOrderSearch"))$("rdOrderSearch").value="";
 window.__rdCloseHeaderMenus?.();
 for(const module of ownerModules.values())module.reset();
 dashboardView?.reset();
 dashboardSnapshot=null;
 analyticsWorkspace?.reset();
 financeWorkspace?.reset();
 managerSalaryReport?.dispose();managerSalaryReport=null;
 if($("rdManagerSalary"))$("rdManagerSalary").hidden=true;
};
function openDashboardOrders({filter="",orderId=null,date="",onDismiss}={}){
 if(!ready||!canOpen("orders"))return;
 if(window.__rdOrdersWorkspace){window.__rdOrdersWorkspace.show({filter,orderId,date,onDismiss});return;}
 navigate("orders");
 // Clear stale manual filters before selecting a dashboard shortcut.
 const dateInput=$("rdOrderDate"),master=$("rdMasterFilter"),status=$("rdStatusFilter"),search=$("rdOrderSearch");
 orderListDateFilter="";rdSearchTerm="";summaryFilter="";
 if(dateInput)dateInput.value="";
 if(master)master.value="";
 if(status)status.value="";
 if(search)search.value="";
 orderTabFilters.all={master:"",status:"",search:""};
 if(filter)applySummaryFilter(filter);
 else{
  if(date){
   orderListDateFilter=date;
   if(dateInput)dateInput.value=date;
  }
  render();
  $("ordersArea")?.querySelector(".list-head")?.scrollIntoView({block:"start",behavior:"smooth"});
 }
 if(orderId){
  const opened=window.__rdOpenOrderDetail?.(String(orderId),onDismiss);
  if(!opened)console.warn("Не удалось открыть карточку заказа из главной панели");
 }
}
function customerAmount(order){return window.__rdOrderCustomerTotal(order);}

let lastSummaryRevision=null;
function drawOrderSummary(){
 if(!ready)return;
 const el=$("rdOrderStats");
 const revision=[accessGeneration,currentRole,window.__rdOrdersRevision||0].join("/");
 if(lastSummaryRevision===revision&&el.firstElementChild){
  syncSummaryButtons();syncOrderFiltersButton();
  return;
 }
 lastSummaryRevision=revision;
 el.replaceChildren();
 const active=getOrders().filter(o=>!["Отменён","Выполнен"].includes(o.status));
 const inProgress=active.filter(o=>o.status==="В работе");
 // Payment is due only for completed, unpaid jobs; booked jobs are not debts.
 const unpaid=getOrders().filter(o=>!o.archivedFinance&&o.status==="Выполнен"&&!o.paid&&!window.__rdOrderServices.isFreeDiagnostic(o));
 stats(el,[{label:"Активные",value:String(active.length),hint:"Не завершены",filter:"active"},
 {label:"В работе",value:String(inProgress.length),hint:"Сейчас выполняют",filter:"progress"},
 {label:"Ждём оплату",value:String(unpaid.length),hint:"Выполнены без оплаты",filter:"unpaid"}]);
 const select=$("rdMasterFilter"),previous=select.value;
 select.replaceChildren();const initial=makeNode("option","","Все мастера");initial.value="";select.append(initial);
 const masters=[...new Set(getOrders().map(o=>smText(o.master)).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ru"));
 masters.forEach(master=>{const option=makeNode("option","",master);option.value=master;select.append(option)});
 select.value=masters.includes(previous)?previous:"";
 syncOrderFiltersButton();
}
function drawCalendar(){
 if(!ready||activePage!=="calendar")return;
 const calendarDate=$("rdCalendarDate");
 calendarDate.value=selectedDate;
 const boardRoot=$("rdCalendarBoard");
 const board=boardRoot.querySelector(".rd-week-grid");
 const weekStrip=boardRoot.querySelector(".rd-week-strip");
 const detail=boardRoot.querySelector(".rd-selected-day");
 const weekTitle=$("rdCalendarWeekTitle");
 const masterSelect=$("rdCalendarMaster");
 const doneLabel=boardRoot.querySelector(".rd-calendar-done-toggle");
 const allOrders=getOrders().filter(o=>o.date && o.status!=="Отменён");
 const masters=[...new Set(allOrders.map(o=>smText(o.master)).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ru"));
 if(calendarMaster && !masters.includes(calendarMaster))calendarMaster="";
 const masterKey=masters.join("\u001f");
 if(calendarMastersCache!==masterKey||!masterSelect.options.length){
  masterSelect.replaceChildren();
  const all=makeNode("option","","Все мастера");all.value="";masterSelect.append(all);
  for(const name of masters){const opt=makeNode("option","",name);opt.value=name;masterSelect.append(opt)}
  calendarMastersCache=masterKey;
 }
 masterSelect.value=calendarMaster;
  $("rdCalendarStatus").value=calendarStatus;
 $("rdCalendarHideDone").checked=calendarHideDone;
 syncCalendarFilterUI();
 // Filters are visual only. Never edit real orders during a calendar redraw.
 const orders=allOrders.filter(o=>
  (!calendarMaster||smText(o.master)===calendarMaster)&&
  (!calendarStatus||o.status===calendarStatus)&&
  (!calendarHideDone||o.status!=="Выполнен")
 );
 const monday=addDays(selectedDate,-((parseDate(selectedDate).getDay()+6)%7));
 const sunday=addDays(monday,6);
 const weekLabel=parseDate(monday).toLocaleDateString("ru-RU",{day:"numeric",month:"short"})+" – "+
  parseDate(sunday).toLocaleDateString("ru-RU",{day:"numeric",month:"short",year:"numeric"});
 const firstDate=parseDate(monday),lastDate=parseDate(sunday);
 const sameMonth=firstDate.getFullYear()===lastDate.getFullYear()&&firstDate.getMonth()===lastDate.getMonth();
 const shortWeek=sameMonth?
  firstDate.getDate()+"–"+lastDate.getDate()+" "+lastDate.toLocaleDateString("ru-RU",{month:"short"}):
  firstDate.toLocaleDateString("ru-RU",{day:"numeric",month:"short"})+"–"+
  lastDate.toLocaleDateString("ru-RU",{day:"numeric",month:"short"});
 $("rdCalendarDateLabel").textContent=calendarMode==="day"?
  parseDate(selectedDate).toLocaleDateString("ru-RU",{day:"numeric",month:"short"}):shortWeek;
 weekTitle.textContent=(calendarMode==="day"?"День":calendarMode==="list"?"Список":"Неделя")+" · "+(calendarMode==="day"?dateLong(selectedDate):weekLabel);
 boardRoot.dataset.calendarMode=calendarMode;
 boardRoot.querySelectorAll(".rd-calendar-mode").forEach(button=>{
  const selected=button.dataset.mode===calendarMode;
  button.setAttribute("aria-pressed",String(selected));
  button.classList.toggle("is-active",selected);
 });
 const today=todayMoscow(),weekDays=[];
 // Reuse the seven-day navigation until week, filters or data really change.
 const weekKey=[monday,calendarMaster,calendarStatus,String(calendarHideDone),
  String(window.__rdOrdersRevision||0)].join("|");
 const rebuildWeek=weekKey!==calendarWeekCache||board.children.length!==7||weekStrip.children.length!==7;
 if(rebuildWeek){board.replaceChildren();weekStrip.replaceChildren();}
 const detailKey=[calendarMode,calendarMode==="day"?selectedDate:monday,weekKey].join("|");
 const rebuildDetail=detailKey!==calendarDetailCache||!detail.children.length;
 const byTime=(a,b)=>String(a.time||"").localeCompare(String(b.time||""));
 const statusClass=o=>o.status==="Выполнен"?"is-done":o.status==="В работе"?"is-progress":"is-booked";
 const statusName=o=>o.status||"Записан";
 const amount=o=>{
  const total=customerAmount(o);
  return total===null?null:cash(total);
 };
 const dayCount=n=>n+" "+(n%10===1&&n%100!==11?"запись":n%10>=2&&n%10<=4&&(n%100<12||n%100>14)?"записи":"записей");
 const selectDay=date=>selectCalendarDate(date,true);
 for(let i=0;i<7;i++){
  const date=addDays(monday,i),items=orders.filter(o=>o.date===date).sort(byTime);
  weekDays.push({date,items});
  const dateObj=parseDate(date);
  if(!rebuildWeek){
   const day=board.children[i],chip=weekStrip.children[i];
   day?.classList.toggle("is-today",date===selectedDate);
   chip?.classList.toggle("is-selected",date===selectedDate);
   chip?.setAttribute("aria-pressed",String(date===selectedDate));
   continue;
  }
  const day=makeNode("section","rd-calendar-day"+(date===selectedDate?" is-today":""));
  const dayHeader=makeNode("button","rd-cal-dayhead");
  dayHeader.type="button";dayHeader.setAttribute("aria-label","Показать заявки на "+dateObj.toLocaleDateString("ru-RU"));
  dayHeader.append(boxText("strong",dateObj.toLocaleDateString("ru-RU",{weekday:"short",day:"numeric",month:"short"})));
  if(date===today)dayHeader.append(boxText("span","Сегодня","rd-cal-today-badge"));
  dayHeader.append(boxText("small",String(items.length),"rd-cal-count"));
  dayHeader.addEventListener("click",()=>selectDay(date));
  day.append(dayHeader);
  if(!items.length){
   const empty=makeNode("div","rd-cal-empty");empty.append(uiIcon("calendar"),boxText("span","Нет записей"));
   day.append(empty);
  }
  for(const o of items){
   const event=makeNode("button","rd-event "+statusClass(o));
   event.type="button";event.setAttribute("aria-label","Открыть заявку: "+(o.name||"Без имени")+" "+(o.time||""));
   const row=makeNode("span","rd-cal-event-top");
   row.append(boxText("strong",o.time||"—"),boxText("i","","rd-cal-event-dot"));
   event.append(row,boxText("b",o.name||"Без имени"),boxText("span",o.master||"Мастер не назначен"));
   const bottom=makeNode("span","rd-cal-event-bottom");
   bottom.append(boxText("em",statusName(o),"rd-cal-mini-state"));
   if(amount(o))bottom.append(boxText("small",amount(o)));
   event.append(bottom);
   event.addEventListener("click",()=>openForm(o.id));day.append(event);
  }
  board.append(day);
  const chip=makeNode("button","rd-day-chip"+(date===selectedDate?" is-selected":""));
  chip.type="button";chip.setAttribute("aria-pressed",String(date===selectedDate));
  chip.append(boxText("span",dateObj.toLocaleDateString("ru-RU",{weekday:"short"})),
   boxText("strong",String(dateObj.getDate())),boxText("small",String(items.length)));
  chip.addEventListener("click",()=>selectDay(date));weekStrip.append(chip);
 }
 calendarWeekCache=weekKey;
 if(!rebuildDetail)return;
 detail.replaceChildren();
 const detailHeading=makeNode("div","rd-selected-heading");
 const total=calendarMode==="day"?
  (weekDays.find(d=>d.date===selectedDate)?.items.length||0):
  weekDays.reduce((sum,d)=>sum+d.items.length,0);
 const title=calendarMode==="day"?
  parseDate(selectedDate).toLocaleDateString("ru-RU",{day:"numeric",month:"long",weekday:"long"}):
  "Записи за неделю";
 detailHeading.append(boxText("h3",title),boxText("span",dayCount(total),"rd-selected-count"));
 detail.append(detailHeading);
  function showOrder(o,withDate=false){
  // Native <details> keeps each card collapsed by default and keyboard accessible.
  const card=makeNode("details","rd-mobile-event rd-cal-collapsible "+statusClass(o));
  const orderKey=String(o.id);
  card.dataset.orderId=orderKey;
  card.open=calendarExpandedOrders.has(orderKey);
  card.addEventListener("toggle",()=>{
   if(card.open)calendarExpandedOrders.add(orderKey);
   else calendarExpandedOrders.delete(orderKey);
  });
  const summary=makeNode("summary","rd-cal-summary");
  const summaryContent=makeNode("div","rd-cal-summary-content");
  const heading=makeNode("div","rd-cal-summary-heading");
  heading.append(
   boxText("strong",o.time||"—","rd-cal-summary-time"),
   boxText("strong",o.name||"Без имени","rd-cal-summary-name"),
   boxText("span",statusName(o),"rd-calendar-badge "+statusClass(o))
  );
  const brief=withDate&&o.date?
   [parseDate(o.date).toLocaleDateString("ru-RU",{day:"numeric",month:"short"}),o.master||"Мастер не назначен"]:
   [o.master||"Мастер не назначен"];
  const diagnostic=window.__rdOrderServices.isDiagnostic(o);
  if(diagnostic)brief.push(window.__rdOrderServices.workSummary(o));
  else{
   if(o.radiators!==""&&o.radiators!=null)brief.push(o.radiators+" радиаторов");
   if(o.floorLoops!==""&&o.floorLoops!=null)brief.push(o.floorLoops+" контур(ов)");
  }
  const secondary=makeNode("div","rd-cal-summary-bottom");
  secondary.append(boxText("span",brief.join(" · "),"rd-cal-summary-brief"));
  if(amount(o))secondary.append(boxText("strong",amount(o),"rd-cal-summary-price"));
  summaryContent.append(heading,secondary);
  const chevron=makeNode("span","rd-cal-summary-chevron");
  chevron.setAttribute("aria-hidden","true");
  summary.append(summaryContent,chevron);
  const expanded=makeNode("div","rd-cal-expanded");
  const referenceRow=window.__rdOrderReference?.createRow(o.orderNumber,document);
  if(referenceRow)expanded.append(referenceRow);
  if(smText(o.address))expanded.append(boxText("div",o.address,"rd-cal-expanded-address"));
  const specs=[window.__rdOrderServices.label(o)];
  if(!diagnostic){
   if(o.radiators!==""&&o.radiators!=null)specs.push("Радиаторы: "+o.radiators+" шт.");
   if(o.floorLoops!==""&&o.floorLoops!=null)specs.push("Тёплый пол: "+o.floorLoops+" контур(ов)");
  }
  expanded.append(boxText("div",specs.join(" · "),"rd-calendar-note"));
  const visibleNote=window.__rdOrderNotes?.display(o.details,currentRole)||"";
  if(smText(visibleNote))expanded.append(boxText("p",visibleNote,"rd-calendar-note"));
  const actions=makeNode("div","rd-calendar-actions");
  const phone=smText(o.phone),normalized=normalizePhone(phone);
  if(phone){
   const call=makeNode("a","rd-cal-action","Позвонить");
   call.href="tel:"+phone.replace(/[^+\d]/g,"");actions.append(call);
  }
  if(normalized){
   const whatsapp=makeNode("a","rd-cal-action rd-cal-whatsapp","WhatsApp");
   whatsapp.href="https://wa.me/"+normalized;whatsapp.target="_blank";whatsapp.rel="noopener noreferrer";
   actions.append(whatsapp);
  }
  if(currentRole==="owner"||currentRole==="manager"){
   const edit=makeNode("button","rd-cal-action rd-cal-edit","Изменить");
   edit.type="button";edit.addEventListener("click",()=>openForm(o.id));actions.append(edit);
  }
  if(actions.children.length)expanded.append(actions);
  if(!expanded.children.length)expanded.append(boxText("p","Дополнительных сведений нет.","rd-calendar-note"));
  card.append(summary,expanded);
  detail.append(card);
 }
 if(calendarMode==="week"){
  for(const d of weekDays){
   if(!d.items.length)continue;
   detail.append(boxText("h4",parseDate(d.date).toLocaleDateString("ru-RU",
    {weekday:"long",day:"numeric",month:"long"}),"rd-cal-list-day"));
   d.items.forEach(o=>showOrder(o));
  }
 }else if(calendarMode==="list"){
  for(const d of weekDays)d.items.forEach(o=>showOrder(o,true));
 }else{
  weekDays.find(d=>d.date===selectedDate)?.items.forEach(o=>showOrder(o));
 }
 if(!total)detail.append(boxText("p","На выбранный период записей нет.","rd-empty"));
 calendarDetailCache=detailKey;
}
function compactOrderCard(card){
 if(currentRole==="master"||!card)return;
 const top=card.querySelector(".card-top");
 const name=card.querySelector(".client");
 if(top&&name){
  const avatar=boxText("span",(name.textContent.trim()[0]||"К").toLocaleUpperCase("ru"),"rd-order-avatar");
  top.prepend(avatar);
 }
 const dateBadge=top?.querySelector(".date-pill");
 if(dateBadge)dateBadge.prepend(uiIcon("calendar"));
 const lines=[...card.querySelectorAll(":scope > .info")];
 const infoKind=text=>text.startsWith("Адрес:")?"pin":
  text.startsWith("Мастер:")?"clients":text.startsWith("Стоимость:")?"wallet":
  text.startsWith("Радиаторы:")?"radiator":text.startsWith("Тёплый пол:")?"heat":
  text.startsWith("Комментарий:")?"note":text.startsWith("Телефон:")?"phone":"note";
 for(const line of lines){
  const label=line.textContent.trim();
  line.classList.add("rd-info-row");
  line.prepend(uiIcon(infoKind(label)));
 }
 const actions=card.querySelector(":scope > .actions");if(!actions)return;
 for(const button of actions.querySelectorAll(".action")){
  const glyph=button.classList.contains("wa")?"message":
   button.classList.contains("edit")?"pencil":
   button.classList.contains("map-link")?"pin":"phone";
  button.prepend(uiIcon(glyph));
 }
 const expandable=lines.filter(el=>!/^(Адрес:|Мастер:|Стоимость:)/.test(el.textContent.trim()));
 if(!expandable.length)return;
 const extra=makeNode("div","rd-order-extra");extra.hidden=true;
 for(const el of expandable)extra.append(el);
 const toggle=makeNode("button","rd-order-expand","Показать детали заявки");
 toggle.type="button";toggle.setAttribute("aria-expanded","false");
 toggle.addEventListener("click",()=>{
  extra.hidden=!extra.hidden;toggle.setAttribute("aria-expanded",String(!extra.hidden));
  toggle.textContent=extra.hidden?"Показать детали заявки":"Скрыть детали";
 });
 card.insertBefore(toggle,actions);card.insertBefore(extra,actions);
}
window.__rdDecorateOrder=compactOrderCard;
function applySummaryFilter(key){
 if(activePage!=="orders"||!["active","progress","unpaid","unassigned"].includes(key))return;
 if(window.__rdOrdersWorkspace){window.__rdOrdersWorkspace.show({filter:key});return;}
 summaryFilter=summaryFilter===key?"":key;
 currentTab="all";orderListDateFilter="";
 const date=$("rdOrderDate"),master=$("rdMasterFilter"),status=$("rdStatusFilter"),search=$("rdOrderSearch");
 if(date)date.value="";if(master)master.value="";if(status)status.value="";if(search)search.value="";
 rdSearchTerm="";orderTabFilters.all={master:"",status:"",search:""};
 render();
 $("ordersArea")?.querySelector(".list-head")?.scrollIntoView({block:"start",behavior:"smooth"});
}
function syncSummaryButtons(){
 document.querySelectorAll("#rdOrderStats .rd-stat-shortcut").forEach(button=>{
  const selected=button.dataset.filter===summaryFilter;
  button.classList.toggle("is-selected",selected);
  button.setAttribute("aria-pressed",String(selected));
 });
}
function filterCards(){
 if(!ready||activePage!=="orders")return;
 if(window.__rdOrdersWorkspace?.isActive())return;
 const date=currentTab==="calendar"?"":currentTab==="history"?orderHistoryDateFilter:orderListDateFilter,
  master=$("rdMasterFilter").value,status=$("rdStatusFilter").value;
 let visible=0,total=0;
 for(const card of $("orders").querySelectorAll(".order-card")){
  total++;
  const show=(!rdSearchTerm||String(card.dataset.search||"").includes(rdSearchTerm)) &&
    (!date||card.dataset.date===date)&&(!master||card.dataset.master===master)&&
    (!status||(status==="unpaid"?card.dataset.unpaid==="true":status==="unpaid_any"?card.dataset.unpaid==="true":card.dataset.status===status))&&
    (currentTab!=="all"||!summaryFilter||
      (summaryFilter==="active"?!["Выполнен","Отменён"].includes(card.dataset.status):
       summaryFilter==="progress"?card.dataset.status==="В работе":
       summaryFilter==="unassigned"?!["Отменён","Выполнен"].includes(card.dataset.status)&&!String(card.dataset.master||"").trim():
       card.dataset.unpaid==="true"));
  card.hidden=!show;if(show)visible++;
 }
 if(total)$("orderCount").textContent=visible+" из "+total;
 syncOrderFiltersButton();
 syncSummaryButtons();
 const oldEmpty=$("rdOrderFilterEmpty");if(oldEmpty)oldEmpty.remove();
 if(total&&visible===0&&["all","history"].includes(currentTab)){
  const empty=makeNode("div","rd-order-filter-empty");empty.id="rdOrderFilterEmpty";
  empty.setAttribute("role","status");
  empty.append(boxText("strong",currentTab==="history"?"Выполненные заказы не найдены":"Заказы не найдены"),
   boxText("p","По выбранным фильтрам совпадений нет. Заказы остаются в базе."));
  const reset=makeNode("button","secondary",currentTab==="history"?"Показать всю историю":"Показать все заказы");
  reset.type="button";
  reset.addEventListener("click",()=>{
   if(currentTab==="history")orderHistoryDateFilter="";
   else orderListDateFilter="";
   $("rdOrderDate").value="";$("rdMasterFilter").value="";$("rdStatusFilter").value="";
   rdSearchTerm="";$("rdOrderSearch").value="";
   orderTabFilters[currentTab]={master:"",status:"",search:""};
   render();
  });
  empty.append(reset);$("orders").append(empty);
 }
 window.__rdOwnerParitySync?.();
}
window.__rdAccess=({visibilityChanged=false}={})=>{
 dashboardSnapshot=null;
 if(visibilityChanged){
  preparation=null;
  if(!canOpen("clients"))clientsView?.reset();
  if(!canOpen("home"))dashboardView?.reset();
  for(const key of sectionScroll.keys())if(!canOpen(key))sectionScroll.delete(key);
 }
 if(builtRole&&builtRole!==currentRole){
  // The old navigation must stay hidden even when the new document is slow.
  showScreen("startupScreen");
  window.location.reload();
  return false;
 }
 if(currentRole!=="owner"&&window.__rdRights.ready()){
  window.__rdEmployeeFinance??=window.__rdCreateDelegatedFinance({
    app,request:dbRequest,getActor:()=>currentUser?.id,scope:payrollScope,getOrders
  });
 }
 if(currentRole==="master"){builtRole=currentRole;app.classList.add("rd-master");return}
 if(currentRole!=="owner"&&!staffShell())return;
 if(!ready)build();
 else if(staffShell()){
  syncManagerNav();
  if(visibilityChanged&&!canOpen("reports"))analyticsWorkspace?.reset();
  if(visibilityChanged&&!canOpen("salary"))window.__rdPayrollReport?.resetReads?.();
  if(!visibilityChanged)navigate(locationPage(),false);
  else if(activePage===null||!canOpen(activePage)){
   navigate(defaultPage(),false);
   $("appTitle").focus({preventScroll:true});
  }
  else if(activePage==="home")drawDashboard();
  else if(activePage==="clients")clientsView?.draw();
  else if(activePage==="settings")settingsHub?.activate();
  if(visibilityChanged)schedulePreparation($("rdMobileNav"));
 }
 else {
  const requested=locationPage();
  const selected=ownerModules.get(requested);
  if(requested===activePage&&selected){
   window.__rdSetScreenHeader?.(titles[requested]);
   selected.open(currentUser.id);
  }else navigate(requested,false);
 }
};
window.__rdQuickSlotsRefresh=()=>dashboardView?.refreshSlots();
window.__rdRefresh=()=>{
 if(!ready)return;
 if(activePage==="home")drawDashboard();
 if(activePage==="calendar")drawCalendar();
 if(activePage==="clients")clientsView?.draw();
 if(activePage==="orders"){drawOrderSummary();filterCards();}
 if(financeWorkspace?.activeSection()==="expenses")ownerModules.get("expenses").refreshLinks();
 analyticsWorkspace?.render();
};
})();
