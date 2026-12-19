"use strict";

// Visual regression against the real workspace CSS and viewport controller.
// Set PROSPECT_SCREEN_DIR to retain screenshots of the synthetic cards.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {fixture}=require("./module-navigation-browser.cjs");
const engine=process.env.TEST_BROWSER||"chromium";
const root=path.resolve(__dirname,"..",process.argv.includes("--built")?"dist":".");
const output=process.env.PROSPECT_SCREEN_DIR;
const staff=[{id:"fixture-owner",name:"Татьяна"},{id:"fixture-manager",name:"Алексей"}];
const first={id:"test-1",inquiry_id:"i1",version:1,phone:"79000000011",source:"avito",name:"Анна",
  status:"active",mode:"call",created_by:staff[1].id,employee_name:staff[1].name,
  created_at:"2026-12-17T10:00:00Z",last_contact:"2026-12-18T07:30:00Z",next_date:"2026-12-18",next_time:"16:30",
  attempts:1,comment:"Обсудит дату промывки с семьёй",due:true,overdue:true};
const cards=[first,
  {...first,id:"test-2",name:"Игорь",source:"yandex",phone:"79000000012",next_date:"2026-12-19",next_time:"11:00",
    comment:"Удобно в выходные",employee_name:staff[0].name,attempts:0,overdue:false},
  {...first,id:"test-3",name:"",source:"2gis",phone:"79000000013",mode:"whatsapp",next_date:"2026-12-19",
    next_time:"13:00",attempts:0,comment:"Ждём ответ по стоимости",overdue:false},
  {...first,id:"test-4",name:"Ирина",source:"recommendation",phone:"79000000014",next_date:"2026-12-19",next_time:null,
    attempts:0,comment:"",overdue:false,employee_name:staff[0].name,locked_by:staff[1].id,locked_name:staff[1].name},
  {...first,id:"test-5",name:"Мария "+"Зелёная".repeat(10),phone:"79000000015",source:"telegram",comment:"Х".repeat(100),
    next_date:"2026-12-19",next_time:null,attempts:4,overdue:false},
];
const history=[
  {action:"missed",actor_name:staff[1].name,created_at:"2026-12-18T07:30:00Z",
    previous_date:"2026-12-18",previous_time:"10:30",next_date:first.next_date,next_time:first.next_time},
  {action:"create",actor_name:staff[1].name,created_at:first.created_at,next_date:first.next_date,
    next_time:"10:30",source:"avito",comment:first.comment},
];
async function run(browser){
  const f=await fixture(browser,root,390,"owner",{height:844,standalone:true});
  const {page}=f;
  page.setDefaultNavigationTimeout(30000);
  page.setDefaultTimeout(25000);
  await page.clock.setFixedTime(new Date("2026-12-19T07:00:00Z"));
  await page.route("**/rpc/rabota_prospect_read*",route=>{
    const req=route.request();
    const q=req.method()==="POST"?req.postDataJSON().p_query:JSON.parse(new URL(req.url()).searchParams.get("p_query"));
    const json=q.action==="detail"?{item:first,history}:q.action==="lookup"?{item:null}:
      {staff,count:cards.length,items:cards,pending:null,more:false};
    return route.fulfill({json});
  });
  async function check(width,name){
    const issues=await page.evaluate(()=>{
      const invalid=[];
      for(const node of document.querySelectorAll(
        "#rdProspects,.pc-card,.pc-tabs button,.pc-tools,.pc-open,.pc-identity,.pc-comments,.pc-state,.pc-sheet,.pc-sheet form,.pc-log,dialog .pc-field,dialog button")){
        if(!node.getClientRects().length)continue;
        const rect=node.getBoundingClientRect();
        if(rect.x<0||rect.right>innerWidth+1||node.scrollWidth>node.clientWidth+1)
          invalid.push([node.className||node.tagName,rect.x,rect.right,node.clientWidth,node.scrollWidth]);
      }
      for(const node of document.querySelectorAll(".pc-contacts button,.pc-tabs button")){
        if(!node.getClientRects().length)continue;
        const rect=node.getBoundingClientRect();
        if(rect.width<44||rect.height<44)invalid.push([node.className,rect.width,rect.height]);
      }
      return invalid;
    });
    assert.deepEqual(issues,[],width+" "+name+" "+JSON.stringify(issues));
    if(output&&width===390){
      fs.mkdirSync(output,{recursive:true});
      await page.screenshot({path:path.join(output,"prospects-"+name+"-"+engine+".png"),scale:"css"});
    }
  }
  try{
    await page.goto("https://crm.test/");
    await page.locator('#rdMobileNav [data-page="prospects"]').click();
    await page.locator(".pc-card").last().waitFor();
    for(const width of [360,375,390,393,414,430]){
      await page.setViewportSize({width,height:844});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.locator("#appScreen").evaluate(el=>el.scrollTop=0);
      await check(width,"queue");
      await page.locator(".pc-open").first().click();
      await page.locator(".pc-log").waitFor();
      await check(width,"history");
      const modal=page.locator("dialog.pc-sheet");
      await modal.locator(".pc-close").click();
      await page.locator(".pc-add").click();
      await modal.locator("input[name=name]").fill("Сергей");
      await modal.locator("input[type=tel]").fill("+7 900 000-00-16");
      await modal.locator("select").selectOption("yandex");
      await modal.getByRole("button",{name:"Завтра",exact:true}).click();
      await modal.locator("input[type=time]").fill("14:30");
      await modal.locator("textarea").fill("Согласовать удобную дату");
      await modal.locator("textarea").blur();
      await check(width,"form");
      await modal.locator(".pc-close").click();
      const last=page.locator(".pc-card").last();
      await last.evaluate(el=>el.scrollIntoView({block:"end"}));
      await page.locator("#appScreen").evaluate(el=>el.scrollTop=el.scrollHeight);
      const bottom=await last.evaluate(el=>el.getBoundingClientRect().bottom);
      const dock=await page.locator("#rdMobileNav").boundingBox();
      assert.ok(bottom<=dock.y+1,"the last card must clear the dock at "+width);
    }
    assert.deepEqual(f.writes,[]);
  }finally{await f.close();}
}
(async()=>{
  const browser=await require("playwright")[engine].launch({executablePath:process.env.TEST_BROWSER_PATH});
  try{await run(browser);console.log("PASS",engine,"prospect queue, detail and form at six mobile widths");}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
