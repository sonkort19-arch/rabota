"use strict";
// Test double for the mounted shared card; real DOM is exercised in browser tests.
function sharedCardStub(make,open=()=>{}){
  return order=>{
    const card=make("article","order-card rd-list-row");
    card.dataset.orderId=String(order.id);
    card.dataset.rdOrderId=String(order.id);
    card.dataset.search=String(order.name||"").toLocaleLowerCase("ru");
    const button=make("button","rd-list-toggle",order.name||"Клиент");
    button.setAttribute("aria-label","Открыть заказ: "+(order.name||"Без имени"));
    button.addEventListener("click",()=>open(order));
    card.append(button);
    return card;
  };
}
module.exports={sharedCardStub};
