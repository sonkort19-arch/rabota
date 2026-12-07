"use strict";
const {createAiReadClient}=require("../server/ai-supabase.js");
const {openAiModel,validKey,callConnectionEdge,providerError}=require("../server/openai-connection.js");
module.exports=async function handler(req,res){
 res.setHeader("Cache-Control","no-store");
 if(req.method!=="POST"){res.setHeader("Allow","POST");return res.status(405).json({error:"Используйте POST."});}
 const bearer=req.headers.authorization;
 if(typeof bearer!=="string"||!/^Bearer [^\s]+$/.test(bearer))return res.status(401).json({error:"Необходимо войти."});
 const signal=AbortSignal.timeout(25000);
 try{
  const client=createAiReadClient(bearer,signal);
  const permission=await client.verifyOwner();
  if(permission==="expired")return res.status(401).json({error:"Сессия истекла. Войдите заново."});
  if(permission!=="owner")return res.status(403).json({error:"Подключение ИИ доступно только владельцу."});
  let body;
  try{body=typeof req.body==="string"?JSON.parse(req.body):req.body;}catch{return res.status(400).json({error:"Некорректный запрос."});}
  const operation=body?.operation;
  if(!["status","test","save","remove"].includes(operation))return res.status(400).json({error:"Неизвестная операция."});
  const key=body?.key;
  if((operation==="save"||key!==undefined)&&!validKey(key))return res.status(400).json({error:"Проверьте формат ключа OpenAI."});
  const state=await client.readConnection();
  if(operation==="status")return res.status(200).json({mode:state.mode==="legacy"&&!process.env.OPENAI_API_KEY?"disabled":state.mode,last4:state.last4});
  if(operation==="test"&&key===undefined&&state.mode==="legacy"){
   const legacy=process.env.OPENAI_API_KEY;
   if(!legacy)return res.status(503).json({error:"OpenAI не подключён. Введите ключ."});
   const response=await fetch("https://api.openai.com/v1/responses",{method:"POST",
    headers:{Authorization:"Bearer "+legacy,"Content-Type":"application/json"},
    body:JSON.stringify({model:openAiModel(),input:"OK",max_output_tokens:16,store:false}),signal});
   await response.body?.cancel();
   if(!response.ok)return res.status(response.status===401?400:response.status===429?429:502).json({error:providerError(response.status)});
   return res.status(200).json({verified:true});
  }
  if(operation==="test"&&key===undefined&&state.mode==="disabled")
   return res.status(400).json({error:"OpenAI не подключён. Введите ключ."});
  const response=await callConnectionEdge(bearer,{operation,model:openAiModel(),...(key===undefined?{}:{key})},signal);
  if(!response.ok){
   await response.body?.cancel();
   return res.status(response.status===401?400:response.status===429?429:response.status===400?400:502)
    .json({error:response.status===400?"Проверьте введённый ключ.":providerError(response.status)});
  }
  const result=await response.json();
  if(operation==="test"&&result?.verified===true)return res.status(200).json({verified:true});
  if(operation==="save"&&result?.verified===true&&result.mode==="vault"&&typeof result.last4==="string"&&result.last4.length===4)
   return res.status(200).json({verified:true,mode:"vault",last4:result.last4});
  if(operation==="remove"&&result?.mode==="disabled")return res.status(200).json({mode:"disabled",last4:null});
  return res.status(502).json({error:"Сервер не подтвердил изменение. Обновите состояние."});
 }catch{return res.status(502).json({error:"Не удалось выполнить операцию. Обновите состояние и повторите попытку."});}
};
