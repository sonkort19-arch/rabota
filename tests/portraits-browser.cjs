"use strict";

// Real shell + synthetic pixels. The fixture intercepts all HTTP and disables service workers.
const assert=require("node:assert/strict");
const path=require("node:path");
const {randomUUID,createHash}=require("node:crypto");
const {chromium,webkit}=require("playwright");
const {fixture}=require("./module-navigation-browser.cjs");
const root=path.resolve(__dirname,".."),engine=process.env.TEST_BROWSER||"chromium";
const origin="https://crm.test/",stamp="2032-05-10T08:00:00Z";
const ids={owner:randomUUID(),master:randomUUID(),manager:randomUUID()};
const employee={id:ids.manager,user_id:ids.manager,role:"manager",kind:"member",status:"active",
  active:true,revision:1,activated_at:stamp,full_name:"Учебный менеджер",email:"staff@example.invalid"};
const bookings=[ids.manager,ids.owner,null,ids.master,ids.owner,ids.owner].map((author,i)=>({
  id:randomUUID(),created_by:author,order_number:121+i,name:"Учебный заказ "+(i+1),
  appointment_date:i<3?stamp.slice(0,10):"2032-05-11",appointment_time:(12+2*(i%3))+":00:00",address:"Дом "+(i+1),
  assigned_user_id:ids.master,master:"Учебный мастер",status:"Записан",price:4000,radiators:2,
  created_at:stamp,updated_at:stamp
}));

async function run(browser,role,width){
  const scenario=await fixture(browser,root,width,role,{height:844,standalone:true,masterId:ids.master});
  const {page}=scenario,actor=ids[role],master=role==="master";
  // WebKit also sends local object URLs through the fixture's network interceptor.
  await page.route(/^blob:https:\/\/crm\.test\//,route=>route.continue());
  const rpc=(key,handle)=>page.route(new RegExp("/rest/v1/rpc/rabota_"+key+"(?:\\?|$)"),r=>{
    const req=r.request();
    assert.equal(req.method(),"POST");
    return handle(r,req.postDataJSON());
  });
  const reply=(key,data)=>page.route(new RegExp("/"+key+"(?:\\?|$)"),r=>r.fulfill({json:data}));
  const avatar=page.locator("#rdProfileTrigger img.rd-personal-avatar");
  const selector=i=>'#orders [data-portrait-order="'+bookings[i].id+'"]';
  const card=i=>page.locator(selector(i)+'.has-order-portrait');
  const dialog=page.locator("dialog.rd-portrait-editor");
  const button=name=>dialog.getByRole("button",{name,exact:true});
  async function editSelf(){
    await page.locator("#rdProfileTrigger").click();
    await page.locator("#rdProfileMenu .rd-portrait-button").click();
    await dialog.waitFor();
  }
  async function logout(){
    await page.locator("#rdProfileTrigger").click();
    await page.locator("#logoutBtn").click();
    await page.locator("#loginScreen").waitFor();
    assert.equal(await page.locator("img.rd-personal-avatar,.has-order-portrait,dialog.rd-portrait-editor").count(),0);
    assert.equal(await page.evaluate(()=>window.activePortraits.size),0,"Logout releases cached images from other days");
    assert.ok(await page.evaluate(()=>!Object.values(localStorage).concat(Object.values(sessionStorage))
      .some(value=>value.includes("image/jpeg")||value.includes("/9j/"))));
  }
  try{
    await page.addInitScript(()=>{
      window.activePortraits=new Set();
      const create=URL.createObjectURL,revoke=URL.revokeObjectURL;
      URL.createObjectURL=function(blob){
        const url=create.call(URL,blob);
        if(blob.type==="image/jpeg")window.activePortraits.add(url);
        return url;
      };
      URL.revokeObjectURL=function(url){
        window.activePortraits.delete(url);
        return revoke.call(URL,url);
      };
    });
    await page.clock.setFixedTime(new Date(stamp));
    const [pixels,otherPixels]=await page.evaluate(()=>{
      const canvas=document.createElement("canvas");
      canvas.width=500;canvas.height=720;
      const ctx=canvas.getContext("2d");
      ctx.fillStyle="#4266be";ctx.fillRect(0,0,500,720);
      ctx.fillStyle="#fa8733";ctx.fillRect(90,330,200,110);
      const jpeg=()=>canvas.toDataURL("image/jpeg").split(",")[1];
      const first=jpeg();
      ctx.fillStyle="#357858";ctx.fillRect(0,0,500,720);
      return [first,jpeg()];
    });
    const ownerToken=randomUUID(),masterToken=randomUUID(),otherBanner=randomUUID(),writes=[],reads=[];
    let saved=null,version=null,avatarToken,bannerToken,lost,hold;
    await reply("auth/v1/logout",{});
    await reply("auth/v1/user",{id:actor,email:role+"@example.invalid"});
    await reply("rest/v1/rabota_members",[{user_id:actor,role,active:true,access_api:1,master_name:master?bookings[0].master:null}]);
    await reply("rpc/rabota_access_v1",{user_id:actor,role,revision:1,portrait_api:1,rights:{
      "orders.enabled":true,"orders.full":true,"orders.scope":master?"assigned":"all",
      "calendar.enabled":true,"settings.enabled":true
    }});
    await reply("rpc/rabota_wallet_v1",{count:0,balance:0});
    await reply("rest/v1/rabota_orders",bookings);
    await reply("rpc/rabota_staff_list",[employee]);
    await reply("rpc/rabota_staff_detail",{member:employee,audit:[],open_orders:[],stats:{assigned:0,open:0,completed:0}});
    await rpc("portraits_v1",async(r,{p_orders,p_known})=>{
      assert.ok(p_orders.length<=150);
      if(hold)await hold;
      const avatar=master?masterToken:actor===ids.manager&&saved?avatarToken:null,orders={},photos={};
      const include=(id,key,data)=>{
        if(id&&!p_known.includes(id))photos[id]={[key]:data};
      };
      include(avatar,"avatar",master?pixels:saved?.avatar);
      for(const id of p_orders){
        const index=bookings.findIndex(b=>b.id===id);
        assert.ok(index>=0);
        if(index===1||index===4){orders[id]=ownerToken;include(ownerToken,"banner",pixels);}
        if(index===3){orders[id]=otherBanner;include(otherBanner,"banner",otherPixels);}
        // The server intentionally withholds a banner for booking 5 despite a known creator.
        if(index===0&&saved){orders[id]=bannerToken;include(bannerToken,"banner",saved.banner);}
      }
      return r.fulfill({json:{avatar,orders,photos}});
    });
    await rpc("portrait_edit_v1",(r,{p_member})=>{
      reads.push(p_member);
      return r.fulfill({json:{version,source:saved?.source??null,crop:saved?.crop??null}});
    });
    await rpc("portrait_save_v1",(r,p)=>{
      assert.equal(p.p_member,ids.manager);
      const fingerprint=createHash("sha256").update(JSON.stringify(p)).digest("hex");
      if(lost){
        assert.equal(fingerprint,lost,"The retry must keep its request id and crops");
        lost=null;
        return r.fulfill({json:{ok:true,version}});
      }
      assert.equal(p.p_version,version);
      assert.match(p.p_request_id,/^[0-9a-f-]{36}$/i);
      writes.push(p.p_request_id);
      saved=p.p_photo;
      avatarToken=randomUUID();bannerToken=randomUUID();version=randomUUID();
      if(role==="manager"&&writes.length===1){
        lost=fingerprint;
        return r.abort("connectionreset");
      }
      return r.fulfill({json:{ok:true,version}});
    });
    await page.goto(origin+"?view=orders");
    await card(1).waitFor();
    assert.ok(await card(1).evaluate(node=>getComputedStyle(node,"::before").backgroundImage.includes("blob:")));
    assert.equal(await card(2).count(),0,"No photo for an unattributed order");
    assert.equal(await card(0).count(),0);
    if(master)await avatar.waitFor();
    else assert.equal(await avatar.isVisible(),false);
    if(role==="manager"){
      // Wait for the adjacent day to warm, then prevent any further photo
      // response from helping navigation. Do not wait for a photo class.
      await page.waitForFunction(()=>window.activePortraits.size===2,null,{timeout:4000});
      const background=i=>page.locator(selector(i)).evaluate(node=>getComputedStyle(node,"::before").backgroundImage);
      const owner=await background(1);
      assert.match(owner,/blob:/);
      let release;
      hold=new Promise(resolve=>{release=resolve;});
      try{
        await page.locator('#weekDays .day[data-date="2032-05-11"]').click();
        const other=await background(3);
        assert.match(other,/blob:/,"New day must render before another RPC returns");
        assert.notEqual(other,owner);
        assert.equal(await background(4),owner);
        assert.equal(await background(5),"none","A denied order must not inherit another order's background");
        await page.locator('#weekDays .day[data-date="2032-05-10"]').click();
        assert.equal(await background(1),owner,"Returning to a day must reuse the original image");
        await page.locator('#weekDays .day[data-date="2032-05-11"]').click();
        assert.equal(await background(3),other,"An author absent on the previous day stays cached");
      }finally{hold=null;release();}
    }
    await page.locator('[data-ow-mode="all"]').click();
    await card(1).waitFor();
    assert.equal(await card(2).count(),0);
    if(role==="owner"){
      await page.goto(origin+"?view=settings");
      await page.locator('#rdSettings [data-settings-page="staff"]').click();
      await page.locator('[data-settings-member="'+ids.manager+'"]').click();
      await page.locator(".staff-overview .rd-portrait-button").click();
    }else await editSelf();
    await button("Выбрать фото").waitFor();
    assert.deepEqual(reads,[master?actor:ids.manager]);
    if(master){
      await button("Закрыть").click();
      await logout();
      return;
    }
    await dialog.locator('input[type="file"]').setInputFiles({
      name:"pattern.jpg",mimeType:"image/jpeg",buffer:Buffer.from(pixels,"base64")
    });
    const zoom=async (name,value)=>{
      const range=dialog.locator(".rpe-"+name+"-zoom");
      await range.waitFor();
      await range.evaluate((el,n)=>{el.value=n;el.dispatchEvent(new Event("input",{bubbles:true}));},value);
    };
    await zoom("avatar",2);
    await zoom("banner",1.6);
    await dialog.locator("canvas.rpe-banner").press("ArrowLeft");
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1));
    await button("Сохранить").click();
    if(role==="manager"){
      await dialog.locator(".rpe-error").waitFor();
      assert.equal(await avatar.isVisible(),false);
      assert.equal(await card(0).count(),0);
      await button("Сохранить").click();
    }
    await dialog.waitFor({state:"detached"});
    assert.equal(writes.length,1);
    assert.equal(saved.crop.avatar.zoom,2);
    assert.equal(saved.crop.banner.zoom,1.6);
    assert.ok(saved.crop.banner.x>saved.crop.avatar.x);
    assert.notEqual(saved.banner,saved.avatar);
    for(const key of ["avatar","banner","source"])assert.ok(saved[key].startsWith("/9j/"));
    if(role==="owner"){
      assert.equal(await avatar.isVisible(),false,"Editing a colleague must not replace the owner's avatar");
      return;
    }
    await avatar.waitFor();
    await card(0).waitFor();
    await card(1).waitFor();
    assert.ok(await avatar.evaluate(img=>img.decode().then(()=>img.naturalWidth===192)));
    assert.equal(await card(2).count(),0);
    await editSelf();
    await button("Заменить фото").waitFor();
    assert.equal(await dialog.locator(".rpe-avatar-zoom").inputValue(),"2");
    assert.equal(await dialog.locator(".rpe-banner-zoom").inputValue(),"1.6");
    await button("Удалить фото").click();
    assert.equal(writes.length,1);
    await button("Удалить").click();
    await dialog.waitFor({state:"detached"});
    assert.equal(new Set(writes).size,2);
    assert.equal(saved,null);
    await avatar.waitFor({state:"hidden"});
    await card(0).waitFor({state:"hidden"});
    await card(1).waitFor();
    await logout();
  }finally{await scenario.close();}
}
(async()=>{
  const browser=await ({chromium,webkit})[engine].launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try{
    for(const [role,width] of [["manager",360],["master",390],["owner",430]])await run(browser,role,width);
    console.log("PASS",engine,"private avatars, cached order backgrounds across days, separate crops, removal, logout and staff editing");
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
