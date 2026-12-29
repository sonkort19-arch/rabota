"use strict";

const assert=require("node:assert/strict");

// Read pixels, not just computed backgroundColor. The selected payment tab
// uses a gradient, and a white label on white can still pass a DOM-only test.
module.exports=async function checkIndicator(page){
  const nav=page.locator("#rdPayments > .py-tabs");
  const url=page.url();
  const boxes=await nav.evaluate(strip=>{
    const rect=strip.getBoundingClientRect();
    return [...strip.children].map(node=>{
      const b=node.getBoundingClientRect();
      return {x:b.x-rect.x,width:b.width};
    });
  });
  const drag=await page.evaluateHandle(()=>{
    const target=document.querySelector(".py-all");
    return async(type,distance)=>{
      const finger={identifier:7,clientX:330-distance,clientY:325,target};
      target.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),
        {touches:type==="touchcancel"?[]:[finger],changedTouches:[finger]}));
      await new Promise(requestAnimationFrame);
    };
  });
  try{
    await drag.evaluate(send=>send("touchstart",0));
    for(const distance of [85,195,299,110]){
      await drag.evaluate((send,x)=>send("touchmove",x),distance);
      const data=await nav.screenshot({scale:"css"});
      const actual=await page.evaluate(async({data,boxes})=>{
        const image=new Image();
        image.src="data:image/png;base64,"+data;
        await image.decode();
        const canvas=document.createElement("canvas");
        canvas.width=image.width;
        canvas.height=image.height;
        const ctx=canvas.getContext("2d");
        ctx.drawImage(image,0,0);
        const pixels=ctx.getImageData(0,0,image.width,image.height).data;
        const blue=[];
        const mid=Math.round(image.height/2);
        for(let x=0;x<image.width;x++){
          // A white letter can cross the edge at mid-height.
          for(let y=mid-10;y<=mid+10;y++){
            const i=4*(y*image.width+x);
            if(pixels[i+2]-pixels[i]>80){blue.push(x);break;}
          }
        }
        const ink=boxes.map(box=>{
          let count=0;
          for(let x=Math.ceil(box.x)+3;x<box.x+box.width-3;x++){
            for(let y=mid-15;y<=mid+15;y++){
              const i=4*(y*image.width+x);
              const inside=x>blue[0]+4&&x<blue.at(-1)-4;
              const outside=x<blue[0]-4||x>blue.at(-1)+4;
              if(inside&&pixels[i]>185||outside&&pixels[i+2]<165)count++;
            }
          }
          return count;
        });
        return {left:blue[0],right:blue.at(-1)+1,ink};
      },{data:data.toString("base64"),boxes});
      const p=distance/390;
      const left=boxes[0].x*(1-p)+boxes[1].x*p;
      const right=left+boxes[0].width*(1-p)+boxes[1].width*p;
      assert.ok(Math.abs(actual.left-left)<2&&Math.abs(actual.right-right)<2,
        JSON.stringify({distance,left,right,actual}));
      assert.ok(actual.ink.every(count=>count>22),"every label retains visible ink on both surfaces "+actual.ink);
      assert.equal(page.url(),url);
    }
    await drag.evaluate(send=>send("touchcancel",110));
    await page.locator("[data-rd-swipe-preview]").waitFor({state:"detached"});
    assert.equal(await nav.locator('[aria-current="page"]').getAttribute("data-payment-tab"),"cash");
    assert.equal(await nav.locator(":scope > *").count(),4);
  }finally{await drag.dispose();}
};
