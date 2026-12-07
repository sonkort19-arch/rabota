/* Isolated shared leads regression with synthetic Supabase responses. */
"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const {normalizeRussianPhone}=require("../app-services.js");
const businessSettings=require("../modules/business-settings.js");
const calendarUtils=require("../calendar-model.js");
const calendarLoad=require("../calendar-load.js");
const bookingTimeline=require("../booking-timeline.js");
const quickSlots=require("../quick-slots.js");
const source=fs.readFileSync(path.join(__dirname,"../lead-assistant.js"),"utf8");
class Element {
  constructor(tag){
    this.tagName=tag.toUpperCase();this.children=[];this.events={};this.className="";this._text="";
    this.dataset={};this.attrs={};this.value="";this.checked=false;this.hidden=false;this.type="";this.id="";this.scrollLeft=0;
  }
  set textContent(value){this._text=String(value);this.children=[];}
  get textContent(){return this._text+this.children.map(child=>child.textContent).join("");}
  append(...children){for(const child of children)child.parent=this;this.children.push(...children);}
  prepend(...children){for(const child of children)child.parent=this;this.children.unshift(...children);}
  replaceChildren(...children){for(const child of this.children)child.parent=null;this.children=[];this.append(...children);}
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}}
  get firstElementChild(){return this.children[0];}
  get lastElementChild(){return this.children.at(-1);}
  get offsetLeft(){return this.parent?this.parent.children.indexOf(this)*50:0;}
  get offsetWidth(){return 45;}
  get clientWidth(){return this.className==="oa-week-strip"?350:0;}
  get scrollWidth(){return this.children.length*50;}
  removeEventListener(key,fn){this.events[key]=(this.events[key]||[]).filter(f=>f!==fn);}
  setAttribute(key,value){this.attrs[key]=String(value);}
  getAttribute(key){return this.attrs[key]??null;}
  addEventListener(key,fn){(this.events[key]??=[]).push(fn);}
  fire(event){return Promise.all((this.events[event]||[]).map(fn=>fn({target:this,preventDefault(){}})));}
  click(){return this.disabled?Promise.resolve():this.fire("click");}
  querySelectorAll(selector){
    const matches=node=>selector.split(",").some(part=>{
      if(part.startsWith("#"))return node.id===part.slice(1);
      if(part.startsWith("."))return node.className.split(" ").includes(part.slice(1));
      return node.tagName===part.toUpperCase();
    });
    const found=[];
    function visit(node){for(const child of node.children){if(matches(child))found.push(child);visit(child);}}
    visit(this);
    return found;
  }
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
}
const stamp="2026-11-20T10:00:00+00:00";
const row=(id,name,phone="79000000000",updated_at=stamp)=>({id,name,phone,updated_at,status:"new"});
function deferred(){
  let resolve;const promise=new Promise(done=>{resolve=done});
  return {promise,resolve};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function setup({initialRows=[],role="manager",user="manager-a",sharedStorage=null}={}){
  const root=new Element("div");root.id="rdLeadsMount";
  const app=new Element("main"),leads=new Element("section");
  const lookup={rdLeadsMount:root,appScreen:app,rdLeads:leads};
  const document={hidden:false,createElement:tag=>new Element(tag),
    getElementById:id=>lookup[id]||root.querySelector("#"+id),querySelectorAll:()=>[]};
  const storage=sharedStorage||new Map(),events={},calls=[];
  const localStorage={getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
  const window={addEventListener:(event,fn)=>{events[event]=fn},setInterval(){},confirm(){return true},
    __rdNormalizeRussianPhone:normalizeRussianPhone,__rdBusinessSettingsModel:businessSettings,
    __rdLeadContext:()=>({role,userId:user,orders:[]})};
  let rows=initialRows,get=null,sequence=0;
  async function dbRequest(query,method,body){
    const url=new URL(query,"https://test.invalid/");
    calls.push({query,method,body,user});
    if(method==="GET"){
      const after=url.searchParams.get("id")?.slice(3)||"";
      return get?get(user):rows.filter(value=>value.id>after).sort((a,b)=>a.id.localeCompare(b.id))
        .slice(0,Number(url.searchParams.get("limit"))).map(value=>({...value}));
    }
    const old=rows.find(value=>url.searchParams.get("id")==="eq."+value.id);
    if(method!=="POST"&&(!old||url.searchParams.get("updated_at")!=="eq."+old.updated_at))return [];
    if(method==="DELETE"){rows=rows.filter(value=>value!==old);return [old];}
    const saved={...old,...body,id:old?.id||"created-"+(++sequence),updated_at:"2026-11-22T11:22:33Z"};
    rows=[saved,...rows.filter(value=>value!==old)];
    return [saved];
  }
  vm.runInNewContext(source,{document,window,localStorage,dbRequest,Intl,Date,Number,String,Array,Math});
  const button=label=>root.querySelectorAll("button").find(node=>node.textContent===label);
  function field(placeholder){return root.querySelectorAll("input").find(node=>node.placeholder===placeholder);}
  async function type(placeholder,value){
    const input=field(placeholder);assert.ok(input,"missing "+placeholder);
    input.value=value;await input.fire("input");
  }
  const getLeads=()=>calls.filter(call=>call.method==="GET");
  return {window,root,button,type,field,storage,calls,getLeads,
    get rows(){return rows;}, setRows(value){rows=value;}, setRead(read){get=read;},
    setUser(value){user=value;}, setRole(value){role=value;},
    online:()=>events.online(), focus:()=>events.focus()};
}
const logic=setup().window.__rdLeadLogic;
test("salary follow-up in 20 days",()=>{
  assert.equal(logic.dueFromText("после зарплаты через 20 дней","2026-10-28").date,"2026-11-17");
});
test("new month is an approximate date, not a confirmed agreement",()=>{
  const d=logic.dueFromText("сам перезвоню в новом месяце","2026-10-28");
  assert.equal(d.date,"2026-11-01");assert.equal(d.approx,true);
});
test("next Monday is computed in Moscow calendar; tomorrow/after tomorrow work",()=>{
  assert.equal(logic.dueFromText("в понедельник","2026-10-28").date,"2026-11-02");
  assert.equal(logic.dueFromText("завтра","2026-10-28").date,"2026-10-29");
  assert.equal(logic.dueFromText("послезавтра","2026-10-28").date,"2026-10-30");
});
test("pricing uses 2000 per radiator and 1000 per circuit",()=>{
  assert.equal(logic.calc("5","1"),11000);
  assert.equal(logic.calc("6","4"),16000);
  assert.equal(logic.calc("","4"),10000);
  assert.equal(logic.calc("-1","4"),null);
});
test("compact Russian notes extract numbers, salary reason, callback and contact promise",()=>{
  const l=logic.parseNotes("Андрей 5 батарей алюминевые 1 тп после зарплаты сам наберу через 20 дней","2026-10-28");
  assert.equal(l.name,"Андрей");assert.equal(l.radiators,"5");assert.equal(l.loops,"1");
  assert.equal(l.material,"Алюминиевые");assert.equal(l.followUpDate,"2026-11-17");
  assert.equal(l.status,"waiting");assert.equal(l.reason,"salary");assert.equal(l.clientWillCall,true);
});
test("abbreviations and no-floor notes are understood",()=>{
  const l=logic.parseNotes("Андрей 5 алюм 1 тп","2026-10-28");
  assert.equal(l.radiators,"5");assert.equal(l.loops,"1");assert.equal(l.material,"Алюминиевые");
  assert.equal(logic.parseNotes("5 батарей без теплого пола","2026-10-28").loops,"0");
});
test("never alert before agreed callback time, or after conversion/rejection",()=>{
  const lead={status:"waiting",followUpDate:"2026-11-17",followUpTime:"18:00",consent:true};
  assert.equal(logic.needsCall(lead,"2026-11-17","17:59"),false);
  assert.equal(logic.needsCall(lead,"2026-11-17","18:00"),true);
  assert.equal(logic.needsCall(lead,"2026-11-18","09:00"),true);
  assert.equal(logic.needsCall({...lead,status:"ready"},"2026-11-18","09:00"),false);
  assert.equal(logic.needsCall({...lead,consent:false},"2026-11-18","09:00"),false);
  assert.equal(logic.needsCall({...lead,status:"lost"},"2026-11-18","09:00"),false);
});
test("relative month keeps the callback in the intended month at month end",()=>{
  assert.equal(logic.dueFromText("через 1 месяц","2026-01-31").date,"2026-02-28");
  assert.equal(logic.dueFromText("через 1 месяц","2028-01-31").date,"2028-02-29");
});
test("saving a new lead uses the shared REST table and restores the list",async()=>{
  const f=setup();
  await f.window.__rdLeadsRender();
  await f.button("+ Новый лид").click();
  await f.type("Имя клиента","Тестовый клиент");
  await f.type("+7...","89990000000");
  await f.button("Сохранить лид").click();
  assert.equal(f.rows.length,1);
  assert.equal(f.rows[0].phone_normalized,"79990000000");
  assert.match(f.root.textContent,/Лид сохранён в общей базе/);
  assert.equal(f.calls.filter(call=>call.method==="POST").length,1);

  await f.button("+ Новый лид").click();
  await f.type("Имя клиента","Дубль");
  await f.type("+7...","+7 (999) 000-00-00");
  await f.button("Сохранить лид").click();
  assert.equal(f.calls.filter(call=>call.method==="POST").length,1);
  assert.match(f.root.textContent,/Телефон уже принадлежит лиду/);
});
test("same in-flight lead read is shared and cannot overwrite a saved lead",async()=>{
  const f=setup();
  await f.window.__rdLeadsRender();
  const stale=deferred();
  f.setRead(()=>stale.promise);
  f.online();f.online();
  assert.equal(f.getLeads().length,2);
  await f.button("+ Новый лид").click();
  await f.type("Имя клиента","Только что сохранённый лид");
  await f.type("+7...","89990001111");
  await f.button("Сохранить лид").click();
  stale.resolve([]);
  await settle();
  assert.match(f.root.textContent,/Только что сохранённый лид/);
  assert.match(f.root.textContent,/Лид сохранён в общей базе/);
});
test("editing keeps the exact version shown to the user even after background refresh",async()=>{
  const f=setup({initialRows:[row("initial","Видимая версия")]});
  await f.window.__rdLeadsRender();
  await f.root.querySelector(".la-lead-open").click();
  await f.type("Имя клиента","Локальное изменение");
  f.setRows([row("initial","Изменение другого менеджера","79000000000","2026-11-21T11:00:00+00:00")]);
  f.online();
  await settle();
  assert.equal(f.field("Имя клиента").value,"Локальное изменение");
  await f.button("Сохранить изменения").click();
  const patch=f.calls.find(call=>call.method==="PATCH");
  assert.equal(new URL(patch.query,"https://test.invalid/").searchParams.get("updated_at"),"eq."+stamp);
  assert.equal(f.rows[0].name,"Изменение другого менеджера");
  assert.match(f.root.textContent,/Карточка изменилась на другом устройстве/);
});
test("a previous account result is ignored after switching accounts",async()=>{
  const f=setup();
  const old=deferred(),current=deferred();
  f.setRead(user=>user==="manager-a"?old.promise:current.promise);
  const oldRender=f.window.__rdLeadsRender();
  f.window.__rdResetLeads();
  assert.equal(f.root.textContent,"");
  f.setUser("manager-b");
  const render=f.window.__rdLeadsRender();
  old.resolve([row("old","Чужой результат")]);
  await oldRender;
  f.online();
  assert.equal(f.getLeads().length,2);
  current.resolve([row("new","Текущий результат")]);
  await render;
  assert.match(f.root.textContent,/Текущий результат/);
  assert.doesNotMatch(f.root.textContent,/Чужой результат/);
});
test("a master cannot fetch or retain the lead list",async()=>{
  const f=setup({initialRows:[row("private","Доступный лиду текст")]});
  await f.window.__rdLeadsRender();
  f.setRole("master");
  await f.window.__rdLeadsRender();
  assert.equal(f.getLeads().length,1);
  assert.equal(f.root.textContent,"");
});
test("search includes records beyond the first 100 visible results",async()=>{
  const records=Array.from({length:101},(_,index)=>row(String(index),"Клиент "+index,"79001234567"));
  records[100]=row("last","Дальний результат","79130001234");
  const f=setup({initialRows:records});
  await f.window.__rdLeadsRender();
  assert.match(f.root.textContent,/Показаны первые 100 из 101/);
  assert.doesNotMatch(f.root.textContent,/Дальний результат/);
  f.window.__rdLeadsSearch("8 (913) 000-12-34");
  assert.match(f.root.textContent,/Дальний результат/);
  assert.match(f.root.textContent,/Найдено: 1/);
});
test("both conversion actions pass only an agreed full lead price",async()=>{
  for(const [material,radiators,loops,price_agreed,expected] of [
    ["Чугунные",8,0,false,null],
    ["Чугунные",8,0,true,null],
    ["Биметаллические",8,0,false,null],
    ["Биметаллические",8,null,true,null],
    ["Биметаллические",8,0,true,16000]
  ]){
    const f=setup({initialRows:[{...row("ready","Тестовый лид"),status:"ready",material,radiators,loops,price_agreed}]});
    const emitted=[];
    f.window.__rdLeadOpenOrder=lead=>emitted.push(lead);
    await f.window.__rdLeadsRender();
    await f.button("В заказ").click();
    await f.root.querySelector(".la-lead-open").click();
    await f.button("Перевести в заказ").click();
    assert.deepEqual(emitted.map(lead=>lead.price),[expected,expected]);
    assert.deepEqual(emitted.map(lead=>lead.loops),Array(2).fill(loops??""));
    assert.equal(f.calls.filter(call=>call.method!=="GET").length,0);
  }
});
test("changing lead pricing inputs invalidates the earlier agreement until confirmed again",async()=>{
  const f=setup({initialRows:[{...row("ready","Тестовый лид"),status:"ready",material:"Биметаллические",
    radiators:8,loops:0,price_agreed:true}]});
  const emitted=[];
  f.window.__rdLeadOpenOrder=lead=>emitted.push(lead);
  await f.window.__rdLeadsRender();
  await f.button("В заказ").click();
  assert.equal(emitted.at(-1).price,16000);
  await f.root.querySelector(".la-lead-open").click();

  const checkbox=()=>f.root.querySelector("#laPriceAgreed");
  assert.equal(checkbox().checked,true);
  await f.type("5","8");
  await f.type("Имя клиента","Уточнённое имя");
  assert.equal(checkbox().checked,true,"same count and unrelated fields preserve confirmation");
  await f.type("5","10");
  assert.equal(checkbox().checked,false);
  await f.button("Перевести в заказ").click();
  assert.equal(emitted.at(-1).price,null);
  await f.button("Сохранить изменения").click();
  assert.equal(f.rows[0].radiators,10);
  assert.equal(f.rows[0].price_agreed,false);
  await f.button("В заказ").click();
  assert.equal(emitted.at(-1).price,null);

  await f.root.querySelector(".la-lead-open").click();
  checkbox().checked=true;
  await checkbox().fire("change");
  await f.button("Перевести в заказ").click();
  assert.equal(emitted.at(-1).price,20000);
  await f.type("1","2");
  assert.equal(checkbox().checked,false);
  checkbox().checked=true;
  await checkbox().fire("change");
  const material=f.root.querySelectorAll("select").find(select=>select.value==="Биметаллические");
  material.value="Алюминиевые";
  await material.fire("change");
  assert.equal(checkbox().checked,false);
});
test("filling absent price inputs from lead notes needs a fresh agreement",async()=>{
  const f=setup({initialRows:[{...row("ready","Тестовый лид"),status:"ready",material:"Биметаллические",
    radiators:8,loops:null,price_agreed:true,notes:"2 контура"}]});
  const emitted=[];
  f.window.__rdLeadOpenOrder=lead=>emitted.push(lead);
  await f.window.__rdLeadsRender();
  await f.root.querySelector(".la-lead-open").click();
  await f.button("Разобрать заметку").click();
  assert.equal(f.root.querySelector("#laPriceAgreed").checked,false);
  await f.button("Перевести в заказ").click();
  assert.equal(emitted.at(-1).loops,"2");
  assert.equal(emitted.at(-1).price,null);
});
test("failed background read retains the list and retries without another render when unchanged",async()=>{
  const f=setup({initialRows:[row("one","Сохранённый список")]});
  await f.window.__rdLeadsRender();
  const original=f.root.children[0];
  f.online();await settle();
  assert.equal(f.root.children[0],original);
  f.setRead(async()=>{throw Error("offline");});
  f.online();await settle();
  assert.match(f.root.textContent,/Сохранённый список/);
  assert.match(f.root.textContent,/Показаны сохранённые данные/);
  f.setRead(null);
  await f.button("Повторить загрузку").click();
  assert.doesNotMatch(f.root.textContent,/Повторить загрузку/);
  assert.match(f.root.textContent,/Сохранённый список/);
});
test("Sales separates lead status from reminders and requires callback consent",async()=>{
  const f=setup({initialRows:[
    row("new","Новый контакт"),
    {...row("hot","Горячий контакт"),status:"hot"},
    {...row("lost","Закрытый контакт"),status:"lost"},
    {...row("due","Позвонить сегодня"),status:"callback",consent:true,follow_up_date:"2000-01-01"},
    {...row("planned","Позвонить в будущем"),status:"waiting",consent:true,follow_up_date:"2099-01-01"},
    {...row("self","Позвонит сам"),status:"waiting",consent:true,client_will_call:true,follow_up_date:"2000-01-01"},
    {...row("no-consent","Нет согласия"),status:"waiting",consent:false,follow_up_date:"2000-01-01"}
  ]});
  await f.window.__rdLeadsRender();
  const names=f.root.querySelectorAll(".la-lead-copy").map(node=>node.querySelector("strong").textContent);
  assert.deepEqual(names.slice(0,3),["Позвонить сегодня","Горячий контакт","Новый контакт"]);
  assert.match(f.root.textContent,/Просрочено/);
  assert.equal(f.root.querySelectorAll(".la-overdue").length,1,"only consented due reminders are urgent");
  assert.equal(f.root.querySelector("#laFilterPanel").hidden,true);
  await f.root.querySelector(".la-filter-toggle").click();
  assert.equal(f.root.querySelector("#laFilterPanel").hidden,false);
  {const select=f.root.querySelector("#laStatusFilter");select.value="due";await select.fire("change");}
  assert.equal(f.root.querySelectorAll(".la-lead").length,1);
  assert.equal(f.root.querySelector("#laFilterPanel").hidden,true);
  {const select=f.root.querySelector("#laStatusFilter");select.value="hot";await select.fire("change");}
  assert.match(f.root.textContent,/Горячий контакт/);
  assert.doesNotMatch(f.root.textContent,/Новый контакт|Закрытый контакт/);
  {const select=f.root.querySelector("#laStatusFilter");select.value="lost";await select.fire("change");}
  assert.match(f.root.textContent,/Закрытый контакт/);
  assert.equal(f.window.__rdLeadsEnter("consultation"),true);
  await f.root.querySelectorAll(".la-workspace-shortcut").find(b=>b.getAttribute("aria-label")==="Повторные звонки, 2").click();
  assert.match(f.root.textContent,/Позвонить сегодня/);
  assert.match(f.root.textContent,/Позвонить в будущем/);
  assert.doesNotMatch(f.root.textContent,/Позвонит сам|Нет согласия/);
  {const select=f.root.querySelector("#laStatusFilter");select.value="scheduled";await select.fire("change");}
  assert.doesNotMatch(f.root.textContent,/Позвонить сегодня/);
  assert.match(f.root.textContent,/Позвонить в будущем/);
  assert.equal(f.calls.filter(call=>call.method!=="GET").length,0);
});
test("pagination and deep linking expose actual leads without extra writes",async()=>{
  const f=setup({initialRows:Array.from({length:101},(_,index)=>row(String(index).padStart(3,"0"),"Лид №"+index))});
  f.window.__rdCurrentPage="clients";
  f.window.__rdGoToLeads=()=>{f.window.__rdCurrentPage="leads";return true;};
  await f.window.__rdLeadsRender();
  await f.button("Следующая").click();
  assert.match(f.root.textContent,/Лид №100/);
  assert.doesNotMatch(f.root.textContent,/Лид №99/);
  assert.equal(await f.window.__rdOpenLinkedLead("099"),true);
  assert.equal(f.field("Имя клиента").value,"Лид №99");
  f.window.__rdCanShowModule=()=>false;
  assert.equal(await f.window.__rdOpenLinkedLead("099"),false);
  assert.equal(f.window.__rdOpenNewLead(),false);
  assert.equal(f.root.textContent,"");
  assert.equal(f.calls.length,1);
});
test("Sales fetches rows beyond the API page boundary",async()=>{
  const records=Array.from({length:1001},(_,index)=>row(String(index).padStart(4,"0"),"Контакт №"+index));
  const f=setup({initialRows:records});
  await f.window.__rdLeadsRender();
  f.window.__rdLeadsSearch("Контакт №1000");
  assert.match(f.root.textContent,/Контакт №1000/);
  assert.equal(f.getLeads().length,2);
  assert.equal(new URL(f.getLeads()[1].query,"https://test.invalid/").searchParams.get("id"),"gt.0999");
});
test("stored lead quote survives tariff revision and history retains original notes",async()=>{
  const first={...row("agreed","Лид с договорённостью"),status:"ready",material:"Биметаллические",
    radiators:8,loops:0,price_agreed:true,history:[{at:stamp,event:"Первый звонок",status:"new",note:"Первая заметка"}]};
  const f=setup({initialRows:[first]});
  const quotes=[];
  f.window.__rdLeadOpenOrder=lead=>quotes.push(lead.price);
  let version=2;
  const base=businessSettings.defaults.pricing;
  f.window.__rdBusinessSettings={value:()=>({...base,radiatorPrice:version===2?2250.25:3000}),revision:()=>version};
  await f.window.__rdLeadsRender();
  await f.button("В заказ").click();
  assert.equal(quotes.at(-1),16000,"historical agreement still uses the original rates");
  await f.root.querySelector(".la-lead-open").click();
  assert.match(f.root.textContent,/История общения.*Первый звонок.*Первая заметка/);
  const agreement=f.root.querySelector("#laPriceAgreed");
  agreement.checked=false;
  await agreement.fire("change");
  agreement.checked=true;
  await agreement.fire("change");
  await f.button("Сохранить изменения").click();
  assert.equal(f.rows[0].history.at(-1).pricingAgreement.revision,2);
  assert.equal(f.rows[0].history.at(-1).pricingAgreement.amount,18002);
  assert.equal(f.rows[0].history[0].note,"Первая заметка");
  version=3;
  await f.button("В заказ").click();
  assert.equal(quotes.at(-1),18002,"updating a tariff does not reprice a confirmed lead");
});


function consultationSetup(options={}){
  const f=setup(options);
  const prices={...businessSettings.defaults.pricing,cityFare:0,outsideFare:1000,freeTravelFrom:20000};
  f.window.__rdBusinessSettings={ready:()=>true,value:section=>section==="pricing"?prices:businessSettings.defaults[section],revision:()=>1};
  f.window.__rdCalendarUtils=calendarUtils;f.window.__rdCalendarLoad=calendarLoad;
  f.window.__rdBookingTimeline=bookingTimeline;f.window.__rdQuickSlots={core:quickSlots};
  f.window.__rdCurrentPage="clients";
  f.window.__rdGoToLeads=()=>{f.window.__rdCurrentPage="leads";return true;};
  return f;
}
async function answer(f,label){
  const button=f.button(label)||f.root.querySelectorAll("button").find(b=>b.getAttribute("aria-label")===label);assert.ok(button,"missing answer "+label);assert.equal(Boolean(button.disabled),false,label+" disabled");
  await button.click();
}
async function fillConsultation(f,r,l,{seed=true,need="Узнать цену"}={}){
  assert.equal(await f.window.__rdOpenConsultation(seed?{name:"Тест консультации",phone:"89990001000"}:undefined),true);
  await answer(f,"Я звоню клиенту");await answer(f,"Да, удобно");await answer(f,need);
  if(need==="Профилактика"){await answer(f,"Никогда");await answer(f,"Рассчитать промывку");}
  await f.type("Количество",String(r));await answer(f,"Далее");
  await answer(f,"Алюминиевые");
  if(l>0){await answer(f,"Да, есть тёплый пол");await f.type("Количество",String(l));await answer(f,"Далее");}
  else await answer(f,"Нет, только радиаторы");
  await answer(f,"Индивидуальное — свой котёл");await answer(f,"За городом");
}
test("guided dialogue uses shared tariff, saves one lead, then opens existing order form",async()=>{
  const f=consultationSetup();const emitted=[];
  f.window.__rdLeadOpenOrder=lead=>emitted.push(lead);
  await f.window.__rdLeadsRender();
  await fillConsultation(f,9,3);
  assert.match(f.root.textContent,/21[\s\u00a0]000/);
  assert.match(f.root.textContent,/Выезд бесплатный/);
  assert.match(f.root.textContent,/3 ч 30 мин/);
  assert.equal(f.calls.filter(c=>c.method==="POST").length,1);
  assert.ok(f.calls.filter(c=>c.method==="PATCH").length>=1);
  await answer(f,"Да, давайте запишемся");
  await answer(f,"Частный дом");
  await f.type("Населённый пункт, улица, дом, квартира, этаж","Тестовый адрес");
  await answer(f,"Подобрать свободное время");
  await answer(f,"Выбрать время в форме заказа");
  await answer(f,"Подтвердить и перейти к заказу");
  assert.equal(f.rows.length,1);
  assert.equal(f.calls.filter(c=>c.method==="POST").length,1);
  assert.equal(f.rows[0].radiators,9);assert.equal(f.rows[0].loops,3);
  assert.match(f.rows[0].notes,/Объект: Частный дом/);
  assert.equal(emitted.length,1);assert.equal(emitted[0].id,f.rows[0].id);assert.equal(emitted[0].price,21000);
});
test("guided dialogue applies package minimum before adding loops",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await fillConsultation(f,3,1);
  assert.match(f.root.textContent,/11[\s\u00a0]000/);
  assert.ok(f.button("Да, давайте запишемся"));
  assert.equal(f.calls.filter(c=>c.method==="POST").length,1);
  assert.equal(f.rows[0].price_agreed,false);
});
test("client consultation opens an existing matching lead without creating a duplicate",async()=>{
  const f=consultationSetup({initialRows:[row("existing","Тестовый клиент","79990001234")]});
  assert.equal(await f.window.__rdOpenConsultation({name:"Тестовый клиент",phone:"89990001234",address:"Другой адрес"}),true);
  assert.match(f.root.textContent,/Начало разговора/);assert.match(f.root.textContent,/Тестовый клиент/);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
  await answer(f,"Я звоню клиенту");await answer(f,"Сохранить консультацию");
  assert.equal(f.calls.filter(c=>c.method==="POST").length,0);
  assert.equal(f.calls.filter(c=>c.method==="PATCH").length,2);
});
test("client consultation refuses a shared phone belonging to a different name",async()=>{
  const f=consultationSetup({initialRows:[row("existing","Другой клиент","79990001234")]});
  assert.equal(await f.window.__rdOpenConsultation({name:"Тестовый клиент",phone:"89990001234"}),false);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("master and account change cannot access or retain dialogue draft",async()=>{
  const f=consultationSetup({role:"master"});
  assert.equal(await f.window.__rdOpenConsultation(),false);
  assert.equal(f.getLeads().length,0);
  f.setRole("manager");await f.window.__rdLeadsRender();
  assert.equal(await f.window.__rdOpenConsultation(),true);
  await answer(f,"Я звоню клиенту");await answer(f,"Указать данные клиента");
  await f.type("Имя клиента","Не переносить между аккаунтами");
  f.setUser("manager-b");await f.window.__rdLeadsRender();
  assert.doesNotMatch(f.root.textContent,/Не переносить между аккаунтами|Начало разговора|Данные клиента/);
});
test("consultation reopens saved context and retains previous notes",async()=>{
  const notes="[Консультация]\nОбъект: Квартира\nОтопление: Индивидуальное\nВыезд: Город\n[/Консультация]\nНеравномерный нагрев";
  const f=consultationSetup({initialRows:[{...row("existing","Тестовый клиент","79990001234"),notes}]});
  await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation({name:"Тестовый клиент",phone:"79990001234"}),true);
  await answer(f,"Я звоню клиенту");await answer(f,"Сохранить консультацию");
  assert.equal(f.rows[0].notes,notes);
});
test("dialogue checkpoint resumes at the saved question after account reload",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await fillConsultation(f,3,1);
  assert.equal(f.rows[0].history.at(-1).consultationQuestion,"price");
  f.window.__rdResetLeads();
  await f.window.__rdLeadsRender();
  assert.equal(await f.window.__rdOpenConsultation({name:"Тест консультации",phone:"89990001000"}),true);
  assert.match(f.root.textContent,/4 из 5 · Цена/);
  assert.match(f.root.textContent,/11[\s\u00a0]000/);
});
test("dialogue offers diagnostic guidance instead of approving a full flush for one cold radiator",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await f.window.__rdOpenConsultation();
  await answer(f,"Клиент звонит сам");await answer(f,"Одна батарея");await answer(f,"Да");
  assert.match(f.root.textContent,/Начните с диагностики/);
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"pending");
  assert.equal(f.button("Да, давайте запишемся"),undefined);
  assert.ok(f.button("Скопировать вопрос мастеру"));
});
test("a legacy agreed lead without stored quote keeps its old minimum calculation",async()=>{
  const f=consultationSetup({initialRows:[{...row("legacy","Старый лид"),status:"ready",radiators:3,loops:1,material:"Алюминиевые",price_agreed:true}]});
  const emitted=[];f.window.__rdLeadOpenOrder=lead=>emitted.push(lead);
  await f.window.__rdLeadsRender();await f.button("В заказ").click();
  assert.equal(emitted[0].price,10000);
});
test("preview dialogue from greeting through booking never creates a real lead or order",async()=>{
  const f=consultationSetup();f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  let orders=0;f.window.__rdLeadOpenOrder=()=>orders++;
  await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation(),true);
  assert.equal(f.root.querySelectorAll("select").length,0);
  await answer(f,"Я звоню клиенту");await answer(f,"Да, удобно");await answer(f,"Узнать цену");
  await answer(f,"Клиент не знает количество радиаторов");await answer(f,"Да, сейчас посчитаю");
  await answer(f,"8");await answer(f,"Далее");await answer(f,"Алюминиевые");
  await answer(f,"Да, есть тёплый пол");await answer(f,"4");await answer(f,"Далее");
  await answer(f,"Индивидуальное — свой котёл");await answer(f,"Во Владикавказе");
  assert.match(f.root.textContent,/20[\s\u00a0]000/);
  await answer(f,"Да, давайте запишемся");
  await f.type("Имя клиента","Тест");await f.type("+7...","89990001000");await answer(f,"Далее");
  await answer(f,"Частный дом");await f.type("Населённый пункт, улица, дом, квартира, этаж","Тестовый адрес");
  await answer(f,"Подобрать свободное время");
  const strip=f.root.querySelector(".oa-week-strip");assert.ok(strip);
  const tomorrow=logic.shifted(logic.today(),1),nextDay=logic.shifted(logic.today(),2);
  const tile=date=>strip.children.find(b=>b.dataset.date===date);
  assert.match(tile(tomorrow).className,/oa-week-free/);
  assert.match(tile(nextDay).className,/oa-week-busy/);
  assert.equal(tile(tomorrow).getAttribute("aria-pressed"),"true");
  const demo=f.root.querySelectorAll("button").find(b=>/10:00.*Рауль \(тест\)/.test(b.getAttribute("aria-label")||""));
  assert.ok(demo);await demo.click();
  await answer(f,"Подтвердить и перейти к заказу");
  assert.match(f.root.textContent,/Тестовый заказ подтверждён/);
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"done");
  assert.equal(f.root.querySelectorAll(".la-dialog-footer").length,0);
  assert.equal(orders,0);assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("dialogue metadata survives trimming when client's note is empty",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await fillConsultation(f,5,0,{need:"Профилактика"});
  assert.match(f.rows[0].notes,/Отопление: Индивидуальное/);
  assert.match(f.rows[0].notes,/\[\/Консультация\]$/);
  await answer(f,"Назад");assert.match(f.root.textContent,/Где находится клиент/);
  await answer(f,"Во Владикавказе");assert.match(f.root.textContent,/10[\s\u00a0]000/);
  assert.equal(f.rows.length,1);
});
test("dialogue defers saving until identity is supplied and retains question",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await fillConsultation(f,8,4,{seed:false});
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
  await answer(f,"Сохранить консультацию");await f.type("Имя клиента","Тест");await f.type("+7...","89990001000");
  await answer(f,"Далее");
  assert.equal(f.rows.length,1);assert.equal(f.rows[0].history.at(-1).consultationQuestion,"price");
  assert.equal(f.calls.filter(c=>c.method==="POST").length,1);
});
test("follow-up: two unanswered callbacks and internal review without additional consented calls",()=>{
  let lead={status:"waiting",consent:true,history:[]};
  const apply=(action,options={})=>{
    const t=logic.contactTransition(lead,action,{date:"2026-12-07",...options});
    assert.ok(t.patch,t.error);lead={...lead,...t.patch,history:[...lead.history,t.record]};
  };
  apply("missed");
  assert.equal(lead.status,"callback");assert.equal(lead.followUpDate,"2026-12-08");
  assert.equal(logic.contactState(lead.history).calls,1);
  apply("missed");
  assert.equal(logic.contactState(lead.history).calls,2);
  assert.match(logic.contactTransition(lead,"missed").error,/Лимит/);
  assert.equal(logic.needsCall({...lead,consent:false},"2026-12-08","12:00"),true,"internal review is not an outgoing call");
  apply("noResponse");
  assert.equal(lead.status,"lost");assert.equal(lead.followUpDate,"");
  assert.equal(logic.needsCall(lead,"2026-12-08","12:00"),false);
  assert.ok(logic.contactTransition(lead,"missed").error);
  apply("received");
  assert.equal(lead.status,"hot");assert.equal(logic.contactState(lead.history).calls,0);
});
test("follow-up: only one explicitly confirmed WhatsApp message; inbound reply clears reminder",()=>{
  const lead={status:"waiting",consent:false,history:[]};
  assert.ok(logic.contactTransition(lead,"message",{message:"Тест"}).error);
  assert.ok(logic.contactTransition(lead,"message",{confirmed:true,message:""}).error);
  const t=logic.contactTransition(lead,"message",{confirmed:true,message:"Тестовый черновик",date:"2026-12-07"});
  assert.equal(t.record.contactAction,"message");assert.equal(t.record.note,"Тестовый черновик");
  const waiting={...lead,...t.patch,history:[t.record]};
  assert.equal(logic.needsCall(waiting,"2026-12-08","12:00"),true);
  assert.ok(logic.contactTransition(waiting,"message",{confirmed:true,message:"Повтор"}).error);
  const received=logic.contactTransition(waiting,"received");
  assert.equal(received.patch.status,"hot");assert.equal(received.patch.followUpDate,"");
  assert.equal(logic.contactState([t.record,received.record]).messages,0);
});
test("follow-up: opt-out and no consent stop further outgoing contacts",()=>{
  const lead={status:"waiting",consent:false,history:[]};
  assert.ok(logic.contactTransition(lead,"missed").error);
  assert.ok(logic.contactTransition({...lead,consent:true,clientWillCall:true},"missed").error);
  const t=logic.contactTransition(lead,"optOut");
  const closed={...lead,...t.patch,history:[t.record]};
  assert.equal(closed.status,"lost");assert.equal(closed.consent,false);
  assert.ok(logic.contactTransition(closed,"message",{confirmed:true,message:"Тест"}).error);
  assert.ok(logic.contactTransition(closed,"received").error);
  assert.equal(logic.contactTransition(closed,"received",{confirmed:true}).patch.status,"hot");
  assert.equal(logic.contactTransition(closed,"received",{confirmed:true}).patch.consent,false);
});
test("follow-up: WhatsApp unavailable leaves internal review and never records a send",()=>{
  const lead={status:"waiting",consent:false,history:[]};
  const t=logic.contactTransition(lead,"unavailable",{date:"2026-12-07"});
  const next={...lead,...t.patch,history:[t.record]};
  assert.equal(logic.contactState(next.history).messages,0);
  assert.equal(logic.contactState(next.history).unavailable,true);
  assert.equal(logic.needsCall(next,"2026-12-08","12:00"),true);
  assert.ok(logic.contactTransition(next,"message",{confirmed:true,message:"Тест"}).error);
  assert.ok(logic.contactTransition(next,"unavailable").error);
});
test("follow-up results are persisted in existing history, not in new leads",async()=>{
  const f=consultationSetup({initialRows:[{...row("existing","Тестовый клиент","79990001234"),status:"waiting",consent:true,follow_up_date:"2000-01-01"}]});
  await f.window.__rdLeadsRender();
  await f.button("Результат контакта").click();
  await f.button("Не дозвонились").click();
  assert.equal(f.rows.length,1);
  assert.equal(f.rows[0].status,"callback");
  assert.equal(f.rows[0].history.filter(e=>e.contactAction==="missed").length,1);
  assert.equal(f.calls.filter(c=>c.method==="POST").length,0);
  await f.root.querySelector(".la-lead-open").click();
  await f.button("Клиент просит не связываться").click();
  assert.equal(f.rows[0].status,"lost");assert.equal(f.rows[0].follow_up_date,null);
  assert.equal(f.rows[0].consent,false);
  assert.equal(f.rows[0].history.filter(e=>e.contactAction==="optOut").length,1);
  await f.root.querySelector(".la-lead-open").click();
  await f.button("Клиент сам обратился снова").click();
  assert.equal(f.rows[0].status,"hot");assert.equal(f.rows[0].consent,false);
});
test("follow-up preview never writes contact results to shared database",async()=>{
  const f=consultationSetup({initialRows:[{...row("existing","Тестовый клиент","79990001234"),status:"waiting",consent:true,follow_up_date:"2000-01-01"}]});
  f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  await f.window.__rdLeadsRender();
  await f.button("Результат контакта").click();
  await f.button("Не дозвонились").click();
  assert.match(f.root.textContent,/запись результата контакта в рабочую базу отключена/);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("dialogue has one question per screen and back returns to the previous answer",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation(),true);
  assert.equal(f.root.querySelectorAll("input").length,0);
  await answer(f,"Я звоню клиенту");await answer(f,"Да, удобно");assert.match(f.root.textContent,/Что беспокоит клиента/);
  await answer(f,"Узнать цену");assert.equal(f.root.querySelectorAll("input").length,1);
  await answer(f,"8");await answer(f,"Далее");
  assert.match(f.root.textContent,/Тип радиаторов/);
  await answer(f,"Назад");assert.equal(String(f.field("Количество").value),"8");
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("budget objection compares full and partial service without changing price or volume",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await fillConsultation(f,9,3);
  await answer(f,"Дорого");
  await f.type("15000","15000");
  const output=f.root.querySelector("#laBudgetPreview");
  assert.match(output.textContent,/21[\s\u00a0]000/);
  assert.match(output.textContent,/15[\s\u00a0]000/);
  assert.match(output.textContent,/6[\s\u00a0]000/);
  assert.match(output.textContent,/18[\s\u00a0]000/);
  assert.match(output.textContent,/мастер подтвердил/);
  await answer(f,"Уточнить объём работ");
  assert.equal(f.rows[0].radiators,9);assert.equal(f.rows[0].loops,3);
  assert.equal(f.rows[0].history.at(-1).consultationBudget,15000);
  assert.equal(f.rows[0].price_agreed,false);
  await answer(f,"Назад");
  assert.equal(String(f.field("15000").value),"15000");
  await answer(f,"Уточнить объём работ");await answer(f,"Все батареи плохо греют");await answer(f,"Да, тёплый пол нормально работает");
  await answer(f,"Промыть только радиаторы");
  assert.match(f.root.textContent,/Согласование пока выполняется вне этого интерфейса/);
  assert.equal(f.rows[0].loops,3);assert.equal(f.rows[0].price_agreed,false);
});

test("consultation calendar uses shared date colours, keeps swipe separate from selection and filters by selected date",async()=>{
  const f=consultationSetup();f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  await f.window.__rdLeadsRender();await fillConsultation(f,5,3,{seed:false});
  await answer(f,"Да, давайте запишемся");await f.type("Имя клиента","Тест");await f.type("+7...","89990001000");await answer(f,"Далее");
  await answer(f,"Частный дом");await f.type("Населённый пункт, улица, дом, квартира, этаж","Тестовый адрес");
  await answer(f,"Подобрать свободное время");
  const strip=f.root.querySelector(".oa-week-strip"),date=logic.shifted(logic.today(),1),busy=logic.shifted(logic.today(),2),full=logic.shifted(logic.today(),3);
  assert.ok(strip);
  const tile=d=>strip.children.find(b=>b.dataset.date===d);
  assert.equal(tile(date).getAttribute("aria-pressed"),"true");
  assert.match(tile(busy).className,/oa-week-busy/);
  assert.match(tile(full).className,/oa-week-full/);
  strip.scrollLeft+=350;await strip.fire("scroll");
  assert.equal(tile(date).getAttribute("aria-pressed"),"true","scrolling is not date selection");
  assert.ok(f.root.querySelectorAll(".la-calendar-time").length>0);
  await tile(busy).click();
  assert.equal(f.root.querySelector(".oa-week-strip"),strip,"selecting a date preserves the strip DOM");
  assert.equal(tile(busy).getAttribute("aria-pressed"),"true");
  assert.equal(tile(date).getAttribute("aria-pressed"),"false");
  assert.ok(f.root.querySelectorAll(".la-calendar-time").length>0);
  assert.ok(!f.root.querySelectorAll(".la-calendar-time").some(b=>/^10:00/.test(b.textContent)),"busy starts excluded");
  await tile(full).click();assert.equal(f.root.querySelectorAll(".la-calendar-time").length,0);
  assert.match(f.root.textContent,/Нет подходящего свободного окна/);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("consultation calendar rechecks chosen live slot against refreshed schedule before opening order form",async()=>{
  const f=consultationSetup(),master="Тест мастер",date=logic.shifted(logic.today(),1);let bookings=[],reads=0,opened=0;
  f.window.__rdConsultationSchedule=()=>({ready:true,masters:[master],orders:bookings});
  f.window.__rdQuickSlotsRead=async()=>{reads++;bookings=[{id:"conflict",date,time:"10:00",master,radiators:10,floorLoops:0,address:"город",status:"Записан"}];};
  f.window.__rdLeadOpenOrder=()=>opened++;
  await f.window.__rdLeadsRender();await fillConsultation(f,5,3);
  await answer(f,"Да, давайте запишемся");await answer(f,"Частный дом");
  await f.type("Населённый пункт, улица, дом, квартира, этаж","Тестовый адрес");await answer(f,"Подобрать свободное время");
  const strip=f.root.querySelector(".oa-week-strip");await strip.children.find(b=>b.dataset.date===date).click();
  const slot=f.root.querySelectorAll(".la-calendar-time").find(b=>/^10:00/.test(b.textContent));assert.ok(slot);
  await slot.click();assert.match(f.root.textContent,/Подтверждение заказа/);
  await answer(f,"Подтвердить и перейти к заказу");
  assert.equal(reads,1);assert.equal(opened,0);assert.match(f.root.textContent,/Время больше не доступно/);
  assert.notEqual(f.rows[0].status,"booked");
});


test("consultation workspace uses real shared counts and separate lead directory",async()=>{
  const unfinished={...row("unfinished","Незавершённый разговор","79990001001"),status:"hot",radiators:8,material:"Алюминиевые",
    history:[{at:stamp,event:"Карточка обновлена",consultation:true,consultationQuestion:"material",consultationStep:1}]};
  const rows=[unfinished,
    {...row("callback","Повторный звонок","79990001002"),status:"callback",consent:true,follow_up_date:"2000-01-01"},
    {...row("booked","Уже записан","79990001003"),status:"booked",history:[{consultation:true}]},
    row("new","Обычный лид","79990001004")];
  const f=consultationSetup({initialRows:rows});f.window.__rdLeadDirectoryAvailable=()=>true;
  f.window.__rdGoToLeads=preserve=>{f.window.__rdCurrentPage="leads";return f.window.__rdLeadsEnter("consultation",preserve);};
  f.window.__rdGoToLeadDirectory=()=>{f.window.__rdCurrentPage="clients";return f.window.__rdLeadsEnter("directory");};
  await f.window.__rdLeadsRender();
  assert.equal(f.window.__rdLeadsEnter("consultation"),true);
  assert.ok(f.root.querySelector(".la-consult-hero"));
  assert.equal(f.root.querySelectorAll(".la-lead").length,0,"home is not the full leads list");
  const shortcut=label=>f.root.querySelectorAll(".la-workspace-shortcut").find(b=>b.getAttribute("aria-label")===label);
  assert.ok(shortcut("Незавершённые, 1"));assert.ok(shortcut("Повторные звонки, 1"));
  await shortcut("Незавершённые, 1").click();
  assert.equal(f.root.querySelectorAll(".la-lead").length,1);
  await f.root.querySelector(".la-lead-open").click();
  assert.match(f.root.textContent,/Тип радиаторов/);
  assert.ok(f.window.__rdLeadsCanSwitch("directory"));
  assert.equal(f.window.__rdGoToLeadDirectory(),true);
  assert.ok(f.button("+ Новый лид"));assert.equal(f.root.querySelectorAll(".la-lead").length,4);
  assert.equal(await f.window.__rdOpenLinkedLead("new"),true);
  assert.equal(f.field("Имя клиента").value,"Обычный лид");
  await f.button("Начать консультацию").click();
  assert.match(f.root.textContent,/Начало разговора/);
  assert.match(f.root.textContent,/Обычный лид/);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("hidden Clients keeps lead directory available; hidden Leads or master cannot open it",async()=>{
  const f=consultationSetup({initialRows:[row("a","Тестовый лид")]});
  f.window.__rdLeadDirectoryAvailable=()=>false;
  await f.window.__rdLeadsRender();f.window.__rdLeadsEnter("consultation");
  const directory=f.root.querySelectorAll(".la-workspace-shortcut").find(b=>b.getAttribute("aria-label")==="Лиды, 1");
  assert.ok(directory);await directory.click();assert.equal(f.root.querySelectorAll(".la-lead").length,1);
  f.window.__rdCanShowModule=key=>key!=="leads";
  assert.equal(f.window.__rdLeadsEnter("directory"),false);
  assert.equal(await f.window.__rdOpenConsultation(),false);
  assert.equal(f.window.__rdOpenNewLead(),false);assert.equal(f.root.textContent,"");
  f.window.__rdCanShowModule=()=>true;f.setRole("master");
  assert.equal(f.window.__rdLeadsEnter("consultation"),false);
  assert.equal(await f.window.__rdOpenLinkedLead("a"),false);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("preview lead directory permits viewing existing records but prevents ordinary lead writes and deletion",async()=>{
  const f=consultationSetup({initialRows:[row("existing","Тестовая запись")]});
  f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  await f.window.__rdLeadsRender();
  await f.root.querySelector(".la-lead-open").click();
  await f.type("Имя клиента","Изменённый тест");
  await f.button("Сохранить изменения").click();
  assert.match(f.root.textContent,/запись в рабочую базу отключена/);
  await f.button("Удалить лид").click();
  assert.equal(f.rows[0].name,"Тестовая запись");
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});


test("compact dialogue keeps one estimate below the counter, hides details and updates amounts while counting",async()=>{
  const f=consultationSetup();f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation(),true);
  await answer(f,"Я звоню клиенту");await answer(f,"Да, удобно");await answer(f,"Узнать цену");await answer(f,"8");
  const editor=f.root.querySelector(".la-dialog-compact"),quote=f.root.querySelector("#laDialogEstimate");
  assert.ok(editor);assert.ok(quote);
  assert.match(quote.textContent,/16[\s\u00a0]000/);
  const context=f.root.querySelector(".la-dialog-context");assert.ok(context);assert.ok(!context.open);
  const counter=f.root.querySelector(".la-dialog-counter");
  assert.ok(editor.children.indexOf(counter)>editor.children.indexOf(f.root.querySelector(".la-dialog-script")));
  assert.ok(counter.children.indexOf(context)>counter.children.indexOf(f.root.querySelector(".la-dialog-quick")));
  assert.ok(counter.children.indexOf(context)<counter.children.indexOf(f.button("Далее")));
  await answer(f,"Далее");await answer(f,"Алюминиевые");await answer(f,"Да, есть тёплый пол");await answer(f,"4");
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/20[\s\u00a0]000/);
  assert.equal(f.root.querySelectorAll("#laDialogEstimate").length,1);
  await answer(f,"Далее");await answer(f,"Индивидуальное — свой котёл");await answer(f,"Во Владикавказе");
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/Выезд бесплатный/);
  assert.match(f.root.querySelector("#laDialogDetails").textContent,/3 ч 20 мин/);
  await answer(f,"Да, давайте запишемся");
  await f.type("Имя клиента","Тест");await f.type("+7...","8558181");
  assert.equal(f.button("Далее").disabled,true);
  assert.match(f.root.textContent,/Введите полный номер/);
  await f.type("+7...","89990001000");assert.equal(f.button("Далее").disabled,false);
  await answer(f,"Далее");
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});


test("new consultation starts with only two call choices and incoming skips availability greeting",async()=>{
  const f=consultationSetup();f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation(),true);
  assert.ok(f.root.querySelector(".la-call-type"));
  assert.equal(f.root.querySelectorAll(".la-call-choice").length,2);
  assert.equal(f.root.querySelectorAll("progress,input").length,0);
  assert.equal(f.root.querySelectorAll(".la-dialog-footer").length,0);
  assert.doesNotMatch(f.root.textContent,/Указать данные клиента|Сохранить|Удобно сейчас говорить/);
  await answer(f,"Клиент звонит сам");
  assert.match(f.root.textContent,/Что беспокоит клиента/);
  assert.match(f.root.textContent,/Здравствуйте! Компания/);
  assert.doesNotMatch(f.root.textContent,/Удобно сейчас говорить|Да, удобно/);
  await answer(f,"Назад");assert.ok(f.root.querySelector(".la-call-type"));
  await answer(f,"Я звоню клиенту");assert.match(f.root.textContent,/Удобно сейчас говорить/);
  await answer(f,"Да, удобно");assert.match(f.root.textContent,/Что беспокоит клиента/);
  await answer(f,"Назад");assert.match(f.root.textContent,/Удобно сейчас говорить/);
  await answer(f,"Назад");assert.ok(f.root.querySelector(".la-call-type"));
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("outgoing retains inconvenient and refusal branches; incoming direction resumes from saved history",async()=>{
  const f=consultationSetup();
  await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation({name:"Тест",phone:"89990001000"}),true);
  await answer(f,"Клиент звонит сам");
  assert.equal(f.rows[0].history.at(-1).consultationQuestion,"need");
  assert.equal(f.rows[0].history.at(-1).consultationDirection,"incoming");
  f.window.__rdResetLeads();await f.window.__rdLeadsRender();
  assert.equal(await f.window.__rdOpenConsultation({name:"Тест",phone:"89990001000"}),true);
  assert.match(f.root.textContent,/Что беспокоит клиента/);
  assert.match(f.root.textContent,/Здравствуйте! Компания/);
  await answer(f,"Назад");await answer(f,"Я звоню клиенту");await answer(f,"Сейчас неудобно");
  assert.match(f.root.textContent,/Повторный контакт/);
  await answer(f,"Назад");await answer(f,"Уже не актуально");assert.match(f.root.textContent,/Завершение консультации/);
  assert.equal(f.rows.length,1);
});


test("seven need choices enter distinct dialogue states and keep the original need keys",async()=>{
  for(const [label,need,question] of [["Все батареи","Все радиаторы","needAll"],["Несколько батарей","Несколько радиаторов","needSeveral"],["Одна батарея","Одна батарея","needOne"],["Тёплый пол","Тёплый пол","needFloor"],["Узнать цену","Цена","radiators"],["Профилактика","Профилактика","needPrevention"],["Другая проблема","Диагностика","needOther"]]){
    const f=consultationSetup();
    await f.window.__rdLeadsRender();
    assert.equal(await f.window.__rdOpenConsultation({name:"Тест",phone:"89990001000"}),true);
    await answer(f,"Клиент звонит сам");
    assert.ok(f.root.querySelector(".la-need-screen"));
    assert.equal(f.root.querySelectorAll(".la-need-choice").length,7);
    assert.equal(f.root.querySelectorAll(".la-need-other").length,1);
    assert.ok(f.root.querySelector(".la-need-grid"));
    await answer(f,label);
    assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,question);
    assert.equal(f.rows.length,1);
    assert.equal(f.rows[0].history.at(-1).consultationQuestion,question);
    assert.ok(f.rows[0].notes.includes("Потребность: "+need));
    assert.equal(f.calls.filter(c=>c.method==="POST").length,1);
    await answer(f,"Назад");
    assert.ok(f.root.querySelector(".la-need-screen"));
  }
});


test("compact quantity screens retain existing controls, validation and alternative branches",async()=>{
  const f=consultationSetup();f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation(),true);
  await answer(f,"Клиент звонит сам");await answer(f,"Узнать цену");
  assert.ok(f.root.querySelector(".la-counter-screen"));
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/Укажите количество/);
  assert.equal(f.button("Далее").disabled,true);
  await answer(f,"3");assert.match(f.root.querySelector("#laDialogEstimate").textContent,/10[\s\u00a0]000/);
  await answer(f,"8");assert.match(f.root.querySelector("#laDialogEstimate").textContent,/16[\s\u00a0]000/);
  await answer(f,"+");assert.equal(f.field("Количество").value,"9");
  await answer(f,"−");assert.equal(f.field("Количество").value,"8");
  await f.type("Количество","1.5");assert.equal(f.button("Далее").disabled,true);
  await f.type("Количество","1000");assert.equal(f.button("Далее").disabled,true);
  await f.type("Количество","8");assert.equal(f.button("Далее").disabled,false);
  assert.equal(f.root.querySelectorAll(".la-count-alternatives").length,1);
  await answer(f,"Клиент не знает количество радиаторов");assert.match(f.root.textContent,/Клиент не знает количество/);
  await answer(f,"Да, сейчас посчитаю");
  assert.equal(f.field("Количество").value,"8");
  await answer(f,"Далее");await answer(f,"Алюминиевые");await answer(f,"Да, есть тёплый пол");
  assert.ok(f.root.querySelector(".la-counter-screen"));
  assert.equal(f.root.querySelectorAll("#laDialogEstimate").length,1);
  await answer(f,"4");assert.match(f.root.querySelector("#laDialogEstimate").textContent,/20[\s\u00a0]000/);
  await answer(f,"Клиент не знает количество контуров");assert.match(f.root.textContent,/Уточнение контуров/);
  await answer(f,"Да, сейчас посчитаю");assert.equal(f.field("Количество").value,"4");
  await answer(f,"Тёплый пол промывать не нужно");assert.match(f.root.textContent,/Тип отопления/);
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/16[\s\u00a0]000/);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("compact floor-only branch does not promise an unapproved price",async()=>{
  const f=consultationSetup();f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
  await f.window.__rdLeadsRender();assert.equal(await f.window.__rdOpenConsultation(),true);
  await answer(f,"Клиент звонит сам");await answer(f,"Тёплый пол");
  await answer(f,"Отдельные комнаты");await answer(f,"Только тёплый пол");
  assert.ok(f.root.querySelector(".la-counter-screen"));
  await answer(f,"4");
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/Уточняется/);
  await answer(f,"Далее");await answer(f,"Индивидуальное — свой котёл");await answer(f,"Во Владикавказе");
  assert.match(f.root.textContent,/Только тёплый пол: подтвердите минимальную стоимость/);
  assert.equal(f.button("Да, давайте запишемся"),undefined);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});


test("all 36 resumable dialogue states share the compact shell and keep one footer and quote",async()=>{
  const questions=["callType","greeting","need","needAll","needSeveral","needOne","needFloor","needFloorScope","needPrevention","needOther","needNext","radiators","countHelp","material","floor","loops","loopHelp","heating","zone","quickQuote","price","budget","budgetProblem","budgetFloor","partialOffer","objections","guarantee","discount","pending","followup","stop","contact","object","address","slots","review"];
  for(const q of questions){
    const record={...row("state-"+q,"Тестовый клиент","79990001000"),radiators:8,loops:4,material:"Алюминиевые",
      address:"Тестовый адрес",notes:"[Консультация]\nОбъект: Частный дом\nОтопление: Индивидуальное\nВыезд: Город\nПотребность: Цена\n[/Консультация]\n",
      history:[{at:stamp,event:"Карточка обновлена",consultation:true,consultationQuestion:q,consultationDirection:"incoming"}]};
    const f=consultationSetup({initialRows:[record]});
    f.window.location={hostname:"rabota-test123456-sonkort19-6069s-projects.vercel.app"};
    await f.window.__rdLeadsRender();
    assert.equal(await f.window.__rdOpenConsultation({name:record.name,phone:record.phone}),true,q);
    const screen=f.root.querySelector(".la-dialog-compact");
    assert.ok(screen,q);assert.equal(screen.dataset.consultationState,q);
    assert.equal(f.root.querySelectorAll(".la-dialog-footer").length,q==="callType"?0:1,q);
    assert.ok(f.root.querySelectorAll("#laDialogEstimate").length<=1,q);
    assert.ok(f.root.querySelectorAll("button").length>=2,q);
    assert.equal(f.calls.filter(c=>c.method!=="GET").length,0,q);
  }
});

async function chooseSelect(f,label,value){
  const field=f.root.querySelectorAll(".la-field").find(e=>e.children[0]?.textContent===label);
  assert.ok(field,label);const control=field.querySelector("select");assert.ok(control,label);
  control.value=value;await control.fire("change");
}
test("one-screen quick quote uses the existing tariff and refuses incomplete quantities",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();f.window.__rdLeadsEnter("consultation");
  await answer(f,"Быстрый расчёт стоимости");
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"quickQuote");
  assert.equal(f.button("Проверить расчёт").disabled,true);
  await f.type("Радиаторы","8");await f.type("Контуры","4");
  await chooseSelect(f,"Тип радиаторов","Алюминиевые");
  await chooseSelect(f,"Отопление","Индивидуальное");await chooseSelect(f,"Выезд","За городом");
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/20[\s\u00a0]000/);
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/Выезд бесплатный/);
  await answer(f,"Проверить расчёт");
  assert.ok(f.button("Да, давайте запишемся"));assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});
test("anonymous draft survives reload without personal data, and is account scoped",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();f.window.__rdLeadsEnter("consultation");
  await answer(f,"Быстрый расчёт стоимости");await f.type("Радиаторы","8");await f.type("Контуры","4");
  await chooseSelect(f,"Тип радиаторов","Алюминиевые");
  await chooseSelect(f,"Отопление","Индивидуальное");await chooseSelect(f,"Выезд","Город");
  await answer(f,"Проверить расчёт");await answer(f,"Да, давайте запишемся");
  await f.type("Имя клиента","СИНТЕТИЧЕСКОЕ ИМЯ");await f.type("+7...","89990001000");
  const key="rabota-consultation-anonymous-v1:manager-a";
  assert.ok(f.storage.has(key));assert.doesNotMatch(f.storage.get(key),/СИНТЕТИЧЕСКОЕ|89990001000|pricingAgreement|address|notes/);
  const other=consultationSetup({user:"manager-b",sharedStorage:f.storage});await other.window.__rdLeadsRender();other.window.__rdLeadsEnter("consultation");
  assert.equal(other.button("Продолжить черновик"),undefined);
  const reload=consultationSetup({sharedStorage:f.storage});await reload.window.__rdLeadsRender();reload.window.__rdLeadsEnter("consultation");
  await answer(reload,"Продолжить черновик");assert.equal(reload.root.querySelector(".la-dialog-compact").dataset.consultationState,"price");
  assert.match(reload.root.querySelector("#laDialogEstimate").textContent,/20[\s\u00a0]000/);
  await answer(reload,"Да, давайте запишемся");assert.equal(reload.field("Имя клиента").value,"");
  assert.equal(reload.field("+7...").value,"");assert.equal(reload.calls.filter(c=>c.method!=="GET").length,0);
  await reload.type("Имя клиента","Тест");await reload.type("+7...","89990001000");await answer(reload,"Далее");
  assert.equal(reload.rows.length,1);assert.equal(reload.storage.has(key),false);
});
test("review parameter edits go through the existing price approval and invalidate the slot",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await fillConsultation(f,8,4);
  await answer(f,"Да, давайте запишемся");await answer(f,"Частный дом");
  await f.type("Населённый пункт, улица, дом, квартира, этаж","Тестовый адрес");
  await answer(f,"Подобрать свободное время");await answer(f,"Выбрать время в форме заказа");
  const summary=f.root.querySelector(".la-dialog-summary");
  const edit=summary.querySelectorAll("button").find(b=>b.getAttribute("aria-label")?.startsWith("Изменить радиаторы:"));
  assert.ok(edit);await edit.click();
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"quickQuote");
  await f.type("Радиаторы","9");await answer(f,"Проверить расчёт");
  assert.equal(f.rows[0].price_agreed,false);
  assert.equal(f.rows[0].history.at(-1).consultationSlot,null);
  assert.match(f.root.querySelector("#laDialogEstimate").textContent,/22[\s\u00a0]000/);
  assert.ok(f.button("Да, давайте запишемся"));
});
test("technical handoff copies only structured non-contact information and never sends",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await f.window.__rdOpenConsultation();
  await answer(f,"Клиент звонит сам");await answer(f,"Другая проблема");await answer(f,"Обсудить диагностику");
  const handoff=f.root.querySelector(".la-technical-handoff");
  assert.ok(handoff);const message=handoff.querySelector("textarea").value;
  assert.match(message,/Диагностика/);assert.doesNotMatch(message,/телефон|адрес|СИНТЕТИЧЕСКОЕ/);
  assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
});


test("all radiators: cold system is referred for review, weaker heating gets an estimate option",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await f.window.__rdOpenConsultation({name:"Тест",phone:"89990001000"});
  await answer(f,"Клиент звонит сам");await answer(f,"Все батареи");
  await answer(f,"Полностью холодные");
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"pending");
  assert.equal(f.rows[0].history.at(-1).consultationIntake.all,"cold");
  assert.equal(f.button("Да, давайте запишемся"),undefined);
  await answer(f,"Уточнить параметры");
  await f.type("Радиаторы","8");await f.type("Контуры","4");
  await chooseSelect(f,"Тип радиаторов","Алюминиевые");await chooseSelect(f,"Отопление","Индивидуальное");await chooseSelect(f,"Выезд","Город");
  await answer(f,"Проверить расчёт");assert.equal(f.button("Да, давайте запишемся"),undefined);
  const g=consultationSetup();await g.window.__rdLeadsRender();await g.window.__rdOpenConsultation();
  await answer(g,"Клиент звонит сам");await answer(g,"Все батареи");await answer(g,"Сверху горячие, снизу холодные");
  assert.equal(g.root.querySelector(".la-dialog-compact").dataset.consultationState,"needNext");
  await answer(g,"Рассчитать промывку");assert.equal(g.root.querySelector(".la-dialog-compact").dataset.consultationState,"radiators");
});
test("several cold radiators: affected count is not billable count and survives saved checkpoints",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await f.window.__rdOpenConsultation({name:"Тест",phone:"89990001000"});
  await answer(f,"Клиент звонит сам");await answer(f,"Несколько батарей");
  await f.type("Количество плохо греющих","2.5");await answer(f,"Остальные греют нормально");
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"needSeveral");
  await f.type("Количество плохо греющих","3");await answer(f,"Остальные греют нормально");
  assert.equal(f.rows[0].history.at(-1).consultationIntake.affected,"3");
  assert.equal(f.rows[0].radiators,null);
  f.window.__rdResetLeads();await f.window.__rdLeadsRender();await f.window.__rdOpenConsultation({name:"Тест",phone:"89990001000"});
  await answer(f,"Рассчитать промывку");assert.equal(f.field("Количество").value,"");
  await f.type("Количество","8");await answer(f,"Далее");
  assert.equal(f.rows[0].radiators,8);assert.equal(f.rows[0].history.at(-1).consultationIntake.affected,"3");
  assert.equal(f.calls.filter(c=>c.method==="POST").length,1);
});
test("one radiator: if other radiators are also cold, clarify scope rather than assume full flush",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await f.window.__rdOpenConsultation();
  await answer(f,"Клиент звонит сам");await answer(f,"Одна батарея");await answer(f,"Нет");
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"needSeveral");
  await answer(f,"Остальные тоже плохо греют");
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"needAll");
  await answer(f,"Не знаю");assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"pending");
});
test("floor complaint and preventive service follow their own scopes and retain the price guard",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();await f.window.__rdOpenConsultation();
  await answer(f,"Клиент звонит сам");await answer(f,"Тёплый пол");await answer(f,"Весь пол");
  await answer(f,"Радиаторы и тёплый пол");
  assert.equal(f.root.querySelector(".la-dialog-compact").dataset.consultationState,"radiators");
  const g=consultationSetup();await g.window.__rdLeadsRender();await g.window.__rdOpenConsultation();
  await answer(g,"Клиент звонит сам");await answer(g,"Профилактика");await answer(g,"Недавно");
  assert.match(g.root.textContent,/нужна ли повторная промывка/);
  await answer(g,"Уточнить у мастера");assert.equal(g.root.querySelector(".la-dialog-compact").dataset.consultationState,"pending");
});
test("new intake anonymous checkpoint preserves only whitelisted observations and pending state",async()=>{
  const f=consultationSetup();await f.window.__rdLeadsRender();f.window.__rdLeadsEnter("consultation");
  await answer(f,"Начать консультацию");await answer(f,"Клиент звонит сам");await answer(f,"Все батареи");await answer(f,"Полностью холодные");
  const key="rabota-consultation-anonymous-v1:manager-a",saved=JSON.parse(f.storage.get(key));
  assert.equal(saved.intake.all,"cold");assert.equal(saved.question,"pending");
  const reload=consultationSetup({sharedStorage:f.storage});await reload.window.__rdLeadsRender();reload.window.__rdLeadsEnter("consultation");
  await answer(reload,"Продолжить черновик");assert.equal(reload.root.querySelector(".la-dialog-compact").dataset.consultationState,"pending");
  assert.match(reload.root.textContent,/Все радиаторы полностью холодные/);
  await answer(reload,"Назад");await answer(reload,"Назад");await answer(reload,"Другая проблема");
  const notes=reload.root.querySelectorAll("textarea").find(e=>e.placeholder==="Со слов клиента");
  notes.value="СИНТЕТИЧЕСКОЕ описание";await notes.fire("input");
  await answer(reload,"Записать описание");
  assert.doesNotMatch(reload.storage.get(key),/СИНТЕТИЧЕСКОЕ|notes|address|phone/);
  assert.equal(reload.calls.filter(c=>c.method!=="GET").length,0);
});


test("reconsidering a previously ready lead clears old agreement before technical review",async()=>{
  const existing={...row("revisit","Тест","89990001000"),status:"ready",radiators:8,loops:4,material:"Алюминиевые",price_agreed:true,
    notes:"[Консультация]\nОбъект: Частный дом\nОтопление: Индивидуальное\nВыезд: Город\nПотребность: Цена\n[/Консультация]\n",
    history:[{at:stamp,event:"Карточка обновлена",consultation:true,consultationQuestion:"need",consultationDirection:"incoming"}]};
  const f=consultationSetup({initialRows:[existing]});await f.window.__rdLeadsRender();
  await f.window.__rdOpenConsultation({name:"Тест",phone:"89990001000"});
  await answer(f,"Все батареи");await answer(f,"Полностью холодные");
  assert.equal(f.rows[0].status,"hot");assert.equal(f.rows[0].price_agreed,false);
  assert.equal(f.rows[0].history.at(-1).pricingAgreement,null);
  assert.equal(f.rows[0].history.at(-1).consultationSlot,null);
  assert.equal(f.calls.filter(c=>c.method==="POST").length,0);
});
