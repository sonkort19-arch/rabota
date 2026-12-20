"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {format,parseAmount,split,allocation,afterTransfer,decisions,csv,
  earningsRange,checkedEarnings}=require("../modules/wallet.js");
const calendar=require("../profit-report.js");

test("Личные периоды используют московскую дату оплаты, понедельник и границу новой кассы",()=>{
  const period=(name,...dates)=>earningsRange(calendar,name,...dates);
  assert.deepEqual(period("month","2026-12-28"),{p_from:"2026-12-20",p_to:"2026-12-28"});
  assert.deepEqual(period("week","2026-12-20"),{p_from:"2026-12-20",p_to:"2026-12-20"});
  assert.equal(period("yesterday","2026-12-20"),null);
  assert.equal(period("previous","2026-12-31"),null);
  const jan=calendar.moscowDay("2026-12-31T21:00:00Z");
  assert.deepEqual(period("today",jan),{p_from:"2027-01-01",p_to:"2027-01-01"});
  assert.deepEqual(period("previous",jan),{p_from:"2026-12-20",p_to:"2026-12-31"});
  assert.deepEqual(period("yesterday",jan),{p_from:"2026-12-31",p_to:"2026-12-31"});
  assert.deepEqual(period("week",jan),{p_from:"2026-12-28",p_to:"2027-01-01"});
  assert.deepEqual(period("custom",jan,"2026-12-20","2027-01-01"),{p_from:"2026-12-20",p_to:"2027-01-01"});
  for(const [a,b] of [["2026-12-19",jan],["2026-12-26","2026-12-24"],[jan,"2027-01-02"],["",jan]])
    assert.equal(period("custom",jan,a,b),null);
});
test("Мой заработок не показывает старые записи, неполные итоги или повторное начисление",()=>{
  const from="2026-12-20",range={p_from:from,p_to:from};
  const totals={work:500001,bonus:150000,travel:100000,earned:750001,held:750001,paid:0,received:750001,due:0};
  const row={...totals,order_id:"test",paid_at:"2026-12-19T21:00:00Z",status:"held"};
  const data={...totals,from,to:from,orders:[row,{order_id:"review",paid_at:row.paid_at,status:"review"}]};
  assert.equal(checkedEarnings(calendar,range,data),true);
  for(const wrong of [{from:"2026-12-19"},{due:1},{orders:[row,row]},{orders:[]},
    {orders:[{...row,paid_at:"2026-12-19T20:59:59Z"}]},{orders:[{...row,bonus:300000}]}])
    assert.equal(checkedEarnings(calendar,range,{...data,...wrong}),false);
});
test("Копейки не округляются при вводе и выводе",()=>{
  assert.equal(parseAmount(" 13 000,01 "),1300001);
  assert.equal(parseAmount("0.1"),10);
  assert.equal(parseAmount("0,01"),1);
  for(const value of ["","0",null,"0.003","1e4","-1","12.34.56","NaN","100000000000000"])
    assert.equal(parseAmount(value),null);
  assert.equal(format(-350001).replace(/\s/g,""),"−3500,01₽");
  assert.equal(format(0),"0,00 ₽");
  assert.equal(format(null),"—");
});
test("Разбивка на передачу 35 000 ₽ не зависит от оплаты клиента",()=>{
  assert.deepEqual(split(3500000,"mixed","20 000"),{cash:2000000,card:1500000});
  assert.deepEqual(split(1300001,"mixed","5000"),{cash:500000,card:800001});
  assert.deepEqual(split(1300001,"cash"),{cash:1300001,card:0});
  assert.deepEqual(split(1300001,"card"),{cash:0,card:1300001});
  for(const value of ["0","35000","35000.01","12.222","-1"])assert.equal(split(3500000,"mixed",value),null);
  assert.equal(split(3500000,"debit",1),null);
});
test("Превью распределения передаёт нечётную копейку компании, а остаток Раулю",()=>{
  assert.deepEqual(allocation(200000,"half"),{company:100000,master:100000});
  assert.deepEqual(allocation(200001,"half"),{company:100001,master:100000});
  assert.deepEqual(allocation(200001,"company"),{company:200001,master:0});
  assert.deepEqual(allocation(200001,"master"),{company:0,master:200001});
  assert.equal(allocation(null,"half"),null);
});
test("Баланс за вычетом ожидаемой передачи учитывает оба направления",()=>{
  assert.equal(afterTransfer(3850000,{direction:"to_company",amount:3500000}),350000);
  assert.equal(afterTransfer(150000,{direction:"to_master",amount:350000}),500000);
  assert.equal(afterTransfer(350000,{direction:"to_master",amount:350000}),700000);
  assert.equal(afterTransfer(350000,null),null);
  assert.equal(afterTransfer(null,{direction:"to_company",amount:350000}),null);
});
test("Встречная сторона, состояние и права раздельно определяют доступные решения",()=>{
  const receive=key=>key==="receive",all=()=>true;
  const row={direction:"to_company",status:"pending",mine:false};
  assert.deepEqual(decisions(row,false,receive),{receive:true,reject:false});
  assert.deepEqual(decisions(row,false,()=>false),{receive:false,reject:false});
  assert.deepEqual(decisions(row,true,all),{});
  assert.deepEqual(decisions({...row,mine:true},false,all),{});
  assert.deepEqual(decisions({...row,status:"confirmed"},false,all),{});
  const reverse={...row,direction:"to_master"};
  assert.deepEqual(decisions(reverse,false,all),{});
  assert.deepEqual(decisions(reverse,true,receive),{receive:false,reject:false});
  assert.deepEqual(decisions(reverse,true,key=>key==="confirm_reverse"),{receive:true,reject:true});
});
test("В выгрузке экранируются разделители и строки, похожие на формулы",()=>{
  assert.equal(csv([["=42"," @кадр","a;b","x\ny",'"',-1]]),
    '\uFEFF"\'=42";"\' @кадр";"a;b";"x y";"""";"-1"');
});
