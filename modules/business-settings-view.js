/* Business settings editor. Each save or restore creates a new revision. */
"use strict";
(function(root){
  const money=(key,label,optional=false,max=10000000)=>({key,label,type:"number",min:0,max,step:"0.01",optional});
  const minutes=(key,label,min=1)=>({key,label,type:"number",min,max:480,step:"1"});
  const clock=(key,label)=>({key,label,type:"time"});
  const definitions={
    pricing:{
      hint:"Новые расчёты используют действующие расценки. Согласованные суммы и сохранённые заказы сохраняются. Минимум для радиаторов применяется до прибавления контуров. Пустое поле стоимости выезда означает ручной расчёт, пустой порог бесплатного выезда — 20 000 ₽.",
      fields:[
        money("radiatorPrice","Промывка радиатора, ₽"),money("loopPrice","Промывка контура тёплого пола, ₽"),
        money("minimumPrice","Минимальная стоимость пакета радиаторов / работ только с ТП, ₽"),money("cityFare","Выезд по городу, ₽",true),
        money("outsideFare","Выезд за город, ₽",true),money("freeTravelFrom","Бесплатный выезд при стоимости промывки от, ₽",true)
      ]
    },
    diagnostic:{
      hint:"Эти условия применяются к новым заказам на диагностику. Дорога оплачивается отдельно. За бесплатную диагностику менеджер не получает начисление.",
      fields:[
        money("price","Стоимость диагностики, ₽"),minutes("durationMinutes","Продолжительность, мин"),
        money("ratePercent","Доля мастера, %",false,100),money("managerFee","Начисление менеджеру, ₽")
      ]
    },
    schedule:{
      hint:"Время указано по Москве. Последнее время прибытия задано для промывки. Диагностика должна закончиться до конца рабочего дня. Временный объём используется для оценки загрузки, пока объём новой заявки не указан.",
      fields:[
        clock("start","Начало рабочего дня"),clock("lastArrival","Последнее время прибытия"),
        clock("end","Крайнее время завершения работ"),
        minutes("setupMinutes","Подъём и подключение оборудования, мин",0),
        minutes("radiatorMinutes","Промывка радиатора, мин"),minutes("loopMinutes","Промывка контура, мин"),
        minutes("packMinutes","Сбор оборудования, мин",0),
        minutes("cityTravelMinutes","Дорога по городу, мин",0),minutes("outsideTravelMinutes","Дорога за город, мин",0),
        {key:"travelTariffs",label:"Время дороги по тарифам",type:"travel-tariffs"},
        {...minutes("generalRadiators","Общий календарь: радиаторов в тестовой заявке"),max:500},
        minutes("defaultWorkMinutes","Промывка по сохранённому заказу без объёма, мин")
      ]
    },
    expenses:{
      hint:"Вводите одну категорию на строку. Изменения применяются к новым расходам. В истории остаётся исходное название.",
      fields:[{key:"categories",label:"Категории расходов",type:"textarea"}]
    },
    payments:{
      hint:"Для новых оплат заказов доступны выбранные способы. Проведённые оплаты и способы выплаты зарплаты сохраняются.",
      fields:[{key:"methods",label:"Способы оплаты заказов",type:"checks",
        options:[["cash","Наличные"],["card","Карта / перевод"]]}]
    },
    payroll:{
      hint:"Изменения действуют с момента сохранения для новых начислений. Проведённые начисления, выплаты, возвраты и правила оплаты дороги сохраняются.",
      confirmation:"Применить эту ставку и доплату к новым начислениям?",
      fields:[money("ratePercent","Доля от стоимости промывки, %",false,100),money("bonus","Фиксированная доплата, ₽")]
    }
  };
  const errorMessages={
    diagnostic:"Укажите суммы от 0 до 10 000 000 ₽, долю мастера от 0 до 100 % и длительность от 1 до 480 минут.",
    pricing:"Проверьте суммы. Допустимо до 10 000 000 ₽ с точностью до копейки.",
    schedule:"Проверьте рабочие часы, длительности и тестовый объём. Суммы тарифов должны быть разными.",
    expenses:"Укажите от 1 до 20 уникальных категорий длиной до 25 символов без квадратных скобок.",
    payments:"Оставьте хотя бы один способ оплаты.",
    payroll:"Укажите долю от 0 до 100 % и доплату от 0 до 10 000 000 ₽."
  };
  const dateFormatter=new Intl.DateTimeFormat("ru-RU",{
    dateStyle:"short",timeStyle:"short",timeZone:"Europe/Moscow"
  });
  const labels={cash:"Наличные",card:"Карта / перевод"};
  const equal=(left,right)=>JSON.stringify(left)===JSON.stringify(right);

  function createSection(section,{store,confirm=root.confirm.bind(root),requestId=()=>root.crypto.randomUUID()}){
    const definition=definitions[section];
    const can=key=>root.__rdCan?.("business."+key,true)!==false;
    let status,form,fieldset,save,refresh,details,list,more;
    const inputs=new Map();
    let generation=0,base=null,busy=null,pendingWrite=null,oldest=null,historyGeneration=0;
    function msg(value,error=false){
      status.textContent=value;
      status.classList.toggle("is-error",error);
    }
    function setBusy(value){
      busy=value;
      const locked=Boolean(busy)||!base;
      fieldset.disabled=locked||!can("edit");
      save.hidden=!can("edit");details.hidden=!can("history");
      for(const button of list.querySelectorAll("button"))button.disabled=locked;
      save.disabled=locked||!can("edit");
      refresh.disabled=Boolean(busy);
      more.disabled=Boolean(busy);
    }
    function currentValues(preserved=base?.values){
      return {...preserved,...Object.fromEntries(definition.fields.map(field=>{
        const widget=inputs.get(field.key);
        if(field.type==="checks")return [field.key,widget.filter(input=>input.checked).map(input=>input.value)];
        if(field.type==="travel-tariffs")return [field.key,widget.map(({amount,minutes})=>({
          amount:amount.valueAsNumber,minutes:minutes.valueAsNumber
        }))];
        if(field.type==="textarea")return [field.key,widget.value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean)];
        if(field.type==="number")return [field.key,field.optional&&widget.value===""?null:widget.valueAsNumber];
        return [field.key,widget.value];
      }))};
    }
    const dirty=()=>base&&!equal(currentValues(),base.values);
    function apply(row){
      for(const field of definition.fields){
        const widget=inputs.get(field.key),value=row.settings[field.key];
        if(field.type==="checks"){for(const input of widget)input.checked=value.includes(input.value);}
        else if(field.type==="travel-tariffs")widget.forEach(({amount,minutes},i)=>{
          amount.value=value[i].amount;minutes.value=value[i].minutes;
        });
        else if(field.type==="textarea")widget.value=value.join("\n");
        else widget.value=value??"";
      }
      base={revision:row.revision,values:currentValues(row.settings)};
    }
    function summary(document,values){
      const summaryList=document.createElement("dl");
      summaryList.className="business-history-values";
      for(const field of definition.fields){
        const key=document.createElement("dt"),value=document.createElement("dd");
        const raw=values[field.key];
        key.textContent=field.label;
        value.textContent=field.type==="travel-tariffs"?raw.map(({amount,minutes})=>amount+" ₽ — "+minutes+" мин").join(", "):
          (Array.isArray(raw)?raw.map(item=>labels[item]??item).join(", "):raw)??"Вручную";
        summaryList.append(key,value);
      }
      return summaryList;
    }
    async function readHistory(append=false){
      if(!can("history"))return;
      const scope=generation,historyScope=++historyGeneration;
      more.disabled=true;
      try{
        const rows=await store.history(section,append?oldest:null);
        if(scope!==generation||historyScope!==historyGeneration)return;
        if(!append)list.replaceChildren();
        const document=list.ownerDocument;
        for(const row of rows){
          const item=document.createElement("li"),entry=document.createElement("details"),title=document.createElement("summary");
          const stamp=dateFormatter.format(new Date(row.changed_at));
          title.textContent="Версия "+row.revision+" · "+stamp;
          if(row.restored_from)title.textContent+=" · Из версии "+row.restored_from;
          entry.append(title,summary(document,row.settings));
          if(can("restore")&&row.revision!==base?.revision){
            const use=document.createElement("button");
            use.type="button";use.className="secondary";use.disabled=busy||!base;
            use.textContent="Восстановить версию "+row.revision;
            use.addEventListener("click",()=>{
              if(confirm("Восстановить настройки версии "+row.revision+" как новую версию?"))
                void write(null,row.revision);
            });
            entry.append(use);
          }
          item.append(entry);
          list.append(item);
        }
        oldest=rows.at(-1)?.revision??oldest;
        more.hidden=rows.length<20||oldest===1;
      }catch(error){
        if(scope===generation&&historyScope===historyGeneration)
          msg("Не удалось загрузить историю. "+error.message,true);
      }finally{
        if(scope===generation&&historyScope===historyGeneration)more.disabled=Boolean(busy);
      }
    }
    async function load({discard=false}={}){
      if(busy||(!discard&&dirty()))return;
      const scope=generation;
      setBusy("reading");
      msg("Загружаем настройки…");
      try{
        await store.load();
        if(scope!==generation)return;
        if(!store.ready(section)){
          base=null;
          msg(section==="diagnostic"?"Настройки диагностики пока недоступны.":"Активная политика начислений пока не настроена.",true);
          return;
        }
        apply({revision:store.revision(section),settings:store.value(section)});
        pendingWrite=null;
        msg("Текущая версия "+base.revision+".");
        if(details.open)void readHistory();
      }catch(error){
        if(scope===generation)msg("Не удалось загрузить настройки. "+error.message,true);
      }finally{
        if(scope===generation)setBusy(null);
      }
    }
    async function write(values,restoreRevision=null){
      if(!can(restoreRevision?"restore":"edit"))return;
      if(busy||!base)return;
      if(values&&!root.__rdBusinessSettingsModel.validate(section,values)){
        msg(errorMessages[section],true);
        return;
      }
      const signature=JSON.stringify([base.revision,values,restoreRevision]);
      if(pendingWrite?.signature!==signature)pendingWrite={signature,id:requestId()};
      const scope=generation;
      setBusy("writing");
      msg("Сохраняем настройки…");
      try{
        const row=await store.save(section,{
          revision:base.revision,values,restoreRevision,requestId:pendingWrite.id
        });
        if(scope!==generation)return;
        apply(row);
        pendingWrite=null;
        msg("Действует версия "+row.revision+".");
        if(details.open)void readHistory();
      }catch(error){
        if(scope===generation)msg((error.code==="40001"?"Обновите настройки и повторите изменение. ":
          "Сохранение не подтверждено. Повторите с теми же значениями. ")+error.message,true);
      }finally{
        if(scope===generation)setBusy(null);
      }
    }
    return {
      mount(panel){
        const document=panel.ownerDocument;
        const el=(tag,className,text)=>{
          const node=document.createElement(tag);
          node.className=className;
          if(text)node.textContent=text;
          return node;
        };
        form=el("form","business-settings");
        fieldset=el("fieldset","business-fields");
        fieldset.disabled=true;
        for(const field of definition.fields){
          if(field.type==="checks"){
            const options=el("fieldset","business-methods");
            options.append(el("legend","",field.label));
            inputs.set(field.key,field.options.map(([value,name])=>{
              const label=el("label",""),input=el("input","");
              input.type="checkbox";input.value=value;
              label.append(input,document.createTextNode(name));options.append(label);
              return input;
            }));
            fieldset.append(options);
          }else if(field.type==="travel-tariffs"){
            const tariffs=el("fieldset","business-travel-tariffs"),rows=el("div","business-travel-tariff-rows");
            const count=root.__rdBusinessSettingsModel.defaults.schedule.travelTariffs.length;
            tariffs.append(el("legend","",field.label),rows);
            rows.append(el("span","","Стоимость, ₽"),el("span","","Поездка, мин"));
            const input=(label,max,step)=>{
              const control=el("input","");
              Object.assign(control,{type:"number",min:0,max,step,required:true,inputMode:step==="1"?"numeric":"decimal"});
              control.setAttribute("aria-label",label);
              return control;
            };
            const pairs=Array.from({length:count},(_,i)=>{
              const amount=input("Стоимость тарифа "+(i+1)+", ₽",10000000,"0.01");
              const duration=input("Время поездки по тарифу "+(i+1)+", мин",480,"1");
              rows.append(amount,duration);
              return {amount,minutes:duration};
            });
            inputs.set(field.key,pairs);
            tariffs.append(el("p","settings-tool-note","Для суммы вне таблицы действует время по адресу."));
            fieldset.append(tariffs);
          }else{
            const label=el("label","business-control",field.label);
            const input=el(field.type==="textarea"?"textarea":"input","");
            if(field.type==="textarea"){input.rows=7;input.maxLength=520;}
            else input.type=field.type;
            if(field.type==="number")Object.assign(input,{min:field.min,max:field.max,step:field.step});
            input.required=!field.optional;
            inputs.set(field.key,input);
            label.append(input);fieldset.append(label);
          }
        }
        const actions=el("div","business-actions");
        save=el("button","primary","Сохранить");save.type="submit";save.disabled=true;
        refresh=el("button","secondary","Загрузить текущую версию");refresh.type="button";
        refresh.addEventListener("click",()=>{
          if(!dirty()||confirm("Несохранённые изменения будут потеряны. Продолжить?"))void load({discard:true});
        });
        actions.append(save,refresh);
        status=el("p","business-status");status.setAttribute("role","status");
        details=el("details","business-history");
        list=el("ol","business-history-list");
        more=el("button","secondary","Показать предыдущие версии");more.type="button";more.hidden=true;
        more.addEventListener("click",()=>void readHistory(true));
        details.append(el("summary","","История изменений"),list,more);
        details.addEventListener("toggle",()=>{if(details.open&&base)void readHistory();});
        form.addEventListener("submit",event=>{
          event.preventDefault();
          if(!dirty())return;
          if(!definition.confirmation||confirm(definition.confirmation))void write(currentValues());
        });
        form.append(el("p","settings-tool-note",definition.hint),fieldset,actions,status,details);
        panel.append(form);
      },
      enter:()=>void load(),
      canClose(){
        return busy==="reading"||(!busy&&(!dirty()||confirm("Закрыть настройки без сохранения?")));
      },
      leave(){
        historyGeneration++;
        if(busy==="reading"){generation++;setBusy(null);}
        if(base&&busy!=="writing")apply({revision:base.revision,settings:base.values});
      },
      reset(){
        generation++;historyGeneration++;base=null;oldest=null;pendingWrite=null;
        if(!form)return;
        form.reset();details.open=false;list.replaceChildren();more.hidden=true;
        setBusy(null);msg("");
      }
    };
  }
  root.__rdCreateBusinessSettingsSection=createSection;
  root.__rdBusinessSections=owner=>{
    if(!owner&&!root.__rdRights?.ready())return {};
    const keys={pricing:"pricing",diagnostic:"diagnostic",scheduleRules:"schedule",expenseCategories:"expenses",
      paymentMethods:"payments",payrollRules:"payroll"};
    return Object.fromEntries(Object.entries(keys).map(([name,key])=>[name,{
      ...createSection(key,{store:root.__rdBusinessSettings}),allowed:()=>root.__rdCan("business."+key,owner)
    }]));
  };
  root.__rdCreateAccountSettingsSection=({getProfile,logout})=>{
    let name,email,role,portrait;
    return {
      mount(panel){
        const document=panel.ownerDocument,card=document.createElement("section");
        card.className="settings-tool-card";
        name=document.createElement("p");name.className="business-account-name";
        email=document.createElement("p");email.className="settings-tool-note";
        role=document.createElement("p");role.className="settings-tool-note";
        const button=document.createElement("button");
        button.type="button";button.textContent="Выйти из аккаунта";
        button.addEventListener("click",logout);
        card.append(name,email,role,button);panel.append(card);
      },
      enter(){
        const profile=getProfile();
        name.textContent=profile.name;
        email.textContent=profile.email;
        role.textContent=profile.role;
        portrait?.remove();
        portrait=root.__rdPortraits?.button(null,profile.name);
        if(portrait)role.after(portrait);
      },
      reset(){
        portrait?.remove();portrait=null;
        name.textContent=email.textContent=role.textContent="";
      }
    };
  };
})(window);
