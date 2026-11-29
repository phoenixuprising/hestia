import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewRevision} from './review.mjs';

const baseSha='a'.repeat(40), headSha='b'.repeat(40);
const event={pull_request:{number:7,base:{ref:'main',sha:baseSha,repo:{id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'}},head:{sha:headSha,repo:{id:9,name:'fork',full_name:'contributor/fork',owner:{login:'contributor'},private:false,visibility:'public'}}}};
const base=event.pull_request.base.repo, head=event.pull_request.head.repo;
const pr={state:'open',number:7,base:{repo:base,ref:'main',sha:baseSha},head:{repo:head,sha:headSha}};
const file={filename:'web/app.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -1,1 +1,1 @@\n-old\n+new'};
const compare={status:'ahead',base_commit:{sha:baseSha},merge_base_commit:{sha:baseSha},ahead_by:1,behind_by:0,total_commits:1,commits:[{sha:headSha}],files:[file]};
function githubFetch({compareBody=compare, headBody=head}={}) {
 const calls=[];
 const fetch=async(url,options)=>{calls.push({url,options});const body=url.endsWith('/pulls/7')?pr:url==='https://api.github.com/repos/contributor/fork'?headBody:url.includes('/compare/')?compareBody:base;const response=new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});Object.defineProperty(response,'url',{value:url});return response};
 fetch.calls=calls;return fetch;
}
const completed=()=>JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'{"findings":[]}'}]}]});
function providerFetch(calls, {failureAt=[]}={}) {return async(url,options)=>{calls.push({url,options});if(failureAt.includes(calls.length))throw Error('provider failure');const raw=completed();return {url,redirected:false,status:200,headers:{get:n=>n==='content-type'?'application/json':n==='content-length'?String(Buffer.byteLength(raw)):null},body:{getReader(){let done=false;return{read:async()=>done?{done:true}:(done=true,{done:false,value:new TextEncoder().encode(raw)}),cancel(){}}}}}}}

test('runs three independent prepared passes and revalidates exact public revision four times',async()=>{
 const gh=githubFetch(), calls=[], out=await reviewRevision(event,{githubFetch:gh,openaiFetch:providerFetch(calls),apiKey:'synthetic-key'});
 assert.equal(out.status,'reviewed');assert.match(out.summary,/Coverage: complete/);assert.equal(gh.calls.filter(x=>x.url.endsWith('/pulls/7')).length,4);
 assert.equal(calls.length,3);assert.ok(calls.every(x=>x.url==='https://api.openai.com/v1/responses'));
 assert.ok(calls.every(x=>x.options.headers.Authorization==='Bearer synthetic-key'));
 const bodies=calls.map(x=>JSON.parse(x.options.body));assert.equal(new Set(bodies.map(body=>body.instructions)).size,3);assert.equal(new Set(bodies.map(body=>JSON.stringify(body.text.format.schema.properties.findings.items.properties.ruleId.enum))).size,3);assert.deepEqual(bodies.map(x=>x.input),Array(3).fill(bodies[0].input));assert.equal(out.report.version,2);assert.deepEqual(out.report.accessibility,{findings:[]});
 for(const {options} of gh.calls)assert.equal(options.headers.Authorization,undefined);
});
test('stale revalidation at each pull boundary suppresses findings before later passes',async()=>{
 for(const boundary of [1,2,3,4]){
  const gh=githubFetch();let pulls=0,posts=0;
  const dynamic=async(url,options)=>{if(url.endsWith('/pulls/7')){pulls++;if(pulls===boundary){const response=await gh(url,options);const current=await response.json();const stale={...current,head:{...current.head,sha:'c'.repeat(40)}};const changed=new Response(JSON.stringify(stale),{headers:{'content-type':'application/json'}});Object.defineProperty(changed,'url',{value:url});return changed;}}return gh(url,options)};
  const out=await reviewRevision(event,{githubFetch:dynamic,openaiFetch:async()=>{posts++;return providerFetch([])('https://api.openai.com/v1/responses',{})},apiKey:'synthetic-key'});
  assert.deepEqual(out,{status:'unavailable'});assert.equal(pulls,boundary);assert.equal(posts,boundary-1);
 }
});
test('ineligible, empty and unsafe-only projections make no provider requests',async()=>{
 for(const files of [[],[{...file,patch:'@@ -1,1 +1,1 @@\n-secret: SYNTHETIC_SECRET_SENTINEL\n+safe'}]]){const gh=githubFetch({compareBody:{...compare,files}});let posts=0;const out=await reviewRevision(event,{githubFetch:gh,openaiFetch:async()=>{posts++},apiKey:'synthetic-key'});assert.deepEqual(out,{status:'unavailable'});assert.equal(posts,0)}
});
test('each pass fails independently without suppressing other validated passes',async()=>{
 for(const failureAt of [[1],[1,2],[3],[1,2,3]]){
  const calls=[],out=await reviewRevision(event,{githubFetch:githubFetch(),openaiFetch:providerFetch(calls,{failureAt}),apiKey:'synthetic-key'});
  assert.equal(out.status,'reviewed');assert.equal(calls.length,3);
  for(const [index,name] of ['security','privacy','accessibility'].entries())assert.deepEqual(out.report[name],failureAt.includes(index+1)?null:{findings:[]});
  assert.match(out.summary,/Unavailable/);assert.doesNotMatch(JSON.stringify(out),/synthetic-key|provider failure/);
 }
});
test('compare metadata changes that preserve model projection suppress rendering',async()=>{
 let compares=0;
 const gh=githubFetch();const dynamic=async(url,options)=>{const response=await gh(url,options);if(url.includes('/compare/')){compares++;if(compares===4){const original=await response.json();const changed={...original,files:[{...file,filename:'web/other.mjs'}]};const replacement=new Response(JSON.stringify(changed),{headers:{'content-type':'application/json'}});Object.defineProperty(replacement,'url',{value:url});return replacement}}return response};
 const out=await reviewRevision(event,{githubFetch:dynamic,openaiFetch:providerFetch([]),apiKey:'synthetic-key'});
 assert.deepEqual(out,{status:'unavailable'});assert.equal(compares,4);
});

test('identity or public visibility change suppresses the review at later revalidation boundaries',async()=>{
 for(const boundary of [1,2,3,4]){
  const gh=githubFetch();let pulls=0,posts=0;
  const dynamic=async(url,options)=>{
   if(url.endsWith('/pulls/7')){pulls++;if(pulls===boundary){const response=await gh(url,options);const current=await response.json();const changed={...current,head:{...current.head,repo:boundary===2?{...current.head.repo,private:true}:null}};const replacement=new Response(JSON.stringify(changed),{headers:{'content-type':'application/json'}});Object.defineProperty(replacement,'url',{value:url});return replacement;}}
   if(url==='https://api.github.com/repos/contributor/fork'&&pulls>=boundary)return gh(url,options);
   return gh(url,options);
  };
  assert.deepEqual(await reviewRevision(event,{githubFetch:dynamic,openaiFetch:async()=>{posts++;return providerFetch([])('https://api.openai.com/v1/responses',{})},apiKey:'synthetic-key'}),{status:'unavailable'});
  assert.equal(posts,boundary-1);
 }
});
test('invalid decoder output does not contaminate a valid independent pass',async()=>{
 const calls=[];let n=0;
 const fetch=async(url,options)=>{calls.push({url,options});if(++n===1){const raw=JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'{"findings":[{"freeform":"DO_NOT_REFLECT_SENTINEL"}]}'}]}]});return {url,redirected:false,status:200,headers:{get:k=>k==='content-type'?'application/json':k==='content-length'?String(Buffer.byteLength(raw)):null},body:{getReader(){let done=false;return{read:async()=>done?{done:true}:(done=true,{done:false,value:new TextEncoder().encode(raw)}),cancel(){}}}}};}return providerFetch([])(url,options)};
 const out=await reviewRevision(event,{githubFetch:githubFetch(),openaiFetch:fetch,apiKey:'synthetic-key'});
 assert.equal(out.status,'reviewed');assert.match(out.summary,/Security: Unavailable/);assert.match(out.summary,/Privacy:/);assert.doesNotMatch(out.summary,/DO_NOT_REFLECT_SENTINEL|freeform/);
});
test('partial coverage can review eligible changes; incomplete limits make zero posts',async()=>{
 const partial={...compare,files:[file,{filename:'README.md',status:'modified',additions:0,deletions:0,changes:0,patch:'not a patch'}]};
 const partialOut=await reviewRevision(event,{githubFetch:githubFetch({compareBody:partial}),openaiFetch:providerFetch([]),apiKey:'synthetic-key'});assert.equal(partialOut.status,'reviewed');assert.match(partialOut.summary,/Coverage: partial/);
 const limited={...compare,files:Array.from({length:31},(_,i)=>({...file,filename:`web/file${i}.mjs`}))};let posts=0;
 const limitedOut=await reviewRevision(event,{githubFetch:githubFetch({compareBody:limited}),openaiFetch:async()=>{posts++},apiKey:'synthetic-key'});assert.deepEqual(limitedOut,{status:'unavailable'});assert.equal(posts,0);
});
test('provider response failure does not leak text and is not retried',async()=>{
 const calls=[];const out=await reviewRevision(event,{githubFetch:githubFetch(),openaiFetch:async(...args)=>{calls.push(args);throw Error('SYNTHETIC_SECRET_SENTINEL')},apiKey:'synthetic-key'});
 assert.equal(calls.length,3);assert.equal(out.status,'reviewed');assert.doesNotMatch(JSON.stringify(out),/SYNTHETIC_SECRET_SENTINEL/);
});
