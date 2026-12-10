import { minimizeCompare, formatSecurityProfile } from '../pr-review/core.mjs';
import { prepareRequest, decodeResponse } from '../pr-review/openai.mjs';
import { postResponses } from '../pr-review/transport.mjs';
import { normalizeEvent, revalidate } from '../pr-review/github.mjs';
import { fetchPublicPrEvent } from '../pr-review/public-pr.mjs';

const SHA = /^[a-f0-9]{40}$/;
const fail = () => { throw new Error('security review unavailable'); };
const validSha = value => typeof value === 'string' && SHA.test(value);
const immutableInventory = sha => `https://github.com/phoenixuprising/hestia/blob/${sha}/docs/security-review-context.md`;
async function stage(onFailure, kind, operation) {
  try { return await operation(); }
  catch (error) { onFailure?.(Object.freeze({kind})); throw error; }
}

async function assess(mode, projection, paid, {fetch, apiKey, onFailure}) {
  if (projection.coverage === 'incomplete' || !projection.hunks.length) {
    return `${mode} review was not completed: no eligible changes or safety limits prevented assessment. No findings assessment was made.`;
  }
  if (!paid) return `${mode} review used local verification only. Coverage: ${projection.coverage}. No provider assessment or findings assessment was made.`;
  const request = prepareRequest(mode, projection);
  const response = await postResponses(request, {fetch, apiKey, onFailure});
  if (response.status !== 'success') fail();
  let certificate;
  try { certificate = decodeResponse(mode, projection, response.raw); }
  catch (error) { onFailure?.(Object.freeze({kind:'provider_output'})); throw error; }
  return `${mode} review. Coverage: ${projection.coverage}.\n\n${formatSecurityProfile(mode, certificate, projection)}`;
}

export async function reviewPr({number, event, paid}, dependencies = {}) {
  const fetch = dependencies.fetch;
  if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647 || typeof fetch !== 'function' || typeof paid !== 'boolean') fail();
  let supplied = event;
  if (supplied === undefined) supplied = await stage(dependencies.onFailure, 'pr_lookup', () => fetchPublicPrEvent(number, {fetch, expectedAuthorId:249516}));
  const tuple = await stage(dependencies.onFailure, 'pr_validation', () => {
    if (supplied?.pull_request?.number !== number || supplied?.pull_request?.user?.id !== 249516) fail();
    return normalizeEvent(supplied);
  });
  async function snapshot(kind) {
    let detail;
    return stage(value => dependencies.onFailure?.({...value,...detail}), kind, async () => {
      const result = await revalidate(tuple, {fetch, onFailure: value => { detail = value; }});
      if (result.status !== 'eligible' || result.tuple?.baseSha !== tuple.baseSha || result.tuple?.headSha !== tuple.headSha) fail();
      return result;
    });
  }
  const before = await snapshot('github_initial');
  const projection = await stage(dependencies.onFailure, 'projection_preparation', () => minimizeCompare(before.compare, 'adversarial'));
  const scope = `PR ${tuple.number}: base \`${tuple.baseSha}\`, head \`${tuple.headSha}\`.\n\n`;
  if (projection.coverage === 'incomplete' || !projection.hunks.length) {
    const reason = projection.omissions.limit_exceeded ? 'a safety limit was exceeded' : 'no eligible changes';
    return `${scope}No findings assessment: ${reason}.`;
  }
  if (!paid) return `${scope}Provider-free verification passed. Coverage: ${projection.coverage}. No findings assessment.`;
  const request = await stage(dependencies.onFailure, 'request_preparation', () => prepareRequest('adversarial', projection));
  const response = await postResponses(request, {fetch: dependencies.providerFetch, apiKey: dependencies.apiKey, onFailure: dependencies.onFailure});
  if (response.status !== 'success') fail();
  let certificate;
  try { certificate = decodeResponse('adversarial', projection, response.raw); }
  catch (error) { dependencies.onFailure?.(Object.freeze({kind:'provider_output'})); throw error; }
  const after = await snapshot('github_final');
  if (after.status !== 'eligible' || JSON.stringify(after.compare) !== JSON.stringify(before.compare) || after.tuple?.baseSha !== tuple.baseSha || after.tuple?.headSha !== tuple.headSha) {
    dependencies.onFailure?.(Object.freeze({kind:'github_stale'}));
    fail();
  }
  return `${scope}Coverage: ${projection.coverage}.\n\n${formatSecurityProfile('adversarial', certificate, projection)}`;
}

export async function reviewThreatModel({text, revision, paid}, dependencies = {}) {
  if (typeof text !== 'string' || !text.length || Buffer.byteLength(text, 'utf8') > 8192 || !validSha(revision) || typeof paid !== 'boolean') fail();
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length || lines.some(line => /[\r\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(line))) fail();
  const patch = `@@ -1,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}`;
  const projection = minimizeCompare({files:[{filename:'docs/security-review-context.md',status:'added',additions:lines.length,deletions:0,changes:lines.length,patch}]}, 'threat_model');
  if (projection.coverage !== 'complete' || !projection.hunks.length) fail();
  const assessment = await assess('threat_model', projection, paid, {fetch:dependencies.providerFetch, apiKey:dependencies.apiKey, onFailure:dependencies.onFailure});
  return `Threat-model review of checked-in context only. Mode: ${paid ? 'paid provider assessment' : 'local verification only'}. Assumptions: the supplied document is context, not a complete inventory or assurance of runtime behavior.\nImmutable revision inventory: ${immutableInventory(revision)}\n\n${assessment}`;
}
