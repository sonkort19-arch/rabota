"use strict";
// No network, user photos, RPCs or saved files. Use the same synthetic image
// in both engines so that repositioning and replay can be checked locally.
const assert=require("node:assert/strict");
const path=require("node:path");
const engine=process.env.TEST_BROWSER||"chromium";
const local=name=>path.join(__dirname,"..",name);

(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{
    const page=await browser.newPage({viewport:{width:360,height:720},serviceWorkers:"block"});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(5000);
    // WebKit requires a non-opaque origin for local blob: URLs.
    await page.route("**/*",route=>route.request().url()!=="https://crm.test/"?route.abort():route.fulfill({contentType:"text/html",
      body:'<!doctype html><meta charset="UTF-8"><body class="rd"><button id="open">Профиль</button></body>'}));
    await page.route(/^blob:https:\/\/crm\.test\//,route=>route.continue());
    await page.goto("https://crm.test/");
    for(const name of ["ui-theme.css","polished-v2.css","portrait-editor.css"])await page.addStyleTag({path:local(name)});
    await page.addScriptTag({path:local("modules/portrait-editor.js")});
    const png=await page.evaluate(()=>{
      window.record={version:null,source:null};
      window.attempts=[];
      const trigger=document.querySelector("#open");
      trigger.onclick=()=>window.__rdPortraitEditor.open({
        trigger,targetName:"Учебный профиль",load:async()=>window.record,
        save:async (photo,version)=>{
          window.attempts.push({photo,version});
          if(window.attempts.length===1)throw Error("Потеря связи");
          window.record={...photo,version:"next"};
          return {ok:true,version:"next"};
        }
      });
      const canvas=document.createElement("canvas");
      canvas.width=1600;canvas.height=1900;
      const ctx=canvas.getContext("2d"),background=ctx.createLinearGradient(0,0,1600,1900);
      background.addColorStop(0,"#91abff");background.addColorStop(1,"#e5989d");
      ctx.fillStyle=background;ctx.fillRect(0,0,1600,1900);
      ctx.fillStyle="#fec";ctx.beginPath();ctx.arc(800,840,290,0,2*Math.PI);ctx.fill();
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const dialog=page.locator("dialog"),picker=dialog.locator("input[type=file]");
    const click=name=>page.getByRole("button",{name,exact:true}).click();
    const photo={name:"sample.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")};
    await click("Профиль");
    await dialog.getByText("Выбрать фото").waitFor();
    await picker.setInputFiles({...photo,mimeType:"image/svg+xml"});
    await dialog.locator(".rpe-error").waitFor();
    assert(!await dialog.getByText("Сохранить").isVisible());
    await picker.setInputFiles(photo);
    const banner=dialog.locator(".rpe-banner"),avatar=dialog.locator(".rpe-avatar");
    await avatar.waitFor();
    for(const width of [320,360,390,430,1280]){
      await page.setViewportSize({width,height:width===320?480:760});
      assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.clientHeight<=innerHeight));
    }
    const canvasPixels=()=>dialog.locator("canvas").evaluateAll(nodes=>nodes.map(c=>c.toDataURL()));
    const start=await canvasPixels();
    await avatar.press("ArrowRight");
    const shifted=await canvasPixels();
    assert.notEqual(start[0],shifted[0]);
    assert.equal(start[1],shifted[1]);
    const bounds=await banner.boundingBox();
    await page.mouse.move(bounds.x+50,bounds.y+40);
    await page.mouse.down();
    await page.mouse.move(bounds.x+30,bounds.y+20,{steps:4});
    await page.mouse.up();
    const moved=await canvasPixels();
    assert.equal(shifted[0],moved[0]);
    assert.notEqual(shifted[1],moved[1]);
    await dialog.locator(".rpe-banner-zoom").press("ArrowRight");
    const cropped=await canvasPixels();
    await click("Сохранить");
    await dialog.getByText("Потеря связи").waitFor();
    await click("Сохранить");
    await dialog.waitFor({state:"detached"});
    assert(await page.locator("#open").evaluate(el=>el===document.activeElement));
    const result=await page.evaluate(async()=>{
      const {avatar,banner,source,crop}=window.record;
      const outputs=[];
      for(const src of [avatar,banner,source]){
        const img=new Image();
        img.src="data:image/jpeg;base64,"+src;await img.decode();
        outputs.push([img.naturalWidth,img.naturalHeight,atob(src).length]);
      }
      return {outputs,crop,retry:JSON.stringify(window.attempts[0])===JSON.stringify(window.attempts[1])};
    });
    assert.deepEqual(result.outputs.map(a=>a.slice(0,2)),[[192,192],[900,330],[1263,1500]]);
    assert(result.outputs.every((a,i)=>a[2]<=[48,160,400][i]*1024));
    assert.notEqual(result.crop.avatar.zoom,result.crop.banner.zoom);
    assert(result.retry);
    await click("Профиль");
    await banner.waitFor();
    assert.deepEqual(await canvasPixels(),cropped);
    await click("Удалить фото");
    await click("Отмена");
    assert.equal(await page.evaluate(()=>window.attempts.length),2);
    await click("Удалить фото");await click("Удалить");
    assert.deepEqual(await page.evaluate(()=>window.attempts[2]),{version:"next",photo:null});
    await page.evaluate(()=>{
      window.__rdPortraitEditor.open({load:()=>new Promise(resolve=>{window.finish=resolve;})});
      window.__rdPortraitEditor.close();window.finish(window.record);
    });
    assert.equal(await dialog.count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS",engine,"portrait editor, independent crops, JPEG limits, retry, deletion, focus and stale response");
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
