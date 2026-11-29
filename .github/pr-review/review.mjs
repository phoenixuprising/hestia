import {createHash} from 'node:crypto';
import {normalizeEvent, revalidate} from './github.mjs';
import {minimizeCompare, formatReview, serializePass, SECURITY_TAXONOMY, PRIVACY_TAXONOMY, ACCESSIBILITY_TAXONOMY} from './core.mjs';
import {prepareRequest, decodeResponse} from './openai.mjs';
import {postResponses} from './transport.mjs';

const UNAVAILABLE = Object.freeze({status:'unavailable'});
const safe = () => UNAVAILABLE;

export async function reviewRevision(event, {githubFetch, openaiFetch, apiKey} = {}) {
  let tuple, initial, snapshot, projection;
  try {
    tuple = normalizeEvent(event);
    initial = await revalidate(tuple, {fetch:githubFetch});
    if (initial.status !== 'eligible') return safe();
    projection = minimizeCompare(initial.compare);
    snapshot = JSON.stringify(initial.compare);
    if (!['complete','partial'].includes(projection.coverage) || !projection.hunks.length) return safe();
  } catch { return safe(); }

  const pass = async name => {
    try {
      const request = prepareRequest(name, projection);
      const response = await postResponses(request, {fetch:openaiFetch, apiKey});
      if (response.status !== 'success') return null;
      return decodeResponse(name, projection, response.raw);
    } catch { return null; }
  };
  const security = await pass('security');
  if (!await verify(tuple, githubFetch, snapshot)) return safe();
  const privacy = await pass('privacy');
  if (!await verify(tuple, githubFetch, snapshot)) return safe();
  const accessibility = await pass('accessibility');
  if (!await verify(tuple, githubFetch, snapshot)) return safe();
  try {
    return Object.freeze({status:'reviewed', summary:formatReview(projection, security, privacy, accessibility), report:Object.freeze({version:2,tuple,compareDigest:createHash('sha256').update(snapshot).digest('hex'),security:serializePass(security,projection,SECURITY_TAXONOMY),privacy:serializePass(privacy,projection,PRIVACY_TAXONOMY),accessibility:serializePass(accessibility,projection,ACCESSIBILITY_TAXONOMY)})});
  } catch { return safe(); }
}

async function verify(tuple, githubFetch, snapshot) {
  try {
    const current = await revalidate(tuple, {fetch:githubFetch});
    if (current.status !== 'eligible' || JSON.stringify(current.compare) !== snapshot) return false;
    const projection = minimizeCompare(current.compare);
    return ['complete','partial'].includes(projection.coverage) && projection.hunks.length > 0;
  } catch { return false; }
}
