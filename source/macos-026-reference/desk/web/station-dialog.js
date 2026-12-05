'use strict';
(function(root){
 const listeners=new WeakMap();
 function bindBackdrop(dialog,{enabled,dismiss=()=>dialog.close()}){
  listeners.get(dialog)?.abort();
  const controller=new AbortController(),options={signal:controller.signal};
  listeners.set(dialog,controller);
  let press,release;
  const outside=event=>{
   const box=dialog.getBoundingClientRect();
   return event.target===dialog&&(event.clientX<box.left||event.clientX>=box.right||
    event.clientY<box.top||event.clientY>=box.bottom);
  };
  const near=(event,point)=>Math.hypot(event.clientX-point.x,event.clientY-point.y)<=6;
  const reset=()=>{press=undefined;release=undefined;};
  dialog.addEventListener('pointerdown',event=>{
   reset();
   if(enabled()&&event.isTrusted&&event.isPrimary&&event.button===0&&!event.ctrlKey&&outside(event)){
    press={id:event.pointerId,x:event.clientX,y:event.clientY};
   }
  },options);
  dialog.addEventListener('pointermove',event=>{
   if(press?.id===event.pointerId&&(!outside(event)||!near(event,press)))reset();
  },options);
  dialog.addEventListener('pointerup',event=>{
   if(press?.id===event.pointerId&&event.button===0&&near(event,press)&&outside(event))release=press;
   press=undefined;
  },options);
  dialog.addEventListener('pointercancel',reset,options);
  dialog.addEventListener('click',event=>{
   const close=release&&enabled()&&event.isTrusted&&event.detail>0&&outside(event)&&near(event,release);
   reset();
   if(close){event.preventDefault();event.stopImmediatePropagation();dismiss();}
  },options);
 }
 root.StationDialog={bindBackdrop};
})(globalThis);
