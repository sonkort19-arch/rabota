"use strict";
// Build the static Vercel output from the same entry points used by local tests.
// Preserve classic-script globals and the inline, async and defer execution boundaries.
const fs = require("node:fs");
const path = require("node:path");
const {createHash} = require("node:crypto");
const {validateCompany, PRIMARY_ORIGIN, PRIMARY_REF, PRIMARY_PUBLISHABLE_KEY} = require("./company-config.cjs");
const root = path.join(__dirname, "..");

function deployment(env) {
  const {RABOTA_COMPANY_ORIGIN:origin, RABOTA_COMPANY_SUPABASE_URL:url,
    RABOTA_COMPANY_PUBLISHABLE_KEY:publishableKey, RABOTA_PUSH_VAPID_PUBLIC_KEY:pushKey} = env;
  const configured = [origin,url,publishableKey].some(value => value !== undefined);
  const project = env.VERCEL_PROJECT_PRODUCTION_URL;
  const primary = project && "https://"+project === PRIMARY_ORIGIN;
  if (configured) {
    validateCompany({origin,url,publishableKey});
    if (primary || env.RABOTA_COMPANY_POOL || env.RABOTA_PLATFORM_ADMIN_ID)
      throw Error("Cannot build a company on the operator project");
    if (pushKey !== undefined && (!/^[\w-]{87}$/.test(pushKey) || Buffer.from(pushKey,"base64url")[0] !== 4))
      throw Error("Invalid company VAPID public key");
  }
  // Never publish a production build of a separate project with the defaults.
  if (env.VERCEL_ENV === "production" && !primary && !configured)
    throw Error("Missing company configuration");
  // All company previews and isolated QA branches must work offline with intercepted traffic.
  const isolated = ["codex/settlements-access","codex/raul-workspace","codex/order-portraits","codex/portrait-day-cache",
    "codex/simple-payments","codex/payroll-opening-reconciliation","codex/earnings-and-settlements","codex/remove-ai-20261228",
    "codex/mobile-payment-badge","codex/mobile-dock-motion","codex/mobile-dock-tuning","codex/company-workspaces"];
  if (env.VERCEL_ENV === "preview" && (configured || (project && !primary) || isolated.includes(env.VERCEL_GIT_COMMIT_REF)))
    return {origin:"https://rabota-qa.invalid",url:"https://rabota-qa.invalid",ref:"rabota-qa",
      publishableKey:"synthetic-preview-only",pushKey:"",preview:true,companyPreview:configured || Boolean(project && !primary)};
  if (!configured) return null;
  return {origin,url,publishableKey,ref:new URL(url).hostname.split(".")[0],pushKey:pushKey || ""};
}

// Only change built-in copy. Do not rewrite names used for assignment checks,
// user templates, stored records or the internal order used to test isRaul().
const companyLabels = [
  ["Развитие MOBA","Развитие компании"],
  ["MOBA — тест WhatsApp","Проверка WhatsApp"],
  ["системы отопления MOBA.","системы отопления."],
  ["системы отопления в МоБаТеК.","системы отопления."],
  ["Спасибо, что выбрали MOBA!","Спасибо, что выбрали нас!"],
  // The review link is inserted immediately before this same signature.
  ["С уважением, команда MOBA.","С уважением, команда мастеров."],
  ["С уважением, МоБаТеК","С уважением, команда мастеров."],
  ["Быстрый фильтр статусов как у Рауля","Быстрый фильтр статусов"],
  ['id="rdProfileInitial" aria-hidden="true">Р<','id="rdProfileInitial" aria-hidden="true">С<'],
  ['id="rdProfileName">Рауль<','id="rdProfileName">Сотрудник<'],
  ['value="Рауль"','value="Мастер"'],
  ['master:"Рауль",address:"Владикавказ"','master:"Мастер",address:"Владикавказ"'],
  ['"settings-tools-title","Рауль"','"settings-tools-title","Мастер"'],
  ['employeeName||"Рауль"','employeeName||"Мастер"'],
  ['payroll.masterName||"Рауль"','payroll.masterName||"Мастер"'],
  ['wallet?"Рауль"','wallet?"Мастер"'],
  ['value="master">Рауль<','value="master">Мастер<'],
  ['master:"Рауль"}','master:"Мастер"}'],
  ['moneyLine(container,"Рауль"','moneyLine(container,"Мастер"'],
  ["Компания → Рауль","Компания → мастер"],
  ["Рауль → компания","Мастер → компания"],
  [" · Рауль "," · Мастер "],
  ["получил Рауль","получил мастер"],
  ["Получатель: Рауль","Получатель: мастер"],
  ["Проверь, что это номер РАУЛЯ.","Проверьте номер мастера."],
  ["Исполнитель указан как Рауль, но привязка мастера в базе не подтверждена.",
    "Назначение мастера в базе не подтверждено."],
  ["Этот заказ не указан за Раулем.","Этот заказ не назначен выбранному мастеру."],
  ["Этот заказ не отмечен за Раулем.","Этот заказ не назначен выбранному мастеру."],
  ["Отправить можно только заказ, отмеченный за Раулем.","Можно отправить только заказы выбранного мастера."],
  ["Сверка с Раулем","Сверка с мастером"],
  ["Раулю в WhatsApp","Мастеру в WhatsApp"],
  ...["Сообщения","сообщения","отправьте","К возврату","должны","должна","Передача","Передал","Передано"]
    .map(label=>[label+" Раулю",label+" мастеру"]),
  ...["Касса","кассой","кассу","кассы","кассе","от","у","У","счёт","Работа","Доля","пользу",
    "Расписание","расписание","записи","WhatsApp"].map(label=>[label+" Рауля",label+" мастера"])
];
function companyCopy(source) {
  if (!/Раул|РАУЛ|MOBA|МоБаТеК/.test(source)) return source;
  for (const [label,replacement] of companyLabels) source = source.replaceAll(label,replacement);
  return source;
}

// Configure standalone files first. The bundles and their immutable URLs must
// be derived from those same bytes, including employee redirects and backups.
function configureFiles(output, target) {
  for (const file of fs.readdirSync(output,{recursive:true})) {
    if (!/\.(?:css|html|js|webmanifest)$/.test(file)) continue;
    const filename = path.join(output,file);
    const original = fs.readFileSync(filename,"utf8");
    if (file === "index.html" && (!original.includes('const COMPANY_ORIGIN = "";') ||
        !original.includes('const SUPABASE_KEY = "'+PRIMARY_PUBLISHABLE_KEY+'";') ||
        !original.includes('const SUPABASE_URL = "https://'+PRIMARY_REF+'.supabase.co";') ||
        !/const PUSH_PUBLIC_KEY = "[\w-]+";/.test(original) || (target.pushKey && original.includes(target.pushKey))))
      throw Error("Unexpected company shell configuration");
    const configured = (target.preview && !target.companyPreview ? original : companyCopy(original))
      .replace('const COMPANY_ORIGIN = "";','const COMPANY_ORIGIN = "'+(target.preview?"":target.origin)+'";')
      .replace(/const PUSH_PUBLIC_KEY = "[\w-]+";/,'const PUSH_PUBLIC_KEY = "'+target.pushKey+'";')
      .replaceAll("https://"+PRIMARY_REF+".supabase.co",target.url)
      .replaceAll(PRIMARY_REF,target.ref)
      .replaceAll(PRIMARY_PUBLISHABLE_KEY,target.publishableKey)
      .replaceAll(PRIMARY_ORIGIN,target.origin)
      .replace('src="/icons/mobatek-profile-20261206.webp"',"hidden");
    if (configured !== original) fs.writeFileSync(filename,configured);
  }
}

function prepareFiles(output, env = process.env) {
  const target = deployment(env);
  fs.mkdirSync(output, {recursive:true});
  // Keep old URLs reachable for standalone pages and previously opened documents.
  for (const file of fs.readdirSync(root)) {
    if (/\.(?:css|html|js|webmanifest)$/.test(file) || ["icons","modules"].includes(file)) {
      fs.cpSync(path.join(root,file),path.join(output,file),{
        recursive:true,filter:source => !target || path.basename(source) !== "mobatek-profile-20261206.webp"
      });
    }
  }
  if (target) configureFiles(output,target);
}

function build(output, env = process.env) {
  prepareFiles(output,env);
  const {transformSync} = require("esbuild");
  let html = fs.readFileSync(path.join(output,"index.html"),"utf8");
  function pack(name, ext, tags) {
    const sources = [...tags.matchAll(/(?:src|href)="\/(?:modules\/)?[\w-]+\.(?:css|js)\?v=[^"]+"/g)]
      .map(([tag]) => tag.split('"')[1].split("?")[0]);
    if (!sources.length || sources.length !== tags.match(/<(?:link|script) /g).length)
      throw Error("Unexpected tags in "+name);
    const parts = sources.map(file => fs.readFileSync(path.join(output,file),"utf8"));
    const input = parts.join(ext==="js"?"\n;\n":"\n");
    if (ext==="css" && /@(?:import|charset|namespace)\b/i.test(input))
      throw Error("Cannot concatenate CSS at-rules");
    // Keep CSS source order, selectors and the cascade intact.
    const result = transformSync(input,{
      sourcefile:name+"."+ext, loader:ext, minifyWhitespace:true, minifyIdentifiers:ext==="js", charset:"utf8"
    });
    if (result.warnings.length) throw Error(JSON.stringify(result.warnings));
    const body = result.code;
    const hash = createHash("sha256").update(body).digest("hex").slice(0,20);
    const filename = "crm-"+name+"-"+hash+"."+ext;
    fs.writeFileSync(path.join(output,filename),body);
    // Installed workers also use the v parameter to recognize versioned assets.
    return "/"+filename+"?v="+hash;
  }

  html = html.replace(/<script src="\/(app-viewport|pwa-runtime)\.js\?v=[^"]+" (async|defer)><\/script>/g,
    (tag, name, mode) => '<script src="'+pack(name.replace("-",""),"js",tag)+'" '+mode+'></script>');
  let styles = 0;
  html = html.replace(/(?:<link rel="stylesheet" href="[^"]+">\s*)+/g,tags =>
    '<link rel="stylesheet" data-crm-style href="'+pack("style"+ ++styles,"css",tags)+'">\n  ');
  let core, workspace;
  html = html.replace(/(?:<script src="[^"]+"><\/script>\s*)+/g,tags => {
    core = pack("core","js",tags);
    return '<script src="'+core+'"></script>\n  ';
  });
  // Only consecutive deferred scripts are combined. Keep the viewport, async
  // service worker registration and late payment views independent of boot.
  html = html.replace(/(?:<script src="[^"]+" defer><\/script>\s*){2,}/g,tags => {
    const split = tags.indexOf('<script src="/finance-payroll.js?');
    if (split<0 || !tags.slice(0,split).includes('/app-start.js?')) throw Error("Unexpected boot order");
    workspace = pack("workspace","js",tags.slice(0,split));
    const finance = pack("finance","js",tags.slice(split));
    return '<script src="'+finance+'" defer fetchpriority="low"></script>\n';
  });
  // A failed preload can survive a WebKit reload. Discover the workspace in
  // the head with defer instead. The blocking core stays after recovery UI.
  html = html.replace(/<link rel="preload" as="script" href="\/staff-invite\.js[^"]+">\s*/, "");
  html = html.replace("</head>", '  <script src="'+workspace+'" defer></script>\n</head>');
  if (!core || !workspace || styles!==3 || (html.match(/<script src="/g)||[]).length!==5) throw Error("Unexpected shell structure");
  fs.writeFileSync(path.join(output,"index.html"),html);
}
if(require.main===module){
  // A repeated build must not publish removed pages or obsolete bundles.
  const output=path.join(root,"dist");
  fs.rmSync(output,{recursive:true,force:true});
  build(output);
}
module.exports=build;
module.exports.deployment=deployment;
module.exports.prepareFiles=prepareFiles;
