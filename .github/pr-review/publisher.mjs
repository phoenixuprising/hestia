import {createHash} from 'node:crypto';
import {normalizeEvent,revalidate} from './github.mjs';
import {minimizeCompare,formatReview,formatInlineComments,revalidatePass,SECURITY_TAXONOMY,PRIVACY_TAXONOMY,ACCESSIBILITY_TAXONOMY} from './core.mjs';
const API='https://api.github.com/repos/phoenixuprising/hestia/pulls/', MAX=32768, MARK='<!-- hestia-pr-review:v2:1472606882:';
const unavailable=()=>({status:'unavailable'});
function parseReport(report){
 if(!report||typeof report!=='object'||Array.isArray(report)||Object.keys(report).sort().join(',')!=='accessibility,compareDigest,privacy,security,tuple,version'||report.version!==2||!/^[a-f0-9]{64}$/.test(report.compareDigest)||Buffer.byteLength(JSON.stringify(report))>MAX)return null;
 const t=report.tuple;if(!t||typeof t!=='object'||Array.isArray(t)||Object.keys(t).sort().join(',')!=='baseSha,headOwner,headRepo,headRepoId,headSha,number')return null;
 try{return normalizeEvent({pull_request:{number:t.number,base:{ref:'main',sha:t.baseSha,repo:{id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'}}},head:{sha:t.headSha,repo:{id:t.headRepoId,name:t.headRepo,full_name:`${t.headOwner}/${t.headRepo}`,owner:{login:t.headOwner}}}}})}catch{return null}
}
async function request(fetch,url,token,method='GET',body,timeoutMs=8000){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>8000)return null;
 const ctl=new AbortController();let timer,reader=null,responseBody=null,cancelled=false,expired=false;
 const cancel=()=>{const resource=reader??responseBody;if(!resource||cancelled)return;cancelled=true;try{const result=reader?reader.cancel():resource.cancel?.();Promise.resolve(result).catch(()=>{})}catch{}};
 const work=(async()=>{try{const response=await fetch(url,{method,redirect:'error',signal:ctl.signal,headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Accept-Encoding':'identity','Authorization':`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});responseBody=response?.body;
  if(expired||response.url!==url||response.redirected!==false){cancel();return null;}
  if(response.status!==(method==='POST'?201:200)){cancel();return null}
  const headers=response.headers,ct=headers?.get?.('content-type'),enc=headers?.get?.('content-encoding'),length=headers?.get?.('content-length');
  if(typeof ct!=='string'||!/^application\/json(?:\s*;|\s*$)/i.test(ct)||enc!==null&&enc.toLowerCase()!=='identity'){cancel();return null;}
  if(length!==null&&(!/^(?:0|[1-9]\d*)$/.test(length)||!Number.isSafeInteger(Number(length))||Number(length)>1_048_576)){cancel();return null;}
  reader=response.body?.getReader?.();if(!reader){cancel();return null;}let bytes=[],size=0;
  while(true){const result=await reader.read();if(expired){cancel();return null;}if(!result||typeof result!=='object'){cancel();return null;}const {done,value}=result;if(done)break;if(!(value instanceof Uint8Array)||!value.byteLength){cancel();return null;}size+=value.byteLength;if(size>1_048_576){cancel();return null;}bytes.push(value)}
  if(length!==null&&size!==Number(length)){cancel();return null;}
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(bytes))}catch{cancel();return null;}
  try{return {status:response.status,data:JSON.parse(text),headers}}catch{cancel();return null;}
 }catch{cancel();return null}})();const deadline=new Promise(resolve=>{timer=setTimeout(()=>{expired=true;ctl.abort();cancel();resolve(null)},timeoutMs)});
 try{return await Promise.race([work,deadline])}finally{clearTimeout(timer)}
}
function marker(t){return `${MARK}${t.baseSha}:${t.headSha}-->`}
function botMatch(review,t){return review?.user?.login==='github-actions[bot]'&&review.user.id===41898282&&review.user.type==='Bot'&&review.state==='COMMENTED'&&review.commit_id===t.headSha&&typeof review.body==='string'&&review.body.includes(marker(t))}
export async function publishReview(report,{fetch,token,timeoutMs=8000}={}){
 try{
 if(typeof fetch!=='function'||typeof token!=='string'||!token||/[\r\n]/.test(token)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>8000)return unavailable();
 const tuple=parseReport(report);if(!tuple)return unavailable();
  const initial=await revalidate(tuple,{fetch});if(initial.status!=='eligible')return unavailable();const digest=createHash('sha256').update(JSON.stringify(initial.compare)).digest('hex');if(digest!==report.compareDigest)return unavailable();
  const projection=minimizeCompare(initial.compare);if(!['complete','partial'].includes(projection.coverage)||!projection.hunks.length)return unavailable();
  const security=revalidatePass(report.security,projection,SECURITY_TAXONOMY),privacy=revalidatePass(report.privacy,projection,PRIVACY_TAXONOMY),accessibility=revalidatePass(report.accessibility,projection,ACCESSIBILITY_TAXONOMY);
  const url=`${API}${tuple.number}/reviews`,listed=await request(fetch,`${url}?per_page=100`,token,'GET',undefined,timeoutMs);if(!listed||!Array.isArray(listed.data)||listed.headers?.get?.('link')?.includes('rel="next"'))return unavailable();
  if(listed.data.some(r=>botMatch(r,tuple)))return {status:'already_published'};
  const current=await revalidate(tuple,{fetch});if(current.status!=='eligible'||createHash('sha256').update(JSON.stringify(current.compare)).digest('hex')!==report.compareDigest)return unavailable();
  const currentProjection=minimizeCompare(current.compare);if(!['complete','partial'].includes(currentProjection.coverage)||!currentProjection.hunks.length)return unavailable();
  const currentSecurity=revalidatePass(report.security,currentProjection,SECURITY_TAXONOMY),currentPrivacy=revalidatePass(report.privacy,currentProjection,PRIVACY_TAXONOMY),currentAccessibility=revalidatePass(report.accessibility,currentProjection,ACCESSIBILITY_TAXONOMY);
  const body=`${marker(tuple)}\n\n${formatReview(currentProjection,currentSecurity,currentPrivacy,currentAccessibility)}`;
  const comments=formatInlineComments(currentProjection,currentSecurity,currentPrivacy,currentAccessibility).map(({path,line,side,body})=>({path,line,side,body}));
  const posted=await request(fetch,url,token,'POST',{event:'COMMENT',commit_id:tuple.headSha,body:`Advisory only: heuristic findings are not approval, a guarantee, or a substitute for expert review.\n\n${body}`,comments},timeoutMs);
  if(!posted||posted.status!==201||!posted.data||posted.data.commit_id!==tuple.headSha||posted.data.state!=='COMMENTED'||!Number.isSafeInteger(posted.data.id))return unavailable();
  return {status:'published'};
 }catch{return unavailable()}
}
