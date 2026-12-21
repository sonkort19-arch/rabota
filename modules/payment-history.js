"use strict";
((root)=>{
  const dayFormat=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"});
  const day=date=>dayFormat.format(new Date(date));
  const addDays=(str,n)=>new Date(Date.parse(str)+n*86400000).toISOString().slice(0,10);
  const integer=Number.isSafeInteger;
  function dates(period,now=Date.now()){
    const end=day(now);
    if(period.kind==="range")return [period.start,period.end];
    if(period.kind==="week")return [addDays(end,-((new Date(end).getUTCDay()+6)%7)),end];
    if(period.kind==="month")return [end.slice(0,8)+"01",end];
    return [end,end];
  }
  const delta=(item,filter)=>filter==="all"?item.cash+item.card:item[filter];
  const counted=item=>item.status==="active"&&!item.data.before_start&&item.data.cash_effect!==false;
  function balance(snapshot,filter,period,now=Date.now()){
    const [start,end]=dates(period,now);
    const rows=[],openingDay=snapshot.started_at?day(snapshot.started_at):null;
    const valid=!!openingDay&&end>=openingDay;
    const opening=valid?delta({cash:snapshot.initial_cash,card:snapshot.initial_card},filter):0;
    const stats={opening,incoming:0,expenses:0,payout:0,withdraw:0,refund:0,transfer:0,correction:0,other:0};
    for(const entry of snapshot.rows){
      const amount=delta(entry,filter);
      if(filter!=="all"&&(!amount||entry.data.cash_effect===false))continue;
      const at=entry.day||day(entry.at_time);
      if(at>end)continue;
      if(at>=start&&!entry.data.undated)rows.push(entry);
      if(!counted(entry))continue;
      if(at<start){stats.opening+=amount;continue;}
      if(entry.kind==="transfer")stats.transfer+=amount;
      else if(["correction","adjust"].includes(entry.kind))stats.correction+=amount;
      else if(amount>0)stats.incoming+=amount;
      else if(entry.kind==="expense")stats.expenses+=amount;
      else if(["payout","withdraw","refund"].includes(entry.kind))stats[entry.kind]+=amount;
      else stats.other+=amount;
    }
    const closing=Object.values(stats).reduce((a,b)=>a+b,0);
    return {start,end,rows,stats,valid,partial:valid&&start<=openingDay,closing};
  }
  function verify(snapshot){
    const money=[snapshot?.cash,snapshot?.card,snapshot?.initial_cash,snapshot?.initial_card,snapshot?.salary_due];
    if(snapshot?.verified!==true||!Array.isArray(snapshot.staff)||!Array.isArray(snapshot.categories)||
       !Array.isArray(snapshot.rows)||!integer(snapshot.salary_due)||snapshot.salary_due<0||
       snapshot.started_at&&(money.some(v=>!integer(v)||v<0)||!Number.isFinite(Date.parse(snapshot.started_at))))
      throw Error("Сервер не подтвердил остатки. Обновите платежи.");
    let cash=snapshot.initial_cash,card=snapshot.initial_card;
    const rows=snapshot.rows.map(entry=>{
      if(!integer(entry.cash)||!integer(entry.card)||!entry.data||!entry.id||
         !["active","void"].includes(entry.status)||!Number.isFinite(Date.parse(entry.at_time)))
        throw Error("Не удалось проверить историю операций.");
      if(counted(entry)){
        if(entry.data.undated)throw Error("Нужна дата движения в кассе.");
        cash+=entry.cash;card+=entry.card;
      }
      return {...entry,day:entry.data.paid_day||day(entry.at_time)};
    }).sort((a,b)=>b.day.localeCompare(a.day)||Date.parse(b.at_time)-Date.parse(a.at_time)||
      Number(b.status==="active")-Number(a.status==="active")||
      Date.parse(b.data.recorded_at||b.at_time)-Date.parse(a.data.recorded_at||a.at_time));
    if(snapshot.started_at&&(cash!==snapshot.cash||card!==snapshot.card))
      throw Error("Операции и остатки расходятся. Обновите платежи.");
    return {...snapshot,rows,free:snapshot.started_at?cash+card-snapshot.salary_due:null};
  }
  function cents(input){
    const v=input.trim().replace(",",".");
    if(!/^\d{1,10}(?:\.\d{1,2})?$/.test(v))return null;
    const [whole,fraction=""]=v.split(".");
    return Number(whole)*100+Number(fraction.padEnd(2,"0"));
  }
  const model=Object.freeze({balance,dates,day,addDays,delta,counted,verify,cents});
  if(typeof module!=="undefined"&&module.exports)module.exports=model;
  if(root)root.__rdPaymentHistory=model;
})(typeof window==="undefined"?null:window);
