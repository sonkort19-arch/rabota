// Authentication and owner check precede privileged Vault access.
// Never return a full OpenAI key or raw upstream errors.
const url=Deno.env.get("SUPABASE_URL")||"";
const anon=Deno.env.get("SUPABASE_ANON_KEY")||"";
const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const validKey=(v:unknown):v is string=>typeof v==="string"&&v.length>=20&&v.length<=512&&/^sk-[A-Za-z0-9_-]+$/.test(v);
const validModel=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._-]{1,100}$/.test(v);
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const error=(message:string,status:number)=>json({error:message},status);
function providerError(status:number){
 if(status===401)return error("Ключ OpenAI недействителен.",401);
 if(status===429)return error("Проверьте баланс или лимиты OpenAI API.",429);
 if(status===403||status===404)return error("Нет доступа к модели OpenAI.",403);
 return error("OpenAI временно недоступен.",502);
}
async function provider(key:string,payload:Record<string,unknown>,signal:AbortSignal){
 return fetch("https://api.openai.com/v1/responses",{method:"POST",
  headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify(payload),signal});
}
async function rpc(actor:string,action:string,signal:AbortSignal,key?:string){
 const response=await fetch(url+"/rest/v1/rpc/rabota_ai_connection_secret",{
  method:"POST",headers:{apikey:service,Authorization:"Bearer "+service,"Content-Type":"application/json"},
  body:JSON.stringify({p_actor:actor,p_action:action,p_key:key??null}),signal});
 if(!response.ok){await response.body?.cancel();throw Error("Vault request failed");}
 return response.json();
}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return error("Используйте POST.",405);
 const authorization=req.headers.get("authorization")||"";
 if(!/^Bearer [^\s]+$/.test(authorization))return error("Необходимо войти.",401);
 if(!url||!anon||!service)return error("Хранилище недоступно.",503);
 const signal=AbortSignal.any([req.signal,AbortSignal.timeout(60000)]);
 try{
  const headers={apikey:anon,Authorization:authorization};
  const auth=await fetch(url+"/auth/v1/user",{headers,signal});
  if(auth.status===401||auth.status===403)return error("Сессия истекла.",401);
  if(!auth.ok)return error("Не удалось проверить доступ.",502);
  const user=await auth.json();
  if(typeof user?.id!=="string"||!/^[0-9a-f-]{36}$/i.test(user.id))return error("Сессия истекла.",401);
  const membership=await fetch(url+"/rest/v1/rabota_members?select=user_id&user_id=eq."+
   encodeURIComponent(user.id)+"&role=eq.owner&active=is.true&limit=1",{headers,signal});
  if(!membership.ok)return error("Не удалось проверить доступ.",502);
  const members=await membership.json();
  if(!Array.isArray(members)||!members.some(m=>m?.user_id===user.id))return error("Доступ только владельцу.",403);
  const raw=await req.text();
  if(raw.length>6000000)return error("Запрос слишком большой.",413);
  let body;
  try{body=JSON.parse(raw);}catch{return error("Некорректный запрос.",400);}
  const op=body?.operation;
  if(op==="remove"){
   const result=await rpc(user.id,"remove",signal);
   return json({mode:result.mode,last4:null});
  }
  if(!["test","save","response"].includes(op))return error("Неизвестная операция.",400);
  let key:string;
  if(op!=="response"&&body.key!==undefined&&body.key!==null){
   if(!validKey(body.key))return error("Проверьте формат ключа.",400);
   key=body.key;
  }else{
   if(op==="save")return error("Введите ключ.",400);
   const saved=await rpc(user.id,"read",signal);
   if(saved.mode!=="vault"||!validKey(saved.key))return error("OpenAI не подключён.",503);
   key=saved.key;
  }
  if(op==="response"){
   const p=body.payload;
   if(!p||!validModel(p.model)||!Array.isArray(p.input)||typeof p.instructions!=="string"||
    p.max_output_tokens!==1800||p.store!==false||(p.tools!==undefined&&(!Array.isArray(p.tools)||
    p.tools.length!==1||p.tools[0]?.type!=="function"||p.tools[0]?.name!=="prepare_order_action")))
    return error("Некорректный запрос ИИ.",400);
   const payload:Record<string,unknown>={model:p.model,instructions:p.instructions,input:p.input,max_output_tokens:1800,store:false};
   if(p.tools){payload.tools=p.tools;payload.tool_choice="auto";}
   const response=await provider(key,payload,signal);
   if(!response.ok){await response.body?.cancel();return providerError(response.status);}
   const data=await response.json();
   return json({output:data.output});
  }
  if(!validModel(body.model))return error("Некорректная модель.",400);
  // A minimal real inference checks the same model, permissions and billing as the chat.
  const response=await provider(key,{model:body.model,input:"OK",max_output_tokens:16,store:false},
   AbortSignal.any([signal,AbortSignal.timeout(15000)]));
  if(!response.ok){await response.body?.cancel();return providerError(response.status);}
  await response.body?.cancel();
  if(op==="test")return json({verified:true});
  const result=await rpc(user.id,"save",signal,key);
  return json({verified:true,mode:result.mode,last4:result.last4});
 }catch{return error("Не удалось выполнить операцию. Повторите запрос.",502);}
});
