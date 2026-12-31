/* Работа — платежи, отчёты мастера и учётная касса владельца. */
"use strict";
(()=>{
  const $=id=>document.getElementById(id);
  const el=(tag,cls="",value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n};
  const append=(parent,...children)=>{parent.append(...children);return parent};
  const box=(cls,...items)=>append(el("div",cls),...items);
  const btn=(label,cls,fn)=>{const n=el("button",cls,label);n.type="button";if(fn)n.addEventListener("click",fn);return n};
  const rubFormat=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
  const rub=n=>rubFormat.format(Number(n)||0)+" ₽";
  const date=s=>{const d=new Date(s||0);return Number.isFinite(+d)?d.toLocaleString("ru-RU",{timeZone:"Europe/Moscow",day:"2-digit",month:"short",year:"numeric",hour:s?.includes("T")?"2-digit":undefined,minute:s?.includes("T")?"2-digit":undefined}):String(s||"—")};
  const parseSum=s=>{const v=String(s||"").trim().replace(/[\s\u00a0\u202f]/g,"").replace(",",".");if(!/^\d+(?:\.\d{1,2})?$/.test(v))return null;const c=Math.round(Number(v)*100);return Number.isSafeInteger(c)&&c>0?c/100:null};
  const accountName=m=>m==="cash"?"Наличные":m==="card"?"Карта":m==="mixed"?"Наличные + карта":"Не указан";
  const validMethod=m=>m==="cash"||m==="card";
  const api=()=>window.__rdMoneyUi;
  const moneyContext=()=>api()?.snapshot({summaryOnly:true});
  const isPreview=()=>/^rabota-(?:git-[a-z0-9-]+-|[a-z0-9]{7,}-)sonkort19-6069s-projects\.vercel\.app$/i.test(String(window.location?.hostname||""));
  const masterModules=[["orders","Заказы","orders"],["payments","Платежи","payments"],
    ["reports","Отчёты","reports"],["salary","Зарплата","salary"],
    ["reminders","Напоминания","reminders"],["settings","Настройки","settings"]];
  const extraModules=[["refunds","Возвраты","payments"],["home","Главная","home"],["clients","Клиенты","clients"],
    ["expenses","Расходы","expenses"],["growth","Развитие MOBA","growth"]];
  const masterNavigation=[masterModules[0],["prospects","Потенциальные клиенты","prospects"],
    ["wallet","Касса Рауля","wallet"],...masterModules.slice(1),...extraModules];
  const masterModuleLabels=new Map(masterNavigation);
  const defaultMasterModules=new Set(masterModules.map(([key])=>key));
  const normalizeMasterPage=page=>page==="calendar"?"day":page==="finance"?"payments":page;
  const masterModuleForPage=page=>page==="day"?"orders":page;
  function canShowMasterModule(key){
    if(!masterModuleLabels.has(key)||key==="refunds"&&!window.__rdRights?.ready())return false;
    // Do not reopen an account menu when the owner disabled every ordinary module.
    if(key==="salary"&&!window.__rdRights?.ready())return [...masterModuleLabels.keys()].some(section=>section!=="salary"&&canShowMasterModule(section));
    return window.__rdCanShowModule?.(key)??defaultMasterModules.has(key);
  }
  let page="day",step="menu",masterReady=false,masterProfitReport=null,masterPayrollReport=null,masterSources=null;
  let masterHomeView,masterClientsView,masterSettingsHub,masterSalaryReport,delegatedReports;
  let masterHomeSnapshot=null;
  let masterOrderSource,masterOrderUser,masterOrders=[];
  let orderQuery="",orderStatus="all",paymentMethod="all",navigationUser=null;
  let paymentBreakdownOpen=false;
  let ownerView=null,masterPaymentSignature=null,cashbookIntents=null;
  const paymentCurrency=new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",
    minimumFractionDigits:2,maximumFractionDigits:2,trailingZeroDisplay:"stripIfInteger"});
  const paymentDay=new Intl.DateTimeFormat("ru-RU",{timeZone:"Europe/Moscow",
    day:"numeric",month:"long",year:"numeric"});
  const paymentTime=new Intl.DateTimeFormat("ru-RU",{timeZone:"Europe/Moscow",
    hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const scrollPositions=new Map();
  const statusOptions=[["all","Все"],["Записан","Записаны"],
    ["В работе","В работе"],["Выполнен","Выполнены"],["Отменён","Отменены"]];
  function navIcon(name){
    const span=el("span","mw-icon");
    if(name==="reminders"||name==="prospects"||name==="wallet")return append(span,window.__rdWorkspaceIcon(name));
    const shapes={
      day:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/>',
      orders:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h8M8 15h5"/>',
      payments:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18M16 15h3"/>',
      reports:'<path d="M4 20V11M10 20V4M16 20v-9M22 20V7M2 21h21"/>',
      salary:'<circle cx="12" cy="12" r="9.5"/><path d="M10 17V7h3.25a2.75 2.75 0 0 1 0 5.5H8M8 15h5"/>',
      home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
      clients:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
      expenses:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M7 9h10M7 13h8M7 16h6"/>',
      growth:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
      alert:'<path d="M12 3 2 21h20L12 3ZM12 9v5m0 3h.01"/>',
      check:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
      settings:'<circle cx="12" cy="12" r="3"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'
    };
    span.innerHTML='<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(shapes[name]||shapes.orders)+'</svg>';
    return span;
  }
  function statusIcon(value){
    // Static SVG glyphs: status values and filter behavior remain unchanged.
    const shapes={
      all:'<path d="M4 7h16M4 12h16M4 17h16"/>',
      "Записан":'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 15l2 2 4-4"/>',
      "В работе":'<path d="M14.7 6.3a6 6 0 0 0-8 8l-4 4a2 2 0 0 0 2.8 2.8l4-4a6 6 0 0 0 8-8l-3.2 3.2-3-3z"/>',
      "Выполнен":'<circle cx="12" cy="12" r="9"/><path d="m7.5 12 3 3 6-6"/>',
      "Отменён":'<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>'
    };
    const icon=el("span","mw-filter-icon");
    icon.setAttribute("aria-hidden","true");
    icon.innerHTML='<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+shapes[value]+'</svg>';
    return icon;
  }
  function setupMaster(){
    if(masterReady||moneyContext()?.role!=="master")return;
    const app=$("appScreen"),orders=$("ordersArea"),finance=$("financePanel");
    if(!app||!orders||!finance)return;
    const reports=el("section","mw-master-reports");reports.id="mwMasterReports";reports.hidden=true;
    reports.setAttribute("aria-label","Отчёты мастера");
    const payments=el("section","mw-master-payments");payments.id="mwMasterPayments";payments.hidden=true;
    payments.setAttribute("aria-label","Платежи мастера");
    const salary=el("section","rd-view fp-master-payroll");salary.id="mwMasterSalary";salary.hidden=true;
    salary.setAttribute("aria-label","Моя зарплата");
    const settings=el("section","mw-master-settings");settings.id="mwMasterSettings";settings.hidden=true;
    settings.setAttribute("aria-label","Настройки мастера");
    let whatsappSettings;
    masterSettingsHub=window.__rdCreateSettingsHub?.(settings,{
      isActive:()=>page==="settings"&&!app.hidden&&moneyContext()?.role==="master",
      setHeader:(...args)=>window.__rdSetScreenHeader?.(...args),
      scrollToTop:()=>window.__rdViewportScroll.restore(0),back:$("rdScreenBack"),heading:$("appTitle"),
      sections:{
        ...window.__rdBusinessSections(false),
        ...(window.__rdRights.ready()?{system:window.__rdEmployeeSystemSection()}:{}),
        account:window.__rdCreateAccountSettingsSection(window.__rdAccountSettings),
        whatsapp:{
          allowed:()=>window.__rdCan("settings.whatsapp",true),
          mount:panel=>{whatsappSettings=window.__rdWhatsAppSettings?.mount(panel);},
          enter:()=>whatsappSettings?.open(),canClose:()=>whatsappSettings?.canClose(),
          reset:()=>whatsappSettings?.reset()
        },
        notifications:{
          allowed:()=>canShowMasterModule("orders")&&window.__rdCan("settings.notifications",true),
          enter:panel=>window.__rdMasterNotificationSettings?.mount(panel),
          leave:()=>window.__rdMasterNotificationSettings?.unmount()
        }
      }
    });
    const toolbar=el("section","mw-master-filterbar");toolbar.id="mwMasterFilterbar";
    toolbar.setAttribute("aria-label","Фильтры заказов");
    const search=el("input","mw-filter-search");search.type="search";
    search.placeholder="Поиск по заказам";search.autocomplete="off";
    search.setAttribute("aria-label","Поиск по имени, адресу, телефону, дате");
    search.addEventListener("input",()=>{orderQuery=window.__rdOrderReference.normalize(search.value);filterRows()});
    const filters=el("div","mw-status-filters");
    for(const [value,label] of statusOptions){
      const chip=btn("","mw-filter-chip",()=>{
        orderStatus=value;syncFilterChips(filters);filterRows();
      });
      chip.setAttribute("aria-label","Фильтр: "+label);
      chip.append(statusIcon(value));
      chip.dataset.status=value;filters.append(chip);
    }
    toolbar.append(search,filters);
    orders.insertBefore(toolbar,orders.querySelector(".tabs"));
    app.insertBefore(reports,finance);app.insertBefore(payments,finance);app.insertBefore(settings,finance);app.insertBefore(salary,finance);
    const nav=el("nav","mw-bottom-nav");nav.id="mwMasterNav";
    nav.setAttribute("aria-label","Разделы мастера");
    const destination=key=>key==="orders"&&window.__rdOrdersWorkspace?.currentMode?.()==="calendar"?"day":key;
    for(const [key,label,icon] of masterNavigation){
      const item=btn("","mw-nav-btn",()=>switchPage(destination(key)));
      item.dataset.mwPage=key;
      if(key==="wallet")item.setAttribute("aria-label",window.__rdIsWalletMaster?.()?"Моя касса":label);
      if(key==="growth"||key==="prospects")item.setAttribute("aria-label",label);
      item.append(navIcon(icon),el("span","",key==="wallet"?"Касса":key==="growth"?"Развитие":key==="prospects"?"Потенциальные":label));nav.append(item);
    }
    nav.rdPrepareView=function*(key){
      if(navigationUser!==currentUser?.id||currentRole!=="master"||!canShowMasterModule(key))return;
      if(key==="home")drawMasterHome(true);
      if(key==="clients")yield* drawMasterClients(true);
    };
    // Prepare only the hidden section from the current account's local snapshot.
    // Navigation, header updates and refreshes stay in showMasterPage.
    nav.rdSwipePreview=key=>{
      if(app.hidden||nav.hidden||!canShowMasterModule(key)||
        key===masterModuleForPage(page)||!nav.querySelector('[data-mw-page="'+key+'"]')?.getClientRects().length)return null;
      const member=moneyContext();
      if(member?.role!=="master"||!navigationUser||member.actorId!==navigationUser)return null;
      // Never filter the assigned archive or build the directory during a drag.
      if(key==="home"&&!masterHomeReady(true))return null;
      if(key==="clients"&&(masterOrderSource!==getOrders()||!masterClientsView?.canPreview?.()))return null;
      const node={orders,payments,reports,salary,settings,prospects:$("rdProspects"),wallet:$("rdWallet"),reminders:$("rdReminders"),home:$("rdHome"),clients:$("rdClients")}[key];
      if(!node?.hidden)return null;
      if(key==="prospects")window.__rdProspects.preview();
      if(key==="wallet")window.__rdWallet.preview();
      if(window.__rdEmployeeFinance?.visible(key))return null;
      if(key==="payments")renderMasterPayments({preview:true});
      if(key==="salary")renderMasterSalary(salary);
      if(key==="reports"){
        if(step!=="menu")return null;
        renderMaster({preview:true});
      }
      if(key==="settings"){
        const menu=settings.querySelector(".settings-menu:not([hidden])");
        const notices=menu?.querySelector('[data-settings-page="notifications"]');
        if(!notices||notices.hidden!==!canShowMasterModule("orders"))return null;
      }
      return node.firstChild?{node,scrollTop:scrollPositions.get(destination(key))||0}:null;
    };
    document.body.append(nav);masterReady=true;
    syncFilterChips(filters);
  }
  function syncFilterChips(filters){
    for(const chip of filters.querySelectorAll("[data-status]")){
      const active=chip.dataset.status===orderStatus;
      chip.classList.toggle("active",active);chip.setAttribute("aria-pressed",String(active));
    }
  }
  function filterRows(){
    if(window.__rdOrdersWorkspace?.isActive?.())return;
    if(page!=="orders"||moneyContext()?.role!=="master")return;
    const root=$("orders");if(!root)return;
    let heading=null,shown=0,visibleInGroup=0;
    const finishGroup=()=>{
      if(!heading)return;
      heading.hidden=visibleInGroup===0;
      const count=heading.querySelector(".muted");
      if(count)count.textContent=visibleInGroup+" "+(
        visibleInGroup%100>=11&&visibleInGroup%100<=14?"заказов":
        visibleInGroup%10===1?"заказ":
        visibleInGroup%10>=2&&visibleInGroup%10<=4?"заказа":"заказов");
    };
    for(const element of root.children){
      if(element.classList.contains("master-day-heading")){
        finishGroup();heading=element;visibleInGroup=0;
      }else if(element.classList.contains("master-schedule-card")){
        const statusMatch=orderStatus==="all"||element.dataset.status===orderStatus;
        const match=statusMatch&&(!orderQuery||String(element.dataset.search||"").includes(orderQuery));
        element.hidden=!match;
        if(match){shown++;visibleInGroup++;}
      }
    }
    finishGroup();
    const count=$("orderCount");if(count)count.textContent=shown+" шт.";
    let empty=root.querySelector(".mw-filter-empty");
    if(shown===0&&!root.querySelector(".empty")){
      if(!empty){
        empty=el("div","mw-filter-empty","По выбранным фильтрам заказов нет.");
        root.append(empty);
      }
    }else empty?.remove();
  }
  function getAssignedOrders(){
    const user=typeof currentUser!=="undefined"?currentUser?.id:null;
    const source=typeof getOrders==="function"?getOrders():null;
    if(source===masterOrderSource&&user===masterOrderUser)return masterOrders;
    masterOrderSource=source;masterOrderUser=user;
    masterOrders=user&&source?window.__rdRights.ready()?source:source.filter(order=>order.assignedUserId===user):[];
    return masterOrders;
  }
  function createMasterSection(id,key){
    const section=el("section","rd-view");section.id=id;
    section.hidden=page!==key;
    section.setAttribute("aria-label",masterModuleLabels.get(key));
    $("appScreen").insertBefore(section,$("financePanel"));
    return section;
  }
  const masterDateLong=day=>parseDate(day).toLocaleDateString("ru-RU",{day:"numeric",month:"long"});
  const customerAmount=order=>window.__rdOrderCustomerTotal(order);
  const showOrders=()=>canShowMasterModule("orders");
  function masterHomeReady(preview=false){
    const d=masterHomeSnapshot;
    return d&&d.user===navigationUser&&d.revision===window.__rdOrdersRevision&&
      d.orders.has(getOrders())&&d.loaded===ordersLoaded&&
      (preview?d.date===masterClock().date:d.minute===Math.floor(Date.now()/60000));
  }
  function drawMasterHome(preview=false){
    if(masterHomeReady())return;
    if(!masterHomeView&&window.__rdCreateDashboardView){
      const root=createMasterSection("rdHome","home");
      masterHomeView=window.__rdCreateDashboardView({
        root,makeNode:el,uiIcon:name=>navIcon({chart:"reports",calendar:"day"}[name]||name),
        stats:(parent,items)=>{
          const stats=el("div","rd-stats");
          for(const {label,value,hint} of items){
            stats.append(box("rd-stat",el("small","",label),box("rd-stat-body",
              el("strong","rd-accent",value),el("span","rd-stat-hint",hint))));
          }
          parent.append(stats);
        },
        isActive:()=>page==="home"&&canShowMasterModule("home"),getOrders:getAssignedOrders,
        isOrdersLoaded:()=>ordersLoaded,
        todayMoscow:()=>masterClock().date,parseDate,dateLong:masterDateLong,cash:rub,normalizePhone,customerAmount,
        canOpenOrders:showOrders,openDashboardOrders:options=>window.__rdOrdersWorkspace?.show(options),
        overdueOrders:rows=>window.__rdOrdersWorkspace?.overdueOrders(rows)||[],
        canAssignOrders:()=>false,openAssignOrder:()=>false,
        getControls:()=>[
          ["payments","payments","Платежи","Оплаты по своим заказам"],
          ["reports","reports","Отчёты","Свои начисления и рабочие показатели"],
          ["clients","clients","Клиенты","История своих заказов"]
        ].filter(([key])=>canShowMasterModule(key)).map(([key,icon,title,description])=>({
          icon,title,description,action:()=>canShowMasterModule(key)&&switchPage(key)
        }))
      });
    }
    if(preview)masterHomeView?.preview();
    else masterHomeView?.draw();
    masterHomeSnapshot={user:navigationUser,revision:window.__rdOrdersRevision,
      orders:new WeakSet([getOrders()]),loaded:ordersLoaded,date:masterClock().date,minute:Math.floor(Date.now()/60000)};
  }
  function drawMasterClients(preview=false){
    if(!masterClientsView&&window.__rdCreateClientsView){
      const section=createMasterSection("rdClients","clients");
      masterClientsView=window.__rdCreateClientsView({
        section,title:masterModuleLabels.get("clients"),makeNode:el,uiIcon:window.__rdWorkspaceIcon,
        todayMoscow:()=>masterClock().date,getOrders:getAssignedOrders,
        hasLoadedOrders:()=>ordersLoaded,
        isActive:()=>page==="clients",getSearch:()=>"",normalizePhone,canOpenOrder:showOrders,
        openOrder:order=>window.__rdOrdersWorkspace?.show({orderId:order.id}),
        setHeader:(...args)=>window.__rdSetScreenHeader?.(...args),
        focusHeaderBack:()=>$("rdScreenBack")?.focus({preventScroll:true}),
        verticalScrollPosition:()=>window.__rdViewportScroll.position(),
        restoreVerticalScroll:position=>window.__rdViewportScroll.restore(position),
        customerAmount,dateLong:masterDateLong,cash:rub
      });
    }
    if(preview)return masterClientsView.prepare();
    masterClientsView?.draw();
  }
  function updateNav(){
    const nav=$("mwMasterNav");if(!nav)return;
    const destination=masterModuleForPage(page);
    window.__rdSetActiveNavItem(nav,destination?nav.querySelector('[data-mw-page="'+destination+'"]'):null);
    window.__rdPrepareSwipeNeighbors?.(nav);
  }
  function syncMasterNavigation(initial=false){
    masterHomeSnapshot=null;
    const nav=$("mwMasterNav");
    // Phone notification controls are already available from the bell.
    // Keep an actual settings destination if the owner enables more tools.
    const compact=window.__rdRights?.isWalletMaster?.()&&window.__rdCan("orders.raul_workspace",false);
    const bellOnly=compact&&window.__rdCan("settings.notifications")&&
      !["settings.system","settings.whatsapp","settings.schedule","business.enabled"].some(key=>window.__rdCan(key));
    const visible=[...masterModuleLabels.keys()].filter(key=>canShowMasterModule(key)&&!(key==="settings"&&bellOnly));
    nav.classList.toggle("mw-personal-dock",Boolean(compact&&visible.length===2&&visible.includes("orders")&&visible.includes("wallet")));
    const wallet=nav.querySelector('[data-mw-page="wallet"]');
    if(wallet){
      wallet.setAttribute("aria-label",window.__rdIsWalletMaster?.()?"Моя касса":"Касса Рауля");
      const label=wallet.querySelector(":scope > span:last-of-type");
      if(label)label.textContent=compact?"Моя касса":"Касса";
    }
    if(masterSources&&(!visible.includes("reports")||!visible.includes("orders"))){
      masterSources.reset();masterSources=null;step="menu";
    }
    for(const item of nav.querySelectorAll("[data-mw-page]"))item.hidden=!visible.includes(item.dataset.mwPage);
    nav.hidden=visible.length===0;
    if(!visible.includes("clients"))masterClientsView?.reset();
    if(!visible.includes("home"))masterHomeView?.reset();
    if(!initial&&visible.includes(masterModuleForPage(page))){
      updateNav();
      if(page==="home")drawMasterHome();
      if(page==="reports")renderMaster();
      if(page==="clients")drawMasterClients();
      if(page==="settings")masterSettingsHub?.activate();
      return;
    }
    if(!initial&&page===null&&!visible.length)return;
    const requested=initial?masterModuleForPage(normalizeMasterPage(new URLSearchParams(location.search).get("view"))):null;
    const first=visible.includes(requested)?requested:visible[0]??null;
    showMasterPage(first==="orders"?"day":first,false);
  }
  function switchPage(which,restore=true){
    if(moneyContext()?.role!=="master")return;
    const destination=normalizeMasterPage(which);
    if(!canShowMasterModule(masterModuleForPage(destination)))return;
    showMasterPage(destination,restore);
  }
  function showMasterPage(which,restore){
    if(which==="day"&&!window.__rdCan("calendar.enabled",true))which="orders";
    const reports=$("mwMasterReports"),payments=$("mwMasterPayments"),
      settings=$("mwMasterSettings"),orders=$("ordersArea"),finance=$("financePanel");
    if(!reports||!payments||!orders||!finance)return;
    if(which!==page){
      window.__rdCancelModuleSwipe?.();
      if(page==="settings")masterSettingsHub?.deactivate();
      window.__rdCloseHeaderMenus?.();
      if(restore)scrollPositions.set(page,$("mwMasterNav")?.rdSwipeFromScroll??window.__rdViewportScroll.position());
    }
    page=which;
    const key=masterModuleForPage(which);
    window.__rdMasterCurrentPage=page;
    window.__rdCurrentPage=key;
    const noModules=$("rdNoModules"),restricted=$("rdRestrictedModule"),home=$("rdHome"),clients=$("rdClients");
    if(noModules)noModules.hidden=which!==null;
    const delegated=window.__rdEmployeeFinance?.show(key,"master");
    if(restricted)restricted.hidden=delegated||!key||defaultMasterModules.has(key)||key==="home"||key==="clients"||key==="prospects"||key==="wallet";
    if(home)home.hidden=key!=="home";
    if(clients)clients.hidden=key!=="clients";
    window.__rdReminders.show(key==="reminders");
    window.__rdProspects.show(key==="prospects");
    window.__rdWallet?.show(key==="wallet");
    if(which!=="reports")window.__rdSetScreenHeader?.(key==="wallet"&&window.__rdIsWalletMaster?.()?"Моя касса":masterModuleLabels.get(key)||"Работа");
    reports.hidden=which!=="reports";payments.hidden=delegated||which!=="payments";
    const salary=$("mwMasterSalary");if(salary)salary.hidden=delegated||which!=="salary";
    if(settings)settings.hidden=which!=="settings";
    const filters=$("mwMasterFilterbar");
    if(filters)filters.hidden=which!=="orders"||Boolean(window.__rdOrdersWorkspace?.isActive?.());
    const showingOrders=which==="day"||which==="orders";
    orders.hidden=!showingOrders;finance.hidden=true;
    if(which==="reports")renderMaster();
    else if(which==="salary"&&salary&&!delegated){
      renderMasterSalary(salary);
      void api()?.reloadPayroll?.({onOpen:true});
    }
    else if(which==="payments"&&!delegated)renderMasterPayments();
    else if(which==="home")drawMasterHome();
    else if(which==="clients")drawMasterClients();
    else if(showingOrders){
      if(which==="day")window.__rdSyncMasterToday?.();
      const tab=orders.querySelector('.tab[data-tab="'+(which==="day"?"calendar":"all")+'"]');
      const sameTab=tab?.dataset.tab===currentTab;
      tab?.click();
      if(sameTab&&window.__rdOrdersWorkspace?.isActive?.())render();
      if(which==="orders")filterRows();
    }
    updateNav();
    window.__rdOrdersWorkspace?.refresh?.();
    if(restore){
      const y=scrollPositions.get(which)||0;
      if(y||$("mwMasterNav")?.rdSwipeFromScroll!==0)window.__rdViewportScroll.restore(y);
    }
    if(which==="settings")masterSettingsHub?.activate();
  }
  window.__rdMasterNavigate=(which,restore=false)=>switchPage(which,restore);
  function renderMasterSalary(salary){
    if(!masterSalaryReport)masterSalaryReport=window.__rdPayrollReport?.mount(salary,{master:true,embedded:true});
    else masterSalaryReport.render();
  }
  function splitReceipt(row){
    if(row.method!=="mixed")return null;
    const cash=Math.round(row.cash*100),card=Math.round(row.card*100);
    return cash>0&&card>0&&cash+card===Math.round(row.amount*100)?{cash,card}:null;
  }
  function paymentLabel(row){
    const parts=splitReceipt(row);
    if(parts)return "Наличные "+rub(parts.cash/100)+" · карта "+rub(parts.card/100);
    return validMethod(row.method)||row.method==="mixed"?accountName(row.method):"Способ не указан";
  }
  function renderPaymentHistory(list,orders){
    list.replaceChildren();
    const filtered=orders.filter(o=>paymentMethod==="all"||(paymentMethod==="unknown"?
      !validMethod(o.method)&&o.method!=="mixed":o.method===paymentMethod));
    if(!filtered.length){
      list.append(el("p","mw-notice",orders.length?"Оплат с таким способом нет.":"Оплат по заказам пока нет."));
      return;
    }
    const payments=filtered.map(order=>{
      const timestamp=Date.parse(order.occurredAt||order.paidAt||"");
      return {order,timestamp:Number.isFinite(timestamp)?timestamp:null};
    });
    payments.sort((a,b)=>(b.timestamp??-Infinity)-(a.timestamp??-Infinity));
    let currentDay="",rows;
    for(const {order,timestamp} of payments){
      const day=timestamp===null?"Дата операции не указана":paymentDay.format(timestamp);
      if(day!==currentDay){
        currentDay=day;
        const group=el("section","mw-payment-day");
        rows=el("div","mw-payment-day-rows");
        group.append(el("h3","mw-payment-date",day),rows);list.append(group);
      }
      const name=box("mw-payment-name",el("strong","",order.name||"Клиент"));
      if(order.reference)name.append(el("span","mw-payment-reference",order.reference));
      const method=paymentLabel(order);
      const refund=order.type==="refund";
      const orderId=order.orderId??order.id;
      const item=btn("","mw-payment-row",()=>window.__rdOpenMasterOrder?.(orderId));
      item.dataset.orderId=orderId;
      item.dataset.paymentType=order.type;
      const chevron=el("span","mw-payment-chevron","›");chevron.setAttribute("aria-hidden","true");
      const detail=[timestamp===null?"":paymentTime.format(timestamp),method,refund?"Возврат клиенту":"",
        order.travelAmount>0?"Дорога "+rub(order.travelAmount):""].filter(Boolean);
      item.append(name,el("strong",refund?"mw-payment-amount mw-minus":"mw-payment-amount",
        (refund?"−":"+")+paymentCurrency.format(order.amount)),chevron,el("small","mw-payment-meta",detail.join(" · ")));
      rows.append(item);
    }
  }

  const hasSnapshot=state=>Boolean(state && (state.ready ?? !(state.loading||state.error)));
  const financeRetry=()=>api()?.refreshFinance?.();
  function retryRead(read){
    // Reads publish their error through the snapshot. A retry must not create a
    // second notification or become an unhandled rejection.
    void Promise.resolve().then(()=>read?.()).catch(()=>{});
  }
  function updateReadStatus(root,message,retry=null){
    const copy=root.firstElementChild,button=copy.nextElementSibling;
    root.hidden=!message;
    if(copy.textContent!==message)copy.textContent=message;
    copy.setAttribute("role",retry?"alert":"status");
    button.hidden=!retry;button.onclick=retry?()=>retryRead(retry):null;
  }
  function readStatus(){
    const message=el("span");message.setAttribute("role","status");
    return box("mw-finance-status",message,btn("Повторить","secondary mw-finance-retry"));
  }
  function financeStatusMessage(state){
    if(state.error)return "Не удалось загрузить финансовые данные. "+state.error;
    if(!hasSnapshot(state))return "Загружаем финансовые данные…";
    if(!state.stale&&!state.refreshError)return "";
    const time=state.updatedAt?" от "+date(new Date(state.updatedAt).toISOString()):"";
    return "Показаны данные"+time+". Обновите расчёты перед операцией."+
      (state.refreshError?" "+state.refreshError:"");
  }
  function renderMasterPayments({preview=false}={}){
    const root=$("mwMasterPayments");if(!root||root.hidden&&!preview)return;
    const cards=document.createDocumentFragment();
    let m;
    try{
      m=api()?.masterPayments?.();
      if(!m)throw Error("Данные платежей пока недоступны.");
    }catch(error){
      const message=el("p","mw-error",error.message||"Не удалось загрузить платежи.");
      message.setAttribute("role","alert");root.replaceChildren(message);return;
    }
    const ready=hasSnapshot(m),unavailable=ready&&!Array.isArray(m.receipts);
    const signature=JSON.stringify([
      m.revision,ready,m.error,m.stale,m.refreshError,
      m.revision==null?[m.receipts,m.refunds]:null
    ]);
    if(masterPaymentSignature===signature&&root.firstChild)return;
    masterPaymentSignature=signature;
    const status=readStatus();
    const message=financeStatusMessage(m)||(unavailable?"Не удалось получить журнал клиентских оплат.":"");
    if(message){
      updateReadStatus(status,message,(m.error||m.stale||m.refreshError||unavailable)?financeRetry:null);
      cards.append(status);
    }
    if(!ready||unavailable){root.replaceChildren(cards);return;}
    const rows=m.receipts.map(o=>({...o,type:"receipt"}))
      .concat((m.refunds||[]).map(o=>({...o,type:"refund"})))
      .filter(o=>o.amount!=null&&Number.isFinite(Number(o.amount))&&Number(o.amount)>=0);
    const amounts={cash:0,card:0,unknown:0};
    let travelCents=0,hasTravel=false;
    for(const o of rows){
      const cents=Math.round(Number(o.amount)*100);
      const sign=o.type==="refund"?-1:1;
      const parts=splitReceipt(o);
      if(parts){
        amounts.cash+=sign*parts.cash;
        amounts.card+=sign*parts.card;
      }else amounts[validMethod(o.method)?o.method:"unknown"]+=sign*cents;
      if(o.travelAmount>0){
        hasTravel=true;
        travelCents+=sign*Math.round(o.travelAmount*100);
      }
    }
    const total=(amounts.cash+amounts.card+amounts.unknown)/100;
    const breakdown=el("details","mw-payment-breakdown");
    breakdown.open=paymentBreakdownOpen;
    const summary=el("summary");
    summary.append(el("span","",rows.some(row=>row.type==="refund")?"Оплаты за вычетом возвратов":"Оплачено клиентами"),
      el("strong","",paymentCurrency.format(total)));
    const methodRows=el("div","mw-breakdown-lines");
    for(const [method,label] of [["cash","Наличные"],["card","Карта"],["unknown","Способ не указан"]]){
      methodRows.append(box("",el("span","",label),el("strong","",paymentCurrency.format(amounts[method]/100))));
    }
    if(hasTravel)methodRows.append(box("",el("span","","В том числе дорога"),
      el("strong","",paymentCurrency.format(travelCents/100))));
    breakdown.append(summary,methodRows);
    breakdown.addEventListener("toggle",()=>{if(breakdown.isConnected)paymentBreakdownOpen=breakdown.open;});
    cards.append(breakdown);
    // Keep the filter mounted while its native iOS picker is open.
    let heading=root.querySelector(".mw-payments-list-head");
    let list,select;
    if(heading){
      list=heading.nextElementSibling;select=heading.querySelector("select");
      while(root.firstChild!==heading)root.firstChild.remove();
      root.insertBefore(cards,heading);
    }else{
      list=el("div","mw-payments-history");
      select=el("select","mw-method-select");select.setAttribute("aria-label","Способ оплаты заказов");
      for(const [key,label] of [["all","Все способы"],["cash","Наличные"],["card","Карта"],["mixed","Наличные + карта"],["unknown","Без способа"]]){
        const option=el("option","",label);option.value=key;select.append(option);
      }
      heading=box("mw-payments-list-head",el("h2","mw-payments-heading","Оплаты заказов"),
        box("mw-method-control",select));
      root.replaceChildren(cards,heading,list);
    }
    select.value=paymentMethod;
    select.onchange=()=>{paymentMethod=select.value;renderPaymentHistory(list,rows);};
    renderPaymentHistory(list,rows);
  }
  function showMasterReport(next){
    const previous=step;
    step=next;
    renderMaster();
    window.__rdViewportScroll?.restore(0);
    const reports=$("mwMasterReports");
    const focus=next==="menu"
      ?reports?.querySelector('[data-report="'+previous+'"]')
      :$("rdScreenBack")||reports?.querySelector(".pr-back,.fp-report-back");
    focus?.focus({preventScroll:true});
  }
  function closeMasterReport(){showMasterReport("menu");}
  function updateMasterProfitHeader(){
    const report=masterProfitReport?.api;
    if(page==="reports"&&step==="orderProfit"&&report)
      window.__rdSetScreenHeader?.(report.title(),report.back,report.backLabel());
  }
  function renderMaster({preview=false}={}){
    const root=$("mwMasterReports");if(!root||root.hidden&&!preview)return;
    const m=moneyContext();
    if(!m||m.role!=="master")return;
    if(delegatedReports?.updateHeader()){
      delegatedReports.render();
      return;
    }
    const sourcesAllowed=canShowMasterModule("orders")&&window.__rdCan("reports.sources",true);
    const salaryAllowed=canShowMasterModule("salary")&&!window.__rdEmployeeFinance?.visible("salary");
    if(step==="sources"&&!sourcesAllowed||step==="detail"&&!salaryAllowed)step="menu";
    if(step==="sources"&&masterSources){
      masterSources.render();
      updateSourcesHeader();
      return;
    }
    function updateSourcesHeader(){
      if(page!=="reports"||!masterSources)return;
      if(!masterSources.isOpen()){closeMasterReport();return;}
      window.__rdSetScreenHeader?.(masterSources.title(),masterSources.back,masterSources.backLabel());
    }
    masterSources?.reset();masterSources=null;
    // On the access API every employee reads the same scoped net-profit RPC.
    // The old workspace has no endpoint for that projection.
    const profitAllowed=!window.__rdRights.ready()&&String(m.masterName||"").trim().toLocaleLowerCase("ru")==="рауль";
    if(step==="orderProfit"&&!profitAllowed)step="menu";
    if(step==="orderProfit"&&masterProfitReport?.container?.isConnected){
      updateMasterProfitHeader();
      masterProfitReport.api.render();return;
    }
    const embedded=typeof window.__rdSetScreenHeader==="function";
    const title=step==="orderProfit"?"Прибыль по заказам":step==="detail"?"Зарплата":"Отчёты";
    if(embedded&&!preview)window.__rdSetScreenHeader(title,step==="menu"?null:closeMasterReport,
      step==="menu"?"Назад":"Назад к отчётам");
    if(step==="detail"&&masterPayrollReport?.container?.isConnected){
      masterPayrollReport.api.render();return;
    }
    masterProfitReport=null;
    masterPayrollReport=null;
    delegatedReports?.reset();delegatedReports=null;
    root.replaceChildren();
    if(step==="sources"){
      const container=el("section");
      root.append(container);
      masterSources=window.__rdCreateOrderFieldReport(container,{
        owner:false,getCards:getAssignedOrders,onOpenOrder:id=>window.__rdOpenMasterOrder(id),
        onViewChange:updateSourcesHeader
      });
      masterSources.open();
      return;
    }
    if(step==="menu"){
      if(sourcesAllowed){
        const sources=btn("","mw-entry",()=>showMasterReport("sources"));
        sources.dataset.report="sources";
        sources.append(navIcon("reports"),box("mw-entry-copy",el("strong","","Откуда узнали")),
          el("span","mw-chevron","›"));
        root.append(sources);
      }
      const entry=btn("","mw-entry",()=>showMasterReport("detail"));
      entry.dataset.report="detail";
      entry.append(el("span","mw-entry-icon","▤"),box("mw-entry-copy",
        el("strong","","Зарплата"),el("small","","Баланс, начисления и выплаты")),el("span","mw-chevron","›"));
      if(salaryAllowed)root.append(entry);
      if(profitAllowed){
        const orderProfit=btn("","mw-entry",()=>showMasterReport("orderProfit"));
        orderProfit.dataset.report="orderProfit";
        orderProfit.append(el("span","mw-entry-icon","▤"),box("mw-entry-copy",
          el("strong","","Прибыль по заказам"),
          el("small","","Мои заказы, оплаты и начисления")),el("span","mw-chevron","›"));
        root.append(orderProfit);
      }
      if(window.__rdRights.ready()){
        const menu=el("section");
        menu.append(...root.children);root.append(menu);
        delegatedReports=window.__rdEmployeeReports({
          panel:root,menu,makeNode:el,icon:navIcon,
          isActive:()=>page==="reports"&&canShowMasterModule("reports"),
          setHeader:(...args)=>window.__rdSetScreenHeader?.(...args),
          resetHeader:()=>window.__rdSetScreenHeader?.("Отчёты"),getHeaderBack:()=>$("rdScreenBack"),
          orderData:{getOrders:getAssignedOrders,getReady:()=>ordersLoaded,getCustomerAmount:window.__rdOrderCustomerTotal,
            normalizePhone,getStale:()=>!navigator.onLine},
          openOrder:id=>window.__rdOpenMasterOrder(id),scrollToTop:()=>window.__rdViewportScroll.restore(0)
        });
      }
      return;
    }
    const unavailable=()=>{
      if(!embedded){
        const heading=el("header","pr-heading");
        const back=btn("Назад","pr-back",closeMasterReport);
        back.setAttribute("aria-label","Назад к отчётам");
        heading.append(back,el("h2","",title));
        root.append(heading);
      }
      root.append(el("p","mw-error","Отчёт временно недоступен."));
    };
    if(step==="orderProfit"){
      const maker=window.__rdCreateProfitReport;
      if(typeof maker!=="function"){
        unavailable();return;
      }
      const container=el("div","mw-profit-report");root.append(container);
      const report=maker(container,{
        getOrders:()=>api()?.masterReportOrders?.()||[],
        getRaulMasterId:()=>moneyContext()?.masterId||null,
        getFinanceStatus:()=>moneyContext(),
        getPayroll:()=>window.__rdPayrollSnapshot?.(),
        onRetry:financeRetry,
        onViewChange:updateMasterProfitHeader,
        startOpen:true,embedded,onBack:closeMasterReport
      });
      masterProfitReport={container,api:report};
      updateMasterProfitHeader();
      return;
    }
    if(window.__rdPayrollReport?.mount){
      const container=el("div","fp-master-payroll");
      root.append(container);
      const report=window.__rdPayrollReport.mount(container,{master:true,embedded,
        onBack:closeMasterReport
      });
      masterPayrollReport={container,api:report};
      return;
    }
    unavailable();
  }
  let closeCashbookDialog=null;
  window.__rdCloseCashbookDialog=()=>closeCashbookDialog?.()??false;
  function modalBase(title,opener){
    const overlay=el("div","mw-modal-backdrop");
    const sheet=el("section","mw-modal");
    sheet.setAttribute("role","dialog");sheet.setAttribute("aria-modal","true");sheet.setAttribute("aria-label",title);
    const dismiss=restoreFocus=>{
      if(closeCashbookDialog!==closeForNavigation)return false;
      closeCashbookDialog=null;
      overlay.remove();
      releaseFocus(restoreFocus);
      return true;
    };
    const closeForNavigation=()=>dismiss(false);
    const close=()=>{if(sheet.dataset.busy!=="1")dismiss(true);};
    const closeButton=btn("×","mw-modal-close",close);
    closeButton.setAttribute("aria-label","Закрыть окно");
    const header=box("mw-modal-header",el("h2","",title),closeButton);
    sheet.append(header);overlay.append(sheet);document.body.append(overlay);
    overlay.addEventListener("click",e=>{if(e.target===overlay)close()});
    sheet.tabIndex=-1;
    const releaseFocus=window.__rdFocusModal(overlay,sheet,close,{opener});
    closeCashbookDialog=closeForNavigation;
    return {sheet,close,closeButton};
  }
  function radioSet(name,defaultValue){
    const wrap=el("div","mw-radio-row");
    for(const [key,label] of [["cash","Наличные"],["card","Карта"]]){
      const item=el("label","mw-radio"),input=el("input");
      input.type="radio";input.name=name;input.value=key;input.checked=key===defaultValue;
      item.append(input,el("span","",label));wrap.append(item);
    }
    return {node:wrap,value:()=>wrap.querySelector("input:checked")?.value};
  }
  function field(label,control){const n=el("label","mw-field");n.append(el("span","",label),control);return n}
  function canRecordCashbook(d,book){
    return hasSnapshot(d)&&hasSnapshot(book)&&Boolean(d.accounting)&&!d.stale&&!book.stale&&!d.refreshError&&!book.refreshError;
  }
  function mountOwnerPayments(panel){
    if(!ownerView||ownerView.panel!==panel){
      const menu=el("div","mw-create-menu");menu.hidden=true;
      const create=btn("Создать ▾","mw-owner-create",()=>{
        if(isPreview()){window.alert("В предпросмотре изменения отключены.");return;}
        menu.hidden=!menu.hidden;create.setAttribute("aria-expanded",String(!menu.hidden));
      });
      create.setAttribute("aria-expanded","false");
      for(const [type,label] of [["income","＋ Создать приход"],["expense","− Создать расход"]])
        menu.append(btn(label,"mw-menu-action",()=>{
          menu.hidden=true;create.setAttribute("aria-expanded","false");openOwnerEntry(type);
        }));
      const status=readStatus(),receipt=el("p","mw-owner-receipt"),content=el("div","mw-owner-data");
      receipt.setAttribute("role","status");receipt.hidden=true;
      panel.append(box("mw-owner-payments",box("mw-owner-actions",create),menu,status,receipt,content));
      ownerView={panel,menu,create,status,receipt,content,revision:null,book:null};
    }
  }
  function ownerPayments(panel,activate=false){
    mountOwnerPayments(panel);
    updateOwnerPayments();
    if(activate)retryRead(()=>api()?.cashbook?.());
  }
  window.__rdPreviewCashbook=()=>{
    const panel=$("financeContent"),member=moneyContext();
    if(!panel||!$("financePanel")?.hidden||$("appScreen")?.hidden||member?.role!=="owner"||
      !member.actorId||window.__rdCanShowModule?.("finance")===false)return false;
    mountOwnerPayments(panel);
    updateOwnerPayments({preview:true});
    return true;
  };
  function updateOwnerPayments({preview=false}={}){
    if(!ownerView||(!preview&&(ownerView.panel.hidden||$("financePanel")?.hidden)))return;
    const {create,menu,status,content}=ownerView;
    const book=api()?.cashbookSnapshot?.();
    let d;
    try{d=api()?.ownerSnapshot?.();}
    catch(error){d={error:error?.message||"Не удалось проверить данные учётной кассы."};}
    if(!d||!book)return;
    create.disabled=!canRecordCashbook(d,book);
    if(create.disabled){
      menu.hidden=true;create.setAttribute("aria-expanded","false");
    }
    const retryFinance=Boolean(d.error||d.stale||d.refreshError);
    const retryBook=Boolean(book.error||book.stale||book.refreshError);
    const unavailable=hasSnapshot(d)&&hasSnapshot(book)&&!d.accounting;
    const message=retryFinance?financeStatusMessage(d):
      book.error?"Не удалось загрузить кассу. "+book.error:
      book.stale||book.refreshError?"Показаны последние загруженные движения кассы."+
        (book.refreshError?" "+book.refreshError:""):
      !hasSnapshot(book)||!hasSnapshot(d)?"Загружаем данные платежей…":
      unavailable?"Не удалось получить данные учётной кассы.":"";
    updateReadStatus(status,message,(retryFinance||retryBook||unavailable)?()=>Promise.all([
      (retryFinance||unavailable)&&financeRetry(),retryBook&&api().cashbook({force:true})
    ]):null);
    if(!hasSnapshot(d)||!hasSnapshot(book)||unavailable){
      if(content.firstChild)content.replaceChildren();
      ownerView.revision=null;ownerView.book=null;
      return;
    }
    const revision=JSON.stringify([d.revision??d.accounting,d.companyProfit]);
    if(ownerView.revision===revision&&ownerView.book===book.rows)return;
    ownerView.revision=revision;ownerView.book=book.rows;
    renderOwner(content,d.accounting,d.companyProfit);
  }
  function renderOwner(root,accounting,companyProfit){
    const items=[];
    const orderNote=(row,reference)=>[reference,row.method==="mixed"?paymentLabel(row):"",
      row.receiver==="master"?"Оплата у мастера":row.refundedBy==="master"?"Деньги вернул мастер":"",
      row.travelAmount>0?"Дорога "+rub(row.travelAmount):""].filter(Boolean).join(" · ");
    for(const row of accounting.receipts){
      items.push({...row,kind:"receipt",title:"Оплата заказа · "+(row.name||"Клиент"),
        occurredAt:row.occurredAt||row.paidAt,note:orderNote(row,row.reference)});
    }
    for(const row of accounting.refunds){
      items.push({...row,kind:"refund",title:"Возврат по заказу · "+(row.name||"Клиент"),
        note:orderNote(row,row.note||row.reference)});
    }
    for(const row of accounting.expenses)items.push({...row,kind:"expense",title:"Расход CRM"});
    for(const row of accounting.payouts)items.push({...row,kind:"payout",title:"Выплата зарплаты"});
    for(const row of accounting.manualEntries){
      const title=row.kind==="income"?"Прочий приход":row.kind==="expense"?"Расход кассы":"Перевод между счетами";
      items.push({...row,title,method:row.kind==="income"?row.to:row.from});
    }
    const stats=box("mw-money-stats");
    const metrics=[
      ["Остаток учётной кассы",accounting.recordedNet],["Оплаты заказов",accounting.receiptTotal],
      ["Возвраты клиентам",accounting.refundTotal],["Прочие приходы",accounting.manualIncome],
      ["Расходы CRM и кассы",accounting.expenseTotal+accounting.manualExpense],["Выплаты зарплаты",accounting.payoutTotal],
      [accounting.unverifiedMarginCount?"Подтверждённая доля компании":"Доля компании по заказам",accounting.companyShare]
    ];
    if(accounting.companyMovement){
      const movement=accounting.companyMovement;
      metrics.unshift(["Изменение наличных компании с 20.12.26",movement.cash],
        ["Изменение на карте компании с 20.12.26",movement.card]);
      if(movement.unknown)metrics.push(["Без указания кассы",movement.unknown]);
      if(movement.unconfirmed)stats.append(el("p","mw-notice",
        "Оплаты с неуточнённым получателем и связанные возвраты исключены из движения денег компании. Заказов — "+movement.unconfirmed));
    }
    if(accounting.travelReceiptTotal>0||accounting.travelRefundTotal>0||accounting.travelAccrual>0){
      metrics.push(["Поступило за дорогу",accounting.travelReceiptTotal],["Начислено за дорогу",accounting.travelAccrual]);
      if(accounting.travelRefundTotal>0)metrics.push(["Возвращено за дорогу",accounting.travelRefundTotal]);
      if(accounting.uncoveredTravel>0)metrics.push(["Дорога за счёт компании",accounting.uncoveredTravel]);
    }
    if(accounting.managerPayrollCost!==undefined)metrics.push(["Начислено менеджерам",accounting.managerPayrollCost]);
    if(companyProfit!=null)metrics.push([accounting.unverifiedMarginCount?"Учтённая прибыль":"Прибыль компании",companyProfit]);
    for(const [label,amount] of metrics)
      stats.append(box("mw-money-stat",el("small","",label),el("strong","",rub(amount))));
    root.replaceChildren(stats,el("h3","mw-subheading","История операций"));
    if(accounting.unverifiedMarginCount){
      root.insertBefore(el("p","mw-notice","Прибыль компании уточняется после сверки заказов."),stats.nextElementSibling);
    }
    const history=el("div","mw-owner-history");
    items.sort((a,b)=>String(b.occurredAt||"").localeCompare(String(a.occurredAt||"")));
    if(!items.length)history.append(el("p","mw-notice","Операций ещё нет."));
    const renderItem=row=>{
      const incoming=row.kind==="receipt"||row.kind==="income";
      const transfer=row.kind==="transfer";
      const voided=Boolean(row.voidedAt);
      const amountClass=transfer||voided?"":incoming?"mw-plus":"mw-minus";
      const entry=box("mw-owner-row",
        box("",el("strong","",row.title),el("small","",row.occurredAt?date(row.occurredAt):"Дата не указана"),el("small","",row.note||"")),
        box("mw-owner-row-right",el("strong",amountClass,
          (transfer?"⇄ ":incoming?"+":"−")+rub(row.amount)),
          el("small","",transfer?"Из прежнего учёта":accountName(row.method))));
      entry.dataset.kind=row.kind;
      if(row.orderId!=null)entry.dataset.orderId=row.orderId;
      if(voided){
        entry.dataset.status="voided";
        entry.firstElementChild.append(el("small","mw-owner-voided","Отменён · "+date(row.voidedAt)));
      }
      return entry;
    };
    const batchSize=250;
    let visible=0;
    const more=btn("Показать ещё","secondary mw-owner-more",appendHistory);
    function appendHistory(){
      const batch=items.slice(visible,visible+batchSize);
      history.append(...batch.map(renderItem));
      visible+=batch.length;
      more.hidden=visible>=items.length;
    }
    appendHistory();
    root.append(history,more);
  }
  function openOwnerEntry(kind){
    const view=ownerView;
    if(isPreview()||view?.create.disabled!==false)return;
    const actor=moneyContext();
    if(actor?.role!=="owner"||!actor.actorId)return;
    cashbookIntents??=window.__rdCreateWriteIntents("cashbook");
    view.receipt.hidden=true;
    const income=kind==="income";
    const {sheet,close,closeButton}=modalBase(income?"Создать приход":"Создать расход",view.create);
    const amount=el("input","mw-input");amount.type="text";amount.inputMode="decimal";amount.placeholder="0,00";
    const note=el("textarea","mw-input");note.rows=2;note.maxLength=240;
    note.placeholder=income?"Например: прочий доход":"Например: покупка материалов";
    const methods=radioSet("mw-owner-account","cash");
    sheet.append(field("Сумма, ₽",amount),field("Способ операции",methods.node));
    sheet.append(field("Комментарий",note));
    const error=el("p","mw-error");error.setAttribute("role","alert");
    const save=btn("Сохранить","mw-main-button"),cancel=btn("Отмена","mw-minor",close);
    const retryButton=btn("Проверить и повторить предыдущую операцию","mw-main-button");
    const newButton=btn("Создать отдельную операцию","mw-minor");
    let busy=false,choice=null;
    const sameOwner=()=>ownerView===view&&moneyContext()?.actorId===actor.actorId;
    function setSaving(saving){
      busy=saving;sheet.dataset.busy=saving?"1":"0";
      save.hidden=Boolean(choice);retryButton.hidden=newButton.hidden=!choice;
      retryButton.textContent=choice?.receipt?"Закрыть без новой записи":"Проверить и повторить предыдущую операцию";
      save.disabled=retryButton.disabled=newButton.disabled=cancel.disabled=closeButton.disabled=saving;
      amount.disabled=note.disabled=saving||Boolean(choice);
      for(const input of methods.node.querySelectorAll("input"))input.disabled=saving||Boolean(choice);
    }
    function setStatus(message,decision=null){
      choice=decision;
      error.textContent=message;
      setSaving(busy);
    }
    function showResult(message){
      view.receipt.hidden=false;
      view.receipt.textContent=message;
    }
    async function findReceipt(payload,intent){
      let entry;
      try{entry=await api().findCashbookReceipt(intent.requestId);}
      catch(error){
        if([401,403].includes(Number(error?.status))||error?.code==="42501")throw error;
        return null;
      }
      if(!entry)return null;
      if(entry.request_id!==intent.requestId||entry.created_by!==actor.actorId||entry.kind!==payload.kind||
        Number(entry.amount)!==payload.amount||entry.from_account!==payload.from||
        entry.to_account!==payload.to||entry.note!==payload.note)
        throw Error("Реквизиты сохранённой операции расходятся. Проверьте историю кассы.");
      return entry;
    }
    async function finishIntent(intent){
      try{await cashbookIntents.finish(intent)}catch(error){console.warn("Не удалось очистить номер подтверждённой операции.",error);}
    }
    async function saveEntry(payload,{retry=null,confirmedReceipt=null,independent=false,acknowledged=null}={}){
      if(!sameOwner()||busy)return;
      if(!retry&&view.create.disabled){
        setStatus("Обновите данные кассы перед сохранением.");
        return;
      }
      setSaving(true);
      setStatus("Проверяем запись…");
      let intent=retry,submitted=false;
      try{
        let receipt=null;
        if(retry){
          receipt=confirmedReceipt??await findReceipt(payload,retry);
          if(!receipt&&sameOwner()){
            const persisted=await cashbookIntents.find(actor.actorId,payload);
            if(!persisted.some(candidate=>candidate.requestId===retry.requestId))
              throw Object.assign(Error("Запись не отправлена. Номер предыдущей операции не найден в этой вкладке."),
                {code:"WRITE_INTENT_STORAGE"});
          }
        }
        else{
          if(!independent){
            const previous=await cashbookIntents.find(actor.actorId,payload);
            const candidate=previous.at(-1);
            if(candidate&&sameOwner()){
              const known=await findReceipt(payload,candidate);
              if(sameOwner()&&sheet.isConnected)
                setStatus(known?"Предыдущая операция уже сохранена.":"Предыдущая операция с такими данными не подтверждена.",
                  {payload,intent:candidate,receipt:known});
              return;
            }
          }
          if(!sameOwner())return;
          if(acknowledged)await finishIntent(acknowledged);
          if(!sameOwner())return;
          intent=await cashbookIntents.begin(actor.actorId,payload);
        }
        if(!sameOwner()){
          if(!retry&&intent)await finishIntent(intent);
          return;
        }
        if(!receipt){
          if(view.create.disabled){
            if(!retry)await finishIntent(intent);
            throw Error("Обновите данные кассы перед сохранением.");
          }
          error.textContent="Сохраняем…";
          submitted=true;
          await api().recordCashbook({...payload,requestId:intent.requestId});
        }
        await finishIntent(intent);
        if(receipt)retryRead(()=>api().cashbook({force:true}));
      }catch(error){
        if(!sameOwner())return;
        const status=Number(error?.status);
        const definite=status>=400&&status<500&&status!==408&&error?.code!=="23505";
        if(submitted&&definite&&!retry)await finishIntent(intent);
        if(!sameOwner())return;
        const pending=intent&&(retry||submitted&&!definite);
        const message=pending&&error?.code!=="WRITE_INTENT_STORAGE"
          ?"Не удалось подтвердить запись. Проверьте предыдущую операцию или создайте отдельную."
          :error?.message||"Не удалось сохранить операцию.";
        if(sheet.isConnected)setStatus(message,pending?{payload,intent}:null);
        else showResult(message);
        if(submitted&&!definite)retryRead(()=>api().cashbook({force:true}));
        return;
      }finally{
        setSaving(false);
        if(choice&&sheet.isConnected)retryButton.focus({preventScroll:true});
      }
      if(!sameOwner())return;
      if(sheet.isConnected)close();
      showResult("Операция сохранена.");
      updateOwnerPayments();
    }
    sheet.append(error,box("mw-modal-actions",cancel,newButton,retryButton,save));
    setSaving(false);
    save.addEventListener("click",()=>{
      if(busy||choice)return;
      const value=parseSum(amount.value),method=methods.value(),memo=note.value.trim();
      if(!value||value>10000000||!validMethod(method)||!memo){
        setStatus(!value||value>10000000?"Укажите сумму от 0,01 до 10 000 000 ₽.":
          !validMethod(method)?"Укажите способ операции.":"Добавьте комментарий.");
        return;
      }
      void saveEntry({kind,amount:value,from:income?null:method,to:income?method:null,note:memo});
    });
    retryButton.addEventListener("click",()=>{
      if(choice)void saveEntry(choice.payload,{retry:choice.intent,confirmedReceipt:choice.receipt});
    });
    newButton.addEventListener("click",()=>{
      if(choice)void saveEntry(choice.payload,{independent:true,acknowledged:choice.receipt?choice.intent:null});
    });
  }
  window.__rdMasterOrdersRefresh=()=>{
    filterRows();
    if(page==="home")drawMasterHome();
    if(page==="clients")drawMasterClients();
    if(page==="reports"&&step==="orderProfit")masterProfitReport?.api.render();
  };
  window.__rdMoneyAccess=()=>{
    const member=moneyContext();
    if(member?.role==="master"){
      const user=typeof currentUser!=="undefined"&&currentUser?.id||member.masterName||"master";
      setupMaster();
      if(!masterReady)return;
      const initial=navigationUser!==user;
      if(initial){
        navigationUser=user;
        page="day";step="menu";paymentMethod="all";paymentBreakdownOpen=false;
      }
      syncMasterNavigation(initial);
    }else{
      masterSettingsHub?.deactivate();
      navigationUser=null;
      const nav=$("mwMasterNav"),reports=$("mwMasterReports"),
        payments=$("mwMasterPayments"),settings=$("mwMasterSettings");
      if(nav)nav.hidden=true;
      if(reports)reports.hidden=true;
      if($("mwMasterSalary"))$("mwMasterSalary").hidden=true;
      if(payments)payments.hidden=true;
      if(settings)settings.hidden=true;
      if(member?.role==="owner"&&!$("financePanel")?.hidden)window.__rdOpenFinanceView?.();
    }
  };
  window.__rdMoneyUpdated=()=>{
    const master=moneyContext();
    if(master?.role==="owner"&&ownerView?.panel.isConnected)updateOwnerPayments();
    const focus=document.activeElement;
    if(page==="reports"&&(step!=="menu"||!focus?.closest?.("#mwMasterReports")))renderMaster();
    if(page==="salary")masterSalaryReport?.render();
    if(page!=="payments")return;
    const payments=$("mwMasterPayments");
    if(!payments||payments.hidden)return;
    const paymentControl=payments.contains(focus)?focus.closest(".mw-payment-row, summary"):null;
    renderMasterPayments();
    if(paymentControl){
      const replacement=paymentControl.matches(".mw-payment-row")?
        [...payments.querySelectorAll(".mw-payment-row")].find(row=>row.dataset.orderId===paymentControl.dataset.orderId&&
          row.dataset.paymentType===paymentControl.dataset.paymentType):
        payments.querySelector("summary");
      replacement?.focus({preventScroll:true});
    }
  };
  window.__rdPaymentsRender=ownerPayments;
  window.__rdResetMoneyViews=()=>{
    delegatedReports?.reset();delegatedReports=null;
    masterSettingsHub?.deactivate();
    masterSettingsHub?.reset();
    window.__rdCloseCashbookDialog();
    ownerView?.panel.replaceChildren();ownerView=null;
    for(const id of ["mwMasterReports","mwMasterPayments","mwMasterSalary"])$(id)?.replaceChildren();
    masterSources?.reset();masterSources=null;
    masterSalaryReport=null;
    masterHomeView?.reset();masterClientsView?.reset();
    masterHomeSnapshot=null;
    masterOrderSource=null;masterOrderUser=null;masterOrders=[];
    masterPaymentSignature=null;masterProfitReport=null;masterPayrollReport=null;navigationUser=null;
    paymentBreakdownOpen=false;
    scrollPositions.clear();
    window.__rdResetPayrollUi?.();
  };
  if($("appScreen")?.hidden===false)window.__rdMoneyAccess();
})();
