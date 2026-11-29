import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEvent, revalidate } from './github.mjs';
const baseSha='a'.repeat(40),headSha='b'.repeat(40),owner='contributor',repo='fork';
const event={pull_request:{number:7,base:{ref:'main',sha:baseSha,repo:{id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'}},head:{sha:headSha,repo:{id:9,name:repo,full_name:`${owner}/${repo}`,owner:{login:owner},private:false,visibility:'public'}}}};
const base=event.pull_request.base.repo,head=event.pull_request.head.repo,pr={state:'open',number:7,base:{repo:base,ref:'main',sha:baseSha},head:{repo:head,sha:headSha}},compare={status:'ahead',base_commit:{sha:baseSha},merge_base_commit:{sha:baseSha},ahead_by:1,behind_by:0,total_commits:1,commits:[{sha:headSha}],files:[{filename:'README.md',status:'modified',additions:1,deletions:0,changes:1,patch:'@@'}]};
function fakeFetch({prBody=pr,baseBody=base,headBody=head,compareBody=compare,mutateResponse}={}){const calls=[];const fetch=async(url,options)=>{calls.push({url,options});assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,undefined);const body=url.endsWith('/pulls/7')?prBody:url===`https://api.github.com/repos/${base.owner.login}/${base.name}`?baseBody:url===`https://api.github.com/repos/${head.owner.login}/${head.name}`?headBody:url.includes('/compare/')?compareBody:(()=>{throw new Error(`Unexpected URL: ${url}`)})();const response=new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});Object.defineProperty(response,'url',{value:url});mutateResponse?.(response);return response};fetch.calls=calls;return fetch}
const run=(opts={})=>revalidate(normalizeEvent(event),{fetch:fakeFetch(opts)});
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
test('validates real event, fork identity, routing and projected files',async()=>{const r=await run();assert.equal(r.status,'eligible');assert.deepEqual(r.compare.files,[compare.files[0]])});
test('rejects unsafe names and mutated/unbranded tuple shapes',async()=>{for(const name of ['.','..','../hestia',['fork'],{}]){const e=structuredClone(event);e.pull_request.head.repo.name=name;assert.throws(()=>normalizeEvent(e),/github_validation_failed/)}await assert.rejects(revalidate({number:7,baseSha,headSha,headRepoId:9,headOwner:owner,headRepo:repo},{fetch:fakeFetch()}),/github_validation_failed/)});
test('rejects stale identity and visibility contradictions',async t=>{await t.test('stale head',async()=>assert.rejects(run({prBody:{...pr,head:{...pr.head,sha:'c'.repeat(40)}}})));await t.test('private embedded base',async()=>assert.rejects(run({prBody:{...pr,base:{...pr.base,repo:{...base,private:true}}}})));await t.test('visibility flip',async()=>assert.rejects(run({headBody:{...head,private:true}})))});
test('enforces compare status/count/mergebase and limits',async()=>{for(const patch of [{status:'behind'},{ahead_by:2},{total_commits:33},{commits:[{sha:headSha},{sha:headSha}]},{merge_base_commit:{sha:headSha}},{files:Array.from({length:300},()=>compare.files[0])}])await assert.rejects(run({compareBody:{...compare,...patch}}))});
test('rejects content-length mismatch and malformed response metadata',async()=>{await assert.rejects(revalidate(normalizeEvent(event),{fetch:async url=>{const r=new Response('{}',{headers:{'content-type':'application/json','content-length':'9'}});Object.defineProperty(r,'url',{value:url});return r}}));await assert.rejects(revalidate(normalizeEvent(event),{fetch:fakeFetch({mutateResponse:r=>Object.defineProperty(r,'redirected',{value:true})})}))});
test('times out fetch ignoring abort',async()=>assert.rejects(revalidate(normalizeEvent(event),{timeoutMs:10,fetch:()=>new Promise(()=>{})}),e=>e.message==='github_timeout'));

test('cancels a response body resolved after timeout exactly once without another request',async()=>{
 const calls=[],cancelled=[];let signal;
 let resolveFetch;
 const fetch=(url,options)=>{calls.push({url,options});signal=options.signal;return new Promise(resolve=>{resolveFetch=resolve})};
 const pending=revalidate(normalizeEvent(event),{timeoutMs:10,fetch});
 await assert.rejects(pending,e=>e.message==='github_timeout');
 const body=new ReadableStream({cancel(){cancelled.push('late body')}});
 const response=new Response(body,{headers:{'content-type':'application/json'}});Object.defineProperty(response,'url',{value:calls[0].url});
 resolveFetch(response);await tick();
 assert.equal(signal.aborted,true);assert.deepEqual(cancelled,['late body']);assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.github.com/repos/phoenixuprising/hestia/pulls/7');
});
test('cancels a stalled active reader exactly once after timeout without another request',async()=>{
 const calls=[],cancelled=[];let signal,pulled;
 const pullSeen=new Promise(resolve=>{pulled=resolve});
 const body=new ReadableStream({pull(){pulled();},cancel(){cancelled.push('active body')}});
 const fetch=(url,options)=>{calls.push({url,options});signal=options.signal;const response=new Response(body,{headers:{'content-type':'application/json'}});Object.defineProperty(response,'url',{value:url});return Promise.resolve(response)};
 const pending=revalidate(normalizeEvent(event),{timeoutMs:15,fetch});
 await pullSeen;
 await assert.rejects(pending,e=>e.message==='github_timeout');
 await tick();assert.equal(signal.aborted,true);assert.equal(cancelled.length,1);assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.github.com/repos/phoenixuprising/hestia/pulls/7');
});
test('accepts pinned same-repo success with explicit public metadata',async()=>{
 const same={id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'};
 const samePr={...pr,base:{...pr.base,repo:same},head:{...pr.head,repo:same}};
 const sameEvent=structuredClone(event);sameEvent.pull_request.head.repo=same;
 const fetch=fakeFetch({prBody:samePr,baseBody:same,headBody:same});
 const result=await revalidate(normalizeEvent(sameEvent),{fetch});
 assert.equal(result.status,'eligible');assert.deepEqual(fetch.calls.map(call=>call.url),['https://api.github.com/repos/phoenixuprising/hestia/pulls/7','https://api.github.com/repos/phoenixuprising/hestia','https://api.github.com/repos/phoenixuprising/hestia/compare/'+baseSha+'...'+headSha+'?per_page=32']);
});
test('requires trustworthy standalone public visibility metadata',async t=>{
 await t.test('unknown head visibility private false rejects before Compare',async()=>{
  const {visibility,...unknown}=head;const fetch=fakeFetch({headBody:unknown});
  await assert.rejects(revalidate(normalizeEvent(event),{fetch}),e=>e.message==='github_validation_failed');
  assert.deepEqual(fetch.calls.map(call=>call.url),['https://api.github.com/repos/phoenixuprising/hestia/pulls/7','https://api.github.com/repos/contributor/fork']);
 });
 await t.test('nested base without visibility requires exact pinned standalone lookup',async()=>{
  const {visibility,...nested}=base;const prBody={...pr,base:{...pr.base,repo:nested}};
  const fetch=fakeFetch({prBody,baseBody:base,headBody:{...head,visibility:'public'}});
  const result=await revalidate(normalizeEvent(event),{fetch});
  assert.equal(result.status,'eligible');
  assert.deepEqual(fetch.calls.map(call=>call.url),['https://api.github.com/repos/phoenixuprising/hestia/pulls/7','https://api.github.com/repos/phoenixuprising/hestia','https://api.github.com/repos/contributor/fork','https://api.github.com/repos/phoenixuprising/hestia/compare/'+baseSha+'...'+headSha+'?per_page=32']);
 });
 await t.test('standalone base without visibility rejects after exact base lookup',async()=>{
  const {visibility,...unknownBase}=base;const {visibility:headVisibility,...publicHead}=head;
  const prBody={...pr,base:{...pr.base,repo:unknownBase}};
  const fetch=fakeFetch({prBody,baseBody:unknownBase,headBody:publicHead});
  await assert.rejects(revalidate(normalizeEvent(event),{fetch}),e=>e.message==='github_validation_failed');
  assert.deepEqual(fetch.calls.map(call=>call.url),['https://api.github.com/repos/phoenixuprising/hestia/pulls/7','https://api.github.com/repos/phoenixuprising/hestia']);
 });
 await t.test('standalone private base rejects after exact base lookup',async()=>{
  const {visibility,...nested}=base;const privateBase={...base,private:true};
  const prBody={...pr,base:{...pr.base,repo:nested}};
  const fetch=fakeFetch({prBody,baseBody:privateBase});
  await assert.rejects(revalidate(normalizeEvent(event),{fetch}),e=>e.message==='github_validation_failed');
  assert.deepEqual(fetch.calls.map(call=>call.url),['https://api.github.com/repos/phoenixuprising/hestia/pulls/7','https://api.github.com/repos/phoenixuprising/hestia']);
 });
 await t.test('contradictory nested base is rejected without fallback or Compare',async()=>{
  for(const contradictory of [{...base,private:true},{...base,visibility:'private'},{...base,private:false,visibility:'internal'}]){
   const {visibility,...nested}=contradictory;const prBody={...pr,base:{...pr.base,repo:nested,...('visibility'in contradictory?{repo:contradictory}:{})}};
   const fetch=fakeFetch({prBody});
   await assert.rejects(revalidate(normalizeEvent(event),{fetch}),e=>e.message==='github_validation_failed');
   assert.deepEqual(fetch.calls.map(call=>call.url),['https://api.github.com/repos/phoenixuprising/hestia/pulls/7']);
  }
 });
});
test('rejects Compare whose final commit differs from requested head',async()=>{
 const fetch=fakeFetch({compareBody:{...compare,commits:[{sha:'c'.repeat(40)}]}});
 await assert.rejects(revalidate(normalizeEvent(event),{fetch}),e=>e.message==='github_validation_failed');
 assert.deepEqual(fetch.calls.map(call=>call.url),['https://api.github.com/repos/phoenixuprising/hestia/pulls/7','https://api.github.com/repos/contributor/fork','https://api.github.com/repos/phoenixuprising/hestia/compare/'+baseSha+'...'+headSha+'?per_page=32']);
});

test('rejects stale, deleted, mismatched, and malformed identities at the expected request cutoff',async()=>{
 const cases=[
  ['stale base', {prBody:{...pr,base:{...pr.base,sha:'c'.repeat(40)}}}, 1],
  ['deleted head', {prBody:{...pr,head:{...pr.head,repo:null}}}, 1],
  ['head numeric id mismatch', {headBody:{...head,id:10}}, 2],
  ['head owner/name mismatch', {headBody:{...head,full_name:'elsewhere/fork'}}, 2],
  ['non-string event login', null, 0],
  ['non-string fresh login', {headBody:{...head,owner:{login:7}}}, 2],
 ];
 for(const [label,opts,cutoff] of cases){
  const fetch=fakeFetch(opts||{});
  if(label==='non-string event login'){const bad=structuredClone(event);bad.pull_request.head.repo.owner.login=7;assert.throws(()=>normalizeEvent(bad),e=>e.message==='github_validation_failed');assert.equal(fetch.calls.length,0);continue}
  await assert.rejects(revalidate(normalizeEvent(event),{fetch}),e=>e.message==='github_validation_failed',label);
  assert.equal(fetch.calls.length,cutoff,label);
  assert.deepEqual(fetch.calls.map(c=>c.url),[
   'https://api.github.com/repos/phoenixuprising/hestia/pulls/7',
   'https://api.github.com/repos/contributor/fork',
   'https://api.github.com/repos/phoenixuprising/hestia/compare/'+baseSha+'...'+headSha+'?per_page=32'
  ].slice(0,cutoff),label);
 }
});

test('does not cache successful repository metadata between revalidations',async()=>{
 const same={id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'};
 const e=structuredClone(event);e.pull_request.head.repo=same;
 const brandedTuple=normalizeEvent(e), goodPr={...pr,head:{...pr.head,repo:same}};
 const calls=[];let attempt=0;
 const fetch=async(url,options)=>{calls.push(url);const body=url.endsWith('/pulls/7')?goodPr:url.includes('/compare/')?compare:attempt++===0?same:{...same,id:99};const r=new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:url});return r};
 assert.equal((await revalidate(brandedTuple,{fetch})).status,'eligible');
 await assert.rejects(revalidate(brandedTuple,{fetch}),e=>e.message==='github_validation_failed');
 assert.equal(calls.filter(url=>url.endsWith('/pulls/7')).length,2);
});

test('uses only fixed routes, headers and projected Compare fields',async()=>{
 const body={...compare,html_url:'https://evil.invalid/pr',url:'https://evil.invalid/api',base_commit:{...compare.base_commit,url:'https://evil.invalid/blob'},merge_base_commit:{...compare.merge_base_commit,html_url:'https://evil.invalid/raw'},files:[{...compare.files[0],blob_url:'https://evil.invalid/blob',raw_url:'https://evil.invalid/raw',contents_url:'https://evil.invalid/contents'}],_links:{next:{href:'https://evil.invalid/next'}}};
 const fetch=fakeFetch({compareBody:body});const result=await revalidate(normalizeEvent(event),{fetch});
 const expectedHeaders={Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Accept-Encoding':'identity'};
 for(const {url,options} of fetch.calls){assert.match(url,/^https:\/\/api\.github\.com\/repos\/(?:phoenixuprising\/hestia\/pulls\/7|contributor\/fork|phoenixuprising\/hestia\/compare\/[a-f0-9]{40}\.\.\.[a-f0-9]{40}\?per_page=32)$/);assert.deepEqual(options.headers,expectedHeaders);assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,undefined);assert.equal(options.headers.Cookie,undefined)}
 assert.deepEqual(result.compare.files,[{filename:'README.md',status:'modified',additions:1,deletions:0,changes:1,patch:'@@'}]);
});

test('rejects malformed Compare shape and accepts genuinely diverged history',async()=>{
 await assert.rejects(run({compareBody:{...compare,files:{}}}),e=>e.message==='github_validation_failed');
 const diverged={...compare,status:'diverged',behind_by:1,merge_base_commit:{sha:'c'.repeat(40)}};
 assert.equal((await run({compareBody:diverged})).status,'eligible');
});

test('bounds streamed bytes and rejects malformed JSON and response metadata',async()=>{
 const requested='https://api.github.com/repos/phoenixuprising/hestia/pulls/7';
 async function streamed(chunks,{headers={'content-type':'application/json'},url=requested,status=200,redirected=false,maxBytes=8}={}){
  const calls=[],cancelled=[];let index=0;
  const body=new ReadableStream({pull(controller){if(index<chunks.length)controller.enqueue(chunks[index++]);else controller.close()},cancel(){cancelled.push(1)}});
  const fetch=async(url,options)=>{calls.push({url,options});const r=new Response(body,{status,headers});Object.defineProperty(r,'url',{value:url});Object.defineProperty(r,'redirected',{value:redirected});return r};
  const promise=revalidate(normalizeEvent(event),{fetch,maxBytes});return{promise,calls,cancelled};
 }
 const chunks=[new Uint8Array([123,34,120,34,58]),new Uint8Array([49,50,51,52]),new Uint8Array([53,54,125])];
 const over=await streamed(chunks);await assert.rejects(over.promise,e=>e.message==='github_validation_failed');assert.equal(over.cancelled.length,1);assert.equal(over.calls.length,1);
 for(const [label,bytes,meta] of [
  ['invalid utf8',[new Uint8Array([0xc3,0x28])],{}],['truncated json',[new TextEncoder().encode('{')],{}],
  ['wrong final url',[new TextEncoder().encode('{}')],{url:'https://api.github.com/other'}],['redirect',[new TextEncoder().encode('{}')],{redirected:true}],
  ['wrong status',[new TextEncoder().encode('{}')],{status:201}],['wrong media',[new TextEncoder().encode('{}')],{headers:{'content-type':'text/plain'}}],
  ['wrong encoding',[new TextEncoder().encode('{}')],{headers:{'content-type':'application/json','content-encoding':'gzip'}}],
 ]){const item=await streamed(bytes,meta);await assert.rejects(item.promise,e=>e.message==='github_validation_failed',label);assert.equal(item.calls.length,1,label)}
 const clean=await streamed([new TextEncoder().encode(JSON.stringify(pr))],{headers:{'content-type':'application/json','content-length':'1'},maxBytes:10000});
 await assert.rejects(clean.promise,e=>e.message==='github_validation_failed');assert.equal(clean.calls.length,1);
});
