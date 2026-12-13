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
