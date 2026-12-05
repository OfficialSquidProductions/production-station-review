'use strict';

const {BrowserWindow}=require('electron');

async function renderPNGs(pdf) {
 const window=new BrowserWindow({
  show:false,
  webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,spellcheck:false}
 });
 const contents=window.webContents;
 contents.setWindowOpenHandler(()=>({action:'deny'}));
 contents.on('will-navigate',event=>event.preventDefault());
 try {
  await window.loadURL('callsheet://app/station-pdf-pages.html');
  const data=JSON.stringify(Buffer.from(pdf).toString('base64'));
  const count=await contents.executeJavaScript(`window.stationPDFPages.open(${data})`);
  if(!Number.isSafeInteger(count)||count<1)throw Error('No call sheet pages were rendered.');
  const pages=[];
  for(let number=1;number<=count;number++){
   const base64=await contents.executeJavaScript(`window.stationPDFPages.render(${number})`);
   pages.push(Buffer.from(base64,'base64'));
  }
  return pages;
 } finally {
  window.destroy();
 }
}

module.exports={renderPNGs};
