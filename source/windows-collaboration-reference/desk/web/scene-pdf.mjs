// One Scene derives a read-only crop from the original PDF when its text can
// be matched to the saved transcript. Page and Continuous use full pages.
const headingPattern=/^\s*(?:(\d+[A-Za-z]?)\s+)?\.?(INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|I\/E\.?|INT\.?|EXT\.?)\s+(.+?)\s*$/i;
const furniture=/^\s*(?:\d+\.?|\(?\s*(?:CONTINUED|CONT'D|MORE)\s*[:.)]*\s*)$/i;
const fold=value=>value.normalize('NFKC').replace(/[’‘]/g,"'").replace(/[^\p{L}\p{N}]+/gu,'').toLowerCase();
function heading(line) {
  const parts=line.match(headingPattern);
  if(!parts)return null;
  const numbered=parts[3].match(/\s+#([^#]+)#\s*$/);
  const number=numbered?.[1]||parts[1]||'';
  let title=parts[3].replace(/\s+#([^#]+)#\s*$/,'');
  if(number||/\b(?:DAY|NIGHT|DAWN|DUSK)\b/i.test(title))title=title.replace(/\s+\d+[A-Za-z]?\s*$/,'');
  return {key:fold(parts[2]+title),number:number.toUpperCase()};
}
const body=lines=>fold(lines.filter(line=>!furniture.test(line)).join(''));

function pageRows(content,viewport) {
  const items=content.items
    .filter(item=>typeof item.str==='string'&&item.str.length)
    .map(item=>{
      const [x,y]=viewport.convertToViewportPoint(item.transform[4],item.transform[5]);
      return {item,x,y,height:item.height};
    }).sort((a,b)=>a.y-b.y||a.x-b.x);
  const rows=[];
  for(const token of items){
    let row=rows.at(-1);
    if(!row||Math.abs(row.y-token.y)>2) {
      row={y:token.y,height:token.height,tokens:[]};
      rows.push(row);
    }
    row.tokens.push(token);
    row.height=Math.max(row.height,token.height);
  }
  return rows.map(row=>{
    row.tokens.sort((a,b)=>a.x-b.x);
    let line='', right=-Infinity;
    for(const token of row.tokens){
      if(token.x-right>Math.max(1,token.height*.22)&&line)line+=' ';
      line+=token.item.str;
      right=token.x+token.item.width;
    }
    return {...row,text:line.trim()};
  }).filter(row=>row.text);
}

export async function indexScenePDF(pdf) {
  const pages=[];
  for(let number=1;number<=pdf.numPages;number++){
    const source=await pdf.getPage(number);
    const view=source.getViewport({scale:1});
    if(view.rotation!==0)return [];
    const content=await source.getTextContent();
    pages.push({number,source,view,content,rows:pageRows(content,view)});
  }
  const candidates=[];
  let current;
  for(const page of pages){
    for(const [index,row] of page.rows.entries()){
      const start=heading(row.text);
      if(start){
        current={heading:start,page:page.number,body:[],parts:[]};
        candidates.push(current);
      } else if(current)current.body.push(row.text);
      if(!current)continue;
      const last=current.parts.at(-1);
      if(last?.page===page)last.last=index;
      else current.parts.push({page,first:index,last:index});
    }
  }
  return candidates.map(candidate=>({...candidate,body:body(candidate.body)}));
}

function transcript(scene) {
  const lines=scene._scriptText?.trim().split(/\r?\n/);
  const start=lines?.length&&heading(lines[0]);
  return start?{heading:start,body:body(lines.slice(1))}:null;
}

export function matchScenePDF(candidates,scene,scenes) {
  if(scene._scriptTextEdited)return null;
  const saved=transcript(scene);
  if(!saved)return null;
  let matches=candidates.filter(candidate=>candidate.heading.key===saved.heading.key&&candidate.body===saved.body);
  if(saved.heading.number)matches=matches.filter(candidate=>!candidate.heading.number||candidate.heading.number===saved.heading.number);
  const samePage=matches.filter(candidate=>candidate.page===Number(scene.scriptPage));
  if(samePage.length)matches=samePage;
  if(matches.length===1)return matches[0];
  if(matches.length<2||!samePage.length)return null;
  const siblings=scenes.filter(other=>{
    if(Number(other.scriptPage)!==Number(scene.scriptPage))return false;
    const savedOther=transcript(other);
    return savedOther?.heading.key===saved.heading.key&&savedOther.body===saved.body;
  });
  return siblings.length===matches.length?matches[siblings.findIndex(other=>other.id===scene.id)]||null:null;
}

// Put the clip in the space between neighboring baselines. Allow a little
// breathing room at the crop edges without making adjacent scenes selectable.
function boundary(above,below) {
  return (above.y+above.height*.25+below.y-below.height*.8)/2;
}
export function scenePDFCrop({page,first,last}) {
  const rows=page.rows;
  while(last>=first&&furniture.test(rows[last].text))last--;
  while(first<=last&&furniture.test(rows[first].text))first++;
  if(last<first)return null;
  const a=rows[first],b=rows[last];
  const top=Math.max(0,a.y-a.height-7,first>0?boundary(rows[first-1],a):0);
  const bottom=Math.min(page.view.height,b.y+b.height*.45+7,last<rows.length-1?boundary(b,rows[last+1]):page.view.height);
  if(bottom<=top)return null;
  const picked=new Set(rows.slice(first,last+1).flatMap(row=>row.tokens.map(token=>token.item)));
  return {page,top,height:bottom-top,content:{...page.content,items:page.content.items.filter(item=>picked.has(item))}};
}
