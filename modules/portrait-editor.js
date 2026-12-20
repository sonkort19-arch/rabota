/* Only pixels drawn into local canvases leave the editor. No file names, EXIF,
   editor state or photographs are put into persistent browser storage. */
((root)=>{
  "use strict";
  const prefix="data:image/jpeg;base64,";
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(n,hi));
  const node=(tag,cls,label)=>{
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(label)el.textContent=label;
    return el;
  };
  function button(label,cls,action){
    const el=node("button",cls,label);
    el.type="button";
    el.addEventListener("click",action);
    return el;
  }
  function imageAt(url){
    return new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=()=>reject(Error("Не удалось открыть фото. Попробуйте другое изображение."));
      img.src=url;
    });
  }
  function encode(canvas,kib){
    for(const quality of [.91,.82,.7,.57,.45]){
      const data=canvas.toDataURL("image/jpeg",quality);
      if(data.startsWith(prefix)&&(data.length-prefix.length)*.75<=kib*1024)return data.slice(prefix.length);
    }
    throw Error("Не удалось уменьшить фото. Выберите другое изображение.");
  }
  async function prepare(file){
    if(!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)||file.size>20*1024*1024)
      throw Error("Выберите фотографию до 20 МБ в формате JPG, PNG, WebP или HEIC.");
    const url=URL.createObjectURL(file);
    try{
      const image=await imageAt(url),w=image.naturalWidth,h=image.naturalHeight;
      if(!w||!h||w*h>64000000||Math.max(w,h)>10*Math.min(w,h))
        throw Error("Выберите фото до 64 Мп без панорамы.");
      const canvas=node("canvas"),ratio=Math.min(1,1500/Math.max(w,h));
      canvas.width=Math.round(w*ratio);
      canvas.height=Math.round(h*ratio);
      const ctx=canvas.getContext("2d");
      ctx.fillStyle="#fff";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      return encode(canvas,400);
    }finally{URL.revokeObjectURL(url);}
  }

  // x,y are the normalized source point at the centre of the avatar or in
  // the clear right-hand part of the order. Reopening uses the same geometry.
  function preview(key,title,container,editable){
    const banner=key==="banner",cls="rpe-"+key;
    const box=node("div","rpe-block"),frame=node("div",cls+"-frame"),canvas=node("canvas",cls);
    canvas.width=banner?900:192;
    canvas.height=banner?330:192;
    canvas.tabIndex=0;
    canvas.setAttribute("role","img");
    canvas.setAttribute("aria-label",title+". Перемещайте фотографию стрелками.");
    const ctx=canvas.getContext("2d",{alpha:false});
    const w=canvas.width,h=canvas.height;
    const cx=w*(banner ? .78 : .5),cy=h*(banner ? .38 : .5);
    const maxLeft=banner ? w*.68 : 0,minRight=banner ? w*.87 : w;
    frame.append(canvas);
    if(banner){
      const sample=node("div","rpe-sample");
      sample.setAttribute("aria-hidden","true");
      const heading=node("strong");
      heading.append(node("span",null,"14:30"),"Алексей");
      sample.append(heading,node("span",null,"Примерная улица, 12"),node("span",null,"Мастер · Радиаторы: 6"),
        node("span","rpe-badge","Записан"),node("b",null,"12 000 ₽"));
      frame.append(sample);
    }
    const controls=node("div","rpe-controls"),label=node("div","rpe-row"),value=node("span");
    const zoom=node("input",cls+"-zoom");
    zoom.type="range";zoom.min="1";zoom.max="5";zoom.step="0.01";
    zoom.setAttribute("aria-label","Масштаб · "+title);
    label.append(node("strong",null,title),value);
    controls.append(label,zoom);
    if(banner)controls.insertBefore(frame,zoom);else box.append(frame);
    box.append(controls);container.append(box);

    let image,point,drag,width,height;
    function paint(){
      const ratio=Math.max(w*(banner ? .46 : 1)/image.naturalWidth,h/image.naturalHeight)*point.zoom;
      width=Math.round(image.naturalWidth*ratio);
      height=Math.round(image.naturalHeight*ratio);
      // Narrow portraits can slide out from under the card text. Extend
      // only the outer strip of pixels instead of stretching the portrait.
      const x=clamp(Math.round(cx-point.x*width),minRight-width,maxLeft);
      const y=clamp(Math.round(cy-point.y*height),h-height,0);
      if(banner){
        const iw=image.naturalWidth,ih=image.naturalHeight;
        if(x>0)ctx.drawImage(image,0,0,1,ih,0,y,x,height);
        if(x+width<w)ctx.drawImage(image,iw-1,0,1,ih,x+width,y,w-x-width,height);
      }
      ctx.drawImage(image,x,y,width,height);
      value.textContent=Math.round(point.zoom*100)+"%";
      zoom.setAttribute("aria-valuetext",value.textContent);
    }
    function move(from,dx,dy){
      const l=(cx-maxLeft)/width,r=1-(minRight-cx)/width;
      const t=cy/height,b=1-(h-cy)/height;
      point.x=clamp(clamp(from.x,l,r)-dx/width,l,r);
      point.y=clamp(clamp(from.y,t,b)-dy/height,t,b);
      paint();
    }
    zoom.addEventListener("input",()=>{if(editable()){point.zoom=Number(zoom.value);paint();}});
    canvas.addEventListener("pointerdown",e=>{
      if(!editable()||e.button!==0||!e.isPrimary)return;
      canvas.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,start:{...point}};
    });
    canvas.addEventListener("lostpointercapture",()=>{drag=null;});
    canvas.addEventListener("pointermove",e=>{
      if(!editable()||drag?.id!==e.pointerId)return;
      const rect=canvas.getBoundingClientRect();
      move(drag.start,(e.clientX-drag.x)*canvas.width/rect.width,(e.clientY-drag.y)*canvas.height/rect.height);
    });
    canvas.addEventListener("keydown",e=>{
      if(!editable()||!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
      e.preventDefault();
      const step=h*(e.shiftKey ? .10 : .02);
      move(point,e.key==="ArrowLeft"?-step:e.key==="ArrowRight"?step:0,
        e.key==="ArrowUp"?-step:e.key==="ArrowDown"?step:0);
    });
    return {
      show(next,crop){
        image=next;
        point={x:crop?.x??.5,y:crop?.y??.46,zoom:crop?.zoom??1.25};
        zoom.value=String(point.zoom);
        paint();
      },
      position:()=>({...point}),
      jpeg:()=>encode(canvas,banner?160:48)
    };
  }

  let active;
  function close(){
    const previous=active;
    if(!previous)return;
    active=null;
    previous.dialog.close();
    previous.dialog.remove();
    if(previous.trigger?.isConnected)previous.trigger.focus({preventScroll:true});
  }
  function open({targetName,trigger,load,save}){
    if(active)close();
    const dialog=node("dialog","rd-portrait-editor");
    active={dialog,trigger};
    const current=()=>active?.dialog===dialog;
    const heading=node("div","rpe-row rpe-heading"),title=node("h2",null,"Фото профиля");
    title.id="rpe-title";title.tabIndex=-1;
    dialog.setAttribute("aria-labelledby",title.id);
    const cancel=button("×","rpe-close",close);
    cancel.setAttribute("aria-label","Закрыть");
    heading.append(title,cancel);
    const name=node("strong","rpe-name",targetName);
    const description=node("p",null,"Фото профиля увидят все, кому доступны созданные этим сотрудником заказы, включая прошлые.");
    const input=node("input");
    input.type="file";input.hidden=true;
    input.accept="image/jpeg,image/png,image/webp,image/heic,image/heif";
    const fields=node("fieldset"),previews=node("div","rpe-previews");
    const help=node("p",null,"Перетащите фото в каждом кадре или используйте стрелки на клавиатуре. На фоне заказа расположите лицо справа над суммой.");
    const status=node("p","rpe-status");
    status.setAttribute("role","status");
    const group=node("div","rpe-actions");
    const choose=button("Выбрать фото","rpe-primary",()=>input.click());
    const remove=button("Удалить фото","rpe-danger",()=>confirmRemoval(true));
    const done=button("Сохранить","rpe-primary",()=>submit(false));
    const confirm=node("div","rpe-confirm");
    const back=button("Отмена","",()=>confirmRemoval(false));
    confirm.append(node("strong",null,"Удалить фото профиля и фон всех заказов этого сотрудника?"),
      back,button("Удалить","rpe-danger",()=>submit(true)));
    let busy=false,version=null,source=null,stored=false;
    const editable=()=>current()&&!busy&&confirm.hidden&&!!source;
    const avatar=preview("avatar","Аватар",previews,editable);
    const banner=preview("banner","Фон заказа",previews,editable);
    previews.append(help);
    group.append(choose,remove);
    fields.append(input,previews,group,done,confirm);
    dialog.append(heading,name,description,fields,status);
    confirm.hidden=fields.hidden=true;
    function confirmRemoval(wanted){
      group.hidden=done.hidden=previews.hidden=wanted;
      confirm.hidden=!wanted;
      status.textContent="";
      (wanted?back:remove).focus({preventScroll:true});
    }
    function progress(message,writing=false){
      busy=fields.disabled=true;
      cancel.disabled=writing;
      status.textContent=message;
      status.classList.remove("rpe-error");
    }
    function ready(error){
      if(!current())return;
      busy=fields.disabled=cancel.disabled=false;
      status.classList.toggle("rpe-error",!!error);
      status.textContent=error?.message||"";
      if(error)status.scrollIntoView({block:"nearest"});
    }
    async function display(data,crop){
      if(data){
        const image=await imageAt(prefix+data);
        if(!current())return;
        avatar.show(image,crop?.avatar);
        banner.show(image,crop?.banner);
      }
      source=data;
      choose.textContent=source?"Заменить фото":"Выбрать фото";
      choose.classList.toggle("rpe-primary",!source);
      remove.hidden=!stored;
      group.classList.toggle("rpe-alone",!stored);
      done.hidden=previews.hidden=!source;
      fields.hidden=false;
    }
    input.addEventListener("change",async()=>{
      const file=input.files[0];input.value="";
      if(!current()||busy||!file)return;
      progress("Подготовка фото…");
      try{
        const next=await prepare(file);
        if(!current())return;
        await display(next,null);
        ready();
        if(current())dialog.scrollTop=0;
      }catch(error){ready(error);}
    });
    async function submit(deleting){
      if(!current()||busy||(!deleting&&!source))return;
      progress(deleting?"Удаление…":"Сохранение…",true);
      try{
        const data=deleting?null:{source,avatar:avatar.jpeg(),banner:banner.jpeg(),
          crop:{avatar:avatar.position(),banner:banner.position()}};
        const result=await save(data,version);
        if(!result?.ok)throw Error("Сервер не подтвердил изменение фото.");
        if(current())close();
      }catch(error){ready(error);}
    }
    dialog.addEventListener("cancel",e=>{
      e.preventDefault();
      if(cancel.disabled)return;
      if(confirm.hidden)close();else confirmRemoval(false);
    });
    dialog.addEventListener("close",()=>{if(current())close();});
    document.body.append(dialog);
    dialog.showModal();
    title.focus({preventScroll:true});
    progress("Загрузка…");
    async function read(){
      try{
        const photo=await load();
        if(!current())return;
        if(!photo||!("version" in photo))throw Error("Не удалось загрузить фото. Откройте настройки заново.");
        version=photo.version;
        stored=!!photo.source;
        await display(photo.source,photo.crop);
        ready();
      }catch(error){ready(error);}
    }
    void read();
  }
  root.__rdPortraitEditor={open,close};
})(window);
