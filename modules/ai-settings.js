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

  function createAISettingsSection({request,getScope}){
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
      panel.append(form);
      updateControls();
    }
    return {mount,enter(){
      if(!dirty())void load();
    },leave(){
      if(pending?.method!=="GET")return;
      pending=null;
      tell("");
      updateControls();
    },reset(){
      pending=null;
      snapshot=null;
      reloadRequired=false;
      writeForm(defaultSettings);
      tell("");
      renderHistory();
      updateControls();
    },canClose:()=>pending?.method!=="POST"};
  }
  root.__rdAISettingsSection=createAISettingsSection;
})(window);
