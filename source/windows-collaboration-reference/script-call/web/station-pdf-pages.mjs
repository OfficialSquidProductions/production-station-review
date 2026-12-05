import {getDocument,GlobalWorkerOptions} from './vendor/pdfjs/legacy/build/pdf.min.mjs';

GlobalWorkerOptions.workerSrc='/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
let pdf;
window.stationPDFPages={
 async open(base64){
  const task=getDocument({
   data:Uint8Array.fromBase64(base64),
   isEvalSupported:false,useWasm:false,enableXfa:false,
   standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',
   cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true
  });
  pdf=await task.promise;
  return pdf.numPages;
 },
 async render(number){
  const page=await pdf.getPage(number);
  const viewport=page.getViewport({scale:2});
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(viewport.width);
  canvas.height=Math.ceil(viewport.height);
  await page.render({canvas,viewport,background:'#ffffff'}).promise;
  const png=canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  page.cleanup();
  return png;
 }
};
