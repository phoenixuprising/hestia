import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewPr, reviewThreatModel } from './core.mjs';
import { createGitHubReadFetch } from './github-read.mjs';

const baseSha='a'.repeat(40), headSha='b'.repeat(40), owner='contributor', repo='fork';
const event={pull_request:{number:7,user:{id:249516},base:{ref:'main',sha:baseSha,repo:{id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'}},head:{sha:headSha,repo:{id:9,name:repo,full_name:`${owner}/${repo}`,owner:{login:owner},private:false,visibility:'public'}}}};
const base=event.pull_request.base.repo, head=event.pull_request.head.repo;
const pr={state:'open',number:7,user:{id:249516},base:{repo:base,ref:'main',sha:baseSha},head:{repo:head,sha:headSha}};
const compare={status:'ahead',base_commit:{sha:baseSha},merge_base_commit:{sha:baseSha},ahead_by:1,behind_by:0,total_commits:1,commits:[{sha:headSha}],files:[{filename:'app/services/access.mjs',status:'modified',additions:1,deletions:0,changes:1,patch:'@@ -4,0 +5,1 @@\n+Check authorization at the resource boundary.'}]};
const finding={findings:[{hunkId:'h1',lineId:'l1_1',ruleId:'authorization',severity:'high'}]};
const providerResponse=(value=finding,status=200)=>{const response=new Response(JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]}),{status,headers:{'content-type':'application/json'}});Object.defineProperty(response,'url',{value:'https://api.openai.com/v1/responses'});return response};
function githubFetch({staleAfterCompare=false,publicPr=pr}={}){const calls=[];let compareCalls=0;const fetch=async(url,options)=>{calls.push({url,options});assert.equal(options.headers.Authorization,undefined);const body=url.endsWith('/pulls/7')?(staleAfterCompare&&compareCalls>0?{...publicPr,head:{...publicPr.head,sha:'c'.repeat(40)}}:publicPr):url===`https://api.github.com/repos/${owner}/${repo}`?head:url===`https://api.github.com/repos/phoenixuprising/hestia`?base:url.includes('/compare/')?(compareCalls++,compare):(()=>{throw Error(`unexpected GitHub URL ${url}`)})();const response=new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});Object.defineProperty(response,'url',{value:url});return response};fetch.calls=calls;return fetch}

test('reviewPr performs real public revalidation and returns only fixed finding metadata',async()=>{
 const github=githubFetch(), providerCalls=[];
 const result=await reviewPr({number:7,event,paid:true},{fetch:github,providerFetch:async(url,options)=>{providerCalls.push({url,options});return providerResponse()},apiKey:'synthetic-provider-key'});
 assert.match(result,/high/);assert.match(result,/Check authorization/);assert.match(result,/app\/services\/access\.mjs/);assert.match(result,/new line 5/);
 assert.doesNotMatch(result,/Check authorization at the resource boundary|synthetic-provider-key/);
 assert.equal(providerCalls.length,1);assert.ok(github.calls.length>=3);assert.ok(github.calls.every(({options})=>!options.headers.Authorization));
});

test('manual PR discovery and both revision checks use only the GitHub credential; model call uses only the provider credential',async()=>{
 const github=githubFetch(), urls=[];
 const fetch=createGitHubReadFetch('synthetic-github-read',async(url,options)=>{
  urls.push(url);
  assert.equal(options.headers.get('authorization'),'Bearer synthetic-github-read');
  return github(url,options);
 });
 let reviews=0;
 await reviewPr({number:7,paid:true},{fetch,apiKey:'synthetic-provider-key',providerFetch:async(url,options)=>{
  reviews++;
  assert.equal(new Headers(options.headers).get('authorization'),'Bearer synthetic-provider-key');
  assert.ok(!options.body.includes('synthetic-github-read'));
  return providerResponse();
 }});
 assert.equal(urls.filter(url=>url.includes('/compare/')).length,2);
 assert.equal(urls.filter(url=>url.endsWith('/pulls/7')).length,3);
 assert.equal(reviews,1);
});

test('reviewPr reports distinct fixed diagnostics for initial GitHub failure and stale final validation',async()=>{
 const initial=[];
 await assert.rejects(reviewPr({number:7,event,paid:false},{fetch:async()=>{throw Error('private exception text')},onFailure:value=>initial.push(value)}));
 assert.deepEqual(initial,[{kind:'github_initial',endpoint:'pull',reason:'network'}]);
 const final=[];
 await assert.rejects(reviewPr({number:7,event,paid:true},{fetch:githubFetch({staleAfterCompare:true}),providerFetch:async()=>providerResponse(),apiKey:'synthetic-provider-key',onFailure:value=>final.push(value)}));
 assert.deepEqual(final,[{kind:'github_final',endpoint:'pull',reason:'revision_mismatch'}]);
});

test('reviewPr distinguishes rate limiting, HTTP refusal, and invalid compare metadata without exposing response text',async()=>{
 for(const [status,remaining,reason] of [[403,'0','rate_limited'],[403,'8','http'],[429,null,'rate_limited'],[200,null,'compare_contract']]) {
  const github=githubFetch(), diagnostics=[];
  const fetch=async(url,options)=>{
   if(!url.includes('/compare/'))return github(url,options);
   const headers=new Headers({'content-type':'application/json'});
   if(remaining!==null)headers.set('x-ratelimit-remaining',remaining);
   const response=new Response(JSON.stringify({message:'private text'}),{status,headers});
   Object.defineProperty(response,'url',{value:url});return response;
  };
  await assert.rejects(reviewPr({number:7,event,paid:false},{fetch,onFailure:value=>diagnostics.push(value)}),/github_validation_failed/);
  assert.deepEqual(diagnostics,[{kind:'github_initial',endpoint:'compare',reason,...(status===200?{}:{status})}]);
 }
});

test('reviewPr retains the specific decoder rejection without a second generic diagnostic',async()=>{
 const diagnostics=[];
 await assert.rejects(reviewPr({number:7,event,paid:true},{fetch:githubFetch(),providerFetch:async()=>providerResponse({findings:[{...finding.findings[0],lineId:'l1_999'}]}),apiKey:'synthetic-provider-key',onFailure:value=>diagnostics.push(value)}),/provider response rejected/);
 assert.deepEqual(diagnostics,[{kind:'provider_output',reason:'findings_validation'}]);
});

test('reviewPr rejects a stale final GitHub response and free mode never calls provider',async()=>{
 const github=githubFetch({staleAfterCompare:true});
 let paidCalls=0;
 await assert.rejects(reviewPr({number:7,event,paid:true},{fetch:github,providerFetch:async()=>{paidCalls++;return providerResponse()},apiKey:'synthetic-provider-key'}),/github_validation_failed/);
 assert.equal(paidCalls,1);
 assert.equal(github.calls.filter(({url})=>url.endsWith('/pulls/7')).length,2);
 let called=false;const free=await reviewPr({number:7,event,paid:false},{fetch:githubFetch(),providerFetch:async()=>{called=true;throw Error('unexpected provider')}});
 assert.match(free,/Provider-free verification passed/);assert.equal(called,false);
});

test('reviewPr rejects missing or wrong author before GitHub or provider calls',async()=>{for(const user of [undefined,{id:1}]){const supplied=structuredClone(event);if(user===undefined)delete supplied.pull_request.user;else supplied.pull_request.user=user;let githubCalls=0,providerCalls=0;await assert.rejects(reviewPr({number:7,event:supplied,paid:true},{fetch:async()=>{githubCalls++;throw Error('unexpected GitHub call')},providerFetch:async()=>{providerCalls++;return providerResponse()},apiKey:'synthetic-provider-key'}),/security review unavailable/);assert.equal(githubCalls,0);assert.equal(providerCalls,0)}});

test('manual reviewPr reviews an owner-authored PR and stops at lookup for other authors',async()=>{
 let providerCalls=0;
 const provider={apiKey:'synthetic-provider-key',providerFetch:async()=>{providerCalls++;return providerResponse()}};
 const request={number:7,paid:true};
 const result=await reviewPr(request,{...provider,fetch:githubFetch()});
 assert.match(result,/new line 5/);
 assert.equal(providerCalls,1);
 for(const user of [undefined,{id:1}]) {
  const fetch=githubFetch({publicPr:{...pr,user}});
  await assert.rejects(reviewPr(request,{...provider,fetch}),/public_pr_validation_failed/);
  assert.equal(fetch.calls.length,1);
  assert.equal(providerCalls,1);
 }
});

test('reviewThreatModel validates line anchors and suppresses source; rejects invalid anchors/provider responses; free mode avoids provider',async()=>{
 const text='Recheck permission for each resource.\nKeep private fields out of public responses.';
 const result=await reviewThreatModel({text,revision:baseSha,paid:true},{providerFetch:async()=>providerResponse(),apiKey:'synthetic-provider-key'});
 assert.match(result,/high/);assert.match(result,/docs\/security-review-context\.md/);assert.match(result,/new line 1/);
 assert.doesNotMatch(result,/Recheck permission for each resource|Keep private fields|synthetic-provider-key/);
 const invalidAnchor=()=>providerResponse({findings:[{...finding.findings[0],lineId:'l1_99'}]});
 const diagnostics=[];
 const options={apiKey:'synthetic-provider-key',onFailure:value=>diagnostics.push(value)};
 await assert.rejects(reviewThreatModel({text,revision:baseSha,paid:true},{...options,providerFetch:invalidAnchor}),/provider response rejected/);
 await assert.rejects(reviewThreatModel({text,revision:baseSha,paid:true},{...options,providerFetch:async()=>providerResponse({},500)}),/security review unavailable/);
 assert.deepEqual(diagnostics,[{kind:'provider_output',reason:'findings_validation'},{kind:'upstream_http',status:500}]);
 let called=false;const free=await reviewThreatModel({text,revision:baseSha,paid:false},{providerFetch:async()=>{called=true;throw Error('unexpected provider')}});
 assert.match(free,/local verification only/);assert.equal(called,false);
});
