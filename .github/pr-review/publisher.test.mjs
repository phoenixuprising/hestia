import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {publishReview} from './publisher.mjs';

const baseSha='a'.repeat(40),headSha='b'.repeat(40),owner='contributor',repo='fork';
const event={pull_request:{number:7,base:{ref:'main',sha:baseSha,repo:{id:1472606882,name:'hestia',full_name:'phoenixuprising/hestia',owner:{login:'phoenixuprising'},private:false,visibility:'public'}},head:{sha:headSha,repo:{id:9,name:repo,full_name:`${owner}/${repo}`,owner:{login:owner},private:false,visibility:'public'}}}};
const base=event.pull_request.base.repo,head=event.pull_request.head.repo;
const pr={state:'open',number:7,base:{repo:base,ref:'main',sha:baseSha},head:{repo:head,sha:headSha}};
const file={filename:'web/app.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -10,1 +20,1 @@\n-old line\n+new line'};
const compare={status:'ahead',base_commit:{sha:baseSha},merge_base_commit:{sha:baseSha},ahead_by:1,behind_by:0,total_commits:1,commits:[{sha:headSha}],files:[file]};
const tuple={number:7,baseSha,headSha,headOwner:owner,headRepo:repo,headRepoId:9};
const digest=createHash('sha256').update(JSON.stringify({files:[{filename:file.filename,status:file.status,additions:1,deletions:1,changes:2,patch:file.patch}]})).digest('hex');
const finding=(ruleId,lineId)=>({ruleId,severity:'high',hunkId:'h1',lineId});
const report=(changes={})=>({version:2,tuple,compareDigest:digest,security:{findings:[finding('authorization','l1_1')]},privacy:{findings:[finding('explicit_public_copy','l1_2')]},accessibility:{findings:[finding('accessible_name','l1_2')]},...changes});
function jsonResponse(url,data,{status=200,headers={},redirected=false}={}){const r=new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json',...headers}});Object.defineProperty(r,'url',{value:url});Object.defineProperty(r,'redirected',{value:redirected});return r}
function setup({prBody=pr,compareBody=compare,privateAt=0,reviews=[],link=null,route=null}={}){
 const calls=[];let validations=0;
 const fetch=async(url,options={})=>{calls.push({url,options});if(route)return route(url,options,calls);
  if(url.includes('/reviews')){assert.equal(options.headers.Authorization,'Bearer synthetic-token');if(options.method==='POST')return jsonResponse(url,{id:44,state:'COMMENTED',commit_id:headSha},{status:201});return jsonResponse(url,reviews,{headers:link?{link}: {}})}
  assert.equal(options.headers.Authorization,undefined);
  let data;if(url.endsWith('/pulls/7')){validations++;data=prBody;if(privateAt===validations)data={...prBody,head:{...prBody.head,repo:{...head,private:true,visibility:'private'}}}}
  else if(url==='https://api.github.com/repos/contributor/fork')data=head;
  else if(url==='https://api.github.com/repos/phoenixuprising/hestia')data=base;
  else if(url.includes('/compare/'))data=compareBody;else throw Error(`unexpected ${url}`);
  return jsonResponse(url,data);
 };return{fetch,calls};
}

test('publishes anchored advisory comments for all three validated passes',async()=>{
 const {fetch,calls}=setup();assert.deepEqual(await publishReview(report(),{fetch,token:'synthetic-token',timeoutMs:100}),{status:'published'},JSON.stringify(calls.map(c=>c.url)));
 const posts=calls.filter(c=>c.options.method==='POST');assert.equal(posts.length,1);const payload=JSON.parse(posts[0].options.body);
 assert.equal(payload.event,'COMMENT');assert.equal(payload.commit_id,headSha);assert.match(payload.body,/hestia-pr-review:v2:1472606882:/);assert.match(payload.body,/Advisory only:/);
 assert.ok(payload.comments.some(c=>c.path==='web/app.mjs'&&c.line===20&&c.side==='RIGHT'));
 assert.ok(payload.comments.some(c=>c.path==='web/app.mjs'&&c.line===10&&c.side==='LEFT'));assert.match(payload.comments.find(c=>c.side==='RIGHT').body,/Accessibility:/);
 assert.doesNotMatch(JSON.stringify(payload),/\n-old line|\n\+new line|SYNTHETIC_SECRET_SENTINEL|private-key/);
});
test('empty and null passes publish the fixed advisory body without inline comments',async()=>{
 for(const [security,privacy,accessibility] of [[{findings:[]},{findings:[]},{findings:[]}],[null,null,null]]){const {fetch,calls}=setup();assert.deepEqual(await publishReview(report({security,privacy,accessibility}),{fetch,token:'synthetic-token',timeoutMs:100}),{status:'published'});const payload=JSON.parse(calls.find(c=>c.options.method==='POST').options.body);assert.match(payload.body,/No findings|Unavailable/);assert.deepEqual(payload.comments,[])}
});
test('same-revision bot marker is idempotent, but a human spoof is not',async()=>{
 const bot={user:{login:'github-actions[bot]',id:41898282,type:'Bot'},state:'COMMENTED',commit_id:headSha,body:`<!-- hestia-pr-review:v2:1472606882:${baseSha}:${headSha}-->`};
 const existing=setup({reviews:[bot]});assert.deepEqual(await publishReview(report(),{fetch:existing.fetch,token:'synthetic-token',timeoutMs:100}),{status:'already_published'});assert.equal(existing.calls.filter(c=>c.options.method==='POST').length,0);
 const old=setup({reviews:[{...bot,body:bot.body.replace(':v2:',':v1:')}]});assert.deepEqual(await publishReview(report(),{fetch:old.fetch,token:'synthetic-token',timeoutMs:100}),{status:'published'});
 const spoof=setup({reviews:[{...bot,user:{login:'alice',id:1,type:'User'}}]});assert.deepEqual(await publishReview(report(),{fetch:spoof.fetch,token:'synthetic-token',timeoutMs:100}),{status:'published'});assert.equal(spoof.calls.filter(c=>c.options.method==='POST').length,1);
});
test('revalidates before writing and rejects stale/private/path-changed or malformed reports',async()=>{
 for(const opts of [{privateAt:2},{compareBody:{...compare,files:[{...file,filename:'web/other.mjs'}]}},{link:'<https://api.github.com/next>; rel="next"'}]){const x=setup(opts);assert.deepEqual(await publishReview(report(),{fetch:x.fetch,token:'synthetic-token'}),{status:'unavailable'});assert.equal(x.calls.filter(c=>c.options.method==='POST').length,0)}
 const initialPrivate=setup({privateAt:1});assert.deepEqual(await publishReview(report(),{fetch:initialPrivate.fetch,token:'synthetic-token'}),{status:'unavailable'});assert.equal(initialPrivate.calls.some(c=>c.url.includes('/reviews')),false);
 const good=setup();for(const bad of [report({compareDigest:'0'.repeat(64)}),report({security:{findings:[{ruleId:'authorization',severity:'high',hunkId:'h99',lineId:'l1_2'}]}}),report({version:99}),report({accessibility:{findings:[finding('accessible_name','l9_9')]}}),report({version:1})]){const x=setup();assert.deepEqual(await publishReview(bad,{fetch:x.fetch,token:'synthetic-token'}),{status:'unavailable'});assert.equal(x.calls.some(c=>c.url.includes('/reviews')),false)}
 assert.ok(good.calls.length===0);
});
test('rejects malformed reports and tokens without network access',async()=>{let calls=0;assert.deepEqual(await publishReview({version:1},{fetch:async()=>{calls++},token:'private'}),{status:'unavailable'});for(const token of ['', 'abc\nxyz'])assert.deepEqual(await publishReview({}, {fetch:async()=>{calls++},token}),{status:'unavailable'});assert.equal(calls,0)});

test('request timeout cancels a response body that resolves late exactly once',async()=>{
 let resolveFetch,cancelled=0;const reviewsUrl='https://api.github.com/repos/phoenixuprising/hestia/pulls/7/reviews?per_page=100';const {fetch:normal}=setup({route:null});const fetch=async(url,options)=>url===reviewsUrl?new Promise(resolve=>{resolveFetch=resolve}):normal(url,options);const pending=publishReview(report(),{fetch,token:'synthetic-token',timeoutMs:100});await new Promise(r=>setTimeout(r,120));const late=jsonResponse(reviewsUrl,[]);Object.defineProperty(late,'body',{value:{cancel(){cancelled++}}});resolveFetch(late);assert.deepEqual(await pending,{status:'unavailable'});await new Promise(r=>setImmediate(r));assert.equal(cancelled,1);
});
