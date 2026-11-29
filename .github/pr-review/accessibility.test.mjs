import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCESSIBILITY_TAXONOMY, SECURITY_TAXONOMY, PRIVACY_TAXONOMY, minimizeCompare, validateAccessibility, validateSecurity, validatePrivacy, serializePass, revalidatePass, formatInlineComments, formatReview} from './core.mjs';

const make = () => minimizeCompare({files:[{filename:'web/view.mjs',status:'modified',additions:1,deletions:1,changes:2,patch:'@@ -10,1 +20,1 @@\n-old source\n+new source'}]});
const finding = (ruleId='accessible_name',lineId='l1_2') => ({ruleId,severity:ACCESSIBILITY_TAXONOMY.rules[ruleId].severity,hunkId:'h1',lineId});

test('accessibility taxonomy is immutable and certificates cannot cross projections or passes',()=>{
 const m=make(),a=validateAccessibility({findings:[finding()]},m);
 assert.equal(ACCESSIBILITY_TAXONOMY.version,1);
 assert.deepEqual(Object.keys(ACCESSIBILITY_TAXONOMY.rules),['keyboard_focus','accessible_name','semantics_state','form_errors','status_announcements','visual_accessibility']);
 for(const value of [ACCESSIBILITY_TAXONOMY,ACCESSIBILITY_TAXONOMY.rules,...Object.values(ACCESSIBILITY_TAXONOMY.rules)])assert.ok(Object.isFrozen(value));
 const dto=serializePass(a,m,ACCESSIBILITY_TAXONOMY);
 assert.deepEqual(dto,{findings:[finding()]});
 assert.doesNotMatch(JSON.stringify(dto),/web\/|source|oldLine|newLine|filename/);
 assert.ok(revalidatePass(dto,m,ACCESSIBILITY_TAXONOMY));
 assert.throws(()=>serializePass({},m,ACCESSIBILITY_TAXONOMY));
 assert.throws(()=>serializePass(a,make(),ACCESSIBILITY_TAXONOMY));
 assert.throws(()=>serializePass(a,m,SECURITY_TAXONOMY));
 assert.throws(()=>revalidatePass(dto,m,PRIVACY_TAXONOMY));
 for(const bad of [{...finding(),ruleId:'authorization'},{...finding(),severity:'low'},{...finding(),lineId:'l1_99'},{...finding(),mitigation:'freeform'}])assert.throws(()=>validateAccessibility({findings:[bad]},m));
});

test('accessibility inline comments group with other passes and retain true LEFT and RIGHT coordinates',()=>{
 const m=make();
 const s=validateSecurity({findings:[{hunkId:'h1',lineId:'l1_2',ruleId:'authorization',severity:'high'}]},m);
 const p=validatePrivacy({findings:[{hunkId:'h1',lineId:'l1_2',ruleId:'explicit_public_copy',severity:'high'}]},m);
 const a=validateAccessibility({findings:[finding(),finding('form_errors','l1_1')]},m);
 const comments=formatInlineComments(m,s,p,a);
 assert.equal(comments.length,2);
 assert.deepEqual(comments.map(({path,line,side})=>({path,line,side})),[{path:'web/view.mjs',line:20,side:'RIGHT'},{path:'web/view.mjs',line:10,side:'LEFT'}]);
 for(const label of ['Security','Privacy','Accessibility'])assert.match(comments[0].body,new RegExp(`${label}:`));
 assert.doesNotMatch(JSON.stringify(comments),/old source|new source|@@/);
 assert.match(formatReview(m,s,p,a),/Accessibility:/);
 assert.deepEqual(formatInlineComments(m,null,null,null),[]);
});

test('three passes retain eight findings each without truncating the 24-comment maximum',()=>{
 const patch=Array.from({length:24},(_,i)=>`@@ -${i*2+1},1 +${i*2+1},1 @@\n-old${i}\n+new${i}`).join('\n');
 const m=minimizeCompare({files:[{filename:'web/many.mjs',status:'modified',additions:24,deletions:24,changes:48,patch}]});
 const build=(validate,ruleId,start)=>validate({findings:Array.from({length:8},(_,i)=>({hunkId:`h${start+i}`,lineId:`l${start+i}_2`,ruleId,severity:'high'}))},m);
 const s=build(validateSecurity,'authorization',1),p=build(validatePrivacy,'explicit_public_copy',9),a=build(validateAccessibility,'accessible_name',17);
 assert.equal(formatInlineComments(m,s,p,a).length,24);
 assert.throws(()=>formatInlineComments(m,s,p,a,25));
 const nine=Array.from({length:9},(_,i)=>({hunkId:`h${i+1}`,lineId:`l${i+1}_2`,ruleId:'accessible_name',severity:'high'}));
 assert.throws(()=>validateAccessibility({findings:nine},m));
});
