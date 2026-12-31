/* The server owns queue membership, locks, audit entries and order transitions.
   Only the open page is polled. Forms keep the revision at which editing began. */
"use strict";
(function(global){
  const reasons=Object.freeze({
    expensive:"Слишком дорого",competitor:"Выбрал другую компанию",
    solved:"Решил проблему самостоятельно",unneeded:"Услуга больше не нужна",
    timing:"Не устроили сроки",unspecified:"Причину не назвал",other:"Другое"
  });
  const statuses=Object.freeze({
    active:"В работе",booked:"Записался",declined:"Отказался",
    unreachable:"Не удалось связаться",cancelled:"Заказ отменён"
  });
  const tabs={due:"Перезвонить",upcoming:"Предстоящие",all:"Все"};
  const events={
    create:"Клиент добавлен",edit:"Карточка изменена",repeat:"Новое обращение",
    reschedule:"Звонок перенесён",incoming:"Клиент связался сам",whatsapp:"Отправлено в WhatsApp",
    missed:"Не дозвонились",unreachable:"Не удалось связаться",decline:"Отказ клиента",
    booked:"Оформлен заказ",cancelled:"Заказ отменён",resume:"Возврат в работу",
    reinstated:"Заказ восстановлен",archive:"Карточка в архиве"
  };
  const pageSize=50;
  const stamp=new Intl.DateTimeFormat("ru-RU",{
    day:"numeric",month:"long",year:"numeric",hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"
  });
  function dateTime(iso){return stamp.format(new Date(iso)).replace(/\s*г\./,"");}
  function phoneText(digits){
    return ("+"+digits).replace(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/,"+7 $1 $2-$3-$4");
  }
  function displayName(row){return row.name||phoneText(row.phone);}
  function status(row){
    if(row.status!=="active")return statuses[row.status];
    if(row.mode==="client")return "Обещал позвонить сам";
    if(row.mode==="whatsapp")return row.due?"Проверить WhatsApp":"Ожидаем ответа в WhatsApp";
    return "Мы перезвоним";
  }
  function createProspects({root,make,request,withDeadline,canRead,today,icon,draft,actor,isOwner,toast,changed,push}){
    const intents=global.__rdCreateWriteIntents("prospects");
    let epoch=0,view=null,reading=null,interval=null,searchTimer=null,checkTimer=null;
    const can=(action,fallback=true)=>global.__rdCan?.("prospects."+action,fallback)??fallback;
    let panel=null,lock=null,waiting=null,writing=false,detail=null,seenCancel=null;
    let tab="due",offset=0;
    const valid=scope=>scope===epoch&&canRead();
    const label=(el,text)=>{el.setAttribute("aria-label",text);return el;};
    function button(text,run,cls="",symbol){
      const el=make("button",cls,text);
      el.type="button";
      if(symbol)el.prepend(icon(symbol));
      el.addEventListener("click",()=>{
        if(!el.isConnected||writing||!canRead())return;
        run();
      });
      return el;
    }
    function group(title){const el=label(make("div","pc-choices"),title);el.setAttribute("role","group");return el;}
    function choices(container,options,initial,onChange){
      let current;
      const buttons=Object.entries(options).map(([key,title])=>{
        const el=button(title,()=>choose(key));
        el.value=key;
        return el;
      });
      function choose(value){
        current=value;
        for(const el of buttons)el.setAttribute("aria-pressed",String(el.value===value));
        onChange?.(value);
      }
      container.append(...buttons);
      choose(initial);
      return ()=>current;
    }
    function shortDate(day,time,relative=false){
      const current=today();
      const date=relative&&day===current?"Сегодня":
        relative&&day===global.__rdCalendarUtils.addDays(current,1)?"Завтра":
          day.slice(0,4)===current.slice(0,4)?global.__rdCalendarUtils.formatDate(day):day.split("-").reverse().join(".");
      return date+(time?", "+time.slice(0,5):"");
    }
    function sourceLogo(key){
      const logo=make("span","pc-logo");
      global.__rdOrderSource(logo,{clientSource:key});
      if(!logo.firstChild){
        logo.append(icon("circleHelp"));
        logo.setAttribute("title",global.__rdClientWhatsApp.sourceLabel(key));
      }
      return logo;
    }
    function rpc(operation,payload,controller){
      return withDeadline(deadline=>{
        if(controller)deadline.addEventListener("abort",()=>controller.abort(),{once:true});
        return request("rpc/rabota_prospect_"+operation,"POST",
          operation==="read"?{p_query:payload}:{p_data:payload},
          {signal:controller?.signal||deadline,keepalive:payload.action==="release"});
      },10000,"Сервер не ответил.");
    }
    function accessLost(error){
      if(error.code!=="42501"&&![401,403].includes(error.status))return false;
      reset();
      changed();
      return true;
    }
    function notice(area,text){
      area.replaceChildren();
      if(text)area.append(make("span","",text));
    }
    function errorText(error){
      if(error.code==="23505")return "Клиент уже существует";
      if(error.code==="40001")return "Карточка изменилась. Откройте свежие данные и проверьте изменения.";
      if(error.code==="55P03")return "Другой сотрудник уже связывается с клиентом.";
      if(["WRITE_INTENT_STORAGE","P0001","P0002","22023"].includes(error.code))return error.message;
      return "Нет подтверждения от сервера. Проверьте соединение и повторите действие.";
    }
    function build(){
      root.classList.add("pc-screen");
      const track=group("Список клиентов");
      track.classList.add("pc-tabs");
      choices(track,tabs,tab,key=>{
        if(tab===key)return;
        tab=key;
        filter();
      });
      const toolbar=make("div","pc-tools");
      const search=label(make("input"),"Поиск по имени или телефону");
      search.type="search";
      search.placeholder="Имя или телефон";
      search.maxLength=160;
      search.addEventListener("input",()=>filter(250));
      const field=make("label","pc-search");
      field.append(icon("search"),search);
      const add=label(button("",()=>edit("create"),"pc-add pc-primary","plus"),"Добавить потенциального клиента");
      const staff=label(make("select"),"Ответственный сотрудник");
      staff.add(new Option("Все сотрудники",""));
      staff.addEventListener("change",()=>filter());
      const tools=make("div","pc-push");
      toolbar.append(staff,tools);
      const top=make("div","pc-top");
      top.append(field);if(can("create"))top.append(add);
      const list=make("div","pc-list");
      const error=make("div","pc-notice");
      error.setAttribute("role","status");
      const pages=make("div","pc-pages");
      const pending=make("div","pc-pending");
      const results=make("div","pc-results");
      results.append(list,pages);
      root.replaceChildren(track,top,toolbar,error,pending,results);
      list.append(make("p","pc-empty","Загружаем клиентов…"));
      view={search,staff,list,results,error,pages,pending};
      view.tools=tools;
    }
    function stopRead(){
      clearTimeout(searchTimer);
      searchTimer=null;
      reading?.abort();
      reading=null;
    }
    function filter(delay=0,nextOffset=0){
      stopRead();
      offset=nextOffset;
      view.results.setAttribute("aria-busy","true");
      searchTimer=setTimeout(()=>{searchTimer=null;void load();},delay);
    }
    function pageMove(delta){
      filter(0,Math.max(0,offset+delta*pageSize));
      root.scrollIntoView({block:"start"});
    }
    function updateList(data){
      changed(data.count);
      const {list,pages,staff,pending}=view;
      const staffKey=JSON.stringify(data.staff);
      if(staffKey!==view.staffKey){
        const selected=staff.value;
        staff.replaceChildren(new Option("Все сотрудники",""),new Option("Только мои","mine"));
        for(const worker of data.staff)staff.add(new Option(worker.name,worker.id));
        view.staffKey=staffKey;
        staff.value=selected;
        if(staff.selectedIndex<0){staff.value="";filter();return;}
      }
      if(!data.items.length&&offset>0){pageMove(-1);return;}
      if(data.pending?.id!==view.pendingId||data.pending?.version!==view.pendingVersion){
        view.pendingId=data.pending?.id;
        view.pendingVersion=data.pending?.version;
        pending.replaceChildren();
        if(data.pending)pending.append(button("Обработать отмену · "+displayName(data.pending),
          ()=>cancelled(data.pending),"pc-warn","alert"));
      }
      const signature=JSON.stringify([data.items,data.more,offset,tab,today()]);
      if(view.signature!==signature){
        view.signature=signature;
        const focus=document.activeElement;
        const anchor=focus.closest(".pc-card");
        const index=anchor?[...anchor.querySelectorAll("button")].indexOf(focus):-1;
        const rows=data.items.map(card);
        if(!rows.length){
          const msg=view.search.value||staff.value?"Клиенты не найдены":
            {due:"На сегодня звонков нет",upcoming:"Предстоящих звонков нет",all:"Пока нет потенциальных клиентов"}[tab];
          const empty=make("div","pc-empty",msg);
          if(can("create")&&!view.search.value&&!staff.value)empty.append(button("Добавить клиента",()=>edit("create"),"","plus"));
          rows.push(empty);
        }
        list.replaceChildren(...rows);
        pages.replaceChildren();
        if(offset)pages.append(button("Назад",()=>pageMove(-1)));
        if(data.more)pages.append(button("Далее",()=>pageMove(1)));
        if(index>=0)rows.find(r=>r.dataset.id===anchor.dataset.id)?.querySelectorAll("button")[index]?.focus({preventScroll:true});
      }
      view.results.removeAttribute("aria-busy");
      if(data.pending&&seenCancel!==data.pending.id&&!panel&&!document.querySelector("dialog[open]")){
        cancelled(data.pending);
      }
      // Never replace an editor or a contact outcome during a background poll.
      if(detail&&panel&&!writing){
        const row=data.items.find(entry=>entry.id===detail.id);
        if(row&&(row.version!==detail.version||row.locked_by!==detail.locked_by||
          row.locked_until!==detail.locked_until||row.due!==detail.due))void open(row.id);
      }
    }
    async function load(){
      if(!view||root.hidden||reading||searchTimer||writing||document.hidden||!canRead())return;
      const employee=view.staff.value;
      const job=reading=new AbortController();
      const query={action:"list",tab,search:view.search.value.trim(),
        employee:employee==="mine"?actor():employee||undefined,offset,limit:pageSize};
      try{
        const data=await rpc("read",query,job);
        if(reading!==job||!canRead())return;
        if(!Array.isArray(data?.items)||!Array.isArray(data.staff))throw Error();
        notice(view.error);
        updateList(data);
      }catch(error){
        if(reading!==job||accessLost(error))return;
        notice(view.error,"Не удалось обновить список.");
        view.error.append(button("Повторить",load));
        if(!view.signature)view.list.replaceChildren();
        if(!view.results.hasAttribute("aria-busy"))return;
        view.list.replaceChildren();view.pages.replaceChildren();view.signature=null;
      }finally{
        if(reading===job)reading=null;
      }
    }
    function refresh(notify=true){
      if(!view||root.hidden){
        if(notify)changed();
        return;
      }
      stopRead();
      return load();
    }
    function show(active){
      if(active&&!canRead()){reset();return;}
      root.hidden=!active;
      if(active){
        if(!view)build();
        if(!interval){
          push(view.tools);
          void load();
          interval=setInterval(load,5000);
        }
      }else{
        clearInterval(interval);interval=null;
        seenCancel=null;
        stopRead();
      }
    }
    function preview(){
      if(!view&&canRead())build();
      if(view&&!view.tools.hasChildNodes())push(view.tools,true);
      return root;
    }
    function reset(){
      epoch++;
      show(false);
      dismiss(false);
      view=null;tab="due";offset=0;
      root.replaceChildren();
    }
    function contacts(row){
      const buttons=make("div","pc-contacts");
      for(const [key,text,symbol] of [["call","Позвонить","phone"],["whatsapp","WhatsApp","whatsapp"]]){
        const el=label(button("",()=>contact(row,key),"pc-"+key,symbol),text+" · "+displayName(row));
        el.title=text;
        el.disabled=!!row.locked_by;
        buttons.append(el);
      }
      return buttons;
    }
    function lockLabel(row){
      return make("span","pc-locked",(row.locked_name||"Сотрудник")+" связывается с клиентом");
    }
    function card(row){
      const article=make("article","pc-card");
      article.dataset.id=row.id;
      const main=button("",()=>open(row.id),"rd-row pc-open");
      const identity=make("span","pc-identity");
      identity.append(sourceLogo(row.source),make("strong","",displayName(row)));
      if(row.name)identity.append(make("span","pc-phone",phoneText(row.phone)));
      main.append(identity);
      if(row.status==="active"){
        const when=make("span","pc-when"+(row.overdue?" pc-late":""),
          (row.overdue?"Просрочено · ":"")+shortDate(row.next_date,row.next_time,true));
        when.prepend(icon("clock"));
        main.append(when);
        if(can("process"))article.append(contacts(row));
      }
      if(row.comment)main.append(make("span","pc-comment",row.comment));
      const meta=make("span","pc-meta");
      meta.append(make("span","pc-state",status(row)),make("span","",row.employee_name));
      if(row.attempts)meta.append(make("span","","Недозвонов "+row.attempts));
      main.append(meta);
      if(row.locked_by)main.append(lockLabel(row));
      article.prepend(main);
      return article;
    }
    // One native modal keeps focus inside while the current step is replaced.
    function sheet(title){
      clearTimeout(checkTimer);
      detail=null;
      let box=panel?.box;
      if(!box){
        box=make("dialog","pc-sheet");
        box.setAttribute("aria-labelledby","pcTitle");
        box.addEventListener("cancel",event=>{event.preventDefault();if(!writing)dismiss();});
        document.body.append(box);
      }
      const heading=make("div","pc-heading");
      const headingText=make("h2","",title);
      headingText.id="pcTitle";
      headingText.tabIndex=-1;
      heading.append(headingText,label(button("",dismiss,"pc-close","close"),"Закрыть"));
      const content=make("div","pc-body");
      const error=make("div","pc-notice");
      error.setAttribute("role","alert");
      box.replaceChildren(heading,content,error);
      if(!box.open)box.showModal();
      box.scrollTop=0;
      headingText.focus({preventScroll:true});
      panel={box,content,error};
      return panel;
    }
    function dismiss(release=true){
      clearTimeout(checkTimer);
      panel?.box.close();panel?.box.remove();
      panel=null;detail=null;waiting=null;writing=false;
      const previous=lock;
      lock=null;
      if(previous&&release)return unlock(previous);
    }
    function busy(value){
      writing=value;
      if(panel){
        panel.content.inert=value;
        panel.box.querySelector(".pc-close").disabled=value;
        panel.box.setAttribute("aria-busy",String(value));
      }
    }
    function fail(current,error,row){
      if(panel!==current||accessLost(error))return;
      notice(current.error,errorText(error));
      if(row&&["40001","55P03"].includes(error.code))
        current.error.append(button("Обновить карточку",async()=>{
          const scope=epoch;
          await dismiss();
          if(valid(scope)&&!panel)void open(row.id);
        }));
      current.error.scrollIntoView({block:"nearest"});
    }
    const identity=row=>row?{id:row.id,version:row.version}:{};
    async function save(row,data,onDuplicate){
      if(writing||!panel||!canRead())return;
      const current=panel;
      const payload={...identity(row),...data,lock_id:lock?.token};
      notice(current.error);
      busy(true);
      try{
        const intent=await intents.get(actor(),payload);
        if(panel!==current||!canRead())return;
        const result=await rpc("write",{...payload,request_id:intent.requestId});
        if(!result||(!result.item&&data.action!=="archive"))throw Error();
        void intents.finish(intent).catch(()=>{});
        if(panel!==current||!canRead())return;
        dismiss(false); // The transaction released the lock.
        global.dispatchEvent(new Event("rd:prospects-changed"));
        if(view&&data.action!=="archive"&&!root.hidden){
          view.search.value="";
          if(view.staff.value&&result.item.created_by!==(view.staff.value==="mine"?actor():view.staff.value))
            view.staff.value="";
          const next=result.item.status==="active"?(result.item.due?"due":"upcoming"):"all";
          if(next!==tab){
            tab=next;
            for(const el of root.querySelectorAll(".pc-tabs button"))el.setAttribute("aria-pressed",String(el.value===tab));
          }
          offset=0;
        }
        toast(data.action==="archive"?"Карточка в архиве":"Сохранено");
        void refresh();
      }catch(error){
        if(panel!==current)return;
        if(error.code==="23505"&&onDuplicate)void onDuplicate();
        fail(current,error,row);
      }finally{
        if(panel===current)busy(false);
      }
    }
    function history(container,rows){
      const orders=global.__rdProspectOrders;
      const sourceName=global.__rdClientWhatsApp.sourceLabel;
      container.append(make("h3","","История общения"));
      const list=make("ol","pc-log");
      for(const event of rows){
        const line=make("li");
        const action=make("div");
        action.append(make("strong","",event.actor_name||"Система")," · "+events[event.action]);
        if(event.order_id&&orders.canOpenOrder(event.order_id)){
          action.append(button("Заказ №"+String(event.order_number).padStart(5,"0"),()=>{
            dismiss();orders.openOrder(event.order_id);
          },"pc-order"));
        }
        line.append(make("time","",dateTime(event.created_at)),action);
        if(event.reason)line.append(make("div","",reasons[event.reason]));
        if(event.previous_date||event.next_date){
          const before=event.previous_date&&shortDate(event.previous_date,event.previous_time);
          const after=event.next_date&&shortDate(event.next_date,event.next_time);
          if(before!==after)line.append(make("div","pc-note",
            before&&after?before+" → "+after:after?"Следующий контакт · "+after:"Ранее · "+before));
        }
        if(event.source&&["create","repeat","edit"].includes(event.action)){
          const changedSource=event.action==="edit"&&event.previous_source&&event.source!==event.previous_source;
          line.append(make("div","pc-note",(changedSource?sourceName(event.previous_source)+" → ":"")+sourceName(event.source)));
        }
        if(event.comment)line.append(make("p","",event.comment));
        list.append(line);
      }
      container.append(list);
    }
    async function open(id){
      if(!id||!canRead()||writing||lock||panel?.editor)return;
      const current=sheet("Потенциальный клиент");
      const {content}=current;
      content.append(make("p","pc-note","Загрузка карточки…"));
      try{
        const {item:row,history:rows}=await rpc("read",{action:"detail",id});
        if(panel!==current||!canRead())return;
        if(!row){
          content.replaceChildren(make("p","pc-note","Карточка недоступна."));
          return;
        }
        const title=make("div","pc-detail");
        const name=make("strong","",displayName(row));
        name.prepend(sourceLogo(row.source));
        title.append(name);
        if(row.name)title.append(make("span","",phoneText(row.phone)));
        title.append(make("span","pc-note",global.__rdClientWhatsApp.sourceLabel(row.source)+" · "+row.employee_name));
        content.replaceChildren(title);
        if(row.status==="active"){
          const date=make("strong",row.overdue?"pc-late":"",shortDate(row.next_date,row.next_time,true));
          title.append(date);if(can("process"))title.append(contacts(row));
          if(row.locked_by)content.append(lockLabel(row));
        }
        content.append(make("div","pc-note",status(row)+(row.attempts?" · Недозвонов "+row.attempts:"")));
        if(row.comment)content.append(make("p","pc-full",row.comment));
        if(row.status==="active"&&!row.locked_by){
          const actions=make("div","pc-actions");
          if(global.__rdProspectOrders.canCreate())actions.append(orderButton(row));
          if(can("edit"))actions.append(button("Изменить",()=>edit("edit",row),"","pencil"));
          if(can("process"))actions.append(button("Результат звонка",()=>outcome(row)),
            button("Клиент связался сам",()=>edit("incoming",row),"pc-wide","phoneIncoming"));
          content.append(actions);
        }else if(can("create")&&["unreachable","declined"].includes(row.status)){
          content.append(button("Новое обращение",()=>edit("repeat",row),"pc-primary","plus"));
        }else if(row.status==="cancelled")cancelActions(content,row);
        if(can("history"))history(content,rows);
        if(can("archive",isOwner())&&!row.locked_by)content.append(button("Удалить в архив",()=>{
          const confirm=sheet("Убрать карточку в архив?");
          confirm.editor=true;
          confirm.content.append(make("p","","История и связи с заказами сохранятся."),
            button("Удалить в архив",()=>save(row,{action:"archive"}),"pc-warn"),button("Отмена",dismiss));
        },"pc-warn"));
        detail=row;
      }catch(error){
        if(panel!==current)return;
        content.replaceChildren(button("Повторить",()=>open(id)));
        fail(current,error);
      }
    }
    function cancelActions(container,row){
      if(!can("process"))return;
      container.append(button("Вернуть в потенциальные клиенты",()=>edit("resume",row),"pc-primary"),
        button("Завершить обращение",()=>edit("decline",row)));
    }
    function cancelled(row){
      if(!can("process")||!row||!canRead()||panel||writing)return;
      seenCancel=row.id;
      const current=sheet("Заказ отменён");
      current.editor=true;
      current.content.append(make("strong","",displayName(row)),make("p","pc-note","Что сделать с обращением?"));
      cancelActions(current.content,row);
    }
    function orderButton(row){
      return button("Создать заказ",()=>{
        const scope=epoch,lease=lock;
        dismiss(false);
        // Keep the reservation until the draft closes or the server commits.
        const release=()=>lease&&valid(scope)&&unlock(lease);
        if(!valid(scope)||panel||!global.__rdProspectOrders.open(row,release))void release();
      },"pc-primary pc-wide","plus");
    }
    async function unlock(lease){
      const scope=epoch;
      const release={...identity(lease.row),action:"release",lock_id:lease.token,request_id:crypto.randomUUID()};
      try{await rpc("write",release);}
      catch(error){
        if(valid(scope)&&!accessLost(error))toast("Не удалось снять отметку. Она исчезнет через 10 минут после начала связи.");
      }
      if(valid(scope))void load();
    }
    async function contact(row,channel){
      if(!can("process")||writing||lock||row.locked_by)return;
      const whatsapp=channel==="whatsapp";
      let url;
      try{url=whatsapp?draft(row):"tel:+"+row.phone;}
      catch(error){
        if(panel)notice(panel.error,error.message);else toast(error.message);
        return;
      }
      const current=sheet(whatsapp?"WhatsApp":"Позвонить");
      current.editor=true;
      current.content.append(make("p","pc-note","Проверяем, свободна ли карточка…"));
      busy(true);
      const token=crypto.randomUUID();
      try{
        const {item}=await rpc("write",{...identity(row),action:"lock",channel,request_id:token});
        if(panel!==current||!canRead())return;
        if(!item||item.locked_by!==actor())throw Error();
        lock={row:item,token};
        const link=make("a","pc-primary",whatsapp?"Открыть WhatsApp":"Позвонить");
        link.href=url;
        if(whatsapp){link.target="_blank";link.rel="noopener noreferrer";}
        current.content.replaceChildren(make("strong","",displayName(item)),link,
          button(whatsapp?"Подтвердить отправку":"Указать результат",()=>returned(true)),
          button("Закрыть без изменений",dismiss));
        busy(false);
        waiting={whatsapp,away:false};
        // An explicit link stays available if the browser blocks a delayed launch.
        link.click();
      }catch(error){
        if(panel!==current)return;
        busy(false);
        current.content.replaceChildren();
        fail(current,error,row);
        if(!error.status&&panel===current)void unlock({row,token});
      }
    }
    function away(){if(waiting)waiting.away=true;}
    function returned(manual=false){
      if(!waiting||document.hidden||!lock||!canRead()||(!manual&&!waiting.away))return;
      const {whatsapp}=waiting;
      waiting=null;
      if(whatsapp){
        const current=sheet("Сообщение отправлено?");
        current.editor=true;
        current.content.append(make("strong","",displayName(lock.row)),
          make("p","pc-note","Если отправили сообщение, выберите срок проверки ответа."),
          button("Ожидаем ответа",()=>edit("whatsapp",lock.row),"pc-primary","whatsapp"),
          button("Закрыть без изменений",dismiss));
      }else outcome(lock.row);
    }
    function outcome(row){
      const current=sheet("Чем закончился разговор?");
      current.editor=true;
      const {content}=current;
      content.append(make("strong","",displayName(row)));
      if(global.__rdProspectOrders.canCreate())content.append(orderButton(row));
      content.append(button("Перезвонить позже",()=>edit("reschedule",row)),
        button("Не дозвонился",()=>edit("missed",row)),
        button("Отказался",()=>edit("decline",row),"pc-warn"),
        button("Закрыть без изменений",dismiss));
    }
    function field(container,title,node){
      const wrap=make("label","pc-field",title);
      wrap.append(node);container.append(wrap);
      return node;
    }
    function input(name,type,value="",required=false){
      const el=make("input");
      Object.assign(el,{name,type,value,required});
      return el;
    }
    function select(name,options,value=""){
      const el=make("select");
      el.name=name;el.required=true;
      el.add(new Option("Выберите вариант",""));
      for(const option of options)el.add(new Option(option.label,option.value));
      el.value=value;
      return el;
    }
    function duplicateWarning(current,form,row){
      const warning=make("div","pc-duplicate");
      warning.setAttribute("role","status");
      const phone=field(form,"Телефон",input("phone","tel",row?phoneText(row.phone):"",true));
      phone.autocomplete="tel";phone.placeholder="+7";
      phone.maxLength=35;
      form.append(warning);
      let seq=0;
      async function lookup(){
        if(panel!==current)return;
        const id=++seq;
        const digits=global.__rdNormalizePhone(phone.value);
        if(!digits||digits===row?.phone)return;
        try{
          const {item}=await rpc("read",{action:"lookup",phone:digits});
          if(panel!==current||id!==seq||!canRead()||!item||item.id===row?.id)return;
          warning.replaceChildren(make("strong","","Клиент уже существует"),
            make("span","",displayName(item)+" · "+status(item)),
            make("span","",item.employee_name+" · "+(item.last_contact?"Последний контакт "+dateTime(item.last_contact):
              "Добавлен "+dateTime(item.created_at))),
            button("Открыть карточку",()=>{dismiss();void open(item.id);}));
          phone.setCustomValidity("Клиент уже существует");
        }catch(error){
          if(panel===current&&id===seq&&!accessLost(error))notice(warning,"Номер будет проверен при сохранении.");
        }
      }
      phone.addEventListener("input",()=>{
        clearTimeout(checkTimer);seq++;
        phone.setCustomValidity("");
        warning.replaceChildren();
        checkTimer=setTimeout(lookup,250);
      });
      return {phone,lookup};
    }
    function sourceField(form,row){
      const source=select("source",global.__rdClientWhatsApp.CLIENT_SOURCES,row?.source);
      const wrap=make("span","pc-source");
      function update(){
        wrap.querySelector(".pc-logo")?.remove();
        if(source.value)wrap.prepend(sourceLogo(source.value));
      }
      source.addEventListener("change",update);
      wrap.append(source);update();
      field(form,"Откуда узнал",wrap);
      return source;
    }
    function scheduling(form,action,row){
      const {addDays}=global.__rdCalendarUtils;
      const edit=action==="edit";
      const next=edit?row.next_date:action==="missed"?addDays(today(),1):"";
      const day=input("next_date","date",next,true);
      day.min=edit&&next<today()?next:today();
      const time=input("next_time","time",edit?(row.next_time||""):"");
      const dates=group("Быстрый выбор даты");
      dates.classList.add("pc-quick");
      const options=[[0,"Сегодня"],[1,"Завтра"],[3,"Через 3 дня"],[7,"Через неделю"]];
      const caption=make("span");
      const controls=options.map(([days,text])=>button(text,()=>{
        day.value=addDays(today(),days);syncDate();
      }));
      dates.append(...controls);
      function syncDate(){
        controls.forEach((el,i)=>el.setAttribute("aria-pressed",String(day.value===addDays(today(),options[i][0]))));
        caption.textContent=day.value?day.value.split("-").reverse().join("."):"Выбрать дату";
        day.setCustomValidity(day.value&&day.value<today()&&(!edit||row.next_date!==day.value)?"Выберите сегодняшний день или более позднюю дату.":"");
      }
      day.addEventListener("input",syncDate);
      day.addEventListener("change",syncDate);
      syncDate();
      const calendar=make("span","pc-date");
      calendar.append(icon("calendar"),caption,label(day,"Дата следующего контакта"));
      const pair=make("div","pc-pair");
      field(pair,action==="whatsapp"?"Проверить ответ":"Следующий контакт",calendar);
      const clock=make("span","pc-time");
      const clear=label(button("",()=>{time.value="";syncTime();},"pc-clear","close"),"Убрать время");
      const control=make("label","pc-date"),value=make("span");
      control.append(icon("clock"),value,label(time,"Время по Москве"));
      clock.append(control,clear);
      function syncTime(){
        value.textContent=time.value||"Любое";
        clear.hidden=!time.value;
      }
      time.addEventListener("input",syncTime);
      time.addEventListener("change",syncTime);
      syncTime();
      const title=make("span","pc-field","Время по Москве");
      title.append(clock);pair.append(title);
      form.append(pair,dates);
      return ()=>({next_date:day.value,next_time:time.value||null});
    }
    function edit(action,row){
      if(!can(action==="edit"?"edit":["create","repeat"].includes(action)?"create":"process"))return;
      const title={create:"Новый клиент",edit:"Изменить карточку",repeat:"Новое обращение",
        resume:"Вернуть в работу",decline:"Причина отказа",whatsapp:"Ожидаем ответа",
        incoming:"Клиент связался сам",reschedule:"Перезвонить позже",missed:"Не дозвонился"};
      const current=sheet(title[action]);
      current.editor=true;
      const form=make("form");
      current.content.append(form);
      const profile=action==="create"||action==="edit";
      let name,phone,lookup,source,mode,schedule,reason;
      if(profile){
        name=field(form,"Имя · необязательно",input("name","text",row?.name||""));
        name.maxLength=160;name.autocomplete="name";
        ({phone,lookup}=duplicateWarning(current,form,row));
      }else form.append(make("strong","",displayName(row)));
      if(profile||action==="repeat")source=sourceField(form,row);
      const hint=make("span","pc-note","Без времени — в течение дня.");
      if(source||action==="reschedule"){
        const segment=group("Кто позвонит");
        const modes={call:"Мы перезвоним",client:"Клиент позвонит сам"};
        if(action==="edit"&&row.mode==="whatsapp")modes.whatsapp="Ожидаем ответа в WhatsApp";
        mode=choices(segment,modes,action==="edit"?row.mode:"call",key=>{
          hint.textContent=key==="client"?"Без времени ждём до конца выбранного дня.":"Без времени — в течение дня.";
        });
        form.append(segment);
      }
      if(action==="whatsapp")form.append(make("p","pc-note","Подтвердите отправку сообщения и укажите, когда проверить ответ."));
      let finalAction=action;
      const scheduleBox=make("fieldset","pc-schedule");
      if(action==="missed"){
        form.append(make("strong","pc-note","Попытка №"+(row.attempts+1)));
        if(row.attempts>=2){
          const segment=group("Следующий шаг");
          form.append(segment);
          choices(segment,{missed:"Попробовать ещё раз",unreachable:"Завершить · Не удалось связаться"},"missed",value=>{
            finalAction=value;
            scheduleBox.hidden=scheduleBox.disabled=value==="unreachable";
          });
        }
      }
      if(action==="decline"){
        reason=field(form,"Почему клиент отказался",select("reason",
          Object.entries(reasons).map(([value,label])=>({value,label}))));
      }else{
        form.append(scheduleBox);
        schedule=scheduling(scheduleBox,action,row);
        scheduleBox.append(hint);
      }
      const comment=field(form,"Комментарий · необязательно",make("textarea"));
      comment.name="comment";comment.rows=2;comment.maxLength=2000;
      comment.value=action==="edit"?row.comment||"":"";
      reason?.addEventListener("change",()=>{
        comment.required=reason.value==="other";
        comment.parentNode.firstChild.nodeValue=comment.required?"Поясните причину":"Комментарий · необязательно";
      });
      comment.addEventListener("input",()=>comment.setCustomValidity(""));
      const submit=make("button","pc-primary",action==="whatsapp"?"Сообщение отправлено · сохранить":"Сохранить");
      submit.type="submit";
      form.append(submit);
      form.addEventListener("submit",event=>{
        event.preventDefault();
        if(writing||panel!==current)return;
        const data={action:finalAction,comment:comment.value.trim()};
        if(profile){
          data.name=name.value.trim();data.phone=global.__rdNormalizePhone(phone.value);
          if(!data.phone){
            phone.setCustomValidity("Проверьте номер телефона.");phone.reportValidity();return;
          }
        }
        if(comment.required&&!data.comment){
          comment.setCustomValidity("Поясните причину отказа.");comment.reportValidity();return;
        }
        if(source)data.source=source.value;
        if(reason)data.reason=reason.value;
        if(mode)data.mode=mode();
        if(schedule&&!scheduleBox.disabled)Object.assign(data,schedule());
        void save(row,data,lookup);
      });
    }
    global.addEventListener("blur",away);
    global.addEventListener("pagehide",away);
    global.addEventListener("focus",()=>{returned();void load();});
    global.addEventListener("pageshow",()=>returned());
    global.addEventListener("online",load);
    document.addEventListener("visibilitychange",()=>{
      if(document.hidden)away();else{returned();void load();}
    });
    return {show,refresh,reset,open,cancelled,preview};
  }
  global.__rdProspectLabels=Object.freeze({reasons,statuses});
  global.__rdCreateProspects=createProspects;
})(window);
