import {open, appendFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import {reviewPr, reviewThreatModel} from './core.mjs';
import {createGitHubReadFetch} from './github-read.mjs';

const FAILURE = 'Security review unavailable. No assessment was produced.\n';
let diagnostic = 'review_unavailable';
let inputsParsed = false;
const DIAGNOSTICS = Object.freeze({
  credential_or_request: 'Provider credentials or request configuration are unavailable.',
  deadline_or_network: 'Provider request timed out or network transport failed.',
  upstream_http: 'Provider rejected the request (HTTP {status}).',
  response_shape: 'Provider transport response was invalid.',
  provider_output: 'Provider output was rejected by local validation.',
  workflow_context: 'Workflow or event context was invalid.',
  pr_lookup: 'Pull request lookup failed.',
  pr_validation: 'Pull request author or revision validation failed.',
  github_initial: 'Initial GitHub revision or compare validation failed.',
  projection_preparation: 'Change projection failed.',
  request_preparation: 'Provider request preparation failed.',
  github_final: 'Final GitHub revision or compare validation failed.',
  github_stale: 'Pull request changed during review; final compare was stale.',
});
function safeFailure(value) {
  if (!value || typeof value !== 'object') return;
  if (value.kind === 'upstream_http') {
    if (Number.isInteger(value.status) && value.status >= 400 && value.status <= 599) diagnostic = DIAGNOSTICS.upstream_http.replace('{status}', String(value.status));
  } else if (typeof value.kind === 'string' && Object.hasOwn(DIAGNOSTICS, value.kind)) {
    diagnostic = DIAGNOSTICS[value.kind];
    const outputReasons = Object.freeze({incomplete_output_token_budget:'Provider output exhausted its configured token budget.',incomplete_other:'Provider output was incomplete for an unclassified reason.',envelope:'Provider response envelope was invalid.',output_item:'Provider output item was invalid.',refusal:'Provider refused the requested review.',message_content:'Provider message content was invalid.',invalid_output_json:'Provider output was not valid JSON.',findings_shape:'Provider findings structure was invalid.',findings_validation:'Provider findings failed local validation.'});
    if (value.kind === 'provider_output' && typeof value.reason === 'string' && Object.hasOwn(outputReasons, value.reason)) { diagnostic = outputReasons[value.reason]; return; }
    if (!['github_initial','github_final'].includes(value.kind) || !['pull','repository','compare'].includes(value.endpoint)) return;
    if (!['http','rate_limited','network','timeout','response_metadata','response_body','pr_identity','revision_mismatch','visibility','repository_identity','compare_contract','file_metadata'].includes(value.reason)) return;
    diagnostic += ` Endpoint: ${value.endpoint}; reason: ${value.reason}.`;
    if (['http','rate_limited'].includes(value.reason) && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599) diagnostic += ` HTTP ${value.status}.`;
  }
}
const MAX_EVENT_BYTES = 256 * 1024;
const MAX_CONTEXT_BYTES = 8192;
const ROOT = 'phoenixuprising/hestia';
const REPOSITORY_ID = 1472606882;
const SHA = /^[a-f0-9]{40}$/;
const here = dirname(fileURLToPath(import.meta.url));

function requireValue(ok) {
  if (!ok) throw new Error('invalid input');
}

async function boundedText(path, maxBytes) {
  const file = await open(path, 'r');
  try {
    requireValue((await file.stat()).isFile());
    const bytes = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    requireValue(offset <= maxBytes);
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, offset));
  } finally {
    await file.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  requireValue(args.length === 1 && (args[0] === '--verify' || args[0] === '--review'));
  const paid = args[0] === '--review';
  const env = process.env;
  const eventName = env.GITHUB_EVENT_NAME;
  requireValue(['pull_request_target', 'workflow_dispatch'].includes(eventName));
  requireValue(env.GITHUB_REPOSITORY === ROOT && /^\d+$/.test(env.GITHUB_REPOSITORY_ID ?? '') && Number(env.GITHUB_REPOSITORY_ID) === REPOSITORY_ID);
  requireValue(env.GITHUB_REF === 'refs/heads/main' && SHA.test(env.GITHUB_WORKFLOW_SHA ?? ''));

  const eventText = await boundedText(env.GITHUB_EVENT_PATH, MAX_EVENT_BYTES);
  const event = JSON.parse(eventText);
  requireValue(event.repository?.full_name === ROOT && event.repository?.id === REPOSITORY_ID && event.repository?.visibility === 'public' && event.repository?.private === false);

  let mode;
  let number;
  if (eventName === 'pull_request_target') {
    requireValue(['opened', 'synchronize', 'reopened', 'ready_for_review'].includes(event.action) && event.pull_request?.user?.id === 249516 && event.pull_request?.base?.ref === 'main');
    requireValue(Number.isSafeInteger(event.pull_request?.number) && event.pull_request.number > 0 && event.pull_request.number <= 2147483647);
    mode = 'pr';
    number = event.pull_request.number;
  } else {
    mode = event.inputs?.mode;
    requireValue(mode === 'pr' || mode === 'threat-model');
    const rawNumber = event.inputs?.pr_number;
    if (mode === 'pr') {
      requireValue(typeof rawNumber === 'string' && /^(?:[1-9]\d*)$/.test(rawNumber));
      number = Number(rawNumber);
      requireValue(Number.isSafeInteger(number) && number <= 2147483647);
    } else requireValue(rawNumber === undefined || rawNumber === '');
  }

  inputsParsed = true;
  const provider = {onFailure: safeFailure, ...(paid ? {providerFetch: fetch, apiKey: env.OPENAI_API_KEY} : {})};
  const body = mode === 'pr'
    ? await reviewPr({number, event: eventName === 'pull_request_target' ? event : undefined, paid}, {fetch: createGitHubReadFetch(env.GH_REVIEW_READ_TOKEN), ...provider})
    : await reviewThreatModel({text: await boundedText(resolve(here, '../../docs/security-review-context.md'), MAX_CONTEXT_BYTES), revision: env.GITHUB_WORKFLOW_SHA, paid}, provider);
  return `## Adversarial security review\n\n${body}\n`;
}

try {
  const summary = await main();
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary, {encoding: 'utf8'});
  else process.stdout.write(summary);
} catch {
  if (!inputsParsed) safeFailure({kind:'workflow_context'});
  try {
    const safeDiagnostic = `Diagnostic: ${diagnostic}\n`;
    process.stderr.write(safeDiagnostic);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${FAILURE}${safeDiagnostic}`, {encoding: 'utf8'});
    else process.stdout.write(FAILURE);
  } catch {}
  process.exitCode = 1;
}
