const MAX_FILES = 30, MAX_HUNKS = 80, MAX_FINDINGS = 8, MAX_BYTES = 24 * 1024, MAX_INPUT = 2 * 1024 * 1024;
const classes = [['app/controllers/', 'backend'], ['app/services/', 'backend'], ['app/models/', 'backend'], ['web/', 'frontend'], ['config/', 'configuration'], ['db/', 'data-model']];
const extensions = /\.(?:rb|rake|yml|yaml|json|js|mjs|ts|tsx|jsx|css|scss|html|erb|sql)$/;
// Fixed, versioned review guidance is intentionally heuristic; it is not a substitute for expert security/privacy review.
// Inputs are plain JSON only; heuristic screening can miss sensitive data and must not be treated as a security guarantee.
export const SECURITY_TAXONOMY = Object.freeze({version:1,rules:Object.freeze({authorization:Object.freeze({severity:'high',risk:'Unauthorized access to a resource.',mitigation:'Check access to each resource on every request.'}),origin_transactions:Object.freeze({severity:'high',risk:'Cross-origin requests or partial updates may bypass intended protections.',mitigation:'Validate request origin and keep related state changes transactional.'}),browser_keys:Object.freeze({severity:'high',risk:'Key material may be exposed or become difficult to rotate.',mitigation:'Keep key custody in the browser and support safe key rotation.'}),recovery_legacy_scope:Object.freeze({severity:'high',risk:'Recovery or legacy flows may grant broader access than intended.',mitigation:'Constrain recovery and legacy flows to the intended authorization scope.'})})});
export const PRIVACY_TAXONOMY = Object.freeze({version:1,rules:Object.freeze({explicit_public_copy:Object.freeze({severity:'high',risk:'Public copies may expose fields the user did not intend to share.',mitigation:'Make public copies explicit and limited to fields the user chose to share.'}),private_field_exposure:Object.freeze({severity:'high',risk:'Private fields may appear in public views or unauthorized responses.',mitigation:'Keep private fields out of public views and unauthorized responses.'}),metadata_logs:Object.freeze({severity:'medium',risk:'Operational records may retain private metadata unnecessarily.',mitigation:'Minimize private metadata in logs and operational records.'}),retention_recovery_scope:Object.freeze({severity:'medium',risk:'Recovery data may persist beyond its necessary scope or lifecycle.',mitigation:'Limit recovery data and retention to the necessary scope and lifecycle.'})})});
export const SECURITY_PROFILE_TAXONOMY = Object.freeze({version:1,rules:Object.freeze({authorization:Object.freeze({severity:'high',risk:'A resource may be accessed without the required permission.',mitigation:'Check authorization for the specific resource on every request.'}),input_validation:Object.freeze({severity:'high',risk:'Untrusted input may cross a trust boundary without validation.',mitigation:'Validate input against the expected schema and reject invalid values at the boundary.'}),sensitive_data:Object.freeze({severity:'high',risk:'Private data, credentials, or storage keys may be exposed through logs, responses, or public copies.',mitigation:'Keep sensitive values out of logs and responses, and publish only explicitly selected public-copy fields.'}),secure_defaults:Object.freeze({severity:'high',risk:'Permissive defaults may expose resources or operations unintentionally.',mitigation:'Default to private and least-privilege behavior unless an explicit policy permits access.'}),deployment_boundary:Object.freeze({severity:'medium',risk:'Deployment or CI behavior may cross an intended operational trust boundary.',mitigation:'Keep deployment credentials and privileged operations scoped to explicitly authorized workflows.'}),storage_keys:Object.freeze({severity:'high',risk:'Storage keys may be exposed or handled outside their intended custody boundary.',mitigation:'Keep encryption keys operator-held and out of source, logs, and public responses.'})})});
export const THREAT_MODEL_TAXONOMY = Object.freeze({version:1,rules:Object.freeze({authorization:Object.freeze({severity:'high',risk:'A resource may be accessed outside its intended permission boundary.',mitigation:'Recheck the acting user’s permission for the specific resource on every request.'}),input_validation:Object.freeze({severity:'high',risk:'Untrusted data may be accepted across a trust boundary without adequate validation.',mitigation:'Validate untrusted data at the receiving boundary against a narrow schema.'}),sensitive_data:Object.freeze({severity:'high',risk:'Private content, credentials, or public copies may disclose more than intended.',mitigation:'Keep private fields and credentials out of public copies, logs, and responses.'}),secure_defaults:Object.freeze({severity:'high',risk:'Default behavior may grant access or enable exposure unintentionally.',mitigation:'Use private, least-privilege defaults and require explicit publication.'}),deployment_boundary:Object.freeze({severity:'medium',risk:'Deployment or CI trust boundaries may permit unintended privileged access.',mitigation:'Scope CI and deployment permissions and credentials to the required operations.'}),storage_keys:Object.freeze({severity:'high',risk:'Storage-key custody or lifecycle may expose encrypted data.',mitigation:'Keep storage keys operator-held and separate from application data and public interfaces.'})})});
export const ACCESSIBILITY_TAXONOMY = Object.freeze({version:1,rules:Object.freeze({keyboard_focus:Object.freeze({severity:'high',risk:'Changed interactions may be unreachable or difficult to operate by keyboard.',mitigation:'Provide keyboard operation and a visible, logical focus indicator for interactive controls.'}),accessible_name:Object.freeze({severity:'high',risk:'Changed controls may lack a programmatic name that identifies their purpose.',mitigation:'Give each interactive control a programmatic name that describes its purpose.'}),semantics_state:Object.freeze({severity:'medium',risk:'Changed controls may expose incorrect or missing role, state, or relationship semantics.',mitigation:'Use native semantics where possible and expose accurate roles, states, and relationships.'}),form_errors:Object.freeze({severity:'medium',risk:'Changed form validation may leave errors unidentified or disconnected from their fields.',mitigation:'Identify errors in text and associate each error with its relevant field.'}),status_announcements:Object.freeze({severity:'medium',risk:'Changed dynamic status updates may not be conveyed to assistive technology.',mitigation:'Expose meaningful dynamic status updates through an appropriate live region.'}),visual_accessibility:Object.freeze({severity:'medium',risk:'Changed visual styling may rely on color alone, use explicit insufficient contrast values, or impair scaling or motion access.',mitigation:'Do not rely on color alone; verify explicit contrast values and preserve text scaling and reduced-motion access.'})})});
const unsafe = /(?:\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|github_pat_[A-Za-z0-9_]{20,})\b|SYNTHETIC_SECRET_SENTINEL|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|api[_-]?key|secret|token)\s*[:=]\s*\S+|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b\d{3}-\d{2}-\d{4}\b|\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{20,})\b|\b(?:dob|date_of_birth|social_security|ssn|phone|email|address|customer_id|user_id)\s*[:=])/i;
const safe = s => typeof s === 'string' && !unsafe.test(s) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);
const fail = () => { throw new Error('review input rejected'); };
function validPath(p) {
 if (typeof p !== 'string' || p.length > 240 || !/^[A-Za-z0-9_./-]+$/.test(p) || p.startsWith('/') || !safe(p)) return false;
 const parts=p.split('/');
 return !parts.some(s=>!s || s==='.' || s==='..' || /(?:secret|credential|fixture|spec|test|private|customer|user|upload)/i.test(s)) && extensions.test(p) && classes.some(([root])=>p.startsWith(root));
}
function parsePatch(patch) {
 if(typeof patch!=='string'||patch.length>MAX_INPUT||!safe(patch)||/(?:^|\n)(?:GIT binary patch|Binary files )/.test(patch)) fail();
 const lines=patch.endsWith('\n')?patch.slice(0,-1).split('\n'):patch.split('\n'); const chunks=[]; let h=null, previous=false, totals={additions:0,deletions:0};
 for(const line of lines){
  if(line.startsWith('@@')){
   if(h){if(h.oldLeft||h.newLeft||!h.changed)fail(); chunks.push(h);}
   const m=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(line); if(!m)fail();
   const [old,next,oc,nc]=[Number(m[1]),Number(m[3]),Number(m[2]??1),Number(m[4]??1)];
   if(![old,next,oc,nc].every(Number.isSafeInteger)||[old,next,oc,nc].some(n=>n>1000000000)||(oc&&old<1)||(nc&&next<1))fail();
   if(chunks.length){const prev=chunks.at(-1); if(old<prev.old+prev.oldCount||next<prev.new+prev.newCount)fail();}
   h={old,new:next,oldCount:oc,newCount:nc,oldLine:old,newLine:next,oldLeft:oc,newLeft:nc,changed:false,lines:[]}; previous=false; continue;
  }
  if(line==='\\ No newline at end of file'){if(!h||!previous)fail();previous=false;continue;}
  if(!h||!line)fail(); const kind=line[0],text=line.slice(1); if(![' ','+','-'].includes(kind)||!safe(text))fail();
  const oldLine=kind==='+'?null:h.oldLine++, newLine=kind==='-'?null:h.newLine++;
  if(kind!=='+')h.oldLeft--; if(kind!=='-')h.newLeft--; if(h.oldLeft<0||h.newLeft<0)fail();
  if(kind!== ' '){h.changed=true; totals[kind==='+'?'additions':'deletions']++;}
  h.lines.push({kind,text,oldLine,newLine}); previous=true;
 }
 if(h){if(h.oldLeft||h.newLeft||!h.changed)fail();chunks.push(h);} if(!chunks.length)fail(); return {chunks,totals};
}
const projections = new WeakMap();
export function minimizeCompare(compare, profile) {
 if(!compare||typeof compare!=='object'||Array.isArray(compare)||Buffer.byteLength(JSON.stringify(compare))>MAX_INPUT||!Array.isArray(compare.files))fail();
 const reasons={invalid_file:0,unsupported_path:0,unsafe_content:0,invalid_patch:0,unsupported_status:0,invalid_counts:0,rename:0,duplicate_filename:0}; const candidates=[]; const eligibleNames=new Set(); const counts=new Map(); let hunkCount=0, hardLimit=compare.files.length>=300;
 for(const f of compare.files)if(f&&typeof f==='object'&&typeof f.filename==='string')counts.set(f.filename,(counts.get(f.filename)||0)+1);
 const omit=k=>{reasons[k]++;};
 for(const f of compare.files){
  if(!f||typeof f!=='object'){omit('invalid_file');continue;}
  if(typeof f.filename==='string'&&counts.get(f.filename)>1){omit('duplicate_filename');continue;}
  if(f.status==='renamed'){omit('rename');continue;}
  if(!['added','removed','modified'].includes(f.status)){omit('unsupported_status');continue;}
  const oldName=f.previous_filename;
  if(f.status!=='modified'&&oldName!==undefined){omit('unsupported_status');continue;}
  if(f.status==='modified'&&oldName!==undefined&&oldName!==f.filename){omit('rename');continue;}
  const extraPaths=profile==='adversarial'?['compose.yaml','compose.postgresql.yaml','Dockerfile']:profile==='threat_model'?['docs/security-review-context.md']:[];
  const allowedPath=p=>extraPaths.includes(p)||(profile!=='threat_model'&&validPath(p));
  if(!allowedPath(f.filename)|| (f.status==='modified'&&oldName!==undefined&&!allowedPath(oldName))){omit('unsupported_path');continue;}
  if(typeof f.patch!=='string'){omit('invalid_patch');continue;}
  if(!['additions','deletions','changes'].every(k=>Number.isSafeInteger(f[k])&&f[k]>=0)){omit('invalid_counts');continue;}
  let parsed;try{parsed=parsePatch(f.patch);}catch{omit(safe(f.patch)?'invalid_patch':'unsafe_content');continue;}
  const expected=f.status==='added'?[0,f.changes]:f.status==='removed'?[f.changes,0]:[f.deletions,f.additions];
  if(f.additions!==expected[1]||f.deletions!==expected[0]||f.changes!==f.additions+f.deletions||parsed.totals.additions!==f.additions||parsed.totals.deletions!==f.deletions){omit('invalid_counts');continue;}
  const pathClass=classes.find(([prefix])=>f.filename.startsWith(prefix))?.[1]??(extraPaths.includes(f.filename)?'security-context':undefined);
  const projected=parsed.chunks.map(h=>({...h,pathClass,filename:f.filename,lines:h.lines.filter((l,i,a)=>l.kind!==' '||a.slice(Math.max(0,i-2),i).some(x=>x.kind!==' ')||a.slice(i+1,i+3).some(x=>x.kind!==' '))}));
  candidates.push(...projected); eligibleNames.add(f.filename);
 }
 hunkCount=candidates.length;
 if(hunkCount>MAX_HUNKS)hardLimit=true;
 // The cap is eligible distinct files, not raw compare entries.
 if(eligibleNames.size>MAX_FILES)hardLimit=true;
 const omitted=Object.values(reasons).some(Boolean);
 const coverage=hardLimit?'incomplete':omitted?(candidates.length?'partial':'incomplete'):candidates.length?'complete':'incomplete';
 let hunks=hardLimit?[]:candidates.map((h,i)=>({hunkId:`h${i+1}`,hunk:i+1,pathClass:h.pathClass,lines:h.lines.map((l,j)=>({lineId:`l${i+1}_${j+1}`,kind:l.kind,text:l.text}))}));
 if(!hardLimit&&Buffer.byteLength(JSON.stringify({coverage,hunks}))>MAX_BYTES){hardLimit=true;hunks=[];}
 const value={coverage:hardLimit?'incomplete':coverage,hunks,omissions:{...reasons,...(hardLimit?{limit_exceeded:1}:{}),...(!candidates.length&&!hardLimit?{no_eligible_files:1}:{})}};
 const handle={coverage:value.coverage,hunks:Object.freeze(value.hunks.map(h=>Object.freeze({...h,lines:Object.freeze(h.lines.map(l=>Object.freeze({...l})))}))),omissions:Object.freeze({...value.omissions})};
 projections.set(handle,{coverage:handle.coverage,hunks:handle.hunks.map(h=>({hunkId:h.hunkId,hunk:h.hunk,pathClass:h.pathClass,lines:h.lines.map(l=>({...l}))})),omissions:{...handle.omissions}});
 const locations=new Map(); for(let i=0;i<handle.hunks.length;i++){const h=candidates[i], publicHunk=handle.hunks[i]; for(let j=0;j<h.lines.length;j++){ const l=h.lines[j]; if(l.kind!==' ')locations.set(`${publicHunk.hunkId}:${publicHunk.lines[j].lineId}`,Object.freeze({filename:h.filename,oldLine:l.oldLine,newLine:l.newLine}));}}
 locationsByHandle.set(handle,locations); return Object.freeze(handle);
}
const locationsByHandle=new WeakMap();
const certificates=new WeakMap();
function projection(handle){const p=projections.get(handle);if(!p)fail();return p;}
function validatePass(pass,minimized,taxonomy){
 const p=projection(minimized);
 if(!pass||typeof pass!=='object'||Array.isArray(pass)||Object.keys(pass).length!==1||!Array.isArray(pass.findings)||pass.findings.length>MAX_FINDINGS)fail();
 const anchors=new Map(); for(const h of p.hunks)for(const l of h.lines)if(l.kind!==' ')anchors.set(`${h.hunkId}:${l.lineId}`,{kind:l.kind,line:Number(l.lineId.split('_')[1])});
 const seen=new Set(); const findings=pass.findings.map(f=>{
  if(!f||typeof f!=='object'||Array.isArray(f)||Object.keys(f).sort().join(',')!=='hunkId,lineId,ruleId,severity'||Object.values(f).some(v=>typeof v!=='string')||!Object.hasOwn(taxonomy.rules,f.ruleId)||!['low','medium','high'].includes(f.severity)||taxonomy.rules[f.ruleId].severity!==f.severity||!anchors.has(`${f.hunkId}:${f.lineId}`))fail();
  const key=`${f.hunkId}:${f.lineId}:${f.ruleId}`;if(seen.has(key))fail();seen.add(key);
  return Object.freeze({ruleId:f.ruleId,severity:f.severity,hunkId:f.hunkId,lineId:f.lineId,...anchors.get(`${f.hunkId}:${f.lineId}`)});
 });
 const certificate=Object.freeze({}); certificates.set(certificate,{findings:Object.freeze(findings),minimized,taxonomy}); return certificate;
}
export function validateSecurity(pass,minimized){return validatePass(pass,minimized,SECURITY_TAXONOMY);}
export function validatePrivacy(pass,minimized){return validatePass(pass,minimized,PRIVACY_TAXONOMY);}
export function validateAccessibility(pass,minimized){return validatePass(pass,minimized,ACCESSIBILITY_TAXONOMY);}
export function validateSecurityProfile(profile,pass,minimized){return validatePass(pass,minimized,profile==='adversarial'?SECURITY_PROFILE_TAXONOMY:profile==='threat_model'?THREAT_MODEL_TAXONOMY:null);}
function formatPass(name,handle,minimized,taxonomy){
 const p=projection(minimized);
 if(handle===null)return `${name}: Unavailable; no findings assessment.`;
 const cert=certificates.get(handle);if(!cert||cert.minimized!==minimized||cert.taxonomy!==taxonomy)fail();
 const locations=locationsByHandle.get(minimized);
 return `${name}:\n${cert.findings.length?cert.findings.map(f=>{const loc=locations.get(`${f.hunkId}:${f.lineId}`);return `- ${f.severity} — ${taxonomy.rules[f.ruleId].risk} Mitigation: ${taxonomy.rules[f.ruleId].mitigation} (\`${loc.filename}\`, ${f.kind==='+'?'new':'old'} line ${f.kind==='+'?loc.newLine:loc.oldLine})`;}).join('\n'): p.coverage==='complete'&&p.hunks.length?'No findings in the complete reviewed set.':p.hunks.length?'No findings in the reviewed subset; review is partial.':p.omissions.limit_exceeded?'No findings assessment: review is incomplete because a safety limit was exceeded.':'No findings assessment: review is incomplete and no eligible changes were available.'}`;
}
export function serializePass(handle,minimized,taxonomy){
 projection(minimized);
 if(handle===null)return null;
 const cert=certificates.get(handle);if(!cert||cert.minimized!==minimized||cert.taxonomy!==taxonomy)fail();
 return Object.freeze({findings:Object.freeze(cert.findings.map(({ruleId,severity,hunkId,lineId})=>Object.freeze({ruleId,severity,hunkId,lineId}))) });
}
export function revalidatePass(dto,minimized,taxonomy){
 if(dto===null)return null;
 const validate=taxonomy===SECURITY_TAXONOMY?validateSecurity:taxonomy===PRIVACY_TAXONOMY?validatePrivacy:taxonomy===ACCESSIBILITY_TAXONOMY?validateAccessibility:null;
 if(!validate)fail(); return validate(dto,minimized);
}
export function formatInlineComments(minimized,security,privacy,accessibility=null,limit=24){
 projection(minimized);if(!Number.isSafeInteger(limit)||limit<0||limit>24)fail();
 const grouped=new Map();
 for(const [handle,taxonomy,label] of [[security,SECURITY_TAXONOMY,'Security'],[privacy,PRIVACY_TAXONOMY,'Privacy'],[accessibility,ACCESSIBILITY_TAXONOMY,'Accessibility']]){
  if(handle===null)continue;const cert=certificates.get(handle);if(!cert||cert.minimized!==minimized||cert.taxonomy!==taxonomy)fail();
  const locations=locationsByHandle.get(minimized);
  for(const f of cert.findings){const loc=locations.get(`${f.hunkId}:${f.lineId}`),side=f.kind==='+'?'RIGHT':'LEFT',line=side==='RIGHT'?loc.newLine:loc.oldLine,key=`${loc.filename}:${side}:${line}`;
   if(!grouped.has(key))grouped.set(key,{path:loc.filename,line,side,rules:[]});grouped.get(key).rules.push(`${label}: ${f.severity} — ${taxonomy.rules[f.ruleId].risk} Mitigation: ${taxonomy.rules[f.ruleId].mitigation}`);
  }
 }
 return [...grouped.values()].slice(0,limit).map(({path,line,side,rules})=>({path,line,side,body:rules.join('\n')}));
}
export function formatSecurityProfile(profile,certificate,minimized){
 const taxonomy=profile==='adversarial'?SECURITY_PROFILE_TAXONOMY:profile==='threat_model'?THREAT_MODEL_TAXONOMY:null;
 if(!taxonomy)fail();
 return formatPass(profile==='adversarial'?'Adversarial security': 'Threat model',certificate,minimized,taxonomy);
}
export function formatReview(minimized,security,privacy,accessibility=null){
 const p=projection(minimized);const state=p.coverage==='complete'&&p.hunks.length?'complete':p.hunks.length?'partial':'incomplete';
 return `Coverage: ${state}.\n\n${formatPass('Security',security,minimized,SECURITY_TAXONOMY)}\n\n${formatPass('Privacy',privacy,minimized,PRIVACY_TAXONOMY)}\n\n${formatPass('Accessibility',accessibility,minimized,ACCESSIBILITY_TAXONOMY)}`;
}
