import {getDocument, GlobalWorkerOptions} from './vendor/pdfjs/legacy/build/pdf.min.mjs';

GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/legacy/build/pdf.worker.min.mjs', import.meta.url).href;

export async function renderPreviewPages(bytes, current) {
 const task = getDocument({data:bytes,isEvalSupported:false,useWasm:false});
 try {
  const pdf = await task.promise;
  const pages = document.createDocumentFragment();
  for (let number = 1; number <= pdf.numPages; number++) {
   if (!current()) return null;
   const page = await pdf.getPage(number);
   const initial = page.getViewport({scale:1});
   const viewport = page.getViewport({scale:1100 / initial.width});
   const canvas = document.createElement('canvas');
   canvas.width = Math.ceil(viewport.width);
   canvas.height = Math.ceil(viewport.height);
   canvas.setAttribute('role','img');
   const [text] = await Promise.all([page.getTextContent(),page.render({canvas,viewport}).promise]);
   canvas.setAttribute('aria-label',`Page ${number} of ${pdf.numPages}. ${text.items.map(item=>item.str||'').join(' ')}`);
   pages.append(canvas);
   page.cleanup();
  }
  return pages;
 } finally {
  await task.destroy();
 }
}
