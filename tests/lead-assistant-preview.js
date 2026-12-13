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
  const total=new Element("span");
  const lookup={rdLeadsMount:root,appScreen:app,rdLeads:leads,rdLeadCount:total};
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
  return {window,root,button,type,field,storage,calls,getLeads,total,leads,
    get rows(){return rows;}, setRows(value){rows=value;}, setRead(read){get=read;},
    setUser(value){user=value;}, setRole(value){role=value;},
    online:()=>events.online(), focus:()=>events.focus()};
}
test("the Clients tab shares a complete account-scoped lead count without rendering the hidden directory",async()=>{
  const f=setup({initialRows:Array.from({length:1001},(_,i)=>row(String(10000+i),"Контакт "+i))});
  f.leads.hidden=true;
  f.window.__rdCurrentPage="clients";
  f.window.__rdLeadDirectoryAvailable=()=>false;
  await f.window.__rdLoadLeadTotal();
  assert.equal(f.getLeads().length,0);
  f.window.__rdLeadDirectoryAvailable=()=>true;
  await Promise.all([f.window.__rdLoadLeadTotal(),f.window.__rdLoadLeadTotal()]);
  assert.equal(f.getLeads().length,2,"one shared read with two pages");
  assert.equal(f.total.textContent,"(1001)");
  assert.equal(f.root.children.length,0);
  const delayed=deferred();
  f.setRead(()=>delayed.promise);
  f.setUser("manager-b");
  const pending=f.window.__rdLoadLeadTotal();
  assert.equal(f.total.textContent,"","clear the previous account before the new result arrives");
  f.setUser("manager-c");
  f.setRead(()=>{throw Error("offline")});
  await f.window.__rdLoadLeadTotal();
  assert.equal(f.total.textContent,"","a failed read is not a zero count");
  f.setRead(()=>[]);
  await f.window.__rdLoadLeadTotal();
  delayed.resolve([row("1","Старое обращение")]);
  await pending;
  assert.equal(f.total.textContent,"(0)");
});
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
  const f=setup({role:"owner",initialRows:[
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
  assert.equal(f.window.__rdLeadsEnter("consultation"),false);
  {const select=f.root.querySelector("#laStatusFilter");select.value="reminders";await select.fire("change");}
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
  const f=setup({role:"owner",...options});
  const prices={...businessSettings.defaults.pricing,cityFare:0,outsideFare:1000,freeTravelFrom:20000};
  f.window.__rdBusinessSettings={ready:()=>true,value:section=>section==="pricing"?prices:businessSettings.defaults[section],revision:()=>1};
  f.window.__rdCalendarUtils=calendarUtils;f.window.__rdCalendarLoad=calendarLoad;
  f.window.__rdBookingTimeline=bookingTimeline;f.window.__rdQuickSlots={core:quickSlots};
  f.window.__rdCurrentPage="clients";
  f.window.__rdGoToLeads=()=>{f.window.__rdCurrentPage="leads";return true;};
  return f;
}
test("a legacy agreed lead without stored quote keeps its old minimum calculation",async()=>{
  const f=consultationSetup({initialRows:[{...row("legacy","Старый лид"),status:"ready",radiators:3,loops:1,material:"Алюминиевые",price_agreed:true}]});
  const emitted=[];f.window.__rdLeadOpenOrder=lead=>emitted.push(lead);
  await f.window.__rdLeadsRender();await f.button("В заказ").click();
  assert.equal(emitted[0].price,10000);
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

test("consultation availability uses the agreed price to calculate the destination fare",()=>{
  const f=consultationSetup(),master="Рауль",date=logic.shifted(logic.today(),1);
  const orders=[{id:"earlier",date,time:"11:00",master,radiators:5,floorLoops:0,address:"город",status:"Записан"}];
  f.window.__rdConsultationSchedule=()=>({ready:true,masters:[master],orders});
  const lead={address:"село Гизель",radiators:10,loops:0,pricingAgreement:{amount:20000}};
  const slot={date,time:"14:40",master};
  assert.equal(f.window.__rdConsultationSlotAvailable(lead,slot,"За городом"),true);
  assert.equal(f.window.__rdConsultationSlotAvailable({...lead,pricingAgreement:{amount:19000}},slot,"За городом"),false);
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













// The guided consultation UI was deliberately removed. These regressions check
// inaccessible legacy routes, historical data preservation and ordinary lead access.
test("retired consultation is unavailable for every role and does not read or write data",async()=>{
  for(const role of ["owner","manager","master","helper"]){
    const f=consultationSetup({role,initialRows:[row("a","Обычный лид")]});
    assert.equal(await f.window.__rdOpenConsultation(),false);
    assert.equal(await f.window.__rdOpenConsultation({name:"Обычный лид",phone:"79000000000"}),false);
    assert.equal(f.window.__rdLeadsEnter("consultation"),false);
    assert.equal(f.window.__rdLeadsCanSwitch("consultation"),false);
    assert.equal(f.calls.length,0);
    assert.equal(f.root.querySelector(".la-dialog-compact"),null);
    assert.equal(f.root.querySelector(".la-consultation-home"),null);
  }
});
test("owner and manager retain old consultation records as ordinary leads with history and no duplicate writes",async()=>{
  const old={...row("old","Сохранённое обращение"),radiators:8,loops:4,notes:"История клиента",history:[{at:stamp,event:"Карточка обновлена",consultation:true,consultationQuestion:"review"}]};
  for(const role of ["owner","manager"]){
    const f=consultationSetup({role,initialRows:[old,row("new","Обычный лид","79990001234")]});
    f.window.__rdGoToLeadDirectory=()=>f.window.__rdLeadsEnter("directory");
    assert.equal(f.window.__rdLeadsEnter("directory"),true);
    await f.window.__rdLeadsRender();
    assert.equal(f.root.querySelectorAll(".la-lead").length,2);
    assert.equal(f.button("Начать консультацию"),undefined);
    assert.equal(await f.window.__rdOpenLinkedLead("old"),true);
    assert.equal(f.field("Имя клиента").value,old.name);
    assert.equal(f.button("Начать консультацию"),undefined);
    assert.equal(f.root.querySelector(".la-dialog-compact"),null);
    assert.equal(f.rows[0].notes,old.notes);
    assert.deepEqual(f.rows[0].history,old.history);
    assert.equal(f.calls.filter(c=>c.method!=="GET").length,0);
    f.setUser("another-account");await f.window.__rdLeadsRender();
    assert.equal(f.root.querySelector(".la-dialog-compact"),null);
  }
});
test("hidden leads permission and master role continue to block ordinary lead access",async()=>{
  const f=consultationSetup({initialRows:[row("a","Тестовый лид")]});
  f.window.__rdCanShowModule=key=>key!=="leads";
  assert.equal(f.window.__rdLeadsEnter("directory"),false);
  assert.equal(f.window.__rdOpenNewLead(),false);
  assert.equal(await f.window.__rdOpenLinkedLead("a"),false);
  assert.equal(f.calls.length,0);
  f.window.__rdCanShowModule=()=>true;f.setRole("master");
  assert.equal(f.window.__rdLeadsEnter("directory"),false);
  assert.equal(await f.window.__rdOpenLinkedLead("a"),false);
  assert.equal(f.calls.length,0);
});
