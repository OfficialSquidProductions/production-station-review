'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {PDFDocument,StandardFonts}=require('../../desk/web/vendor/pdf-lib/dist/pdf-lib.min.js');
const {zipSync,strToU8}=require('fflate');
const version=require('./electron-builder.json').extraMetadata.version;
const output=path.resolve('../evidence',version,'format-'+Date.now());
const binary=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const script=desk=>desk.locator('#script-text');
const page=(desk,n)=>script(desk).locator(`[data-page="${n}"]`);
const chip=desk=>desk.locator('[data-category-card="104"] .chips');

async function importNew(desk,name,file) {
 await desk.locator('#new-open').click();
 await desk.locator('[data-field="modal-value"]').fill(name);
 await desk.locator('#modal-ok').click();
 await expect(desk.locator('#production-title')).toHaveValue(name);
 await desk.locator('#import-open').click();
 await desk.locator('#import-file').setInputFiles(file);
 await desk.locator('#import-submit').click();
 await expect(desk.locator('#modal')).toBeHidden();
}

async function fixtures() {
 await fs.mkdir(output,{recursive:true});
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Courier);
 function makePage(lines) {
  const pdfPage=pdf.addPage([612,792]);
  for(const [text,x,y] of lines)pdfPage.drawText(text,{x,y,size:12,font});
 }
 makePage([
  ['INT. WORKSHOP - DAY',84,742],['Prior scene: leather folio.',84,718],
  ['INT. WORKSHOP - DAY',84,665],['Action: cobalt marker sits on the workbench.',84,642],
  ['MORGAN',275,620],['(whispering)',219,605],['Measure the bronze gyroscope.',178,590],
  ['MONTAGE: The crew moves across the floor and resets the supports.',84,560],
  ['The winding gear settles on the far side of the bench.',84,535],
  ['Continuation begins at the bottom of this page.',84,82]
 ]);
 makePage([
  ['2.',545,763],['The amber beacon glows on the next page.',84,721],
  ['MORGAN (CONT\'D)',275,689],['Ask for the second set of parts.',178,674],
  ['EXT. ROOFTOP - NIGHT',84,637],['Following scene: striped awning.',84,609]
 ]);
 const pdfFile=path.join(output,'synthetic-layout.pdf');
 await fs.writeFile(pdfFile,await pdf.save());
 const rows=[['Scene Heading','INT. VAULT - DAY'],['Action','The far wall is empty.'],['Character','Robin'],['Parenthetical','(quietly)'],['Dialogue','Bring the silver packet.'],['Action','MONTAGE: The door opens.']];
 const fdx=path.join(output,'typed.fdx');
 await fs.writeFile(fdx,`<?xml version="1.0"?><FinalDraft><Content>${rows.map(([type,text])=>`<Paragraph Type="${type}"><Text>${text}</Text></Paragraph>`).join('')}</Content></FinalDraft>`);
 const fade=path.join(output,'typed.fadein');
 const xml=`<?xml version="1.0"?><document type="Open Screenplay Format document" version="40"><styles><style name="Quiet Aside" basestyle="Parenthetical"/></styles><paragraphs>${rows.map(([type,text])=>`<para><style basestyle="${type==='Parenthetical'?'Quiet Aside':type}"/><text>${text}</text></para>`).join('')}</paragraphs></document>`;
 await fs.writeFile(fade,zipSync({'document.xml':strToU8(xml)}));
 return {pdfFile,fdx,fade};
}

async function geometry(page,words) {
 return page.evaluate((frame,words)=>{
  const rect=frame.getBoundingClientRect(), positions={};
  for(const word of words){
   const span=[...frame.querySelectorAll('.script-pdf-text span')].find(node=>node.textContent.includes(word));
   if(!span)throw Error('Missing text '+word);
   const range=new Range(),start=span.firstChild.textContent.indexOf(word);
   range.setStart(span.firstChild,start);range.setEnd(span.firstChild,start+word.length);
   const box=range.getBoundingClientRect();
   const canvas=frame.querySelector('canvas'),canvasRect=canvas.getBoundingClientRect();
   const ratio=canvas.width/canvasRect.width;
   const sample=canvas.getContext('2d').getImageData(
    Math.max(0,Math.floor((box.x-canvasRect.x)*ratio)),
    Math.max(0,Math.floor((box.y-canvasRect.y)*ratio)),
    Math.max(1,Math.floor(box.width*ratio)),Math.max(1,Math.floor(box.height*ratio))
   ).data;
   const ink=sample.some((channel,index)=>index%4===0&&channel<150&&sample[index+3]===255);
   positions[word]={left:(box.left-rect.left)/rect.width,top:(box.top-rect.top)/rect.width,ink};
  }
  return positions;
 },words);
}

async function highlightWord(desk,container,word) {
 const span=container.locator('.script-pdf-text span').filter({hasText:word}).first();
 await span.scrollIntoViewIfNeeded();
 const point=await span.evaluate((node,word)=>{
  const range=new Range(),index=node.firstChild.textContent.indexOf(word);
  range.setStart(node.firstChild,index);range.setEnd(node.firstChild,index+word.length);
  const rect=range.getBoundingClientRect();
  return {left:rect.left,right:rect.right,y:rect.top+rect.height/2};
 },word);
 await desk.mouse.move(point.left+.25,point.y);
 await desk.mouse.down();
 await desk.mouse.move(point.right-.7,point.y);
 await desk.mouse.move(point.right-.15,point.y);
 await desk.mouse.up();
 await expect.poll(()=>desk.evaluate(()=>getSelection().toString())).toBe(word);
}

async function main(){
 const files=await fixtures();
 const app=await electron.launch({executablePath:binary,timeout:30000});
 const desk=await app.firstWindow();
 desk.on('pageerror',error=>console.error('Renderer error',error.message));
 desk.on('console',message=>{if(message.type()==='error')console.error('Renderer console',message.text());});
 desk.on('requestfailed',request=>console.error('Request failed',request.url(),request.failure()?.errorText));
 try {
  const profile=await app.evaluate(({app})=>({profile:app.getPath('userData'),version:app.getVersion()}));
  assert(profile.profile.endsWith('Production Station QA '+version)&&profile.version===version);
  await expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:12000});
  const notice=desk.getByRole('button',{name:'Hide crash notification'});
  if(await notice.isVisible())await notice.click();
  await importNew(desk,'Synthetic source geometry '+Date.now(),files.pdfFile);
  await expect(desk.locator('#scene-picker option')).toHaveCount(3);
  const scenes=await desk.locator('#scene-picker option').evaluateAll(list=>list.map(option=>option.value));
  const picker=desk.locator('#scene-picker');
  await picker.selectOption(scenes[1]);
  await picker.selectOption(scenes[2]);
  await picker.selectOption(scenes[1]);
  await expect(script(desk)).toHaveAttribute('data-scene-pdf','ready',{timeout:16000});
  await expect(script(desk)).toHaveAttribute('data-script-scene',scenes[1]);
  await expect(script(desk).locator('.script-scene-crop')).toHaveCount(2);
  await expect(script(desk)).toContainText('Continuation begins');
  await expect(script(desk)).toContainText('amber beacon');
  await expect(script(desk)).not.toContainText('leather folio');
  await expect(script(desk)).not.toContainText('striped awning');
  const words=['Action:','MORGAN','whispering','gyroscope','MONTAGE:','supports.'];
  const crop=await geometry(page(desk,1),words);
  for(const word of words)assert(crop[word].ink,'Visible PDF ink is missing for '+word);
  assert(crop.MORGAN.left>.42&&crop.MORGAN.left<.52);
  assert(crop.whispering.left>crop.gyroscope.left-.20&&crop.whispering.left>crop['Action:'].left+.16);
  assert(Math.abs(crop['MONTAGE:'].left-crop['Action:'].left)<.002);
  assert(crop['supports.'].left>.65,'Montage action spans the page width');
  await desk.screenshot({path:path.join(output,'one-scene-source-geometry.png')});
  await highlightWord(desk,page(desk,1),'gyroscope');
  await desk.locator('[data-add-category="104"] [data-category-add]').click();
  await expect(chip(desk)).toContainText('gyroscope');
  await desk.locator('#scene-picker').selectOption(scenes[0]);
  await expect(chip(desk)).not.toContainText('gyroscope');
  await desk.locator('#scene-picker').selectOption(scenes[1]);
  await expect(chip(desk)).toContainText('gyroscope');

  await desk.locator('#breakdown-one-scene').uncheck();
  await expect(page(desk,1).locator('canvas')).toHaveAttribute('data-ready','true',{timeout:16000});
  await expect(page(desk,1)).toHaveAttribute('data-text-ready','true');
  await expect(page(desk,1)).toContainText('leather folio');
  const full=await geometry(page(desk,1),words);
  for(const word of words){
   assert(Math.abs(crop[word].left-full[word].left)<.008,'Horizontal placement differs for '+word);
   assert(Math.abs((crop[word].top-crop['Action:'].top)-(full[word].top-full['Action:'].top))<.008,'Line spacing differs for '+word);
  }
  await desk.locator('#breakdown-continuous').check();
  await expect(script(desk).locator('.script-pdf-page:visible')).toHaveCount(2,{timeout:14000});
  await expect(script(desk)).toContainText('striped awning');
  await desk.locator('#breakdown-one-scene').check();
  await expect(script(desk)).toHaveAttribute('data-scene-pdf','ready',{timeout:14000});
  await desk.locator('[data-action="edit-script"]').click();
  const edit=desk.locator('#edit-text');
  await edit.fill((await edit.inputValue()).replace('bronze gyroscope','updated silver gear'));
  await desk.locator('#edit-submit').click();
  await expect(script(desk)).toHaveAttribute('data-scene-pdf','fallback',{timeout:14000});
  await expect(script(desk)).toContainText('updated silver gear');
  await expect(script(desk)).not.toContainText('bronze gyroscope');
  console.log('PASS original PDF geometry matches Full Page for cue, parenthetical, dialogue, action and montage; exact middle scene spans two pages and excludes adjacent scenes; real highlight and + tag only that scene; edits fall back');

  for(const [label,file] of [['Final Draft',files.fdx],['native Fade In',files.fade]]) {
   await importNew(desk,'Synthetic '+label+' '+Date.now(),file);
   await expect(script(desk).locator('.character')).toHaveText('Robin');
   await expect(script(desk).locator('.paren')).toHaveText('(quietly)');
   await expect(script(desk).locator('.dialogue')).toHaveText('Bring the silver packet.');
   await expect(script(desk).locator('.action')).toContainText(['The far wall','MONTAGE:']);
   console.log('PASS',label,'typed cue, parenthetical, dialogue and wide action roles in One Scene');
  }
  console.log('Synthetic run:',output);
 } catch(error) {
  console.error(error);
  await desk.screenshot({path:path.join(output,'failure.png'),timeout:1500}).catch(()=>{});
  await desk.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  throw error;
 } finally {
  const timer=setTimeout(()=>app.process().kill(),5000);
  try {await app.close();}finally{clearTimeout(timer);}
 }
}
main().catch(()=>{process.exitCode=1;});
