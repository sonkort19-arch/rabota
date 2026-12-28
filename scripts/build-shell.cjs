"use strict";
// Build the static Vercel output from the same entry points used by local tests.
// Preserve classic-script globals and the inline, async and defer execution boundaries.
const fs = require("node:fs");
const path = require("node:path");
const {createHash} = require("node:crypto");
const {transformSync} = require("esbuild");
const root = path.join(__dirname, "..");

function build(output) {
  fs.mkdirSync(output, {recursive:true});
  // Keep old URLs reachable for standalone pages and previously opened documents.
  for (const file of fs.readdirSync(root)) {
    if (/\.(?:css|html|js|webmanifest)$/.test(file) || ["icons","modules"].includes(file)) {
      fs.cpSync(path.join(root,file),path.join(output,file),{recursive:true});
    }
  }
  let html = fs.readFileSync(path.join(root,"index.html"),"utf8");
  function pack(name, ext, tags) {
    const sources = [...tags.matchAll(/(?:src|href)="\/(?:modules\/)?[\w-]+\.(?:css|js)\?v=[^"]+"/g)]
      .map(([tag]) => tag.split('"')[1].split("?")[0]);
    if (!sources.length || sources.length !== tags.match(/<(?:link|script) /g).length)
      throw Error("Unexpected tags in "+name);
    const parts = sources.map(file => fs.readFileSync(path.join(root,file),"utf8"));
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
  // This branch's Vercel Preview may be used only with intercepted QA traffic.
  // Never send a real credential, change or Push registration to the shared project.
  if(process.env.VERCEL_ENV==="preview"&&["codex/settlements-access","codex/raul-workspace","codex/order-portraits","codex/portrait-day-cache","codex/simple-payments","codex/payroll-opening-reconciliation","codex/earnings-and-settlements","codex/remove-ai-20261228","codex/mobile-payment-badge","codex/mobile-dock-motion","codex/mobile-dock-tuning"].includes(process.env.VERCEL_GIT_COMMIT_REF)){
    const isolate=source=>source.replaceAll("https://yedzfmibceboncrytbqz.supabase.co","https://rabota-qa.invalid")
      .replace(/sb_publishable_[a-zA-Z0-9_-]+/g,"synthetic-preview-only");
    html=isolate(html);
  }
  fs.writeFileSync(path.join(output,"index.html"),html);
}
if(require.main===module){
  // A repeated build must not publish removed pages or obsolete bundles.
  const output=path.join(root,"dist");
  fs.rmSync(output,{recursive:true,force:true});
  build(output);
}
module.exports=build;
