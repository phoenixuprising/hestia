import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareRequest} from './openai.mjs';
import {minimizeCompare} from './core.mjs';
import {postResponses} from './transport.mjs';

const key = 'synthetic-key-sentinel';
const projection = minimizeCompare({files:[{filename:'web/app.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -1,1 +1,1 @@\n-old\n+new'}]});
const request = prepareRequest('security', projection);
const response = (bytes, extras={}) => ({url:'https://api.openai.com/v1/responses',redirected:false,status:200,headers:{get(name){return ({'content-type':'application/json','content-encoding':null,'content-length':String(bytes.length)})[name.toLowerCase()] ?? null;}},body:{getReader(){let done=false;return {read:async()=>done?{done:true}:(done=true,{done:false,value:bytes}),cancel(){}};}},...extras});
const bytes = value => new TextEncoder().encode(value);
const invoke = (fetch, options={}) => postResponses(request,{fetch,apiKey:key,...options});

test('posts immutable prepared DTO to fixed endpoint with exact transport headers',async()=>{
 let args; const raw='{}';
 assert.deepEqual(await invoke(async(...received)=>{args=received;return response(bytes(raw));}),{status:'success',raw});
 assert.equal(args[0],'https://api.openai.com/v1/responses');
 assert.equal(args[1].method,'POST'); assert.equal(args[1].redirect,'error');
 assert.deepEqual(args[1].headers,{Accept:'application/json','Accept-Encoding':'identity','Content-Type':'application/json',Authorization:`Bearer ${key}`});
 assert.deepEqual(JSON.parse(args[1].body),request);
});

test('rejects malformed options before network access',async()=>{
 let calls=0; const fetch=async()=>{calls++;};
 for(const options of [{}, {apiKey:''},{apiKey:key,deadlineMs:0},{apiKey:key,deadlineMs:120001},{apiKey:'bad\nkey'}])
   assert.deepEqual(await postResponses(request,{fetch,...options}),{status:'unavailable'});
 assert.deepEqual(await postResponses({}, {fetch,apiKey:key}),{status:'unavailable'});
 assert.equal(calls,0);
});

test('rejects invalid response metadata and body bytes uniformly',async()=>{
 const raw='{}', valid=response(bytes(raw));
 const cases=[
  response(bytes(raw),{status:503}), response(bytes(raw),{redirected:true}), response(bytes(raw),{url:'https://evil.test/'}),
  response(bytes(raw),{headers:{get:()=> 'text/plain'}}),
  response(bytes(raw),{headers:{get:n=>n==='content-type'?'application/json':n==='content-encoding'?'gzip':String(bytes(raw).length)}}),
  response(bytes(raw),{headers:{get:n=>n==='content-type'?'application/json':n==='content-length'?'131073':null}}),
  response(bytes(raw),{headers:{get:n=>n==='content-type'?'application/json':n==='content-length'?'4':null}}),
  response(new Uint8Array([0xc3,0x28])),
  {...valid,body:null}
 ];
 for(const bad of cases) assert.deepEqual(await invoke(async()=>bad),{status:'unavailable'});
 const huge=new Uint8Array(128*1024+1);
 const over=response(huge); over.headers={get:n=>n==='content-type'?'application/json':null};
 assert.deepEqual(await invoke(async()=>over),{status:'unavailable'});
});

test('emits only allowlisted diagnostics and numeric HTTP status',async()=>{
 const cases=[[401,'upstream_http'],[429,'upstream_http'],[503,'upstream_http']];
 for (const [status, kind] of cases) {
  let diagnostic; const raw='sensitive provider body';
  const result=await postResponses(request,{fetch:async()=>response(bytes(raw),{status}),apiKey:key,onFailure:value=>{diagnostic=value;}});
  assert.deepEqual(result,{status:'unavailable'}); assert.deepEqual(diagnostic,{kind,status});
  assert.doesNotMatch(JSON.stringify(diagnostic),/sensitive|synthetic-key-sentinel/);
 }
 let diagnostic;
 const onFailure=value=>{diagnostic=value;};
 await postResponses(request,{fetch:async()=>{throw new Error('private body');},apiKey:key,onFailure});
 assert.deepEqual(diagnostic,{kind:'deadline_or_network'});
 await postResponses(request,{fetch:async()=>({...response(bytes('private body')),headers:new Headers({'content-type':'text/plain'})}),apiKey:key,onFailure});
 assert.deepEqual(diagnostic,{kind:'response_shape'});
 await postResponses(request,{fetch:async()=>assert.fail('missing key must not send a request'),onFailure});
 assert.deepEqual(diagnostic,{kind:'credential_or_request'});
});

test('uses fixed safe output for hostile injected fetch and does not expose credentials',async()=>{
 for(const fetch of [async()=>{throw new Error(`provider ${key}`);},async()=>{throw `${key} leaked`;}]) {
  const out=await invoke(fetch); assert.deepEqual(out,{status:'unavailable'});
  assert.doesNotMatch(JSON.stringify(out),new RegExp(key));
 }
});

test('deadline bounds a stalled fetch and cancels late response body once without awaiting cancellation',async()=>{
 let resolveFetch, cancellations=0;
 const fetch=()=>new Promise(resolve=>{resolveFetch=resolve;});
 assert.deepEqual(await invoke(fetch,{deadlineMs:10}),{status:'unavailable'});
 resolveFetch({...response(bytes('{}')),body:{cancel(){cancellations++;return new Promise(()=>{});}}});
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(cancellations,1);
});

test('deadline bounds stalled reader and calls cancellation at most once',async()=>{
 let cancellations=0;
 const stalled=response(bytes('{}'));
 stalled.body={getReader(){return {read:()=>new Promise(()=>{}),cancel(){cancellations++;return Promise.reject(new Error('hostile'));}};}};
 assert.deepEqual(await invoke(async()=>stalled,{deadlineMs:10}),{status:'unavailable'});
 assert.equal(cancellations,1);
});

test('rejects zero-byte chunks and empty bodies',async()=>{
 for(const chunks of [[],[new Uint8Array(0)]]){
  let index=0,cancelled=0;const item=response(new Uint8Array());item.body={getReader(){return{read:async()=>index<chunks.length?{done:false,value:chunks[index++]}:{done:true},cancel(){cancelled++}}}};
  assert.deepEqual(await invoke(async()=>item),{status:'unavailable'});assert.equal(cancelled,1);
 }
});

test('reader resolving after deadline cannot cause another read or success',async()=>{
 let resolveRead,reads=0,cancelled=0;const item=response(bytes('{}'));item.body={getReader(){return{read(){reads++;return new Promise(resolve=>{resolveRead=resolve})},cancel(){cancelled++}}}};
 assert.deepEqual(await invoke(async()=>item,{deadlineMs:10}),{status:'unavailable'});
 resolveRead({done:false,value:bytes('{}')});await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(reads,1);assert.equal(cancelled,1);
});

test('reader read failures clean up once',async()=>{
 let cancelled=0;const item=response(bytes('{}'));item.body={getReader(){return{read:async()=>{throw Error('private')},cancel(){cancelled++}}}};
 assert.deepEqual(await invoke(async()=>item),{status:'unavailable'});assert.equal(cancelled,1);
});

test('safe failure cleanup tolerates cancellation throwing',async()=>{
 const bad=response(bytes('{}'),{status:500}); bad.body={cancel(){throw new Error(key);}};
 assert.deepEqual(await invoke(async()=>bad),{status:'unavailable'});
});
