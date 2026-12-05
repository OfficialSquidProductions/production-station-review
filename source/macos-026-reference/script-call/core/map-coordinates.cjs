'use strict';
const Maps=require('../web/location-maps.js');
const responseLimit=262144;
const placeResponseLimit=1048576;
const requestHeaders={Accept:'text/html','Accept-Language':'en-US,en;q=0.8','User-Agent':'ProductionStation (Google Maps link lookup)'};

async function readText(response,limit){
 if(!response.body)return '';
 if(typeof response.body.getReader!=='function')throw Error('Maps response could not be read safely.');
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let text='',size=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.length;
   if(size>limit)throw Error('Maps response exceeds the safe lookup limit.');
   text+=decoder.decode(value,{stream:true});
  }
  return text+decoder.decode();
 }finally{await reader.cancel();}
}

function selectedFeature(value){
 const path=new URL(value).pathname;
 if(!/^\/maps\/place\//.test(path))return null;
 let data;
 try{data=decodeURIComponent(path).split('/data=')[1]||'';}catch{return null;}
 const ids=[...new Set([...data.matchAll(/!1s(0x[\da-f]+:0x[\da-f]+)(?=!|$)/gi)].map(match=>match[1].toLowerCase()))];
 return ids.length===1?ids[0]:null;
}

function htmlAttribute(tag,name){
 return tag.match(new RegExp('(?:^|\\s)'+name+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'<>]+))','i'))?.slice(1).find(value=>value!==undefined);
}
const links=html=>[...html.matchAll(/<link\b[^>]*>/gi)].map(match=>match[0]);
const linkURL=value=>value.replace(/&(?:amp|#38|#x26);/gi,'&');

function placeMetadataURL(tags,value,feature){
 const origin=new URL(value).origin;
 const candidates=new Set();
 for(const tag of tags){
  if(htmlAttribute(tag,'rel')!=='preload'||htmlAttribute(tag,'as')!=='fetch')continue;
  const href=htmlAttribute(tag,'href');
  if(!href||href.length>4096)continue;
  let url;
  try{url=new URL(linkURL(href),origin);}catch{continue;}
  if(url.origin!==origin||url.username||url.password||url.pathname!=='/maps/preview/place'||!Maps.inspect(url.href).url)continue;
  const payload=url.searchParams.getAll('pb');
  if(payload.length!==1||!payload[0].toLowerCase().includes('!1s'+feature+'!'))continue;
  url.searchParams.delete('authuser');
  url.hash='';
  candidates.add(url.href);
 }
 return candidates.size===1?[...candidates][0]:null;
}
function readSelectedAddress(text,feature){
 let payload;
 try{payload=JSON.parse(text.replace(/^\)\]\}'\s*/,''));}catch{return '';}
 const place=Array.isArray(payload)&&payload[6];
 // This is the page's primary selected-place record. Related places and
 // photo/review snippets also contain addresses and are deliberately ignored.
 if(!Array.isArray(place)||String(place[10]).toLowerCase()!==feature)return '';
 const parts=place[2];
 if(!Array.isArray(parts)||typeof parts[0]!=='string'||!Maps.streetLine(parts[0]))return '';
 const formatted=Maps.cleanAddress(place[39]);
 if(formatted.startsWith(parts[0].trim()+','))return formatted;
 if(parts.length<2||!parts.every(part=>typeof part==='string'&&part.trim()))return '';
 return Maps.cleanAddress(parts.join(', '));
}

async function resolve(link,{fetchImpl=globalThis.fetch}={}){
 const first=Maps.inspect(link);
 if(!first.url)throw Error('Use a valid HTTPS Google Maps link.');
 if(first.url.length>4096)throw Error('Maps link is too long.');
 let url=first.url;
 const seen=new Set(),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
 try{
  for(let step=0;step<6;step++){
   const allowed=Maps.inspect(url);
   if(!allowed.url||allowed.url.length>4096)throw Error('Blocked unsafe Maps redirect. Only HTTPS Google Maps hosts are permitted.');
   if(seen.has(allowed.url))throw Error('Maps redirect loop.');
   seen.add(allowed.url);
   const point=Maps.coordinates(allowed.url),feature=selectedFeature(allowed.url);
   const result={...point,inputURL:link,resolvedURL:allowed.url,networkUsed:step>0,
    ...(allowed.address?{address:allowed.address,addressSource:'maps-url'}:{})};
   if(allowed.address||point.status==='resolved'&&!feature)return result;
   let page;
   try{
    const response=await fetchImpl(allowed.url,{
     redirect:'manual',credentials:'omit',cache:'no-store',signal:controller.signal,headers:requestHeaders
    });
    if(response.status>=300&&response.status<400){
     const target=response.headers?.get('location');
     await response.body?.cancel();
     if(!target)throw Error('Maps redirect has no destination.');
     url=new URL(target,allowed.url).href;
     continue;
    }
    if(!response.ok)throw Error('Google Maps lookup unavailable ('+response.status+').');
    page=await readText(response,feature?placeResponseLimit:responseLimit);
   }catch(error){
    if(point.status==='resolved')return {...result,networkUsed:true,addressReason:'Could not load the selected place’s street address.'};
    throw error;
   }
   const tags=links(page);
   if(feature){
    const dataURL=placeMetadataURL(tags,allowed.url,feature);
    if(dataURL){
     try{
      const response=await fetchImpl(dataURL,{
       redirect:'error',credentials:'omit',cache:'no-store',signal:controller.signal,
       headers:{...requestHeaders,Accept:'application/json,text/plain'}
      });
      if(response.ok){
       const address=readSelectedAddress(await readText(response,placeResponseLimit),feature);
       if(address)return {...result,networkUsed:true,address,addressSource:'maps-place'};
      }else await response.body?.cancel();
     }catch{ /* Keep explicit coordinates if the public place page data is unavailable. */ }
    }
    return {...result,networkUsed:true,addressReason:'Google Maps did not provide a matching numbered street address.'};
   }
   const canonical=tags.filter(tag=>htmlAttribute(tag,'rel')==='canonical').map(tag=>htmlAttribute(tag,'href')).filter(Boolean);
   if(canonical.length===1){
    const next=new URL(linkURL(canonical[0]),allowed.url).href;
    if(next!==allowed.url){url=next;continue;}
   }
   return {...result,networkUsed:true};
  }
  throw Error('Maps lookup exceeded the redirect limit.');
 }catch(error){
  if(controller.signal.aborted)throw Error('Maps lookup timed out. You can enter the location manually.');
  throw error;
 }finally{clearTimeout(timer);}
}
module.exports={resolve};
