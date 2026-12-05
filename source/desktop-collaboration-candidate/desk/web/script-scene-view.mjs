import {indexScenePDF,matchScenePDF,scenePDFCrop} from './scene-pdf.mjs';

export function createScenePDFView({load,scene,scenes,fallback}) {
  let state, indexed;
  function stop() {
    if(!state)return;
    state.closed=true;
    state.resize?.disconnect();
    for(const page of state.rendering) {
      page.task?.cancel();
      page.layer?.cancel();
    }
    state=undefined;
  }

  function size(scroll, rendered) {
    const width=Math.max(100,scroll.clientWidth-24);
    for(const {frame,paper,crop} of rendered) {
      const scale=Math.max(.15,Math.min(1.5,width/crop.page.view.width));
      frame.style.width=crop.page.view.width*scale+'px';
      frame.style.height=crop.height*scale+'px';
      paper.style.transform=`scale(${scale})`;
    }
  }

  async function draw(crop,lib,session) {
    const {page,top,height,content}=crop;
    const frame=document.createElement('div'),paper=document.createElement('div');
    const canvas=document.createElement('canvas'),text=document.createElement('div');
    frame.className='script-pdf-page script-scene-crop';
    frame.dataset.page=page.number;
    frame.setAttribute('aria-label','Selected scene on original PDF page '+page.number);
    paper.className='script-scene-paper';
    paper.style.width=page.view.width+'px';
    paper.style.height=height+'px';
    canvas.setAttribute('aria-hidden','true');
    text.className='script-pdf-text';
    text.style.top=-top+'px';
    text.style.setProperty('--total-scale-factor',1);
    paper.append(canvas,text);
    frame.append(paper);

    const pixelScale=Math.min(2,devicePixelRatio||1);
    const viewport=page.source.getViewport({scale:pixelScale});
    canvas.width=Math.ceil(viewport.width);
    canvas.height=Math.ceil(height*pixelScale);
    const task=page.source.render({canvasContext:canvas.getContext('2d'),viewport,
      transform:[1,0,0,1,0,-top*pixelScale]});
    const layer=new lib.TextLayer({textContentSource:content,container:text,viewport:page.view});
    const pending={task,layer};
    session.rendering.add(pending);
    try {
      await Promise.all([task.promise,layer.render()]);
      return {frame,paper,crop};
    } catch(error) {
      task.cancel();
      layer.cancel();
      throw error;
    } finally {
      session.rendering.delete(pending);
    }
  }

  async function bind(root) {
    const currentScene=scene();
    const session={closed:false,rendering:new Set()};
    state=session;
    const current=()=>!session.closed&&root.isConnected;
    const scroll=root.parentElement,status=document.querySelector('#script-pdf-status');
    try {
      const {lib,pdf}=await load();
      if(!current())return;
      if(indexed?.pdf!==pdf) {
        const job={pdf,promise:indexScenePDF(pdf)};
        indexed=job;
        job.promise.catch(()=>{if(indexed===job)indexed=undefined;});
      }
      const candidates=await indexed.promise;
      if(!current())return;
      const match=matchScenePDF(candidates,currentScene,scenes());
      const crops=match?.parts.map(scenePDFCrop).filter(Boolean);
      if(!crops?.length)throw Error('No matching scene crop');
      const rendered=[];
      for(const crop of crops) {
        rendered.push(await draw(crop,lib,session));
        if(!current())return;
      }
      size(scroll,rendered);
      root.dataset.scriptScene=currentScene.id;
      root.replaceChildren(...rendered.map(item=>item.frame));
      root.dataset.scenePdf='ready';
      session.resize=new ResizeObserver(()=>size(scroll,rendered));
      session.resize.observe(scroll);
      const first=crops[0].page.number,last=crops.at(-1).page.number;
      status.textContent=first===last?'Original PDF · Page '+first:'Original PDF · Pages '+first+'–'+last;
    } catch {
      if(!current())return;
      root.replaceChildren();
      root.insertAdjacentHTML('afterbegin',fallback());
      root.dataset.scenePdf='fallback';
      status.textContent='Formatted transcript · Switch off One Scene to view the original PDF.';
    }
  }

  return {bind,stop};
}
