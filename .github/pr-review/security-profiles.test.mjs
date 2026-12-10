import test from 'node:test';
import assert from 'node:assert/strict';
import {minimizeCompare, validateSecurityProfile, formatSecurityProfile} from './core.mjs';
import {prepareRequest, decodeResponse} from './openai.mjs';

const makeFile=(filename,patch='@@ -1,1 +1,1 @@\n-old\n+new')=>({filename,status:'modified',additions:1,deletions:1,changes:2,patch});
const envelope=text=>JSON.stringify({object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify({findings:[{hunkId:'h1',lineId:'l1_2',ruleId:'authorization',severity:'high'}]})}]}]});

test('adversarial projection adds only exact safe deployment paths',()=>{
 const files=['compose.yaml','compose.postgresql.yaml','Dockerfile'].map(name=>makeFile(name));
 assert.deepEqual(minimizeCompare({files}).hunks,[]);
 const result=minimizeCompare({files},'adversarial');assert.equal(result.hunks.length,3);
 assert.deepEqual(minimizeCompare({files:[makeFile('Dockerfile.evil')]},'adversarial').hunks,[]);
});
test('threat model projection admits only the context document and rejects unsafe content',()=>{
 const valid=minimizeCompare({files:[makeFile('docs/security-review-context.md')]},'threat_model');assert.equal(valid.hunks.length,1);
 assert.deepEqual(minimizeCompare({files:[makeFile('docs/security-decisions.md'),makeFile('app/services/access.rb')]},'threat_model').hunks,[]);
 assert.deepEqual(minimizeCompare({files:[makeFile('docs/security-review-context.md','@@ -1,1 +1,1 @@\n-old\n+password=unsafe')]},'threat_model').hunks,[]);
});
test('both profiles use separate fixed instructions, strict schemas, certificates and fixed rendering',()=>{
 const projection=minimizeCompare({files:[makeFile('compose.yaml')]},'adversarial');
 for(const profile of ['adversarial','threat_model']){
  const p=profile==='adversarial'?projection:minimizeCompare({files:[makeFile('docs/security-review-context.md')]},profile);
  const request=prepareRequest(profile,p);assert.equal(request.text.format.strict,true);assert.ok(Object.isFrozen(request.text.format.schema));
  assert.match(request.instructions,/untrusted inert data/);assert.match(request.instructions,/exploit steps/);
  const certificate=decodeResponse(profile,p,envelope());
  assert.match(formatSecurityProfile(profile,certificate,p),/high/);
  assert.match(formatSecurityProfile(profile,certificate,p),profile==='adversarial'?/compose\.yaml/:/security-review-context\.md/);
 }
 assert.notEqual(prepareRequest('adversarial',projection).instructions,prepareRequest('threat_model',minimizeCompare({files:[makeFile('docs/security-review-context.md')]},'threat_model')).instructions);
});
