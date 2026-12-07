"use strict";
const openAiModel=()=>process.env.OPENAI_MODEL||"gpt-5-mini";
const validKey=value=>typeof value==="string"&&value.length>=20&&value.length<=512&&/^sk-[A-Za-z0-9_-]+$/.test(value);
async function callConnectionEdge(authorization,body,signal){
 const url=process.env.SUPABASE_URL||"https://yedzfmibceboncrytbqz.supabase.co";
 const apikey=process.env.SUPABASE_PUBLISHABLE_KEY||"sb_publishable_tSqbw3aeAgxYUzHhQurCuw_yDze4ZNn";
 return fetch(url+"/functions/v1/rabota-openai",{method:"POST",
  headers:{apikey,Authorization:authorization,"Content-Type":"application/json"},
  body:JSON.stringify(body),signal});
}
function providerError(status){
 if(status===401)return "Ключ OpenAI недействителен.";
 if(status===429)return "Лимит или баланс OpenAI API исчерпан. Проверьте Billing.";
 if(status===403||status===404)return "Нет доступа к выбранной модели OpenAI.";
 return "Не удалось проверить подключение. Повторите запрос.";
}
module.exports={openAiModel,validKey,callConnectionEdge,providerError};
