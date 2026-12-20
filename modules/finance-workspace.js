"use strict";
((root)=>{
  const sections=new Map([["finance","Касса"],["expenses","Расходы"],["payroll","Зарплата"]]);

  function mount(panel,{cash,expenses,expenseButton,openSection,openCash,closeCash,
    openExpenses,closeExpenses,mountPayroll,reloadPayroll,closePayroll}){
    const doc=panel.ownerDocument;
    const nav=doc.createElement("nav");
    nav.className="rf-navigation";nav.setAttribute("aria-label","Разделы финансов");
    const salary=doc.createElement("section");
    salary.id="rdSalaryReport";salary.className="rd-salary-report";
    salary.setAttribute("aria-label","Зарплата");
    const loading=doc.createElement("p");
    loading.className="pr-empty";loading.setAttribute("role","status");
    loading.textContent="Загружаем модуль зарплаты…";
    const views=new Map([["finance",cash],["expenses",expenses],["payroll",salary]]);
    const buttons=new Map();
    let active=null,account=null,payroll=null,payrollEmployeeId=null;
    for(const [key,label] of sections){
      const button=doc.createElement("button");
      button.type="button";button.textContent=label;button.dataset.financeSection=key;
      button.setAttribute("aria-controls",views.get(key).id);
      button.addEventListener("click",()=>openSection(key));
      buttons.set(key,button);nav.append(button);
    }
    panel.replaceChildren(nav,cash,expenses,salary);

    function updateVisibility(){
      panel.hidden=!active;expenseButton.hidden=active!=="expenses";
      for(const [key,view] of views){
        view.hidden=key!==active;
        if(key===active)buttons.get(key).setAttribute("aria-current","page");
        else buttons.get(key).removeAttribute("aria-current");
      }
    }
    function hide(){
      let focusHeader=false;
      if(active==="finance")focusHeader=Boolean(closeCash());
      if(active==="expenses")closeExpenses();
      if(active==="payroll"){
        closePayroll();
        clearPayroll();
      }
      active=null;updateVisibility();
      return focusHeader;
    }
    function show(key,actor,{employeeId=null}={}){
      if(!sections.has(key)||!actor)return hide();
      if(actor!==account){reset();account=actor;}
      const nextEmployee=key==="payroll"?employeeId:null;
      if(active===key&&nextEmployee===payrollEmployeeId){updateVisibility();return false;}
      const focusHeader=hide();
      if(nextEmployee!==payrollEmployeeId)clearPayroll();
      payrollEmployeeId=nextEmployee;
      active=key;updateVisibility();
      if(key==="finance")openCash();
      else if(key==="expenses")openExpenses(actor);
      else {renderPayroll();void reloadPayroll();}
      return focusHeader;
    }
    function renderPayroll(){
      if(active!=="payroll")return;
      if(!payroll){
        payroll=mountPayroll(salary,payrollEmployeeId);
        if(!payroll){salary.replaceChildren(loading);return;}
      }
      const focused=doc.activeElement;
      // Period and employee selectors commit immediately. They must not block a fresh balance or access revocation.
      if(!salary.contains(focused)||!/^(INPUT|TEXTAREA)$/.test(focused.tagName))
        payroll?.render();
    }
    function clearPayroll(){
      payroll?.dispose?.();
      payroll=null;payrollEmployeeId=null;salary.replaceChildren();
    }
    function reset(){
      hide();account=null;clearPayroll();
    }
    updateVisibility();
    return {show,hide,reset,activeSection:()=>active,renderPayroll,
      refreshPayroll(){if(active==="payroll")void payroll?.refresh?.();}};
  }
  root.__rdCreateFinanceWorkspace=mount;
})(window);

// Employees use the limited server projection. The owner workspace keeps its
// established reports, expense editor and payout flows.
((root)=>{
  const money=new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",minimumFractionDigits:2});
  const stamp=new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Moscow"});
  const methods={cash:"Наличные",card:"Карта",mixed:"Наличные + карта"};
  const payout={master:"rabota_payroll_payout_v3",manager:"rabota_manager_payroll_payout_v1",helper:"rabota_helper_payout_v1"};
  const cents=value=>{
    const text=String(value).trim().replace(",",".");
    if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(text))return 0;
    const [whole,fraction=""]=text.split(".");
    return Number(whole)*100+Number(fraction.padEnd(2,"0"));
  };
  function mount({app,request,getActor,scope,getOrders}){
    const doc=app.ownerDocument;
    const make=(tag,cls="",value="")=>{
      const node=doc.createElement(tag);node.className=cls;node.textContent=value;return node;
    };
    const panel=make("section","rd-view fp-master-payroll");panel.id="rdEmployeeFinance";
    panel.hidden=true;app.insertBefore(panel,doc.getElementById("ordersArea"));
    const can=key=>root.__rdCan(key);
    const selection=(key,kind)=>root.__rdRights.selection(key,kind);
    const self=key=>selection(key,"staff")?.includes(getActor())??true;
    const boxes=key=>(selection(key,"cashboxes")||[]).filter(method=>["cash","card"].includes(method));
    const intents=root.__rdCreateWriteIntents("employee-finance");
    const id=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    let active=null,generation=0,controller,busy=false;
    const read=signal=>request("rpc/rabota_finance_access_v1","GET",undefined,{signal});
    const expenses=()=>read().then(data=>data.expenses.map(row=>({...row,kind:"expense"})));
    const modules=new Map([
      ["expenses",root.__rdCreateExpenses({
        root:doc.getElementById("exMain"),dbRequest:request,loadExpenses:expenses,getExpensesSnapshot:()=>null,
        getOrders,getPayroll:()=>null,classifyExpenses:root.__rdProfitReportModel.classifyExpenses,
        onExpenseChanged:expenses
      })],
      ["growth",root.__rdCreateGrowth({root:doc.getElementById("gwMain"),dbRequest:request,
        scrollToTop:()=>root.__rdViewportScroll.restore(0)})]
    ]);
    const visible=key=>root.__rdRights.ready()&&can(key+".enabled")&&(
      modules.has(key)||key==="refunds"||
      key==="salary"&&(selection(key,"staff")!==null||selection(key,"cashboxes")!==null||can("salary.payout"))||
      key==="payments"&&(can("payments.create")||!can("payments.income")||selection(key,"staff")!==null||
        selection(key,"cashboxes")!==null||!can("orders.enabled")||root.__rdRights.scope("orders")!=="assigned"));
    function formFor(person,valid){
      const section=person?"salary":"payments",permission=person?"salary.payout":"payments.create";
      if(!can(permission)||!boxes(section).length||(!person&&!self(section))||
         person&&(!payout[person.role]||person.employee_id===getActor()||!cents(person.due)))return null;
      const form=make("form","staff-form"),fields=make("fieldset","staff-form-fields");
      const button=make("button","primary",person?"Оформить выплату":"Оформить поступление");
      const status=make("p","staff-notice muted");status.setAttribute("role","status");
      const input=(label,kind="input")=>{
        const wrap=make("label","staff-field",label),node=make(kind,"staff-control");
        node.required=true;wrap.append(node);fields.append(wrap);return node;
      };
      const amount=input("Сумма, ₽");amount.inputMode="decimal";
      const method=input("Касса","select");
      for(const value of boxes(section)){
        const option=make("option","",methods[value]);option.value=value;method.append(option);
      }
      const note=input("Основание");note.maxLength=240;
      fields.append(button);form.append(fields,status);
      let intent=null;
      form.addEventListener("submit",async event=>{
        event.preventDefault();
        if(busy||!valid()||!can(permission))return;
        const total=cents(amount.value),memo=note.value.trim(),box=method.value;
        if(!total||!memo||!boxes(section).includes(box)||person&&total>cents(person.due)){
          status.textContent="Проверьте сумму, кассу и основание.";return;
        }
        const rpc=person?payout[person.role]:"rabota_cashbook_record_v1";
        const payload={p_amount:total/100,p_note:memo,...(
          !person?{p_kind:"income",p_from_account:null,p_to_account:box}:
          person.role==="master"?{p_master_user_id:person.employee_id,p_payment_method:box}:
          {p_member:person.employee_id,p_method:box})};
        fields.disabled=busy=true;status.textContent="Проверяем операцию…";
        try{
          intent=await intents.get(getActor(),[rpc,payload],{expectedKey:intent?.key});
          if(!valid())return;
          if(intent.reused&&!root.confirm("Отправить повторный запрос по прежнему номеру операции?"))return;
          const key=person&&person.role!=="master"?"p_request":"p_request_id";
          const receipt=await request("rpc/"+rpc,"POST",{...payload,[key]:intent.requestId});
          if(!id.test(person?receipt?.id:receipt))throw Error("Не получен номер операции.");
          await intents.finish(intent).catch(()=>{});
          if(valid())void refresh("Операция проведена.");
        }catch(error){
          if(!valid())return;
          status.textContent=error.code==="42501"?"Нет доступа к операции.":
            "Операция не подтверждена. Проверьте прежние реквизиты и повторите запрос.";
        }finally{if(valid()){fields.disabled=busy=false;}}
      });
      return form;
    }
    async function refresh(message=""){
      if(!active)return;
      if(modules.has(active)){void modules.get(active).refresh();return;}
      const epoch=++generation,account=scope(),key=active;
      const valid=()=>epoch===generation&&account===scope()&&key===active&&can(key+".enabled");
      controller?.abort();controller=new AbortController();busy=false;
      const status=make("p","staff-notice muted",message||"Загружаем данные…");
      status.setAttribute("role","status");
      panel.replaceChildren(status);
      try{
        const data=await read(controller.signal);
        if(!valid())return;
        const names=new Map(data.staff.map(row=>[row.id,row.name]));
        const container=make("div","staff-rights");
        const item=(title,body)=>{
          const node=make("section","settings-tool-card");
          node.append(make("strong","",title),make("p","muted",body));container.append(node);return node;
        };
        const cash=(time,value,detail)=>item(money.format(value),[stamp.format(new Date(time)),detail].filter(Boolean).join(" · "));
        if(key==="salary")for(const row of data.salaries){
          const card=item(row.employee_name,"Начислено "+money.format(row.earned)+" · Выплачено "+
            money.format(row.paid)+" · К выплате "+money.format(row.due));
          const form=formFor(row,valid);if(form)card.append(form);
        }
        if(key==="payments"){
          const form=formFor(null,valid);if(form)container.append(form);
          if(can("payments.income")){
            for(const row of data.receipts)cash(row.paid_at||row.occurred_at,row.amount,
              [names.get(row.master_id),methods[row.payment_method]].filter(Boolean).join(" · "));
            for(const row of data.cashbook)if(row.kind==="income")
              cash(row.created_at,row.amount,[row.note,methods[row.to_account]].filter(Boolean).join(" · "));
          }
          if(can("payments.transfer"))for(const row of data.cashbook)if(row.kind==="transfer")
            cash(row.created_at,row.amount,methods[row.from_account]+" → "+methods[row.to_account]);
        }
        if(key==="refunds")for(const row of data.refunds)cash(row.refunded_at,row.amount,"Полный возврат");
        status.textContent=message||(!container.childElementCount?"Нет доступных записей.":"");
        panel.append(container);
      }catch{
        if(valid())status.textContent=[message,"Не удалось обновить данные."].filter(Boolean).join(" ");
      }
      if(!valid())return;
      const reload=make("button","secondary","Обновить");
      reload.onclick=()=>{if(!busy&&valid())void refresh();};panel.append(reload);
    }
    function hide(){
      generation++;controller?.abort();busy=false;
      if(active==="expenses")modules.get(active).close();
      active=null;panel.hidden=true;panel.replaceChildren();
      for(const id of ["exMain","gwMain","newExpenseBtn"])doc.getElementById(id).hidden=true;
    }
    function show(key,role){
      if(active===key&&key)return true;
      hide();
      if(!key||!root.__rdRights.ready()||!can(key+".enabled")||
         (!visible(key)&&!(key==="payments"&&role!=="master")))return false;
      active=key;
      if(modules.has(key)){
        doc.getElementById(key==="expenses"?"exMain":"gwMain").hidden=false;
        doc.getElementById("newExpenseBtn").hidden=key!=="expenses"||!can("expenses.create");
        modules.get(key).open(getActor());
      }else{
        panel.hidden=false;void refresh();
      }
      return true;
    }
    function reset(){hide();for(const module of modules.values())module.reset();}
    return {show,hide,reset,visible,active:()=>active,refresh,read};
  }
  root.__rdCreateDelegatedFinance=mount;
})(window);
