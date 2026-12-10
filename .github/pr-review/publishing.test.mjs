import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from './run.mjs';

const baseSha='a'.repeat(40), headSha='b'.repeat(40), workflowSha='c'.repeat(40);
const base={id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'};
const head={id:9,name:'fork',full_name:'contributor/fork',owner:{login:'contributor'},private:false,visibility:'public'};
const event={action:'opened',repository:base,pull_request:{number:7,user:{id:249516},base:{ref:'main',sha:baseSha,repo:base},head:{sha:headSha,repo:head},title:'PRIVATE_TITLE_SENTINEL',body:'PRIVATE_BODY_SENTINEL'}};
const pr={state:'open',number:7,user:{id:249516},base:{repo:base,ref:'main',sha:baseSha},head:{repo:head,sha:headSha}};
const compare={status:'ahead',base_commit:{sha:baseSha},merge_base_commit:{sha:baseSha},ahead_by:1,behind_by:0,total_commits:1,commits:[{sha:headSha}],files:[{filename:'web/app.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -10,1 +20,1 @@\n-old\n+new'}]};
const envBase={GITHUB_REPOSITORY:'phoenixuprising/hestia',GITHUB_REPOSITORY_ID:'1472606882',GITHUB_EVENT_NAME:'pull_request_target',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_SHA:workflowSha,GITHUB_EVENT_PATH:'/event',GITHUB_STEP_SUMMARY:'/summary',REVIEW_REPORT_PATH:'/report',ENABLE_PR_AI_REVIEW:'true'};
const bytes=value=>new TextEncoder().encode(typeof value==='string'?value:JSON.stringify(value));
function response(url,value,status=200){const r=new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:url});return r}
function openaiResponse(url,pass){const raw=JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(pass)}]}]});const r=new Response(raw,{headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:url});return r}
function harness({env={...envBase,OPENAI_API_KEY:'SYNTHETIC_OPENAI_KEY'},report,eventValue=event,providerPasses=[{findings:[{hunkId:'h1',lineId:'l1_1',ruleId:'authorization',severity:'high'}]},{findings:[{hunkId:'h1',lineId:'l1_2',ruleId:'explicit_public_copy',severity:'high'}]},{findings:[{hunkId:'h1',lineId:'l1_2',ruleId:'accessible_name',severity:'high'}]}],stale=false}={}){
 const files=new Map([['/event',bytes(eventValue)]]),modes=[],summary=[],calls=[];
 if(report!==undefined)files.set('/report',bytes(report));
 const fs={stat:async path=>{const b=files.get(path);if(!b)throw Error('ENOENT');return {size:b.byteLength}},readFile:async path=>{const b=files.get(path);if(!b)throw Error('ENOENT');return b},writeFile:async(path,data,options)=>{modes.push(options.mode);files.set(path,bytes(data))},appendFile:async(_path,text)=>summary.push(text)};
 const fetch=async(url,options={})=>{
  calls.push({url,options});
  if(url==='https://api.openai.com/v1/responses')return openaiResponse(url,providerPasses[Math.min(calls.filter(c=>c.url===url).length-1,providerPasses.length-1)]);
  if(url.includes('/reviews')){
   if(options.method==='POST')return response(url,{id:44,state:'COMMENTED',commit_id:headSha},201);
   return response(url,[]);
  }
  if(url.endsWith('/pulls/7'))return response(url,stale?{...pr,head:{...pr.head,sha:'d'.repeat(40)}}:pr);
  if(url==='https://api.github.com/repos/contributor/fork')return response(url,head);
  if(url.includes('/compare/'))return response(url,compare);
  if(url==='https://api.github.com/repos/phoenixuprising/hestia')return response(url,base);
  throw Error(`unexpected URL ${url}`);
 };
 return {env,files,modes,summary,calls,fs,fetch,run:args=>run(args,{fs,env,fetch})};
}
const savedReport=h=>JSON.parse(new TextDecoder().decode(h.files.get('/report')));
const reviewRequests=h=>h.calls.filter(c=>c.url.includes('/reviews'));

test('review persists only bounded minimized report with private file mode and never reads publishing token',async()=>{
 const h=harness();Object.defineProperty(h.env,'GH_REVIEW_TOKEN',{get(){throw Error('publishing token accessed')}});
 assert.equal(await h.run(['--review']),0);
 assert.deepEqual(h.modes,[0o600]);const raw=new TextDecoder().decode(h.files.get('/report'));
 assert.ok(raw.length<=32768);assert.deepEqual(Object.keys(JSON.parse(raw)).sort(),['accessibility','compareDigest','privacy','security','tuple','version']);
 assert.equal(JSON.parse(raw).tuple.number,7);assert.equal(JSON.parse(raw).version,2);assert.equal(JSON.parse(raw).security.findings[0].lineId,'l1_1');assert.equal(JSON.parse(raw).accessibility.findings[0].ruleId,'accessible_name');
 assert.doesNotMatch(raw,/PRIVATE_TITLE|PRIVATE_BODY|old|new|web\/app|SYNTHETIC|api[_-]?key/i);
 assert.equal(reviewRequests(h).length,0);assert.equal(h.calls.filter(c=>c.url==='https://api.openai.com/v1/responses').length,3);
});

test('saved model report publishes authenticated inline review without reopening provider',async()=>{
 const first=harness();assert.equal(await first.run(['--review']),0);const report=savedReport(first);
 const h=harness({report});Object.defineProperty(h.env,'OPENAI_API_KEY',{get(){throw Error('provider key accessed')}});h.env.GH_REVIEW_TOKEN='SYNTHETIC_REVIEW_TOKEN';
 assert.equal(await h.run(['--publish']),0);assert.equal(h.calls.filter(c=>c.url==='https://api.openai.com/v1/responses').length,0);
 const reviews=reviewRequests(h);assert.equal(reviews.length,2);assert.equal(reviews[0].options.method,'GET');assert.equal(reviews[1].options.method,'POST');
 const payload=JSON.parse(reviews[1].options.body);assert.equal(payload.commit_id,headSha);assert.equal(payload.event,'COMMENT');assert.match(payload.body,/Security:/);assert.deepEqual(payload.comments.map(({path,line,side})=>({path,line,side})),[{path:'web/app.mjs',line:10,side:'LEFT'},{path:'web/app.mjs',line:20,side:'RIGHT'}]);
 assert.match(payload.body,/Accessibility:/);assert.match(payload.comments.find(comment=>comment.side==='RIGHT').body,/Accessibility: high/);
 assert.match(h.summary.join(''),/Review published\./);assert.doesNotMatch(h.summary.join(''),/SYNTHETIC_REVIEW_TOKEN|OPENAI_API_KEY/);
});

test('publishes fixed status-only review for no findings and provider failures',async t=>{
 for(const [label,passes] of [['no findings',[{findings:[]},{findings:[]},{findings:[]}]],['provider errors',[null,null,null]]])await t.test(label,async()=>{
  const first=harness({providerPasses:passes});assert.equal(await first.run(['--review']),0);const report=savedReport(first);const h=harness({report});h.env.GH_REVIEW_TOKEN='SYNTHETIC_REVIEW_TOKEN';
  assert.equal(await h.run(['--publish']),0);const post=reviewRequests(h).find(c=>c.options.method==='POST');assert.ok(post,'expected successful POST');const body=JSON.parse(post.options.body);
  assert.equal(body.comments.length,0);assert.match(body.body,/Security: Unavailable; no findings assessment\.|No findings in the complete reviewed set\./);assert.equal(h.summary.join('').includes('Review published.'),true);assert.doesNotMatch(body.body,/SYNTHETIC_REVIEW_TOKEN|PRIVATE_TITLE|PRIVATE_BODY/);
 });
});

test('missing, malformed, oversized, and mismatched reports fail closed before network',async()=>{
 const cases=[['missing',{}],['malformed',{report:'{not json'}],['stat oversized',{report:'{}',size:32769}],['actual oversized',{report:'{}',actualSize:32769}],['wrong PR',{report:{...savedReport(harnessWithReport()),tuple:{...savedReport(harnessWithReport()).tuple,number:8}}}]];
 for(const [label,opts] of cases){const h=harness(opts);if(opts.size!==undefined)h.fs.stat=async path=>path==='/report'?{size:opts.size}:{size:h.files.get(path)?.byteLength??0};if(opts.actualSize!==undefined)h.files.set('/report',new Uint8Array(opts.actualSize));
  assert.equal(await h.run(['--publish']),0,label);assert.equal(h.calls.length,0,label);assert.match(h.summary.join(''),/could not safely complete/);}
});
function harnessWithReport(){const h=harness();h.files.set('/report',bytes({version:2,tuple:{number:7,baseSha,headSha,headOwner:'contributor',headRepo:'fork',headRepoId:9},compareDigest:'0'.repeat(64),security:null,privacy:null,accessibility:null}));return h}

test('stale public head prevents authenticated publishing and emits sanitized unavailable summary',async()=>{
 const first=harness();assert.equal(await first.run(['--review']),0);
 const h=harness({report:savedReport(first),stale:true});h.env.GH_REVIEW_TOKEN='SYNTHETIC_REVIEW_TOKEN';assert.equal(await h.run(['--publish']),0);
 assert.equal(reviewRequests(h).length,0);assert.match(h.summary.join(''),/Review unavailable; no comment was published\./);assert.doesNotMatch(h.summary.join(''),/SYNTHETIC_REVIEW_TOKEN|PRIVATE_TITLE|PRIVATE_BODY/);
});

test('disabled publishing or untrusted ref fails before token access or network',async()=>{
 for(const mutate of [env=>env.ENABLE_PR_AI_REVIEW='false',env=>env.GITHUB_REF='refs/heads/feature']){
  const h=harness();mutate(h.env);Object.defineProperty(h.env,'GH_REVIEW_TOKEN',{get(){throw Error('token accessed')}});
  assert.equal(await h.run(['--publish']),0);assert.equal(h.calls.length,0);assert.match(h.summary.join(''),/could not safely complete/);
 }
});
