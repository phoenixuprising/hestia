import {open, appendFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import {reviewPr, reviewThreatModel} from './core.mjs';

const FAILURE = 'Security review unavailable. No assessment was produced.\n';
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
  let enabled = false;
  if (eventName === 'pull_request_target') {
    requireValue(['opened', 'synchronize', 'reopened', 'ready_for_review'].includes(event.action) && event.pull_request?.base?.ref === 'main');
    requireValue(Number.isSafeInteger(event.pull_request?.number) && event.pull_request.number > 0 && event.pull_request.number <= 2147483647);
    mode = 'pr';
    number = event.pull_request.number;
    enabled = env.HESTIA_ADVERSARIAL_REVIEW_ENABLED === 'true';
  } else {
    mode = event.inputs?.mode;
    requireValue(mode === 'pr' || mode === 'threat-model');
    enabled = event.inputs?.paid_smoke === 'true';
    const rawNumber = event.inputs?.pr_number;
    if (mode === 'pr') {
      requireValue(typeof rawNumber === 'string' && /^(?:[1-9]\d*)$/.test(rawNumber));
      number = Number(rawNumber);
      requireValue(Number.isSafeInteger(number) && number <= 2147483647);
    } else requireValue(rawNumber === undefined || rawNumber === '');
  }

  requireValue(!paid || enabled);
  const provider = paid ? {providerFetch: fetch, apiKey: env.OPENAI_API_KEY} : {};
  const body = mode === 'pr'
    ? await reviewPr({number, event: eventName === 'pull_request_target' ? event : undefined, paid}, {fetch, ...provider})
    : await reviewThreatModel({text: await boundedText(resolve(here, '../../docs/security-review-context.md'), MAX_CONTEXT_BYTES), revision: env.GITHUB_WORKFLOW_SHA, paid}, provider);
  return `## Adversarial security review\n\n${body}\n`;
}

try {
  const summary = await main();
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary, {encoding: 'utf8'});
  else process.stdout.write(summary);
} catch {
  try {
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, FAILURE, {encoding: 'utf8'});
    else process.stdout.write(FAILURE);
  } catch {}
  process.exitCode = 1;
}
