import test from 'node:test';
import assert from 'node:assert/strict';
import {minimizeCompare, formatReview, formatSecurityProfile, serializePass, SECURITY_PROFILE_TAXONOMY, THREAT_MODEL_TAXONOMY, validatePrivacy, ACCESSIBILITY_TAXONOMY} from './core.mjs';
import {prepareRequest, decodeResponse} from './openai.mjs';

const make = () => minimizeCompare({files:[{filename:'web/app.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -4,1 +9,1 @@\n-old internal\n+new internal'}]});
const envelope = (text, extra = {}) => JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text}]}],...extra});
const findingsOnly = findings => JSON.stringify({findings});
const makeLimitProjection = () => {
  const patch = Array.from({length:81},(_,i)=>`@@ -${i*2+1},1 +${i*2+1},1 @@\n-old${i}\n+new${i}`).join('\n');
  return minimizeCompare({files:[{filename:'web/large.mjs',status:'modified',additions:81,deletions:81,changes:162,patch}]});
};

test('request exposes only the approved minimized projection and immutable pass-specific schema', () => {
  const projection = make();
  for (const pass of ['security','privacy','adversarial','threat_model','accessibility']) {
    const request = prepareRequest(pass,projection);
    assert.deepEqual(Object.keys(JSON.parse(request.input)).sort(),['coverage','hunks']);
    assert.deepEqual(JSON.parse(request.input),{coverage:projection.coverage,hunks:projection.hunks.map(h=>({hunkId:h.hunkId,pathClass:h.pathClass,lines:h.lines}))});
    assert.ok(Object.isFrozen(request));
    assert.ok(Object.isFrozen(request.input));
    assert.ok(Object.isFrozen(request.text.format.schema));
    assert.equal(request.model,pass==='accessibility'?'gpt-6.1-terra':'gpt-6.2-sol');
    assert.deepEqual(request.reasoning,{effort:'low'});
    assert.equal(request.max_output_tokens,{security:800,privacy:800,accessibility:800,adversarial:3200,threat_model:3200}[pass]);
    assert.equal(request.store,false);
    assert.equal(request.truncation,'disabled');
    assert.equal(request.background,false);
    assert.equal(request.text.format.strict,true);
    assert.deepEqual(request.text.format.schema.required,['findings']);
    assert.equal(request.text.format.schema.additionalProperties,false);
    assert.equal(request.text.format.schema.properties.findings.items.additionalProperties,false);
    assert.equal(Object.isFrozen(request.text.format.schema.properties.findings.items.properties.ruleId.enum),true);
    assert.ok(Object.isFrozen(request.text.format.schema.properties.findings.items.properties));
    assert.ok(Object.isFrozen(request.text));
    assert.doesNotMatch(request.input,/filename|oldLine|newLine|omissions|ordinal/);
  }
  const security = prepareRequest('security',projection), privacy = prepareRequest('privacy',projection);
  assert.notEqual(security.instructions,privacy.instructions);
  assert.notDeepEqual(security.text.format.schema.properties.findings.items.properties.ruleId.enum,privacy.text.format.schema.properties.findings.items.properties.ruleId.enum);
  for (const invalid of [null,{},makeEmpty(),makeLimitProjection(),{coverage:'complete',hunks:[]}]) {
    assert.throws(()=>prepareRequest('security',invalid),e=>e.message==='review input rejected');
  }
  assert.throws(()=>prepareRequest('unknown',projection),e=>e.message==='review input rejected');
});
function makeEmpty(){return minimizeCompare({files:[]});}

test('profile provider contract uses changed-line anchors and locally derived findings only',()=>{
 const projection=make(), taxonomy={adversarial:SECURITY_PROFILE_TAXONOMY,threat_model:THREAT_MODEL_TAXONOMY};
 const contextual=minimizeCompare({files:[{filename:'web/app.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -4,2 +9,2 @@\n context\n-old internal\n+new internal'}]});
 assert.deepEqual(prepareRequest('adversarial',contextual).text.format.schema.properties.findings.items.properties.lineId.enum,['l1_2','l1_3']);
 for(const pass of ['adversarial','threat_model']) {
  const request=prepareRequest(pass,projection), schema=request.text.format.schema;
  assert.deepEqual(Object.keys(schema.properties.findings.items.properties).sort(),['lineId','ruleId']);
  assert.equal(schema.properties.findings.maxItems,8);
  assert.deepEqual(schema.properties.findings.items.properties.lineId.enum,['l1_1','l1_2']);
  assert.deepEqual(schema.properties.findings.items.properties.ruleId.enum,Object.keys(taxonomy[pass].rules));
  const pair=[{lineId:'l1_2',ruleId:'authorization'},{lineId:'l1_1',ruleId:'deployment_boundary'}];
  const cert=decodeResponse(pass,projection,envelope(findingsOnly(pair)));
  assert.deepEqual(serializePass(cert,projection,taxonomy[pass]).findings.map(f=>[f.lineId,f.ruleId,f.severity]),[['l1_2','authorization','high'],['l1_1','deployment_boundary','medium']]);
  assert.match(formatSecurityProfile(pass,cert,projection),/high/);
  for(const bad of [
   [{lineId:'l1_999',ruleId:'authorization'}],
   [{lineId:'l1_1',ruleId:'authorization',hunkId:'h1'}],
   [pair[0],pair[0]], Array.from({length:9},()=>pair[0])
  ]) assert.throws(()=>decodeResponse(pass,projection,envelope(findingsOnly(bad))),{message:'provider response rejected'});
  assert.ok(decodeResponse(pass,projection,envelope(findingsOnly([]))));
 }
});
test('decodes a findings-only assistant response into trusted certificates for both passes',()=>{
  const projection=make();
  const safeFinding={hunkId:'h1',lineId:'l1_2',ruleId:'authorization',severity:'high'};
  for(const pass of ['security','privacy']) {
    const finding=pass==='security'?safeFinding:{hunkId:'h1',lineId:'l1_2',ruleId:'explicit_public_copy',severity:'high'};
    const certificate=decodeResponse(pass,projection,envelope(findingsOnly([finding])));
    assert.ok(certificate);
    const security=pass==='security'?certificate:decodeResponse('security',projection,envelope(findingsOnly([safeFinding])));
    const privacy=pass==='privacy'?certificate:decodeResponse('privacy',projection,envelope(findingsOnly([{hunkId:'h1',lineId:'l1_2',ruleId:'explicit_public_copy',severity:'high'}])));
    const rendered=formatReview(projection,security,privacy);
    assert.match(rendered,/`web\/app\.mjs`, new line 9/);
    assert.doesNotMatch(rendered,/new internal|old internal|patch quote/);
  }
});

test('discards a documented reasoning block beside the completed assistant message',()=>{
  const projection=make();
  const reasoning={id:'rs_fixture',type:'reasoning',summary:[]};
  const raw=JSON.stringify({object:'response',status:'completed',output:[reasoning,{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:findingsOnly([])}]}]});
  assert.ok(decodeResponse('security',projection,raw));
});

test('rejects echoed inputs, forged anchors, malformed transport structures and fixed-limit inputs uniformly',()=>{
  const projection=make();
  const finding={hunkId:'h1',lineId:'l1_2',ruleId:'authorization',severity:'high'};
  const valid=findingsOnly([finding]);
  const reject=(label,raw)=>assert.throws(()=>decodeResponse('security',projection,raw),{message:'provider response rejected'},label);
  const echoed=JSON.stringify({...JSON.parse(prepareRequest('security',projection).input),findings:[finding]});
  for(const raw of [
    'not json','x'.repeat(128*1024+1),envelope('x'.repeat(16*1024+1)),
    envelope(echoed),
    JSON.stringify({object:'response',status:'incomplete',output:[]}),
    JSON.stringify({object:'response',status:'completed',error:{message:'no'},output:[]}),
    JSON.stringify({object:'response',status:'completed',incomplete_details:{reason:'length'},output:[]}),
    JSON.stringify({object:'response',status:'completed',output:[{type:'refusal'}]}),
    JSON.stringify({object:'response',status:'completed',output:[{type:'function_call'}]}),
    JSON.stringify({object:'response',status:'completed',output:[{type:'reasoning',id:'rs_duplicate_a',summary:[]},{type:'reasoning',id:'rs_duplicate_b',summary:[]},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:valid}]}]}),
    JSON.stringify({object:'response',status:'completed',output:[{type:'reasoning',id:'rs_missing_summary'},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:valid}]}]}),
    ...[
      {id:'rs',type:'reasoning',summary:[{type:'function_call',name:'tool'}]},
      {id:'rs',type:'reasoning',summary:[{type:'summary_text',text:'ok',nested:{type:'function_call'}}]},
      {id:'rs',type:'reasoning',summary:[],content:[{type:'refusal',text:'no'}]},
      {id:'rs',type:'reasoning',summary:[],extra:'unexpected'},
      {id:'rs',type:'reasoning',summary:[],encrypted_content:42},
      {id:'rs',type:'reasoning',summary:[],status:'incomplete'}
    ].map(reasoning=>JSON.stringify({object:'response',status:'completed',output:[reasoning,{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:valid}]}]})),
    JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:valid},{type:'output_text',text:valid}]}]}),
    envelope(findingsOnly([{...finding,lineId:'l1_999'}])),
    envelope(findingsOnly([{...finding,severity:'medium'}])),
    envelope(findingsOnly([{...finding,ruleId:'private_field_exposure'}]))
  ].map((raw,index)=>[`malformed response case ${index+1}`,raw])) reject(...raw);
  for(const invalid of [null,{},makeEmpty(),makeLimitProjection()]) {
    assert.throws(()=>decodeResponse('security',invalid,envelope(valid)),e=>e.message==='provider response rejected');
  }
  assert.throws(()=>decodeResponse('unknown',projection,envelope(valid)),e=>e.message==='provider response rejected');
});

test('reports only fixed decoder failure categories and ignores untrusted provider reason text',()=>{
 const projection=make(), diagnostics=[];
 const reject=(raw)=>assert.throws(()=>decodeResponse('security',projection,raw,category=>diagnostics.push(category)),{message:'provider response rejected'});
 reject(JSON.stringify({object:'response',status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[]}));
 reject(JSON.stringify({object:'response',status:'incomplete',incomplete_details:{reason:'secret-provider-reason'},output:[]}));
 reject(JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'refusal',refusal:'private'}]}]}));
 reject('malformed');
 reject(envelope(findingsOnly([{hunkId:'h1',lineId:'l1_999',ruleId:'authorization',severity:'high'}])));
 assert.deepEqual(diagnostics,['incomplete_output_token_budget','incomplete_other','refusal','envelope','findings_validation']);
});

test('prepares and decodes an isolated accessibility findings-only pass with bounded projection',()=>{
 const projection=make(),request=prepareRequest('accessibility',projection),schema=request.text.format.schema;
 assert.deepEqual(JSON.parse(request.input),{coverage:projection.coverage,hunks:projection.hunks.map(h=>({hunkId:h.hunkId,pathClass:h.pathClass,lines:h.lines}))});assert.equal(request.model,'gpt-6.1-terra');assert.equal(request.store,false);assert.equal(request.max_output_tokens,800);assert.match(request.instructions,/WCAG 2\.2 AA/);assert.match(request.instructions,/inert/);assert.match(request.instructions,/Do not claim full WCAG compliance/);assert.deepEqual(schema.properties.findings.items.properties.ruleId.enum,Object.keys(ACCESSIBILITY_TAXONOMY.rules));assert.notDeepEqual(schema.properties.findings.items.properties.ruleId.enum,prepareRequest('security',projection).text.format.schema.properties.findings.items.properties.ruleId.enum);
 const finding={hunkId:'h1',lineId:'l1_2',ruleId:'accessible_name',severity:'high'};const certificate=decodeResponse('accessibility',projection,envelope(findingsOnly([finding])));assert.match(formatReview(projection,null,null,certificate),/Accessibility:/);assert.throws(()=>prepareRequest('accessibility',makeLimitProjection()),{message:'review input rejected'});
 for(const raw of [envelope(findingsOnly([{...finding,ruleId:'authorization'}])),envelope(findingsOnly([{...finding,lineId:'l1_999'}]))])assert.throws(()=>decodeResponse('accessibility',projection,raw),{message:'provider response rejected'});
 assert.throws(()=>prepareRequest('accessibility',{coverage:'complete',hunks:projection.hunks.map(h=>({...h,lines:h.lines.map(l=>({...l,text:'injected'}))}))}),{message:'review input rejected'});
});
