const API='https://api.github.com/repos/phoenixuprising/hestia/pulls/';
const MAX_BYTES=1024*1024;
const fail=()=>{throw new Error('public_pr_validation_failed')};

export async function fetchPublicPrEvent(number,{fetch:fetchImpl,timeoutMs=8000,expectedAuthorId}={}) {
  if(!Number.isSafeInteger(number)||number<1||number>2147483647||typeof fetchImpl!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||expectedAuthorId!==undefined&&(!Number.isSafeInteger(expectedAuthorId)||expectedAuthorId<=0))fail();
  const url=API+String(number),ctl=new AbortController();let expired=false,active=null;const cancelled=new WeakSet();
  const cancel=resource=>{if(!resource||(typeof resource!=='object'&&typeof resource!=='function')||cancelled.has(resource))return;cancelled.add(resource);try{const result=resource.cancel?.();if(result&&typeof result.then==='function')void result.catch(()=>{})}catch{}};
  let rejectDeadline;
  const deadline=new Promise((_,reject)=>{rejectDeadline=reject});
  const timer=setTimeout(()=>{expired=true;ctl.abort();cancel(active);rejectDeadline(new Error('timeout'))},timeoutMs);
  const check=()=>{if(expired||ctl.signal.aborted){cancel(active);throw new Error('public_pr_timeout')}};
  try {
    const result=await Promise.race([(async()=>{
      check();let response;
      try{response=await fetchImpl(url,{method:'GET',headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Accept-Encoding':'identity'},redirect:'error',signal:ctl.signal})}catch{check();fail()}
      active=response?.body;check();
      if(response.url!==url||response.redirected!==false||response.status!==200||!/^application\/json(?:\s*;|$)/i.test(response.headers?.get?.('content-type')||'')||response.headers?.get?.('content-encoding')!=null&&response.headers.get('content-encoding').toLowerCase()!=='identity')fail();
      const length=response.headers.get('content-length');
      if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BYTES))fail();
      const reader=response.body?.getReader?.();if(!reader)fail();active=reader;
      const chunks=[];let size=0;
      try {
        while(true){check();const chunk=await reader.read();check();if(chunk.done)break;if(!(chunk.value instanceof Uint8Array)||chunk.value.byteLength===0)fail();size+=chunk.value.byteLength;if(size>MAX_BYTES)fail();chunks.push(chunk.value)}
      } catch {cancel(reader);check();fail()}
      if(size===0||length!==null&&Number(length)!==size)fail();
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
      let pr;try{pr=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{fail()}
      if(pr?.number!==number||pr.state!=='open'||!pr.base||!pr.head||expectedAuthorId!==undefined&&pr.user?.id!==expectedAuthorId)fail();
      const projectRepo=repo=>({id:repo?.id,name:repo?.name,full_name:repo?.full_name,owner:{login:repo?.owner?.login},private:repo?.private,visibility:repo?.visibility});
      const pullRequest={number:pr.number,base:{ref:pr.base.ref,sha:pr.base.sha,repo:projectRepo(pr.base.repo)},head:{sha:pr.head.sha,repo:projectRepo(pr.head.repo)}};
      if(expectedAuthorId!==undefined)pullRequest.user={id:expectedAuthorId};
      return {pull_request:pullRequest};
    })(),deadline]);
    return result;
  } catch {cancel(active);throw new Error(expired?'public_pr_timeout':'public_pr_validation_failed')} finally {clearTimeout(timer);active=null}
}
