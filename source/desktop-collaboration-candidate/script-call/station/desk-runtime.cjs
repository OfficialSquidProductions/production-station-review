'use strict';

const {spawn} = require('node:child_process');
const {createHash,randomBytes} = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const MAX_BYTES = 201*1024*1024;
const RECEIPTS = '_stationCollaborationReceipts';

async function boundedBody(request) {
  if (!request.body) return Buffer.alloc(0);
  const reader=request.body.getReader();
  const chunks=[];
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) return Buffer.concat(chunks,size);
      size+=value.byteLength;
      if (size>MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
}

async function startDesk({protocol, profile, packaged, bundledPython=false}) {
  const runtime = packaged ? path.join(process.resourcesPath,'desk') : path.resolve(__dirname,'../../desk');
  const workspace = path.join(profile,'planning','workspace.json');
  const schedule = await import(pathToFileURL(path.join(runtime,'web','station-schedule.mjs')).href);
  const token = randomBytes(32).toString('hex');
  const python=bundledPython ? path.join(process.resourcesPath,'..','Frameworks','Python3.framework','Versions','3.9','Resources','Python.app','Contents','MacOS','Python') : '/usr/bin/python3';
  const child = spawn(python, [
    '-E','-s','-B', path.join(runtime,'station_server.py'), '--port','0','--data',workspace,'--parent-pid',String(process.pid)
  ], {
    cwd:runtime,
    env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',PRODUCTION_STATION_DESK_TOKEN:token},
    stdio:['ignore','pipe','pipe']
  });
  let port;
  try {
    port=await new Promise((resolve,reject)=>{
      let output='', stderr='';
      const timer=setTimeout(()=>reject(Error('The planning engine did not start within 15 seconds.')),15000);
      child.stderr.on('data',data=>{stderr=(stderr+data).slice(-1400);});
      child.stdout.on('data',data=>{
        output=(output+data).slice(-2000);
        const match=output.match(/running at http:\/\/127\.0\.0\.1:(\d+)/);
        if (match) {clearTimeout(timer);resolve(Number(match[1]));}
      });
      child.once('error',error=>{clearTimeout(timer);reject(error);});
      child.once('exit',code=>{
        clearTimeout(timer);
        reject(Error('The planning engine stopped ('+code+'). '+stderr));
      });
    });
  } catch (error) { child.kill(); throw error; }

  function request(pathname, {headers,method,body}) {
    const outgoing = Object.fromEntries(headers);
    outgoing['X-Production-Station'] = token;
    if (body) outgoing['Content-Length'] = body.byteLength;
    return new Promise((resolve,reject)=>{
      const request=http.request({hostname:'127.0.0.1',port,path:pathname,method,headers:outgoing,agent:false},response=>{
        const chunks=[];
        let length=0;
        response.on('data',chunk=>{
          length+=chunk.length;
          if (length>MAX_BYTES) response.destroy(Error('The local response is too large.'));
          else chunks.push(chunk);
        });
        response.on('error',reject);
        response.on('aborted',()=>reject(Error('The local response ended early.')));
        response.on('end',()=>{
          const allowed=['content-type','content-disposition','content-security-policy','x-content-type-options','cache-control','etag'];
          const headers=Object.fromEntries(allowed.filter(key=>typeof response.headers[key]==='string').map(key=>[key,response.headers[key]]));
          const status=response.statusCode;
          if (!status||status<200||status>599) {reject(Error('Invalid local response.'));return;}
          resolve(new Response([204,205,304].includes(status)?null:Buffer.concat(chunks),{status,headers}));
        });
      });
      request.setTimeout(15000,()=>request.destroy(Error('The planning engine stopped responding.')));
      request.on('error',reject);
      request.end(body ? Buffer.from(body) : undefined);
    });
  }
  protocol.handle('production-station',async inbound=>{
    const url=new URL(inbound.url);
    const rawPath=url.pathname;
    if (url.hostname!=='desk'||url.search||url.username||url.password||url.port||rawPath.startsWith('/internal/')||
        !/^\/[\w./-]*$/.test(rawPath)||rawPath.split('/').some(part=>part.startsWith('.'))||
        !['GET','POST'].includes(inbound.method)) return new Response('Not found',{status:404});
    const headers=new Headers();
    for (const header of ['content-type','x-slate-local','x-filename']) {
      const value=inbound.headers.get(header);
      if (value) headers.set(header,value);
    }
    if (rawPath==='/api/workspace'&&inbound.method==='POST'&&inbound.headers.has('if-match'))
      headers.set('if-match',inbound.headers.get('if-match'));
    try {
      const body=inbound.method==='POST' ? await boundedBody(inbound) : undefined;
      if (body===null) return Response.json({error:'The request is too large.'},{status:413});
      return await request(rawPath,{method:inbound.method,headers,body});
    } catch (error) {
      console.error('Planning request failed',rawPath,error.message,error.cause?.code||'');
      return Response.json({error:'The local planning engine is unavailable.'},{status:503});
    }
  });
  function loadWorkspace() {
    const raw=fs.readFileSync(workspace);
    const value=JSON.parse(raw);
    const receipts=value[RECEIPTS]||{};
    delete value[RECEIPTS];
    return {workspace:value,receipts,revision:createHash('sha256').update(raw).digest('hex')};
  }
  return {
    schedule,
    stop:()=>child.kill(),
    collaborationWorkspace:loadWorkspace,
    collaborationReceipts(projectId) {
      if(!fs.existsSync(workspace))return [];
      return Object.values(loadWorkspace().receipts).filter(item=>item.projectId===projectId);
    },
    async commitCollaboration(value) {
      try {
        const response=await request('/internal/collaboration-commit',{
          method:'POST',headers:new Headers({'content-type':'application/json','x-slate-local':'1'}),
          body:Buffer.from(JSON.stringify(value))
        });
        if(!response.ok) throw Error((await response.json()).error||'Could not save the collaboration decision.');
      } catch(error) {
        // A local reply can be lost after the atomic replacement.
        const {operationId}=value.receipt;
        const saved=loadWorkspace();
        if(JSON.stringify(saved.receipts[operationId])!==JSON.stringify(value.receipt))throw error;
        return saved;
      }
      // Return the workspace and revision from the same durable read.
      return loadWorkspace();
    },
    read(projectId) {
      const value=JSON.parse(fs.readFileSync(workspace,'utf8'));
      if (value.activeProject !== projectId) throw Error('Switch to the active production and save before opening Script Call.');
      const project=value.projects.find(project=>project.id===projectId);
      if (!project) throw Error('The active production could not be read.');
      return project;
    }
  };
}

module.exports={startDesk};
