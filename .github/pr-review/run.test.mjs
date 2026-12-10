import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from './run.mjs';

const baseSha='a'.repeat(40), headSha='b'.repeat(40);
const base={id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'};
const head={id:9,name:'fork',full_name:'contributor/fork',owner:{login:'contributor'},private:false,visibility:'public'};
const event={action:'opened',repository:base,pull_request:{number:7,user:{id:249516},base:{ref:'main',sha:baseSha,repo:base},head:{sha:headSha,repo:head},title:'PRIVATE_TITLE_SENTINEL',body:'PRIVATE_BODY_SENTINEL'}};
const compare={status:'ahead',base_commit:{sha:baseSha},merge_base_commit:{sha:baseSha},ahead_by:1,behind_by:0,total_commits:1,commits:[{sha:headSha}],files:[{filename:'web/app.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -1,1 +1,1 @@\n-old\n+new'}]};
const pr={state:'open',number:7,user:{id:249516},base:{repo:base,ref:'main',sha:baseSha},head:{repo:head,sha:headSha}};
const validEnv={GITHUB_REPOSITORY:'phoenixuprising/hestia',GITHUB_REPOSITORY_ID:'1472606882',GITHUB_EVENT_NAME:'pull_request_target',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_SHA:'c'.repeat(40),GITHUB_EVENT_PATH:'/event',GITHUB_STEP_SUMMARY:'/summary'};
function harness({value=event,env={...validEnv},fetch:fetchImpl=async()=>{throw Error('unexpected network')}}={}) {
 const summary=[];let actual=value===null?new Uint8Array():new TextEncoder().encode(JSON.stringify(value));
 const fs={stat:async()=>({size:actual.byteLength}),readFile:async()=>actual,appendFile:async(_path,text)=>summary.push(text)};
 return {fs,env,fetch:fetchImpl,summary,value,setValue:next=>{actual=new TextEncoder().encode(JSON.stringify(next));},run:args=>run(args,{fs,env,fetch:fetchImpl})};
}
function github() {return async url=>{const body=url.endsWith('/pulls/7')?pr:url==='https://api.github.com/repos/contributor/fork'?head:url.includes('/compare/')?compare:base;const r=new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:url});return r;};}
function dispatchHarness(inputs,{paid=false,env={...validEnv,GITHUB_EVENT_NAME:'workflow_dispatch'},fetch:fetchImpl}={}) {const value={repository:base,inputs:{pr_number:String(inputs),paid_smoke:paid?'true':'false'}};return harness({value,env,fetch:fetchImpl});}
function publicDispatchFetch(inner,publicPr=pr) {return async(url,options)=>{if(url!=='https://api.github.com/repos/phoenixuprising/hestia/pulls/7')return inner(url,options);const raw=JSON.stringify(publicPr);const bytes=new TextEncoder().encode(raw);let done=false;return{url,redirected:false,status:200,headers:{get:name=>name==='content-type'?'application/json':name==='content-length'?String(bytes.length):name==='content-encoding'?'identity':null},body:{getReader:()=>({read:async()=>done?{done:true}:(done=true,{done:false,value:bytes}),cancel(){}})}}}};
function openai() {return async url=>{const raw=JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'{"findings":[]}'}]}]});return {url,redirected:false,status:200,headers:{get:n=>n==='content-type'?'application/json':n==='content-length'?String(Buffer.byteLength(raw)):null},body:{getReader(){let done=false;return{read:async()=>done?{done:true}:(done=true,{done:false,value:new TextEncoder().encode(raw)}),cancel(){}};}}};};}

test('verify is provider-free and never accesses provider key',async()=>{
 const h=harness({fetch:github()});Object.defineProperty(h.env,'OPENAI_API_KEY',{get(){throw Error('key accessed')}});
 assert.equal(await h.run(['--verify']),0);assert.match(h.summary[0],/Provider-free verification passed/);assert.doesNotMatch(h.summary.join(''),/PRIVATE_TITLE|PRIVATE_BODY/);
});
test('rejects invalid modes, event bytes and guard failures with fixed output',async t=>{
 await t.test('invalid mode',async()=>{const h=harness();assert.equal(await h.run(['--bad']),0);assert.match(h.summary[0],/could not safely complete/)});
 await t.test('oversized event before read parse',async()=>{const h=harness();h.fs.stat=async()=>({size:2*1024*1024+1});assert.equal(await h.run(['--verify']),0);assert.match(h.summary[0],/could not safely complete/)});
 await t.test('invalid event does not expose raw event text',async()=>{const h=harness({value:{...event,action:'edited',body:'private raw payload'}});assert.equal(await h.run(['--verify']),0);assert.doesNotMatch(h.summary.join(''),/private raw payload/)});
});
test('legacy automatic mode rejects missing or wrong PR author before network',async()=>{for(const user of [undefined,{id:1}]){const value=structuredClone(event);if(user===undefined)delete value.pull_request.user;else value.pull_request.user=user;let calls=0;const h=harness({value,fetch:async()=>{calls++;throw Error('unexpected network')}});assert.equal(await h.run(['--verify']),0);assert.equal(calls,0);assert.match(h.summary.join(''),/could not safely complete/)}});
test('review disabled cannot call provider',async()=>{
 const env={...validEnv,ENABLE_PR_AI_REVIEW:'false',OPENAI_API_KEY:'SYNTHETIC_KEY'};let requests=0;const h=harness({env,fetch:async()=>{requests++;return github()('unused')}});
 assert.equal(await h.run(['--review']),0);assert.equal(requests,0);assert.doesNotMatch(h.summary.join(''),/SYNTHETIC_KEY/);
});
test('review exposes only bounded safe formatted summary',async()=>{
 const env={...validEnv,ENABLE_PR_AI_REVIEW:'true',OPENAI_API_KEY:'SYNTHETIC_KEY'};let providerCalls=0;
 const gh=github();const fetch=async(url,options)=>{if(url==='https://api.openai.com/v1/responses'){providerCalls++;assert.match(options.headers.Authorization,/SYNTHETIC_KEY/);assert.doesNotMatch(options.body,/PRIVATE_TITLE|PRIVATE_BODY|web\/app|filename|oldLine|newLine/);return openai()(url,options)}return gh(url,options)};
 const h=harness({env,fetch});assert.equal(await h.run(['--review']),0);assert.equal(providerCalls,3);assert.match(h.summary.join(''),/Coverage: complete/);assert.doesNotMatch(h.summary.join(''),/SYNTHETIC_KEY|PRIVATE_TITLE|PRIVATE_BODY|PRIVATE_TITLE_SENTINEL|\+new|\-old/);
});
test('manual provider-free dispatch validates input without accessing provider key even when paid smoke is selected',async()=>{for(const paid of [false,true]){const gh=publicDispatchFetch(github());const h=dispatchHarness(7,{paid,fetch:gh});Object.defineProperty(h.env,'OPENAI_API_KEY',{get(){throw Error('key accessed')}});assert.equal(await h.run(['--verify']),0);assert.match(h.summary[0],/Provider-free verification passed/)}});
test('manual paid dispatch requires explicit input and uses successful mocked provider responses',async()=>{const gh=publicDispatchFetch(github());let providers=0;const provider=openai();const fetch=async(url,options)=>{if(url==='https://api.openai.com/v1/responses'){providers++;return provider(url,options)}return gh(url,options)};const free=dispatchHarness(7,{fetch});free.env.ENABLE_PR_AI_REVIEW='true';Object.defineProperty(free.env,'OPENAI_API_KEY',{get(){throw Error('key accessed')}});assert.equal(await free.run(['--review']),0);assert.equal(providers,0);const paid=dispatchHarness(7,{paid:true,fetch});paid.env.ENABLE_PR_AI_REVIEW='true';paid.env.OPENAI_API_KEY='SYNTHETIC_KEY';assert.equal(await paid.run(['--review']),0);assert.equal(providers,3);assert.match(paid.summary.join(''),/Coverage: complete/);assert.doesNotMatch(paid.summary.join(''),/Unavailable|SYNTHETIC_KEY/)});
test('manual dispatch rejects missing or wrong fetched PR author before providers',async()=>{
 for(const user of [undefined,{id:1}]) {
  let unexpectedCalls=0;
  const fetch=publicDispatchFetch(async()=>{unexpectedCalls++;throw Error('unexpected request')},{...pr,user});
  const h=dispatchHarness(7,{paid:true,fetch});
  h.env.ENABLE_PR_AI_REVIEW='true';h.env.OPENAI_API_KEY='SYNTHETIC_KEY';
  assert.equal(await h.run(['--review']),0);
  assert.equal(unexpectedCalls,0);
  assert.match(h.summary.join(''),/could not safely complete/);
 }
});
test('manual dispatch rejects malformed fetched PR tuple with fixed summary',async()=>{const bad={...pr,base:{...pr.base,ref:'private-metadata'}};const gh=async(url,options)=>{if(!url.endsWith('/pulls/7'))return github()(url,options);const bytes=new TextEncoder().encode(JSON.stringify(bad));let done=false;return{url,redirected:false,status:200,headers:{get:name=>name==='content-type'?'application/json':name==='content-length'?String(bytes.length):name==='content-encoding'?'identity':null},body:{getReader:()=>({read:async()=>done?{done:true}:(done=true,{done:false,value:bytes}),cancel(){}})}}};const h=dispatchHarness(7,{fetch:gh});assert.equal(await h.run(['--verify']),0);assert.match(h.summary[0],/could not safely complete/);assert.doesNotMatch(h.summary.join(''),/private-metadata/)});
test('manual dispatch rejects bad trusted-ref, repository identity and inputs before network',async()=>{for(const mutate of [env=>env.GITHUB_REF='refs/heads/feature',env=>env.GITHUB_REPOSITORY='other/repo']){let calls=0;const h=dispatchHarness(7,{paid:true,fetch:async()=>calls++});mutate(h.env);assert.equal(await h.run(['--review']),0);assert.equal(calls,0)}for(const mutate of [repo=>repo.private=true,repo=>repo.id=1,repo=>delete repo.visibility]){let calls=0;const h=dispatchHarness(7,{paid:true,fetch:async()=>calls++});mutate(h.value.repository);h.setValue(h.value);Object.defineProperty(h.env,'OPENAI_API_KEY',{get(){throw Error('key accessed')}});assert.equal(await h.run(['--review']),0);assert.equal(calls,0)}for(const value of ['07','0','2147483648']){let calls=0;const h=dispatchHarness(value,{paid:true,fetch:async()=>calls++});assert.equal(await h.run(['--verify']),0);assert.equal(calls,0)}});
test('summary write failure returns fixed failure code',async()=>{const h=harness({fetch:github()});h.fs.appendFile=async()=>{throw Error('private path')};assert.equal(await h.run(['--verify']),1)});
