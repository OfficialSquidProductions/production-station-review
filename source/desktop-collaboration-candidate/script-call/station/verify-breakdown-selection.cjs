'use strict';

const {_electron:electron,expect}=require('playwright/test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {PDFDocument,StandardFonts}=require('../../desk/web/vendor/pdf-lib/dist/pdf-lib.min.js');
const version=require('./electron-builder.json').extraMetadata.version;
const out=path.resolve('../evidence',version,'selection-'+Date.now());
const executablePath=path.resolve('../build/qa/mac-arm64/Production Station.app/Contents/MacOS/Production Station');
const script=desk=>desk.locator('#script-text');
const form=(desk,category)=>desk.locator(`[data-add-category="${category}"]`);
const plus=(desk,category)=>form(desk,category).locator('[data-category-add]');
const chips=(desk,category)=>desk.locator(`[data-category-card="${category}"] .chips`);
const selection=desk=>desk.evaluate(()=>getSelection().toString());
const waitSaved=desk=>expect(desk.locator('#save-status')).toHaveText('✓ Saved',{timeout:10000});

async function newProject(desk,title) {
 await desk.locator('#new-open').click();
 await desk.locator('[data-field="modal-value"]').fill(title);
 await desk.locator('#modal-ok').click();
 await expect(desk.locator('#production-title')).toHaveValue(title);
}

async function importFixture(desk,file) {
 await desk.locator('#import-open').click();
 await desk.locator('#import-file').setInputFiles(file);
 await desk.locator('#import-submit').click();
 await expect(desk.locator('#modal')).toBeHidden();
}

async function selectWithMouse(desk,container,word) {
 const match=container.getByText(word,{exact:false}).first();
 await match.scrollIntoViewIfNeeded();
 const point=await match.evaluate((element,word)=>{
  const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT),nodes=[];
  let text='';
  for(let node=walker.nextNode();node;node=walker.nextNode()){
   nodes.push({node,offset:text.length});
   text+=node.textContent;
  }
  const first=text.indexOf(word),last=first+word.length;
  const start=nodes.find(entry=>first>=entry.offset&&first<entry.offset+entry.node.length);
  const end=nodes.find(entry=>last>entry.offset&&last<=entry.offset+entry.node.length);
  if(!start||!end)throw Error('No matching text range for '+word);
  const range=new Range();
  range.setStart(start.node,first-start.offset);
  range.setEnd(end.node,last-end.offset);
  const rects=[...range.getClientRects()].filter(rect=>rect.width>0);
  if(!rects.length)throw Error('No visible text for '+word);
  const a=rects[0],b=rects.at(-1);
  return {from:[a.left+.25,a.top+a.height/2],to:[b.right-.25,b.top+b.height/2]};
 },word);
 await desk.mouse.move(...point.from);
 await desk.mouse.down();
 await desk.mouse.move(point.to[0]-.35,point.to[1]);
 await desk.mouse.move(...point.to);
 await desk.mouse.up();
 await expect.poll(()=>selection(desk)).toBe(word);
}

async function assertPanelGeometry(app,desk,width,height,label) {
 await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('production-station:')).setSize(...size),[width,height]);
 await expect.poll(()=>desk.evaluate(()=>innerWidth)).toBe(width);
 const result=await desk.evaluate(()=>{
  const [script,sheet]=document.querySelectorAll('.workspace-breakdown > .panel');
  const scriptScroll=script.querySelector('.script-scroll'),sheetScroll=sheet.querySelector('.breakdown-scroll');
  const horizontal=sheet.getBoundingClientRect().left>=script.getBoundingClientRect().right;
  const measure=node=>node.getBoundingClientRect().bottom;
  scriptScroll.scrollTop=0;
  sheetScroll.scrollTop=0;
  sheetScroll.scrollTop=180;
  const sheetMoves=sheetScroll.scrollTop>0&&scriptScroll.scrollTop===0;
  scriptScroll.scrollTop=70;
  const independent=scriptScroll.scrollTop>0&&sheetScroll.scrollTop>0;
  return {horizontal,scriptBottom:measure(script),sheetBottom:measure(sheet),viewport:innerHeight,
   sheetMoves,independent,scriptHeight:scriptScroll.clientHeight,sheetHeight:sheetScroll.clientHeight,
   contentRight:document.querySelector('#content').getBoundingClientRect().right,sheetRight:sheet.getBoundingClientRect().right};
 });
 assert(result.horizontal&&Math.abs(result.scriptBottom-result.sheetBottom)<1,JSON.stringify(result));
 assert(result.viewport-result.sheetBottom>=0&&result.viewport-result.sheetBottom<=32,JSON.stringify(result));
 assert(result.sheetMoves&&result.independent&&result.scriptHeight>=210&&result.sheetHeight>=280,JSON.stringify(result));
 assert(result.sheetRight<=result.contentRight&&result.contentRight-result.sheetRight<=32,JSON.stringify(result));
 console.log('PASS',label,'aligned full-height panels and independent scrolling',result);
}

async function run(){
 await fs.mkdir(out,{recursive:true});
 const fountain=path.join(out,'selection.fountain');
 const longBody=Array.from({length:32},(_,i)=>`Fictional movement ${i+1} through the set. The crew resets for the next take.`).join('\n\n');
 await fs.writeFile(fountain,`Title: Synthetic Selection\n\nINT. WORKSHOP - DAY #11#\n\nAmber compass and silver knapsack wait by the sill. A shared flashlight sits nearby.\n\n${longBody}\n\nINT. WORKSHOP - DAY #12#\n\nJade lantern and linen satchel arrive before dawn. A shared flashlight sits nearby.\n\n${longBody}\n`);
 const pdfPath=path.join(out,'selection.pdf');
 const pdf=await PDFDocument.create();
 const courier=await pdf.embedFont(StandardFonts.Courier);
 for(const lines of [['INT. SOUNDSTAGE - DAY #21#','','Quartz metronome and paper model wait.'],['EXT. TERRACE - NIGHT #22#','','Ivory umbrella and cotton rope remain.']]){
  pdf.addPage([612,792]).drawText(lines.join('\n'),{x:90,y:711,size:12,lineHeight:18,font:courier});
 }
 await fs.writeFile(pdfPath,await pdf.save());
 const app=await electron.launch({executablePath,timeout:30000});
 const desk=await app.firstWindow();
 try {
  desk.setDefaultTimeout(8000);
  const profile=await app.evaluate(({app})=>({profile:app.getPath('userData'),version:app.getVersion()}));
  assert(profile.profile.endsWith('Production Station QA '+version)&&profile.version===version);
  await waitSaved(desk);
  await newProject(desk,'Synthetic selection transcript '+Date.now());
  await importFixture(desk,fountain);
  await expect(desk.locator('#scene-picker option')).toHaveCount(2);
  const [firstScene,secondScene]=await desk.locator('#scene-picker option').evaluateAll(options=>options.map(option=>option.value));
  await expect(desk.locator('#breakdown-one-scene')).toBeChecked();
  await selectWithMouse(desk,script(desk),'Amber compass');
  await plus(desk,104).click();
  await expect(chips(desk,104)).toContainText('Amber compass');
  assert.equal(await selection(desk),'Amber compass');
  await plus(desk,106).focus();
  await plus(desk,106).press('Space');
  await expect(chips(desk,106)).toContainText('Amber compass');
  await form(desk,104).locator('input').fill('Hand-entered slate');
  await selectWithMouse(desk,script(desk),'silver knapsack');
  await plus(desk,104).click();
  await expect(chips(desk,104)).toContainText('Hand-entered slate');
  await expect(chips(desk,104)).not.toContainText('silver knapsack');
  await form(desk,104).locator('input').fill('Manual by Return');
  await form(desk,104).locator('input').press('Enter');
  await expect(chips(desk,104)).toContainText('Manual by Return');
  await selectWithMouse(desk,script(desk),'silver knapsack');
  await desk.locator('#tag-category').focus();
  await desk.locator('#tag-category').selectOption('103');
  await desk.locator('#tag-selection').click();
  await expect(chips(desk,103)).toContainText('silver knapsack');
  await selectWithMouse(desk,script(desk),'Amber compass');
  const extra=await desk.locator('#extra-category').inputValue();
  await desk.locator('[data-action="extra-element"]').click();
  await expect(chips(desk,extra)).toContainText('Amber compass');
  await expect(desk.locator('#modal')).toBeHidden();
  await selectWithMouse(desk,script(desk),'silver knapsack');
  await desk.locator('#production-title').click();
  await plus(desk,104).click();
  await expect(chips(desk,104)).not.toContainText('silver knapsack');
  await selectWithMouse(desk,script(desk),'silver knapsack');
  await desk.locator('[data-action="next"]').click();
  await plus(desk,104).click();
  await expect(chips(desk,104)).toBeEmpty();
  console.log('PASS One Scene physical text and plus clicks, keyboard plus, typed priority, Enter, top picker, extra category and stale selection guard');

  await desk.locator('#scene-picker').selectOption(firstScene);
  await desk.locator('#breakdown-one-scene').uncheck();
  await expect(script(desk).locator('[data-script-scene]')).toHaveCount(2);
  const second=script(desk).locator(`[data-script-scene="${secondScene}"]`);
  await selectWithMouse(desk,second,'Jade lantern');
  await plus(desk,104).click();
  await expect(chips(desk,104)).not.toContainText('Jade lantern');
  await expect(desk.locator('#toast')).toContainText('in Scene 12');
  await desk.locator('#breakdown-continuous').check();
  await selectWithMouse(desk,second,'linen satchel');
  await plus(desk,107).click();
  await expect(chips(desk,107)).not.toContainText('linen satchel');
  const repeated='shared flashlight';
  const renderedScenes=script(desk).locator('[data-script-scene]');
  await expect(renderedScenes.first()).toContainText(repeated);
  await expect(renderedScenes.last()).toContainText(repeated);
  const headings=await renderedScenes.locator('.slug').evaluateAll(nodes=>nodes.map(node=>node.textContent.replace(/ #\d+#$/,'')));
  assert.equal(headings.length,2);
  assert.equal(headings[0],headings[1]);
  await selectWithMouse(desk,second,repeated);
  const scroller=desk.locator('.script-scroll');
  const readerPosition=await scroller.evaluate(node=>node.scrollTop);
  assert(readerPosition>0);
  await plus(desk,103).click();
  assert.equal(await scroller.evaluate(node=>node.scrollTop),readerPosition);
  await expect(chips(desk,103)).not.toContainText(repeated);
  await script(desk).evaluate(root=>{
   const [a,b]=root.querySelectorAll('[data-script-scene]');
   const range=new Range();
   range.setStart(a.lastElementChild.firstChild,0);
   range.setEnd(b.firstElementChild.firstChild,4);
   getSelection().removeAllRanges();
   getSelection().addRange(range);
  });
  await plus(desk,106).click();
  await expect(desk.locator('#toast')).toContainText('one scene at a time');
  await desk.locator('#scene-picker').selectOption(secondScene);
  await expect(chips(desk,104)).toContainText('Jade lantern');
  await expect(chips(desk,107)).toContainText('linen satchel');
  await expect(chips(desk,103)).toContainText(repeated);
  console.log('PASS identical scene headings and selected phrases tag only the second occurrence and preserve the reader scroll position');
  await assertPanelGeometry(app,desk,1460,960,'default Mac size');
  await assertPanelGeometry(app,desk,1050,690,'minimum Mac size');
  await desk.screenshot({path:path.join(out,'minimum-window.png')});
  console.log('PASS parsed Page and Continuous Scroll target the scene that owns the highlight and reject a cross-scene range');

  await newProject(desk,'Synthetic original PDF '+Date.now());
  await importFixture(desk,pdfPath);
  await expect(desk.locator('#scene-picker option')).toHaveCount(2);
  await expect(desk.locator('#breakdown-one-scene')).toBeChecked();
  await desk.locator('#breakdown-one-scene').uncheck();
  const pdfPage=n=>desk.locator(`.script-pdf-page[data-page="${n}"]`);
  await expect(pdfPage(1)).toHaveAttribute('data-text-ready','true',{timeout:14000});
  await selectWithMouse(desk,pdfPage(1).locator('.script-pdf-text'),'Quartz metronome');
  await plus(desk,104).click();
  await expect(chips(desk,104)).toContainText('Quartz metronome');
  await selectWithMouse(desk,pdfPage(1).locator('.script-pdf-text'),'paper model');
  await desk.locator('#script-pdf-next').click();
  await plus(desk,103).click();
  await expect(chips(desk,103)).toBeEmpty();
  await desk.locator('#breakdown-continuous').check();
  await expect(desk.locator('#script-text.script-pdf-pages')).toHaveAttribute('data-ready','true',{timeout:14000});
  await desk.locator('#script-pdf-page').fill('2');
  await desk.locator('#script-pdf-page').press('Tab');
  await expect(pdfPage(2).locator('canvas')).toHaveAttribute('data-ready','true',{timeout:14000});
  await selectWithMouse(desk,pdfPage(2).locator('.script-pdf-text'),'Ivory umbrella');
  await plus(desk,106).click();
  await expect(chips(desk,106)).toContainText('Ivory umbrella');
  await waitSaved(desk);
  console.log('PASS actual original PDF text-layer selection in Page and Continuous Scroll, chosen-scene contract and stale page rejection');
  console.log('Synthetic evidence:',out);
 }catch(error){
  console.error(error);
  await desk.screenshot({path:path.join(out,'failure.png'),timeout:1500}).catch(()=>{});
  await desk.evaluate(()=>document.querySelector('dialog[open]')?.close()).catch(()=>{});
  throw error;
 }finally{
  const timer=setTimeout(()=>app.process().kill(),5000);
  try{await app.close();}finally{clearTimeout(timer);}
 }
}
run().catch(()=>{process.exitCode=1;});
