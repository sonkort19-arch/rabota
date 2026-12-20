"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {format,parseAmount,split,allocation,afterTransfer,decisions,csv}=require("../modules/wallet.js");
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
