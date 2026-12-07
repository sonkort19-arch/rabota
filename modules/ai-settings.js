/* Owner settings for the CRM assistant. The database validates every save. */
"use strict";
((root)=>{
  const defaultSettings={revision:0,instructions:"",allow_create:true,allow_move:true};
  function node(tag,className,text){
    const element=document.createElement(tag);
    if(className)element.className=className;
    if(text)element.textContent=text;
    return element;
  }
  function button(text,className){
    const element=node("button",className,text);
    element.type="button";
    return element;
  }
  function checkbox(text){
    const input=node("input");
    input.type="checkbox";
    const label=node("label");
    label.append(input,node("span","",text));
    return {input,label};
  }

  function createConnectionSection(requestConnection,getScope){
    let input,notice,stateLabel,save,check,remove,refresh,operation=null,state=null;
    const tell=(message,isError=false)=>{
      notice.textContent=message;
      notice.classList.toggle("is-error",isError);
    };
    function update(){
      const busy=Boolean(operation), hasInput=Boolean(input.value.trim());
      input.disabled=busy;
      save.disabled=busy||!hasInput;
      check.disabled=busy||(!hasInput&&(!state||state.mode==="disabled"));
      remove.disabled=busy||!state||state.mode==="disabled";
      refresh.disabled=busy;
    }
    function render(next){
      if(!["legacy","vault","disabled"].includes(next?.mode) ||
        (next.mode==="vault"&&(typeof next.last4!=="string"||next.last4.length!==4)))
        throw Error("Сервер не подтвердил состояние подключения.");
      state={mode:next.mode,last4:next.last4};
      stateLabel.textContent=state.mode==="vault"?"Ключ сохранён: •••• "+state.last4:
        state.mode==="legacy"?"Старое подключение (Vercel)":"Не подключено";
      update();
    }
    async function run(action){
      if(operation)return;
      const scope=getScope(), token={action};
      operation=token;
      const current=()=>operation===token&&scope===getScope();
      const value=input.value.trim();
      tell(action==="status"?"Загружаем состояние…":"Выполняем операцию…");
      update();
      try{
        const result=await requestConnection(action,
          (action==="save"||(action==="test"&&value))?value:undefined);
        if(!current())return;
        if(action==="test"){
          if(result?.verified!==true)throw Error("Подключение не подтверждено.");
          tell("Подключение работает.");
        }else{
          render(result);
          if(action==="save"||action==="remove")input.value="";
          tell(action==="save"?"Ключ проверен и сохранён.":action==="remove"?"OpenAI отключён.":"Состояние обновлено.");
        }
      }catch(error){
        if(!current())return;
        tell(error?.message||"Не удалось выполнить операцию.",true);
      }finally{
        if(current()){operation=null;update();}
      }
    }
    function mount(panel){
      const section=node("section","business-settings");
      const heading=node("h3","","Подключение OpenAI");
      stateLabel=node("p","settings-tool-note","Состояние не проверено");
      const label=node("label","business-control");
      input=node("input");
      input.type="password";input.maxLength=512;input.autocomplete="new-password";
      input.spellcheck=false;input.autocapitalize="off";input.placeholder="sk-proj-…";
      label.append(node("span","","Новый API-ключ"),input);
      const help=node("p","settings-tool-note","Ключ хранится в защищённом серверном хранилище. После сохранения видны только последние 4 символа. Проверка выполняет короткий платный запрос к OpenAI.");
      const link=node("a","","Создать ключ OpenAI");
      link.href="https://platform.openai.com/api-keys";link.target="_blank";link.rel="noopener noreferrer";
      const actions=node("div","business-actions");
      check=button("Проверить подключение","secondary");
      save=button("Сохранить и подключить","primary");
      refresh=button("Обновить состояние","secondary");
      remove=button("Отключить","secondary");
      actions.append(check,save,refresh,remove);
      notice=node("p","business-status");notice.setAttribute("role","status");
      section.append(heading,stateLabel,label,help,link,actions,notice);
      panel.append(section);
      input.addEventListener("input",update);
      check.addEventListener("click",()=>void run("test"));
      save.addEventListener("click",()=>void run("save"));
      refresh.addEventListener("click",()=>void run("status"));
      remove.addEventListener("click",()=>{
        if(root.confirm("Отключить OpenAI в приложении? Ключ на стороне OpenAI не будет отозван."))void run("remove");
      });
      update();
    }
    function leave(){
      operation=null;state=null;input.value="";stateLabel.textContent="Состояние не проверено";tell("");update();
    }
    return {mount,enter:()=>void run("status"),leave,reset:leave,canClose:()=>!["save","remove"].includes(operation?.action)};
  }

  function createAISettingsSection({request,getScope,requestConnection}){
    const connection=requestConnection?createConnectionSection(requestConnection,getScope):null;
    let instructions,create,move,save,reload,status,history;
    let snapshot=null,pending=null,reloadRequired=false;

    function tell(message,isError=false){
      status.textContent=message;
      status.classList.toggle("is-error",isError);
    }
    function readForm(){
      return {instructions:instructions.value.trim(),allow_create:create.checked,allow_move:move.checked};
    }
    function writeForm(settings){
      instructions.value=settings.instructions;
      create.checked=settings.allow_create;
      move.checked=settings.allow_move;
    }
    function dirty(){
      return snapshot&&Object.entries(readForm()).some(([key,value])=>snapshot[key]!==value);
    }
    function updateControls(){
      const editable=snapshot&&!pending;
      instructions.disabled=create.disabled=move.disabled=!editable;
      reload.disabled=Boolean(pending);
      save.disabled=!editable||reloadRequired||!dirty();
      history.inert=!editable||reloadRequired;
    }
    function renderHistory(){
      history.replaceChildren();
      if(!snapshot?.revision)return;
      const entries=node("ul","business-history-list");
      for(const row of [...snapshot.history,defaultSettings]){
        const title=row.revision===0?"Исходные настройки":"Версия "+row.revision;
        const time=row.changed_at?new Intl.DateTimeFormat("ru-RU",{
          dateStyle:"short",timeStyle:"short",timeZone:"Europe/Moscow"
        }).format(new Date(row.changed_at)):"";
        const choice=button(title+(time?" · "+time:""),"secondary");
        choice.disabled=row.revision===snapshot.revision;
        choice.addEventListener("click",()=>{
          writeForm(row);
          tell("Проверьте значения и нажмите «Сохранить», чтобы применить эту версию.");
          updateControls();
        });
        const entry=node("li");
        entry.append(choice);
        entries.append(entry);
      }
      const details=node("details");
      details.append(node("summary","","История версий (до 30 последних)"),entries);
      history.append(details);
    }
    async function applyRequest(path,method,payload,success){
      if(pending)return;
      const scope=getScope(), operation={method};
      const current=()=>pending===operation&&scope===getScope();
      pending=operation;
      tell(method==="GET"?"Загружаем настройки…":"Сохраняем настройки…");
      updateControls();
      try{
        const next=await request(path,method,payload);
        if(!current())return;
        if(!Number.isInteger(next?.revision)||typeof next.instructions!=="string"||
          typeof next.allow_create!=="boolean"||typeof next.allow_move!=="boolean"||
          !Array.isArray(next.history))throw new Error("Сервер вернул неполные настройки.");
        snapshot=next;
        reloadRequired=false;
        writeForm(snapshot);
        renderHistory();
        tell(success+" Версия "+snapshot.revision+".");
      }catch(error){
        if(!current())return;
        reloadRequired=error.status===409||reloadRequired;
        tell(error?.message||"Не удалось получить подтверждение от сервера. Повторите попытку.",true);
      }finally{
        if(current()){
          pending=null;
          updateControls();
        }
      }
    }
    function load(){
      return applyRequest("rpc/rabota_ai_settings_snapshot?p_include_history=true","GET",undefined,"Настройки загружены.");
    }
    function mount(panel){
      const form=node("form","business-settings");
      const help=node("p","settings-tool-note",
        "ИИ доступен владельцу. Создание и перенос требуют отдельного подтверждения в чате.");
      const label=node("label","business-control");
      instructions=node("textarea");
      instructions.rows=5;
      instructions.maxLength=2000;
      label.append(node("span","","Дополнительные инструкции"),instructions);
      const creation=checkbox("Предлагать создание заказа");
      const moving=checkbox("Предлагать перенос заказа");
      create=creation.input;
      move=moving.input;
      const actionsGroup=node("fieldset","business-methods");
      actionsGroup.append(node("legend","","Действия с заказами"),creation.label,moving.label);
      const actions=node("div","business-actions");
      save=button("Сохранить","primary");
      save.type="submit";
      reload=button("Обновить","secondary");
      actions.append(save,reload);
      status=node("p","business-status");
      status.setAttribute("role","status");
      history=node("div","business-history");
      form.append(help,label,actionsGroup,actions,status,history);
      form.addEventListener("input", updateControls);
      form.addEventListener("submit",event=>{
        event.preventDefault();
        if(save.disabled)return;
        const values=readForm();
        void applyRequest("rpc/rabota_ai_save_settings","POST",{
          p_expected_revision:snapshot.revision,
          p_instructions:values.instructions,
          p_allow_create:values.allow_create,
          p_allow_move:values.allow_move
        },"Настройки сохранены.");
      });
      reload.addEventListener("click",()=>{
        if(!dirty()||root.confirm("Загрузить сохранённые настройки? Текущие правки будут сброшены."))void load();
      });
      connection?.mount(panel);
      panel.append(form);
      updateControls();
    }
    return {mount,enter(){
      connection?.enter();
      if(!dirty())void load();
    },leave(){
      connection?.leave();
      if(pending?.method!=="GET")return;
      pending=null;
      tell("");
      updateControls();
    },reset(){
      connection?.reset();
      pending=null;
      snapshot=null;
      reloadRequired=false;
      writeForm(defaultSettings);
      tell("");
      renderHistory();
      updateControls();
    },canClose:()=>pending?.method!=="POST"&&connection?.canClose()!==false};
  }
  root.__rdAISettingsSection=createAISettingsSection;
})(window);
