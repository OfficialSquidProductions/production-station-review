'use strict';

// Included only in packaged QA builds. Runs fixed synthetic checks without
// opening a Chromium or Node debugger port.
const fs=require('node:fs/promises'), path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');

function createNativeDriver({app,profile}){
  const folder=path.join(profile,'vault-native-driver');
  let rtcWindows=0;
  app.on('browser-window-created',(_event,window)=>{
    window.webContents.once('did-finish-load',()=>{
      if(window.webContents.getURL().endsWith('/rtc.html'))rtcWindows++;
    });
  });
  async function publish(name,data){
    await fs.mkdir(folder,{recursive:true,mode:0o700});
    const file=path.join(folder,name);
    await fs.writeFile(file+'.tmp',JSON.stringify(data),{mode:0o600});
    await fs.rename(file+'.tmp',file);
  }
  const stage=value=>publish('stage.json',{value,name:app.getName(),electron:process.versions.electron});
  async function run(win){
    async function evalPage(fn,args={}){
      if(win.webContents.getURL()!=='production-station://desk/')throw Error('Planning page unavailable.');
      return win.webContents.executeJavaScript('('+String(fn)+')('+JSON.stringify(args)+')');
    }
    const ready=await evalPage(async()=>{
      for(let tries=0;tries<300;tries++){
        if(document.querySelector('#save-status')?.textContent==='✓ Saved'&&window.stationCollaboration)return true;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      return false;
    });
    if(!ready)throw Error('Planning renderer did not finish startup.');
    await stage('planning-ready');
    for(let seq=1;seq<=300&&!win.isDestroyed();seq++){
      const file=path.join(folder,'in-'+seq+'.json');
      let input;
      while(!input&&!win.isDestroyed()){
        try{
          if((await fs.stat(file)).size>8192)throw Error('Invalid QA fixture.');
          input=JSON.parse(await fs.readFile(file,'utf8'));
        }catch(error){if(error.code!=='ENOENT')throw error; await sleep(25);}
      }
      if(!input)break;
      await fs.unlink(file);
      const allowed=['status','prepareDevicePairing','completeDevicePairing','start','join','confirmPeer',
        'approveJoin','approveSuggestion','acquireField','submitSuggestion','createInvite','revoke','leave','end'];
      try{
        let value;
        if(input.action==='quit'){
          await publish('out-'+seq+'.json',{value:true});
          app.quit();
          return;
        }
        if(input.action==='rtcWindows')value=rtcWindows;
        else if(input.action==='createFixture')value=await evalPage(async({crew})=>{
          const fixture={Orchid:{title:'Fictional Orchid crew',lens:'35',place:'ORCHID'},
            Cobalt:{title:'Fictional Cobalt crew',lens:'40',place:'COBALT'}}[crew]||
            {title:'Fictional Station vault fixture',lens:'35',place:''};
          const wait=async (label,read)=>{
            const deadline=Date.now()+5000;
            while(Date.now()<deadline){
              const found=await read();
              if(found)return found;
              await new Promise(resolve=>setTimeout(resolve,40));
            }
            throw Error('Synthetic Shot List setup timed out at '+label+'.');
          };
          const query=selector=>document.querySelector(selector);
          const ready=selector=>wait(selector,()=>{
            const control=query(selector);
            return control?.getClientRects().length&&!control.disabled&&control;
          });
          const click=async selector=>(await ready(selector)).click();
          const fill=async(selector,value)=>{
            const field=await ready(selector);
            field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
          };
          const saved=()=>query('#save-status')?.textContent==='✓ Saved';
          const snapshot=async()=>{
            const response=await fetch('/api/workspace',{cache:'no-store'});
            if(!response.ok)throw Error('The synthetic planning workspace could not be read.');
            return response.json();
          };
          const old=(await snapshot()).activeProject;
          const {title,lens,place}=fixture;
          await click('#new-open');
          await fill('#modal[open] [data-field="modal-value"]',title);
          await click('#modal[open] #modal-ok');
          await wait('new production displayed',()=>query('#production-title')?.value===title&&!query('#modal[open]'));
          const projectId=await wait('new production saved',async()=>{
            if(!saved())return false;
            const workspace=await snapshot();
            return workspace.activeProject!==old&&workspace.activeProject;
          });
          await click('#import-open');
          await fill('#modal[open] #paste-script','INT. '+(place?place+' ':'')+'STAGE - DAY #1#\n\nA fictional scene.');
          await click('#modal[open] #import-submit');
          await wait('script import committed',()=>{
            const error=query('#modal[open] #modal-error')?.textContent;
            if(error)throw Error('Synthetic script import failed: '+error);
            return !query('#modal[open]')&&saved()&&query('#scene-picker option');
          });
          await click('[data-view="shots"]');
          await wait('Shot List active',()=>query('[data-view="shots"]')?.getAttribute('aria-current')==='page');
          await click('#add-scene');
          await fill('#modal[open] #new-shot-description','Fictional vault fixture shot');
          await click('#modal[open] #new-shot-save');
          await fill('[data-shot-field="lens"]',lens);
          await wait('fixture lens saved',async()=>{
            if(!saved())return false;
            const workspace=await snapshot();
            const project=workspace.projects.find(item=>item.id===projectId);
            return workspace.activeProject===projectId&&project?._shots?.some(shot=>shot.lens===lens);
          });
          return projectId;
        },input.data||{});
        else if(input.action==='readLens')value=await evalPage(()=>document.querySelector('[data-shot-field="lens"]')?.value);
        else if(input.action==='readCollaborationStatus')value=await evalPage(async()=>{
          window.stationCollabUI.setState(await window.stationCollaboration.request('status',{}));
          window.stationCollabUI.open();
          const dialog=document.getElementById('station-collab');
          const message=dialog.querySelector('[role=status]').textContent;
          dialog.close();
          return message;
        });
        else if(input.action==='readPersistedFixtureLens')value=await evalPage(async({projectId,crew})=>{
          const response=await fetch('/api/workspace',{cache:'no-store'});
          if(!response.ok)throw Error('The synthetic planning workspace could not be read.');
          const project=(await response.json()).projects.find(item=>item.id===projectId);
          const title=['Orchid','Cobalt'].includes(crew)?'Fictional '+crew+' crew':'Fictional Station vault fixture';
          if(![project?.title,project?.project,project?.name].includes(title))
            throw Error('The generated synthetic fixture was not found.');
          return project._shots?.find(shot=>shot.description==='Fictional vault fixture shot')?.lens??project._shots?.[0]?.lens;
        },input.data);
        else if(input.action==='fixturePresence')value=await evalPage(({targetId,x})=>{
          const api=window.stationCollaboration;
          if(!globalThis.stationTwoCrewPresence){
            globalThis.stationTwoCrewPresence={seen:[],latest:null};
            api.onPresence(packet=>{
              const probe=globalThis.stationTwoCrewPresence;
              probe.latest=packet;
              if(Array.isArray(packet?.rows)&&packet.rows.length){
                probe.seen.push(...packet.rows.map(row=>row.name));
                if(probe.seen.length>40)probe.seen.splice(0,probe.seen.length-40);
              }
            });
          }
          api.workspace('shots');
          api.presence({view:'shots',point:[targetId,x,300],selected:targetId});
          return true;
        },input.data);
        else if(input.action==='fixturePresenceStatus')value=await evalPage(()=>globalThis.stationTwoCrewPresence);
        else if(allowed.includes(input.action))value=await evalPage(
          ({action,data})=>window.stationCollaboration.request(action,data),{action:input.action,data:input.data||{}});
        else throw Error('Unsupported QA fixture step.');
        await publish('out-'+seq+'.json',{value});
      }catch(error){await publish('out-'+seq+'.json',{failure:String(error.message).slice(0,180)});}
    }
    throw Error('The native QA driver did not finish.');
  }
  return {stage,run};
}

module.exports={createNativeDriver};
