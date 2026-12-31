/* Settings navigation is shared by the desktop and master shells. */
"use strict";
((root)=>{
  const historyKey="rabotaSettings";
  const groups=[
    ["Управление",["companySetup","staff","companies","pricing","diagnostic","scheduleRules","schedule"]],
    ["Финансы",["expenseCategories","paymentMethods","payrollRules"]],
    ["Коммуникации",["whatsapp","notifications"]],
    ["Приложение",["system","account"]]
  ];
  const entries={
    companySetup:["Запуск компании","Пригласите мастера и подключите кассу",
      '<path d="M4 5h16v15H4zM8 3v4m8-4v4M8 13l3 3 6-6"/>'],
    companies:["Компании","Отдельные кабинеты и приглашения владельцев",
      '<path d="M3 21h18M5 21V4h9v17M14 9h5v12M8 8h3m-3 4h3m-3 4h3"/>'],
    staff:["Сотрудники","Запросы на доступ и видимость модулей",
      '<circle cx="9" cy="8" r="3"/><path d="M3 19v-2a6 6 0 0 1 12 0v2m1-14a3 3 0 0 1 0 6m2 2a5 5 0 0 1 3 4v2"/>'],
    pricing:["Ценообразование","Промывка и стоимость выезда",
      '<path d="M8 21V3h5a5 5 0 0 1 0 10H5m0 4h11"/>'],
    diagnostic:["Диагностика","Стоимость, длительность и зарплата",
      '<circle cx="10" cy="10" r="7"/><path d="M15 15l6 6M5 10h3l2-4 2 8 2-4h2"/>'],
    scheduleRules:["Настройки расписания","Рабочее время, длительность работ и дороги",
      '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-9 3v3l2 1"/>'],
    schedule:["Подбор времени","Свободные окна для записи",
      '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-14 5h4m-4 3h7"/>'],
    expenseCategories:["Категории расходов","Список для новых расходов",
      '<path d="M4 5h16M4 12h16M4 19h16m-16-9h3m-3 7h3m-3-14h3"/>'],
    paymentMethods:["Способы оплаты","Оплата заказов",
      '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-13 5h3"/>'],
    payrollRules:["Правила начисления зарплаты","Доля от стоимости и фиксированная доплата",
      '<path d="M12 2v20m4-15H9a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H7"/>'],
    whatsapp:["WhatsApp","Шаблоны сообщений и ссылки на отзывы",
      '<path d="M20.5 11.5a8.5 8.5 0 0 1-12.4 7.6L4 20l1-3.8A8.5 8.5 0 1 1 20.5 11.5Z"/><path d="M9 10h6m-6 4h4"/>'],
    notifications:["Уведомления","Новые заявки на этом телефоне",
      '<path d="M18 8a6 6 0 0 0-12 0c0 3-1.6 5-3 7l1 2h16l1-2c-1.4-2-3-4-3-7m-8 12a2 2 0 0 0 4 0"/>'],
    system:["Система и безопасность","Версия, диагностика и резервные копии",
      '<path d="M12 21s7-3 7-10V5l-7-2-7 2v6c0 7 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>'],
    account:["Аккаунт","Личные данные и выход",
      '<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>']
  };
  function node(tag,className,text){
    const element=document.createElement(tag);
    if(className)element.className=className;
    if(text)element.textContent=text;
    return element;
  }
  function icon(path){
    const element=node("span","settings-icon");
    element.setAttribute("aria-hidden","true");
    element.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" '+
      'stroke-linecap="round" stroke-linejoin="round" focusable="false">'+path+'</svg>';
    return element;
  }
  function createSettingsHub(target,{isActive,setHeader,scrollToTop,heading,back,sections}){
    const panels=new Map(),rows=new Map(),groupNodes=[];
    let active=false,route={page:null,member:null,section:null},returning=false;
    const menu=node("div","settings-menu");
    target.classList.add("settings-hub");
    target.append(menu);
    for(const [label,keys] of groups){
      const available=keys.filter(key=>sections[key]);
      if(!available.length)continue;
      const group=node("section","settings-group");
      const title=node("h2","settings-group-title",label);
      title.id=target.id+"-"+available[0]+"-group";
      group.setAttribute("aria-labelledby",title.id);
      const list=node("div","settings-group-rows");
      for(const key of available){
        const [name,description,path]=entries[key];
        const row=node("button","settings-row"),panel=node("section","settings-panel");
        row.type="button";
        row.dataset.settingsPage=key;
        row.id=target.id+"-"+key+"-entry";
        panel.dataset.settingsPanel=key;
        panel.id=target.id+"-"+key;
        panel.hidden=true;
        panel.setAttribute("aria-label",name);
        row.setAttribute("aria-controls",panel.id);
        row.setAttribute("aria-expanded","false");
        const text=node("span","settings-row-copy");
        text.append(node("strong","",name),node("span","settings-row-description",description));
        const arrow=node("span","settings-chevron","›");
        arrow.setAttribute("aria-hidden","true");
        row.append(icon(path),text,arrow);
        row.addEventListener("click",event=>open(key,null,event.detail===0));
        list.append(row);
        target.append(panel);
        rows.set(key,row);panels.set(key,panel);
        sections[key].mount?.(panel);
      }
      group.append(title,list);
      menu.append(group);
      groupNodes.push({group,keys:available});
    }
    const allowed=key=>Boolean(sections[key]&&sections[key].allowed?.()!==false);
    const same=(left,right)=>left.page===right.page&&left.member===right.member&&(left.section||null)===(right.section||null);
    const read=()=>{
      const state=root.history.state?.[historyKey];
      return state?.target===target.id?{page:state.page,member:state.member,section:state.section||null}:{page:null,member:null,section:null};
    };
    function write(next,replace=false){
      const state={...root.history.state};
      if(next.page)state[historyKey]={target:target.id,...next};
      else delete state[historyKey];
      if(replace)root.history.replaceState(state,"");
      else root.history.pushState(state,"");
    }
    function syncMenu(){
      for(const [key,row] of rows)row.hidden=!allowed(key);
      for(const {group,keys} of groupNodes)group.hidden=!keys.some(allowed);
    }
    function previewMenu(){
      if(menu.hidden)return false;
      syncMenu();
      return true;
    }
    function render(next,{focus=false,keyboard=false}={}){
      const previous=route;
      const pageChanged=!active||previous.page!==next.page;
      const changed=pageChanged||!same(previous,next);
      if(active&&pageChanged)sections[previous.page]?.leave?.();
      active=true;
      route=next;
      syncMenu();
      for(const [key,row] of rows){
        row.setAttribute("aria-expanded",String(key===route.page));
        panels.get(key).hidden=key!==route.page;
      }
      menu.hidden=Boolean(route.page);
      const section=sections[route.page];
      const memberTitle=route.page==="staff"?section.member?.(route.member,route.section):null;
      if(route.member&&memberTitle===false)goBack();
      const title=memberTitle||entries[route.page]?.[0]||"Настройки";
      setHeader(title,route.page?goBack:null,route.section?"Назад к карточке сотрудника":route.member?"Назад к сотрудникам":"Назад к настройкам");
      if(pageChanged)section?.enter?.(panels.get(route.page));
      if(!changed||!focus)return;
      scrollToTop();
      if(!route.page){rows.get(previous.page)?.focus({preventScroll:true});return;}
      if(route.member&&route.member===previous.member&&!route.section&&previous.section){
        const row=[...panels.get(route.page).querySelectorAll("[data-staff-section]")]
          .find(item=>item.dataset.staffSection===previous.section);
        if(row){row.focus({preventScroll:true});return;}
      }
      if(!route.member&&previous.member&&route.page===previous.page){
        const row=[...panels.get(route.page).querySelectorAll("[data-settings-member]")]
          .find(item=>item.dataset.settingsMember===previous.member);
        if(row){row.focus({preventScroll:true});return;}
      }
      if(keyboard){
        back.dataset.keyboardOpen="true";
        back.focus({preventScroll:true});
      }else heading.focus({preventScroll:true});
    }
    function activate(){
      if(!isActive())return;
      const next=read();
      if(next.page&&!allowed(next.page)){
        write({page:null,member:null},true);
        render({page:null,member:null},{focus:active});
      }else render(next);
    }
    function open(page,member=null,keyboard=false,section=null){
      if(!isActive()||!allowed(page))return;
      const next={page,member,section:page==="staff"&&member?section:null};
      if(same(route,next))return;
      write(next);
      render(next,{focus:true,keyboard});
    }
    function showMember(member,keyboard=false,section=null){
      if(!isActive()||route.page!=="staff")return;
      if(member)open("staff",member,keyboard,section);
      else if(route.member)goBack();
    }
    function goBack(){
      if(returning||sections[route.page]?.canClose?.()===false)return;
      returning=true;
      root.history.back();
    }
    root.addEventListener("popstate",()=>{
      returning=false;
      if(isActive()){
        // The browser can leave an editor. Keep its draft mounted for the next visit.
        const next=read();
        if(next.page&&!allowed(next.page))activate();
        else render(next,{focus:true});
      }
    });
    return {activate,previewMenu,showMember,openSection:key=>open(key),deactivate(){
      if(active)sections[route.page]?.leave?.();
      active=false;returning=false;
    },reset(){
      if(read().page)write({page:null,member:null},true);
      for(const section of Object.values(sections))section.reset?.();
    }};
  }
  root.__rdCreateSettingsHub=createSettingsHub;
})(window);
