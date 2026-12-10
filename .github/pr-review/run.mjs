import {pathToFileURL} from 'node:url';
import {normalizeEvent, revalidate} from './github.mjs';
import {minimizeCompare} from './core.mjs';
import {fetchPublicPrEvent} from './public-pr.mjs';

const MAX_EVENT_BYTES = 2 * 1024 * 1024;
const SAFE_FAILURE = 'Advisory PR AI review could not safely complete. No review was produced.';
const HEADER = '## Advisory PR AI review\n\nThis is a non-blocking advisory; it is not an approval or security guarantee.\n\n';
const ACTIONS = new Set(['opened', 'synchronize', 'reopened', 'ready_for_review']);

function eventBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_EVENT_BYTES) throw new Error('input');
  const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  const event = JSON.parse(text);
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('input');
  return event;
}
function trustedEnvironment(env) {
  return env.GITHUB_REPOSITORY === 'phoenixuprising/hestia' && env.GITHUB_REPOSITORY_ID === '1472606882' &&
    env.GITHUB_REF === 'refs/heads/main' && typeof env.GITHUB_WORKFLOW_SHA === 'string' && /^[a-f0-9]{40}$/.test(env.GITHUB_WORKFLOW_SHA);
}
function allowedRepository(event) {
  const repo = event.repository;
  return repo?.full_name === 'phoenixuprising/hestia' && repo.id === 1472606882 && repo.private === false && repo.visibility === 'public';
}
function allowedPullRequest(env, event) {
  return trustedEnvironment(env) && env.GITHUB_EVENT_NAME === 'pull_request_target' && allowedRepository(event) &&
    event.pull_request?.user?.id === 249516 && event.pull_request?.base?.ref === 'main' && ACTIONS.has(event.action);
}
function dispatchNumber(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || Number(value) > 2147483647) throw new Error('input');
  return Number(value);
}
function dispatchPaid(value) { return value === true || value === 'true'; }

export async function run(args, {fs, env, fetch: fetchImpl}) {
  let mode;
  if (args.length === 1 && ['--verify','--review','--publish'].includes(args[0])) mode = args[0];
  const append = async summary => {
    try {
      const path = env.GITHUB_STEP_SUMMARY;
      if (typeof path !== 'string' || !path) return 1;
      await fs.appendFile(path, `${HEADER}${summary}\n`, {encoding:'utf8'});
      return 0;
    } catch { return 1; }
  };
  if (!mode) return append(SAFE_FAILURE);
  try {
    const eventPath = env.GITHUB_EVENT_PATH;
    if (typeof eventPath !== 'string' || !eventPath) throw new Error('input');
    const stat = await fs.stat(eventPath);
    if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > MAX_EVENT_BYTES) throw new Error('input');
    const raw = await fs.readFile(eventPath);
    if (raw.byteLength > MAX_EVENT_BYTES) throw new Error('input');
    let event = eventBytes(raw);
    const dispatch = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
    if (mode === '--publish') {
      if (env.ENABLE_PR_AI_REVIEW !== 'true') throw new Error('input');
      if (dispatch) {
        if (!trustedEnvironment(env) || !allowedRepository(event)) throw new Error('input');
        dispatchNumber(event.inputs?.pr_number);
        if (dispatchPaid(event.inputs?.paid_smoke) !== true) throw new Error('input');
      } else if (!allowedPullRequest(env,event)) throw new Error('input');
      const path=env.REVIEW_REPORT_PATH;if(typeof path!=='string'||!path)throw new Error('input');
      const stat=await fs.stat(path);if(!Number.isSafeInteger(stat.size)||stat.size<1||stat.size>32768)throw new Error('input');
      const raw=await fs.readFile(path);if(raw.byteLength>32768)throw new Error('input');
      const report=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
      const expected=dispatch?dispatchNumber(event.inputs.pr_number):event.pull_request.number;
      if(report?.tuple?.number!==expected)throw new Error('input');
      if(dispatch)await fetchPublicPrEvent(expected,{fetch:fetchImpl,expectedAuthorId:249516});
      const {publishReview}=await import('./publisher.mjs');
      const result=await publishReview(report,{fetch:fetchImpl,token:env.GH_REVIEW_TOKEN});
      const summary=result.status==='published'?'Review published.':result.status==='already_published'?'Review already published for this revision.':'Review unavailable; no comment was published.';
      return append(summary);
    }
    let paidSmoke = false;
    if (dispatch) {
      if (!trustedEnvironment(env) || !allowedRepository(event)) throw new Error('input');
      const number = dispatchNumber(event.inputs?.pr_number);
      paidSmoke = dispatchPaid(event.inputs?.paid_smoke);
      if (mode === '--review' && (!paidSmoke || env.ENABLE_PR_AI_REVIEW !== 'true')) throw new Error('input');
      event = await fetchPublicPrEvent(number, {fetch:fetchImpl,expectedAuthorId:249516});
      normalizeEvent(event);
    } else if (!allowedPullRequest(env, event)) throw new Error('input');
    if (mode === '--review' && (dispatch ? !paidSmoke : env.ENABLE_PR_AI_REVIEW !== 'true')) throw new Error('input');
    const tuple = normalizeEvent(event);
    const snapshot = await revalidate(tuple, {fetch:fetchImpl});
    if (snapshot.status !== 'eligible') throw new Error('input');
    const projection = minimizeCompare(snapshot.compare);
    if (mode === '--verify') {
      const summary = ['complete','partial'].includes(projection.coverage) && projection.hunks.length
        ? 'Provider-free verification passed. A public eligible revision and bounded sanitized projection are available.'
        : 'Provider-free verification passed. No eligible review projection is available.';
      return append(summary);
    }
    const {reviewRevision} = await import('./review.mjs');
    const outcome = await reviewRevision(event, {
      githubFetch:fetchImpl,
      openaiFetch:fetchImpl,
      apiKey:env.OPENAI_API_KEY
    });
    if (outcome.status !== 'reviewed' || typeof outcome.summary !== 'string' || outcome.summary.length > 16384) {
      return append('The model review was unavailable. This is advisory and does not affect the pull request.');
    }
    if (outcome.report) {
      const report=JSON.stringify(outcome.report);
      if(Buffer.byteLength(report)>32768)return append(outcome.summary);
      try{const reportPath=env.REVIEW_REPORT_PATH;if(typeof reportPath!=='string'||!reportPath)throw new Error('io');await fs.writeFile(reportPath,report,{encoding:'utf8',mode:0o600})}catch{return append(outcome.summary)}
    }
    return append(outcome.summary);
  } catch { return append(SAFE_FAILURE); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {default: fs} = await import('node:fs/promises');
  process.exitCode = await run(process.argv.slice(2), {fs, env:process.env, fetch:globalThis.fetch});
}
