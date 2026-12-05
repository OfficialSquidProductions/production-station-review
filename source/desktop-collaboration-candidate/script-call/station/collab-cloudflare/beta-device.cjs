'use strict';

const device=require('./device-proof.cjs');

function service(endpoint,loopback){
  const url=new URL(endpoint);
  const local=loopback===true&&url.protocol==='http:'&&url.hostname==='127.0.0.1';
  if((url.protocol!=='https:'&&!local)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)
    throw Error('The online collaboration service requires HTTPS.');
  return url;
}

async function exchange({url,key,request,op,data,signal}){
  const body=JSON.stringify(data);
  const timeout=AbortSignal.timeout(5000);
  const response=await request(new URL('/station/v1/'+op,url),{
    method:'POST',body,redirect:'error',credentials:'omit',cache:'no-store',
    signal:signal?AbortSignal.any([signal,timeout]):timeout,
    headers:{'content-type':'application/json','x-station-device-proof':await device.proof(key,url.origin,op,'',body)}
  });
  if(!response.ok){
    await response.body?.cancel();
    const error=new Error({
      423:'Online collaboration is paused.',
      429:'Online collaboration has reached a limit. Try again later.',
      503:'Online collaboration is unavailable. Your local projects can still be used.'
    }[response.status]||'This device could not be authorized for online collaboration.');
    error.status=response.status;
    throw error;
  }
  const reader=response.body.getReader();
  const buffer=new Uint8Array(3500);
  let length=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      if(length+value.length>buffer.length){
        await reader.cancel();
        throw Error('Invalid authorization response.');
      }
      buffer.set(value,length);length+=value.length;
    }
  }finally{reader.releaseLock();}
  return JSON.parse(new TextDecoder().decode(buffer.subarray(0,length)));
}

async function pairBetaDevice({endpoint,loopback,privateKey,eligibility,request=fetch,signal}){
  const url=service(endpoint,loopback), key=await device.privateKey(privateKey);
  const {receipt}=await exchange({url,key,request,op:'device-enroll',data:{eligibility},signal});
  const payload=device.claims(receipt).data;
  if(payload.type!=='device'||payload.audience!==url.origin)throw Error('Invalid device receipt.');
  return receipt;
}

async function pairInstallDevice({endpoint,loopback,publicKey,privateKey,request=fetch,signal}){
  signal?.throwIfAborted();
  const url=service(endpoint,loopback), key=await device.privateKey(privateKey);
  const {challenge}=await exchange({url,key,request,op:'install-challenge',data:{key:publicKey},signal});
  const challengeData=device.claims(challenge).data;
  if(challengeData.type!=='install-challenge'||challengeData.audience!==url.origin||
    challengeData.key!==publicKey||!Number.isSafeInteger(challengeData.until)||challengeData.until<=Date.now())
    throw Error('Invalid online setup challenge.');
  signal?.throwIfAborted();
  const {receipt}=await exchange({url,key,request,op:'install-enroll',data:{challenge},signal});
  const data=device.claims(receipt).data;
  if(data.type!=='device'||data.audience!==url.origin||data.key!==publicKey||
    !Number.isSafeInteger(data.until)||data.until<=Date.now())
    throw Error('Invalid device receipt.');
  return receipt;
}

function betaDeviceAuthorization({endpoint,loopback,privateKey,receipt,request=fetch}){
  const url=service(endpoint,loopback);
  return async options=>{
    if(service(options.endpoint,options.loopback).origin!==url.origin)throw Error('The enrollment belongs to a different service.');
    const key=await device.privateKey(privateKey);
    const enrolled=device.claims(receipt).data;
    async function getGrant(signal){
      const {grant,expiresAt,renewable}=await exchange({url,key,request,op:'device-grant',data:{receipt},signal});
      const remaining=expiresAt-Date.now();
      if(!Number.isSafeInteger(expiresAt)||remaining<=0)throw Error('The online collaboration authorization expired.');
      const data=device.claims(grant).data;
      if(data.type!=='grant'||data.audience!==url.origin||data.key!==enrolled.key||
        data.device!==enrolled.device||data.until!==expiresAt)throw Error('Invalid service authorization.');
      return {grant,expiresAt,renewable:renewable===true,refreshAt:expiresAt-Math.min(60_000,remaining/3)};
    }
    let current=await getGrant(options.signal), pending;
    options.trace?.('grant_received',Math.max(0,current.expiresAt-Date.now()));
    const renewal=new AbortController();
    return {
      get renewable(){return current.renewable;},
      get refreshAt(){return current.refreshAt;},
      async renew(){
        renewal.signal.throwIfAborted();
        if(!current.renewable||Date.now()<current.refreshAt)return;
        pending??=getGrant(renewal.signal).then(next=>{
          renewal.signal.throwIfAborted();
          if(!next.renewable||next.expiresAt<=current.expiresAt)
            throw Object.assign(Error('The service could not renew this session.'),{status:403});
          current=next;
          options.trace?.('grant_renewed',Math.max(0,current.expiresAt-Date.now()));
        }).finally(()=>{pending=undefined;});
        await pending;
      },
      stopRenewal(){renewal.abort();},
      async http(op,secret,body){
        const {grant}=current;
        return {
          authorization:'Bearer '+grant,
          'x-station-device-proof':await device.proof(key,url.origin,op,grant+'.'+secret,body)
        };
      },
      async socket(ticket){
        const {grant}=current;
        return ['grant.'+grant,'proof.'+await device.proof(key,url.origin,'relay-socket',grant,ticket),'ticket.'+ticket];
      }
    };
  };
}

module.exports={pairBetaDevice,pairInstallDevice,betaDeviceAuthorization};
