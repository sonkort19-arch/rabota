/* CRM «Работа»: компактные настройки ручных WhatsApp-сообщений клиентам. */
"use strict";
(function(root){
  const wa=()=>root.__rdClientWhatsApp;
  const create=(tag,cls,text)=>{
    const e=document.createElement(tag);if(cls)e.className=cls;
    if(text!==undefined)e.textContent=text;return e;
  };
  let nextId=0;
  const controllers=new WeakMap();
  function mountMasterTemplates(target,id){
    const api=root.__rdWhatsApp;
    const panel=create("section","wa-template-card");
    const title=create("h3","","Сообщения Раулю");
    const hint=create("p","wa-settings-hint","Шаблоны сохраняются на этом устройстве для вашего аккаунта.");
    const previewOrder={
      id:"preview",name:"Тестовый клиент",master:"Рауль",address:"Тестовая улица",
      time:"12:00",radiators:4,floorLoops:2,price:10000,status:"Записан"
    };
    const now=new Date("2026-11-20T08:00:00Z");
    previewOrder.date=api.tomorrowMoscow(now);
    panel.append(title,hint);
    const fields={},previews={};
    for(const [kind,labelText] of [["order","Сообщение по заказу"],["daily","Расписание на завтра"]]){
      const label=create("label","wa-settings-label",labelText);
      const field=create("textarea","wa-settings-textarea");
      field.id="wa-master-"+kind+"-"+id;
      field.rows=5;field.maxLength=2500;label.htmlFor=field.id;
      const tokenText=api.masterTemplateTokens[kind].map(token=>"{"+token+"}").join(", ");
      fields[kind]=field;
      previews[kind]=create("pre","wa-settings-preview");
      panel.append(label,field,create("p","wa-settings-hint","Переменные "+tokenText),previews[kind]);
      field.addEventListener("input",refreshPreview);
    }
    const actions=create("div","wa-settings-actions");
    const save=create("button","primary","Сохранить сообщения мастеру");
    const standard=create("button","secondary","Стандартные сообщения");
    const status=create("div","wa-settings-status");status.setAttribute("role","status");
    save.type=standard.type="button";
    actions.append(save,standard);
    panel.append(actions,status);
    target.append(panel);
    let saved=null;
    const read=()=>({order:fields.order.value,daily:fields.daily.value});
    const dirty=()=>saved&&JSON.stringify(saved)!==JSON.stringify(read());
    function show(values){
      for(const field of Object.keys(fields))fields[field].value=values[field];
      refreshPreview();
    }
    function refreshPreview(){
      if(typeof COMPANY_ORIGIN!=="undefined"&&COMPANY_ORIGIN){
        previewOrder.assignedUserId=root.__rdRights.walletMasterId();
        if(!previewOrder.assignedUserId){
          previews.order.textContent=previews.daily.textContent="Предпросмотр появится после подключения кассы мастера.";
          return;
        }
      }
      const templates=read();
      previews.order.textContent=api.singleDraft(previewOrder,{templates});
      previews.daily.textContent=api.dailyDraft([previewOrder],now,{templates});
    }
    function apply(values){
      try{
        saved=api.saveTemplates(values);
        show(saved);
        status.classList.remove("is-error");
        status.textContent="Шаблоны сохранены.";
      }catch(error){status.classList.add("is-error");status.textContent=error.message;}
    }
    save.addEventListener("click",()=>apply(read()));
    standard.addEventListener("click",()=>{
      if(root.confirm("Восстановить стандартные сообщения Раулю?"))apply(api.masterTemplates);
    });
    return {
      dirty,
      open(){
        if(dirty())return;
        saved=api.getTemplates();show(saved);
      },
      reset(){
        saved=null;show(api.masterTemplates);
        status.textContent="";status.classList.remove("is-error");
      }
    };
  }
  function mount(target,{masterMessages=false}={}){
    if(!target||!wa())return;
    if(controllers.has(target))return controllers.get(target);
    const id=++nextId;
    const editor=create("section","wa-settings-editor");
    editor.setAttribute("aria-label","Шаблоны сообщений WhatsApp");
    editor.append(create("p","wa-settings-intro",
      "Шаблоны подставляются в черновики сообщений клиентам. Отправка вручную в WhatsApp."));
    const tokenNames={имя:"Имя",дата:"Дата",время:"Время",мастер:"Мастер",адрес:"Адрес",ссылка:"Ссылка на отзыв"};
    const sample={name:"Александр",phone:"+7 900 000-00-00",date:"2026-11-20",time:"12:00",master:"Рауль",address:"Владикавказ"};
    const forms={},linkFields={};
    function createTemplate(kind,title,description,keys){
      const area=create("section","wa-template-card");
      const header=create("h3","",title);
      const note=create("p","wa-settings-hint",description);
      const label=create("label","wa-settings-label","Текст сообщения");
      const field=create("textarea","wa-settings-textarea");
      field.rows=kind==="booking"?9:8;field.maxLength=2500;
      field.id="wa-template-"+kind+"-"+id;label.htmlFor=field.id;
      const tokens=create("div","wa-template-tokens");
      for(const key of keys){
        const chip=create("button","secondary wa-template-chip","{"+tokenNames[key]+"}");
        chip.type="button";chip.title="Вставить {"+key+"}";
        chip.addEventListener("click",()=>{
          const start=field.selectionStart??field.value.length,end=field.selectionEnd??start;
          const token="{"+key+"}";
          field.value=field.value.slice(0,start)+token+field.value.slice(end);
          field.focus();field.setSelectionRange(start+token.length,start+token.length);
          refreshPreview();
        });
        tokens.append(chip);
      }
      const previewTitle=create("div","wa-settings-preview-title","Как увидит клиент");
      const preview=create("pre","wa-settings-preview");
      area.append(header,note,label,field,tokens,previewTitle,preview);
      editor.append(area);forms[kind]={field,preview};
      field.addEventListener("input",refreshPreview);
    }
    createTemplate("booking","После создания заказа",
      "Подтверждение с датой, временем и мастером.",
      ["имя","дата","время","мастер","адрес"]);
    createTemplate("review","После завершения заказа",
      "Благодарность и просьба оставить отзыв.",
      ["имя","ссылка"]);
    createTemplate("prospect","Потенциальные клиенты",
      "Напомнить об услуге. Если имя неизвестно, обращение к клиенту опускается.",["имя"]);
    const reviewSettings=create("section","wa-template-card wa-review-section");
    const linksHeading=create("h3","wa-review-links-heading","Ссылки на отзывы по источникам");
    const linksNote=create("p","wa-settings-hint",
      "Для каждого источника можно указать свою ссылку. Если ссылка не задана, клиент получит просьбу об отзыве без ссылки на другую площадку.");
    const linksArea=create("div","wa-review-links");
    for(const key of wa().REVIEW_SOURCE_KEYS){
      const wrapper=create("div","wa-review-link-field");
      const label=create("label","wa-settings-label",wa().sourceLabel(key));
      const input=create("input","wa-settings-url");
      input.type="url";input.inputMode="url";input.autocomplete="off";
      input.placeholder="https://...";input.id="wa-review-source-"+key+"-"+id;
      label.htmlFor=input.id;
      wrapper.append(label,input);linksArea.append(wrapper);
      linkFields[key]=input;input.addEventListener("input",refreshPreview);
    }
    const previewSourceLabel=create("label","wa-settings-label","Источник для предпросмотра");
    const previewSource=create("select","wa-settings-url");
    previewSource.id="wa-review-preview-source-"+id;
    previewSourceLabel.htmlFor=previewSource.id;
    const missing=create("option","","Источник не указан");missing.value="";previewSource.append(missing);
    for(const source of wa().CLIENT_SOURCES){
      const item=create("option","",source.label);item.value=source.value;
      previewSource.append(item);
    }
    previewSource.value="avito";
    previewSource.addEventListener("change",refreshPreview);
    reviewSettings.append(linksHeading,linksNote,linksArea,previewSourceLabel,previewSource);
    const urlField=create("input","wa-settings-url");
    urlField.id="wa-review-url-"+id;urlField.type="url";urlField.inputMode="url";
    urlField.placeholder="https://...";urlField.autocomplete="off";
    const urlLabel=create("label","wa-settings-label","Общая ссылка для старых заказов без источника (необязательно)");
    urlLabel.htmlFor=urlField.id;
    const urlNote=create("p","wa-settings-hint",
      "Для новых заказов с выбранным источником используется только ссылка соответствующей площадки. Общая ссылка остаётся для прежних заказов без источника.");
    reviewSettings.append(urlLabel,urlField,urlNote);
    urlField.addEventListener("input",refreshPreview);
    const buttons=create("div","wa-settings-actions");
    const save=create("button","primary wa-settings-save","Сохранить шаблоны");save.type="button";
    const restore=create("button","secondary wa-settings-restore","Стандартные тексты");restore.type="button";
    const status=create("div","wa-settings-status");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
    const locality=create("p","wa-settings-locality",
      "Шаблоны и ссылки сохраняются на этом устройстве.");
    buttons.append(save,restore);
    editor.append(reviewSettings,buttons,status,locality);
    target.append(editor);
    const master=masterMessages&&root.__rdWhatsApp?mountMasterTemplates(editor,id):null;
    let savedValues=null;
    function values(){return {
      booking:forms.booking.field.value,review:forms.review.field.value,
      prospect:forms.prospect.field.value,reviewUrl:urlField.value,
      reviewUrls:Object.fromEntries(Object.entries(linkFields).map(([key,field])=>[key,field.value]))
    };}
    function setValues(config){
      forms.booking.field.value=config.booking;forms.review.field.value=config.review;
      forms.prospect.field.value=config.prospect;
      urlField.value=config.reviewUrl||"";
      for(const [key,field] of Object.entries(linkFields))
        field.value=config.reviewUrls?.[key]||"";
      refreshPreview();
    }
    function refreshPreview(){
      const draft=values();
      try{forms.prospect.preview.textContent=wa().prospectText(sample,draft.prospect);}
      catch(_){forms.prospect.preview.textContent="Проверьте текст сообщения.";}
      try{forms.booking.preview.textContent=wa().renderTemplate(draft.booking,sample);}
      catch(_){forms.booking.preview.textContent="Проверьте дату и текст сообщения.";}
      try{
        const settings=wa().validateSettings({...wa().defaults(),...draft});
        forms.review.preview.textContent=wa().reviewText(
          {...sample,clientSource:previewSource.value},undefined,settings
        );
      }catch(_){forms.review.preview.textContent="Проверьте текст или ссылку.";}
    }
    function hasDraft(){
      if(!savedValues)return false;
      const draft=values();
      return Object.keys(forms).some(key=>draft[key]!==savedValues[key])||
        draft.reviewUrl!==savedValues.reviewUrl||
        wa().REVIEW_SOURCE_KEYS.some(key=>draft.reviewUrls[key]!==savedValues.reviewUrls[key]);
    }
    function open(){
      master?.open();
      if(hasDraft())return;
      const stored=wa().getSettings();
      if(JSON.stringify(stored)===JSON.stringify(savedValues))return;
      savedValues=stored;
      setValues(stored);
      status.classList.remove("is-error");
      status.textContent="";
    }
    function reset(){
      master?.reset();
      if(savedValues)setValues(savedValues);
      savedValues=null;
      status.classList.remove("is-error");
      status.textContent="";
    }
    function canClose(){
      if((hasDraft()||master?.dirty())&&!root.confirm("Несохранённые изменения будут потеряны. Закрыть?"))return false;
      reset();
      return true;
    }
    save.addEventListener("click",()=>{
      status.classList.remove("is-error");
      try{
        savedValues=wa().saveSettings(values());
        setValues(savedValues);
        status.textContent="Сохранено. Новые сообщения будут использовать этот текст.";
      }catch(error){status.classList.add("is-error");status.textContent=error.message;}
    });
    restore.addEventListener("click",()=>{
      if(!root.confirm("Вернуть стандартные тексты? Сохранённые ссылки на отзывы останутся без изменений."))return;
      try{
        const draft=values(),stored=wa().getSettings();
        const standard=wa().saveSettings({
          ...stored,prospect:wa().DEFAULT_TEMPLATES.prospect,booking:wa().DEFAULT_TEMPLATES.booking,review:wa().DEFAULT_TEMPLATES.review
        });
        savedValues=standard;
        setValues({...standard,reviewUrl:draft.reviewUrl,reviewUrls:draft.reviewUrls});
        const changed=draft.reviewUrl!==standard.reviewUrl||
          wa().REVIEW_SOURCE_KEYS.some(key=>draft.reviewUrls[key]!==standard.reviewUrls[key]);
        status.classList.remove("is-error");
        status.textContent="Стандартные тексты сохранены."+(changed?" Изменения ссылок сохраните отдельно.":"");
      }catch(error){status.classList.add("is-error");status.textContent=error.message;}
    });
    const controller={open,canClose,reset};
    controllers.set(target,controller);
    return controller;
  }
  root.__rdWhatsAppSettings={mount};
})(typeof window!=="undefined"?window:globalThis);
