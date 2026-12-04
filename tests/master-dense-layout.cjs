/* Synthetic CSS-only check; defaults to WebKit for CI.
 * TEST_BROWSER / TEST_BROWSER_PATH allow a local browser without network access.
 * Never accesses production or Supabase.
 */
"use strict";
const {webkit,chromium}=require("playwright"),fs=require("node:fs"),path=require("node:path");
const assert=require("node:assert/strict");
const root=path.resolve(__dirname,".."),html=fs.readFileSync(path.join(root,"index.html"),"utf8");
const inline=html.match(/<style>([\s\S]*?)<\/style>/)?.[1];
assert.ok(inline,"base inline style");
const links=[...html.matchAll(/<link rel="stylesheet" href="\/([^"?]+)(?:\?[^"]*)?">/g)].map(m=>m[1]);
assert.ok(links.includes("money-workspace.css"),"master UI stylesheet loaded");
assert.ok(links.indexOf("money-workspace.css")>links.indexOf("master-dense-enhancements.css"),"master patches load after base styles");
assert.ok(links.indexOf("app-shell.css")>links.indexOf("money-workspace.css"),"shared header and viewport load after master styles");
const i=links.indexOf("master-dense.css");
assert.deepEqual(links.slice(i,i+2),["master-dense.css","master-dense-enhancements.css"]);
const styles=[inline,...links.map(file=>fs.readFileSync(path.join(root,file),"utf8"))].join("\n");
const sharedHeader=html.match(/<header\b[^>]*\bid="rdScreenHeader"[^>]*>[\s\S]*?<\/header>/)?.[0];
assert.ok(sharedHeader,"shared header markup");
const sharedCalendar=html.match(/<section class="panel master-calendar-compact" id="calendarPanel">[\s\S]*?<\/section>/)?.[0];
assert.ok(sharedCalendar,"shared calendar markup");
const days=Array.from({length:7},(_,i)=>'<button class="day'+(i===3?' active':i===4?' has-orders':'')+'" type="button"><span class="weekday">'+['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][i]+'</span><strong>'+(i+9)+'</strong></button>').join("");
const fixture=[
sharedHeader,
'<main id="appScreen" class="rd-master master-mode rd-unified-orders rd-view-orders" aria-label="CRM «Работа»">',
'<div class="sync-note" id="syncStatus" hidden></div><div id="ordersArea">',
'<section id="owTools" aria-label="Управление заказами"><div class="ow-toolbar"><div id="owViewSwitch"><button data-ow-mode="calendar" aria-selected="true">По дням</button><button data-ow-mode="all" aria-selected="false">Все заказы</button></div><button id="owSearchToggle" class="ow-icon-button" aria-label="Найти заказ">⌕</button><div id="owSearch" hidden><input id="owSearchInput" type="search" placeholder="Имя, телефон, адрес, №"><button id="owSearchClose" class="ow-icon-button" aria-label="Закрыть поиск">×</button></div><button id="owFilterToggle" class="ow-icon-button" aria-label="Фильтры заказов">≡</button></div><div id="owStatuses" class="ow-statuses" hidden><button>В работе</button><button>Выполненные</button><button>Отменённые</button></div></section>',
sharedCalendar.replace('<div class="week" id="weekDays"></div>','<div class="week" id="weekDays">'+days+'</div>').replace('>Выбрать дату</span>','>ноябрь 2026 г.</span>').replace('>Календарь</span>','>Сегодня</span>'),
'<section id="masterTodaySummary" class="master-today-summary">',
'<button class="master-next-jump"><span class="master-next-caption">Ближайший выезд</span><strong class="master-next-value">Сегодня · 18:00 · Давид</strong></button></section>',
'<div class="list-head"><h2 id="listTitle">Моё расписание</h2><span class="count" id="orderCount">9 шт.</span></div><div id="orders">',
'</div></div></main>',
'<button class="primary new-order" id="newOrderBtn"><span class="plus">+</span>Новый заказ</button>',
'<nav id="mwMasterNav" class="rd-mobilebar"><button class="rd-nav-btn is-active"><span class="rd-icon">▣</span>Заказы</button><button class="rd-nav-btn">Платежи</button><button class="rd-nav-btn">Отчёты</button><button class="rd-nav-btn">Настройки</button></nav>'
].join("");
(async()=>{
const browserName=process.env.TEST_BROWSER||"webkit";
assert.ok(["webkit","chromium"].includes(browserName),"TEST_BROWSER must be webkit or chromium");
const browser=await ({webkit,chromium})[browserName].launch({
  headless:true,
  executablePath:process.env.TEST_BROWSER_PATH||(browserName==="chromium"?process.env.CHROMIUM_PATH:undefined),
  args:browserName==="chromium"?["--no-sandbox"]:[]
});
try{
 for(const width of [320,350,375,390,430,768]){
  const page=await browser.newPage({viewport:{width,height:844},isMobile:true,hasTouch:true});
  await page.setContent('<!DOCTYPE html><html class="rd-app-open"><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>'+styles+'</style></head><body class="rd" data-rd-role="master">'+fixture+'</body></html>');
  await page.evaluate(()=>{
    for(const id of ["rdScreenHeader","rdProfile","masterPushPanel","pushBellBtn"]){
      const node=document.getElementById(id);
      if(node)node.hidden=false;
    }
  });
  const result=await page.evaluate(()=>{
   const dim=sel=>{const node=document.querySelector(sel),r=node.getBoundingClientRect();return {height:r.height,size:parseFloat(getComputedStyle(node).fontSize)}};
   const workspace=document.getElementById("appScreen");
   const controls=[...document.querySelectorAll("#owViewSwitch button,#owSearchToggle,#owFilterToggle")].map(e=>{const r=e.getBoundingClientRect();return {width:r.width,height:r.height,left:r.left,right:r.right};});
   return {controls,scroll:document.documentElement.scrollWidth,width:document.documentElement.clientWidth,
    workspaceOverflow:workspace.scrollWidth-workspace.clientWidth,
    newOrder:dim("#newOrderBtn"),profile:dim("#rdProfileTrigger"),bell:dim("#pushBellBtn"),
    tab:dim(".rd-mobilebar .rd-nav-btn"),next:dim(".master-next-jump"),
    summary:dim(".master-today-summary"),
    calendar:dim("#calendarPanel"),calendarDate:dim("#calendarDate"),
    calendarHeader:dim("#calendarPanel .panel-top"),calendarNav:dim("#calendarPanel .nav"),
    calendarWeek:dim("#weekDays"),
    calendarComputed:(()=>{
      const selectors=["#calendarPanel","#calendarPanel .panel-top","#calendarPanel .nav","#calendarDate","#weekDays","#weekDays .day"];
      return selectors.map(selector=>{
        const e=document.querySelector(selector),s=getComputedStyle(e),r=e.getBoundingClientRect();
        return {selector,height:r.height,width:r.width,padding:s.padding,margin:s.margin,display:s.display,flexWrap:s.flexWrap,minHeight:s.minHeight,maxHeight:s.maxHeight};
      });
    })(),
    calendarDay:dim("#weekDays .day"),calendarToday:dim("#goToday"),
    calendarPrevious:dim("#prevWeek"),calendarNext:dim("#nextWeek"),
    filterLayout:dim("#owTools")};
  });
  assert.ok(result.scroll<=result.width+1,"horizontal document overflow at "+width+" "+JSON.stringify(result));
  assert.ok(result.workspaceOverflow<=1,"horizontal workspace overflow at "+width+" "+JSON.stringify(result));
  assert.equal(result.controls.length,4,"both modes, search and filter are visible at "+width);
  assert.ok(result.controls.every(r=>r.height>=43.5&&r.width>=43.5&&r.left>=0&&r.right<=width+1),"shared controls fit and are tappable at "+width+": "+JSON.stringify(result.controls));
  for(const key of ["newOrder","profile","bell","tab","next"])
   assert.ok(result[key].height>=43.5,key+" tap target at "+width+" height "+result[key].height);
  assert.ok(result.summary.height<=120,"today block height "+width+" "+result.summary.height);
  assert.ok(result.calendar.height<=205,"calendar must be compact at "+width+": "+result.calendar.height);
  assert.ok(result.calendar.height>=110,"shared calendar remains usable at "+width);
  assert.ok(result.calendarWeek.height>=60&&result.calendarWeek.height<=62,"shared calendar week remains one 61px row at "+width+": "+result.calendarWeek.height);
  for(const key of ["calendarDate","calendarToday","calendarPrevious","calendarNext"])
    assert.ok(result[key].height>=35.5,key+" existing shared calendar control at "+width+": "+result[key].height);
  assert.ok(result.calendarDay.height>=60,"day tile remains tappable");
  await page.evaluate(()=>{
    document.getElementById("owSearchToggle").hidden=true;
    document.getElementById("owViewSwitch").hidden=true;
    document.getElementById("owSearch").hidden=false;
  });

  const shell=await page.evaluate(()=>{
    const r=selector=>document.querySelector(selector).getBoundingClientRect();
    const header=document.getElementById("rdScreenHeader"),menu=document.getElementById("rdProfileMenu");
    const app=document.getElementById("appScreen");
    const trigger=r("#rdProfileTrigger"),bell=r("#pushBellBtn"),title=r("#appTitle");
    const search=r("#owSearchInput"),filter=r("#owFilterToggle");
    const initiallyClosed=menu.getClientRects().length===0;
    const hits=(selector,box)=>document.querySelector(selector).contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    const profileHit=hits("#rdProfileTrigger",trigger),bellHit=hits("#pushBellBtn",bell);
    const searchHit=document.elementFromPoint(search.right-3,search.top+search.height/2)?.matches("#owSearchInput");
    menu.hidden=false;
    const logout=r("#logoutBtn"),panel=r("#rdProfileMenu");
    const searchAfterMenu=r("#owSearchInput").top;
    menu.hidden=true;
    document.querySelector("#pushPopover").hidden=false;
    const notices=r("#pushPopover");
    document.querySelector("#pushPopover").hidden=true;
    const headerBox=r("#rdScreenHeader"),workspaceTop=r("#appScreen").top;
    document.body.style.setProperty("--rd-safe-top","24px");
    const insetHeader=r("#rdScreenHeader"),insetWorkspace=r("#appScreen"),insetBell=r("#pushBellBtn");
    document.body.style.removeProperty("--rd-safe-top");
    return {initiallyClosed,sibling:header.parentElement===app.parentElement,profileHit,bellHit,searchHit,
      fixedHeader:getComputedStyle(header).position==="fixed",headerHeight:headerBox.height,headerBottom:headerBox.bottom,
      controlsInHeader:trigger.top>=headerBox.top&&bell.top>=headerBox.top&&
        Math.max(trigger.bottom,bell.bottom)<=headerBox.bottom&&title.right<=Math.min(trigger.left,bell.left)+1,
      workspaceScroll:getComputedStyle(app).overflowY,workspaceTop,menuTop:panel.top,menuBottom:panel.bottom,dockTop:r("#mwMasterNav").top,
      insetHeight:insetHeader.height,insetTop:insetHeader.top,insetContentTop:insetWorkspace.top,insetBellTop:insetBell.top,
      searchTop:search.top,searchAfterMenu,
      searchBottom:search.bottom,searchRight:search.right,filterLeft:filter.left,filterRight:filter.right,
      menuLeft:panel.left,menuRight:panel.right,noticeTop:notices.top,noticeBottom:notices.bottom,noticeLeft:notices.left,noticeRight:notices.right,
      bell:bell.height,logout:logout.height,viewportWidth:document.documentElement.clientWidth};
  });
  const detail=width+": "+JSON.stringify(shell);
  assert.ok(shell.fixedHeader&&shell.sibling&&shell.initiallyClosed,"fixed header starts outside the workspace at "+detail);
  assert.ok(shell.profileHit&&shell.bellHit&&shell.searchHit&&shell.controlsInHeader,"header and search occupy separate hit targets at "+detail);
  assert.ok(Math.abs(shell.headerHeight-56)<=1,"base header height is 56px at "+detail);
  assert.match(shell.workspaceScroll,/^(auto|scroll)$/);
  assert.ok(Math.abs(shell.workspaceTop-shell.headerBottom)<=1,"workspace starts at the header bottom at "+detail);
  assert.ok(Math.abs(shell.insetHeight-80)<=1&&Math.abs(shell.insetContentTop-shell.insetTop-shell.insetHeight)<=1&&shell.insetBellTop>=24,
    "safe top is added once and all controls clear it at "+detail);
  assert.ok(shell.menuTop>=shell.headerBottom-1&&shell.menuBottom<=shell.dockTop+1,"profile menu fits between header and dock at "+detail);
  assert.ok(shell.searchTop-shell.workspaceTop<=16&&shell.searchAfterMenu===shell.searchTop,"local search starts without a top band at "+detail);
  assert.ok(shell.searchRight<=shell.filterLeft+1&&shell.filterRight<=shell.viewportWidth+1,"shared search and filter fit on one row at "+detail);
  assert.ok(shell.menuLeft>=0&&shell.menuRight<=shell.viewportWidth+1,"profile stays within the viewport at "+detail);
  assert.ok(shell.noticeLeft>=0&&shell.noticeRight<=shell.viewportWidth+1&&shell.noticeTop>=shell.headerBottom-1&&shell.noticeBottom<=shell.dockTop+1,
    "notifications fit between header and dock at "+detail);
  assert.ok(shell.bell>=43.5&&shell.logout>=43.5,"alerts and sign-out remain tappable at "+detail);

  await page.close();
 }
 console.log("Master dense layout: PASS ("+browserName+", 320/350/375/390/430/768)");
}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
