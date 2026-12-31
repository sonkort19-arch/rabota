/* Invitation links are scoped to this tab until an authenticated account claims them. */
"use strict";
(function(root){
  const staffKey="staff-invite",companyKey="company-invite";
  const productionOrigin="https://rabota-rust.vercel.app";
  const storageKey="rabota-staff-invitation-v1";
  const tabLifetime=24*60*60*1000;
  const tokenPattern=/^[0-9a-f]{64}$/;
  const unavailable={message:"Ссылка недействительна, уже использована, отозвана или просрочена.",retry:false};
  const mismatch={message:"Войдите под аккаунтом с подтверждённой почтой, которую указал владелец.",retry:true};
  const retry={message:"Не удалось подтвердить подключение. Проверьте интернет и повторите попытку.",retry:true};

  async function digestStaffInvite(token,crypto){
    if(typeof token!=="string"||!tokenPattern.test(token))throw Error("Некорректная ссылка приглашения.");
    if(!crypto?.subtle)throw Error("Откройте приглашение по защищённому адресу CRM.");
    const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
    return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join("");
  }

  function createStaffInvitation({location,history,crypto,getStorage,now=Date.now}){
    let active=null,notice=null;
    let linkRevision=0;
    try{
      const saved=JSON.parse(getStorage().getItem(storageKey));
      if(typeof saved?.proof==="string"&&tokenPattern.test(saved.proof)&&
        Number.isFinite(saved.expiresAt)&&saved.expiresAt>now()){
        active={proof:saved.proof,company:saved.company===true,expiresAt:saved.expiresAt,attemptedFor:saved.attemptedFor??null};
      }else getStorage().removeItem(storageKey);
    }catch(error){/* The current page also works when storage is disabled. */}

    function discard(message=null){
      active=null;
      notice=message;
      try{getStorage().removeItem(storageKey);}catch(error){/* Storage is optional. */}
    }
    function save(entry){
      try{
        getStorage().setItem(storageKey,JSON.stringify({
          proof:entry.proof,company:entry.company,expiresAt:entry.expiresAt,attemptedFor:entry.attemptedFor
        }));
      }catch(error){/* Keep the invitation in memory until this page is closed. */}
    }
    function capture(){
      const hash=location.hash;
      const fragmentKey=hash.startsWith("#"+companyKey)?companyKey:staffKey;
      if(hash!=="#"+fragmentKey&&!hash.startsWith("#"+fragmentKey+"=")){
        if(location.origin===productionOrigin&&hash.includes("access_token=")){
          const confirmation=new URLSearchParams(hash.slice(1));
          if(confirmation.get("type")==="signup"&&confirmation.has("access_token"))
            history.replaceState(history.state,"",location.pathname+location.search);
        }
        return false;
      }
      // Fragments stay out of HTTP requests. Remove this one before initializing the app.
      history.replaceState(history.state,"",location.pathname+location.search);
      linkRevision++;
      discard();
      const token=hash.slice(fragmentKey.length+2);
      if(!tokenPattern.test(token)){
        notice=unavailable;
        return true;
      }
      const entry={proof:null,company:fragmentKey===companyKey,expiresAt:now()+tabLifetime,attemptedFor:null};
      active=entry;
      entry.ready=digestStaffInvite(token,crypto).then(proof=>{
        if(active!==entry)return;
        entry.proof=proof;
        save(entry);
      },()=>{
        if(active===entry)discard({message:"Откройте приглашение по защищённому адресу CRM.",retry:false});
      });
      return true;
    }
    function pending(){
      if(active&&active.expiresAt<=now())discard(unavailable);
      return Boolean(active);
    }
    function signupPath(){
      if(!pending()||location.origin!==productionOrigin)return "signup";
      return "signup?"+new URLSearchParams({redirect_to:productionOrigin+"/"});
    }
    function loginHint(){
      if(pending())return active.company?
        "Вас пригласили стать владельцем компании. Зарегистрируйтесь с указанной в приглашении почтой, подтвердите её и войдите.":
        "Для подключения войдите с почтой из приглашения. Если аккаунта ещё нет, зарегистрируйтесь.";
      return notice?.message??"";
    }
    async function accept({user,member,claim,claimCompany,isCurrent=()=>true}){
      if(!pending())return notice;
      const entry=active;
      await entry.ready;
      if(!isCurrent()||active!==entry)return active?null:notice;
      if(entry.company&&!claimCompany)return unavailable;
      const matches=role=>entry.company?role==="owner":["manager","master","helper"].includes(role);
      if(member?.active&&matches(member.role)&&entry.attemptedFor===user.id){
        // The authoritative membership read can confirm a commit after a lost response.
        discard();
        return null;
      }
      entry.attemptedFor=member?.active?null:user.id;
      save(entry);
      try{
        const receipt=await (entry.company?claimCompany:claim)(entry.proof);
        if(!isCurrent()||active!==entry)return null;
        if(receipt?.user_id===user.id&&receipt.active&&matches(receipt.role))
          return {accepted:true};
        return retry;
      }catch(error){
        if(!isCurrent()||active!==entry)return null;
        if(error.code==="22023"){
          // A parallel tab can complete activation between the first read and this response.
          return {...unavailable,verifyMembership:Boolean(entry.attemptedFor)};
        }
        if(error.code==="42501"){
          entry.attemptedFor=null;
          save(entry);
          return mismatch;
        }
        return retry;
      }
    }

    capture();
    return {accept,capture,discard,loginHint,pending,signupPath,revision:()=>linkRevision};
  }

  if(root){
    root.__rdStaffInviteDigest=token=>digestStaffInvite(token,root.crypto);
    root.__rdStaffInvitation=createStaffInvitation({location:root.location,history:root.history,
      crypto:root.crypto,getStorage:()=>root.sessionStorage});
  }
  if(typeof module!=="undefined"&&module.exports)module.exports={createStaffInvitation,digestStaffInvite};
})(typeof window!=="undefined"?window:null);
