const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const start = html.indexOf('<section id="startupScreen"');
const end = html.indexOf("</section>", start);
const splash = start >= 0 && end > start ? html.slice(start, end + "</section>".length) : "";
const scheduleControls=/<div class="rd-startup-schedule" id="startupSchedule" hidden>[\s\S]*?<\/div>/;
const bootstrapControls=/<div class="rd-startup-schedule" id="bootstrapRecovery" hidden>[\s\S]*?<\/div>/;
const normalSplash=splash.replace(scheduleControls,"").replace(bootstrapControls,"");

test("startup screen contains the logo only, without captions or progress bar", () => {
  assert.ok(splash, "startupScreen must remain present");
  assert.equal((splash.match(/<svg\b/g)||[]).length,1,"one in-app logo");
  assert.ok(splash.includes('<svg class="rd-startup-radiator"'));
  assert.ok(splash.includes('class="rd-startup-droplet"'));
  assert.ok(splash.includes('class="rd-startup-flow"'));
  for (const tag of ["<h1", "<h2", "<p>", "<p ", "<span", "<button", "<img"]) {
    assert.ok(!normalSplash.includes(tag), "unexpected text/control element: " + tag);
  }
  assert.equal(normalSplash.replace(/<[^>]*>/g, "").trim(), "");
  assert.match(splash,scheduleControls);
  assert.match(splash,bootstrapControls);
});

test("splash remains accessible and supports reduced motion", () => {
  assert.ok(splash.includes('role="status" aria-label="Загрузка приложения Работа"'));
  assert.ok(html.includes("@media(prefers-reduced-motion:reduce)"));
  assert.ok(html.includes("@keyframes rd-startup-water-flow"));
  assert.ok(html.includes("@keyframes rd-startup-droplet-breathe"));
});

test("login and app transitions continue to hide splash without delay", () => {
  assert.ok(html.includes("function showScreen(which)"));
  assert.ok(html.includes("document.getElementById(id).hidden = (id !== which)"));
  assert.ok(html.includes('showScreen("appScreen")'));
  assert.ok(html.includes('showScreen("loginScreen")'));
});

test("premium splash softly animates halo, water, and droplet without adding visible text",()=>{
  const css=html.match(/\/\* Premium water-flow splash:[\s\S]*?@media\(prefers-reduced-motion:reduce\)[\s\S]*?\n    }/)?.[0]||"";
  assert.ok(css,"premium startup styles are present");
  assert.match(css,/\.rd-startup-content::before/,"ambient halo");
  assert.match(css,/@keyframes rd-startup-halo/);
  assert.match(css,/@keyframes rd-startup-glimmer/);
  assert.match(css,/\.rd-startup-radiator\{[\s\S]*?width:min\(260px,72vw\)/);
  assert.match(css,/\.rd-startup-flow\{[\s\S]*?animation:rd-startup-water-flow 2\.9s linear infinite/);
  assert.match(splash,/class="rd-startup-glint"/);
  assert.match(splash,/pathLength="320"/,"existing water-flow geometry retained");
  assert.match(css,/prefers-reduced-motion:reduce/);
  assert.match(css,/\.rd-startup-flow,\.rd-startup-content::before\{animation:none!important\}/);
  assert.doesNotMatch(normalSplash,/<img|<video|<script|<h1|<p[\s>]/);
});

function decodeOpaqueRgb(png, width, height) {
  const { inflateSync } = require("node:zlib");
  assert.deepEqual([...png.subarray(24, 29)], [8, 2, 0, 0, 0]); // opaque RGB
  let pos = 8;
  const idat = [];
  while (pos + 12 <= png.length) {
    const length = png.readUInt32BE(pos);
    const type = png.toString("ascii", pos + 4, pos + 8);
    if (type === "IDAT") idat.push(png.subarray(pos + 8, pos + 8 + length));
    pos += length + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  assert.equal(raw.length, height * (stride + 1));
  const rgb = Buffer.alloc(height * stride);
  const paeth = (a,b,c) => {
    const p=a+b-c, pa=Math.abs(p-a), pb=Math.abs(p-b), pc=Math.abs(p-c);
    return pa<=pb && pa<=pc ? a : pb<=pc ? b : c;
  };
  for (let y=0;y<height;y++) {
    const row=y*(stride+1), filter=raw[row];
    assert.ok(filter>=0 && filter<=4);
    for (let x=0;x<stride;x++) {
      const k=y*stride+x, a=x>=3?rgb[k-3]:0, b=y?rgb[k-stride]:0, c=y&&x>=3?rgb[k-stride-3]:0;
      const predictor=[0,a,b,Math.floor((a+b)/2),paeth(a,b,c)][filter];
      rgb[k]=(raw[row+1+x]+predictor)&255;
    }
  }
  return rgb;
}

test("iOS launch backgrounds match the theme at every pixel and leave the logo to the app",()=>{
  const sizes=[
    [390,844,1170,2532],
    [393,852,1179,2556],
    [402,874,1206,2622],
    [430,932,1290,2796]
  ];
  const startupLinks=[...html.matchAll(/<link rel="apple-touch-startup-image"[^>]+>/g)];
  assert.equal(startupLinks.length,sizes.length);
  for(const [logicalW,logicalH,w,h] of sizes){
    const pathName="icons/startup/startup-"+w+"x"+h+".png";
    const file=path.join(__dirname,"..",pathName);
    const png=fs.readFileSync(file);
    assert.ok(png.length>1000&&png.length<100000,pathName+" image size");
    assert.deepEqual([...png.subarray(0,8)],[137,80,78,71,13,10,26,10],pathName+" signature");
    assert.equal(png.readUInt32BE(16),w,pathName+" width");
    assert.equal(png.readUInt32BE(20),h,pathName+" height");
    const rgb=decodeOpaqueRgb(png,w,h);
    const background=Buffer.alloc(w*h*3,Buffer.from("fbfcff","hex"));
    assert.ok(rgb.equals(background),pathName+" should be solid #fbfcff without a logo");
    const tag=startupLinks.find(m=>m[0].includes('href="/'+pathName+'?v=plain-1"'))?.[0];
    assert.ok(tag,pathName+" linked");
    assert.ok(tag.includes("device-width: "+logicalW+"px"));
    assert.ok(tag.includes("device-height: "+logicalH+"px"));
    assert.ok(tag.includes("-webkit-device-pixel-ratio: 3"));
    assert.ok(tag.includes("orientation: portrait"));
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,"..","manifest.webmanifest"),"utf8"));
  assert.equal(manifest.background_color,"#fbfcff");
  assert.equal(manifest.theme_color,"#fbfcff");
  assert.match(html,/<meta name="theme-color" content="#fbfcff">/);
  assert.match(html,/function showScreen\(which\)/);
  assert.match(html,/document\.getElementById\(id\)\.hidden = \(id !== which\)/);
});

test("Android native launch icons use the exact splash background and a safe maskable logo", () => {
  const root = path.join(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.id, "/");
  assert.equal(manifest.start_url, "/");
  const expected = [[192, "any"], [512, "any"], [512, "maskable"]];
  assert.equal(manifest.icons.length, expected.length);
  for (const [size, purpose] of expected) {
    const icon = manifest.icons.find(i => i.sizes === size + "x" + size && i.purpose === purpose);
    assert.ok(icon, purpose + " " + size);
    assert.equal(icon.type, "image/png");
    assert.match(icon.src, /^\/icons\/rabota-android-.*-v1\.png$/);
    const png = fs.readFileSync(path.join(root, icon.src.slice(1)));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    const rgb = decodeOpaqueRgb(png, size, size);
    const bg=Buffer.from(manifest.background_color.slice(1),"hex");
    let colored=0;
    for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
      const p=(y*size+x)*3;
      const isBackground=rgb[p]===bg[0]&&rgb[p+1]===bg[1]&&rgb[p+2]===bg[2];
      if (x===0||y===0||x===size-1||y===size-1) assert.ok(isBackground, "no contrasting edge");
      if (!isBackground) {
        colored++;
        if (purpose==="maskable") assert.ok(Math.hypot(x+.5-size/2,y+.5-size/2)<=size*.4, "logo outside maskable safe zone");
      }
    }
    assert.ok(colored>size*size*.10, "visible logo");
  }
  assert.match(html, /rel="apple-touch-icon" sizes="180x180" href="\/icons\/rabota-soft-blue-180\.png"/);
});

test("Android installed splash matches the native canvas with a stable first frame; the in-app animation remains available on iOS", () => {
  assert.match(html, /dataset\.rdAndroidLaunch = ""/);
  assert.match(html, /android && installed/);
  assert.match(html, /\["standalone", "fullscreen", "minimal-ui"\]/);
  assert.match(html, /html\[data-rd-android-launch\] \.rd-startup\{background:#fbfcff\}/);
  assert.match(html, /html\[data-rd-android-launch\] \.rd-startup-radiator\{\s*width:min\(240px,60vw\);filter:none;animation:none;/);
  assert.match(html, /html\[data-rd-android-launch\] \.rd-startup-track\{\s*stroke:url\(#rd-startup-blue-flow\);stroke-width:6;/);
  assert.match(splash, /class="rd-startup-track"/);
  assert.match(html, /html\[data-rd-android-launch\] \.rd-startup-flow\{opacity:0\}/);
  assert.match(html, /\.rd-startup-radiator\{[\s\S]*?width:min\(260px,72vw\)/);
});

test("bootstrap watchdog and recovery exist before the first blocking external script", () => {
  const script = '<script src="/staff-invite.js?v=20261205-helper-role">';
  const index = html.indexOf(script);
  assert.ok(index > html.indexOf('id="bootstrapRecovery"'));
  assert.ok(index > html.indexOf("const timeout = setTimeout"));
  assert.ok(index < html.indexOf('<script src="/order-notes.js'));
  assert.match(html, /rel="preload" as="script" href="\/staff-invite\.js\?/);
  const externalBlocking = [...html.matchAll(/<script\b[^>]*\bsrc="[^"]+"[^>]*>/g)]
    .filter(([tag]) => !/\b(?:async|defer)\b/.test(tag));
  assert.equal(externalBlocking[0].index, index);
  const boot = fs.readFileSync(path.join(__dirname,"..","app-start.js"), "utf8");
  assert.match(boot, /window\.__rdOrdersWorkspace && window\.__rdStaffInvitation/);
});
