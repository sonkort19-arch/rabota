"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {reminderLink}=require("../whatsapp-client.js");
const {createSharedServices}=require("../app-services.js");
const order={name:"Иван & Ольга",phone:"8 (900) 000-00-01",time:"09:05",
  address:"Тестовый адрес",price:10000,details:"Служебное примечание",master:"Мастер"};

test("reminders use only the recipient, arrival time and fixed message, even with special characters",()=>{
  const url=new URL(reminderLink(order));
  assert.equal(url.origin,"https://wa.me");
  assert.equal(url.pathname,"/79000000001");
  assert.deepEqual([...url.searchParams],[["text","Иван & Ольга, здравствуйте! Напоминаем, что завтра в 09:05 у вас запланирована промывка системы отопления. С уважением, МоБаТеК"]]);
  assert.equal(new URL(reminderLink({...order,phone:"+44 7700 900123"})).pathname,"/447700900123");
});

test("incomplete legacy contacts cannot open a malformed WhatsApp draft",()=>{
  for(const field of [{name:" "},{phone:"?"},{time:""},{time:"24:00"}])
    assert.throws(()=>reminderLink({...order,...field}));
});

test("reminder writes can finish when the phone switches to WhatsApp",async()=>{
  const calls=[];
  const services=createSharedServices({
    url:"https://crm.test",key:"fixture",getSession:()=>({access_token:"fixture-session"}),
    ensureSession:async()=>{},
    fetch:async(url,options)=>{
      calls.push(options);
      return {ok:true,json:async()=>true};
    }
  });
  await services.dbRequest("rpc/rabota_handle_reminder","POST",{p_order_id:"fixture"},{keepalive:true});
  await services.dbRequest("rpc/rabota_reminders","GET");
  assert.equal(calls[0].keepalive,true);
  assert.equal(calls[1].keepalive,undefined);
});
