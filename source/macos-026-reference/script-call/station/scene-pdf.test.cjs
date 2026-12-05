'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');

test('identical scenes on one page stay distinct and ambiguous saved records fall back',async()=>{
 const {indexScenePDF,matchScenePDF,scenePDFCrop}=await import('../../desk/web/scene-pdf.mjs');
 const makeItem=(str,y)=>({str,width:str.length*7.2,height:12,transform:[12,0,0,12,84,792-y]});
 const items=[
  makeItem('INT. WORKSHOP - DAY',70),makeItem('A small flashlight sits on the bench.',95),
  makeItem('INT. WORKSHOP - DAY',135),makeItem('A small flashlight sits on the bench.',160),
  makeItem('EXT. ROOFTOP - NIGHT',205),makeItem('Stop at the gate.',228)
 ];
 const source={
  getViewport:()=>({rotation:0,height:792,convertToViewportPoint:(x,y)=>[x,792-y]}),
  getTextContent:async()=>({items,styles:{}})
 };
 const original=await indexScenePDF({numPages:1,getPage:async()=>source});
 const pair=['first','second'].map(id=>({id,scriptPage:'1',_scriptText:'INT. WORKSHOP - DAY\nA small flashlight sits on the bench.'}));
 assert.equal(matchScenePDF(original,pair[0],pair).parts[0].first,0);
 const second=matchScenePDF(original,pair[1],pair);
 assert.equal(second.parts[0].first,2);
 const clip=scenePDFCrop(second.parts[0]);
 assert.deepEqual(clip.content.items,items.slice(2,4));
 assert(clip.top>95&&clip.top+clip.height<205);
 assert.equal(matchScenePDF(original,pair[1],[pair[1]]),null);
 assert.equal(matchScenePDF(original,{...pair[1],_scriptTextEdited:true},pair),null);
});
