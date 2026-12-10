const ENDPOINT = 'https://api.openai.com/v1/responses';
const MAX_BYTES = 128 * 1024;
const DEFAULT_DEADLINE_MS = 30_000;
const MAX_DEADLINE_MS = 120_000;
const SAFE_UNAVAILABLE = Object.freeze({status:'unavailable'});

function validRequest(request) {
  if (!request || typeof request !== 'object' || !Object.isFrozen(request)) return false;
  try {
    if (JSON.stringify(request) === undefined) return false;
    return typeof request.model === 'string' && typeof request.input === 'string' &&
      typeof request.instructions === 'string' && request.store === false &&
      request.truncation === 'disabled' && request.background === false &&
      Number.isInteger(request.max_output_tokens) && request.text &&
      Object.isFrozen(request.text) && Object.isFrozen(request.text.format) &&
      Object.isFrozen(request.text.format.schema);
  } catch { return false; }
}

function cancelOnce(target) {
  let cancelled = false;
  return () => {
    if (cancelled) return;
    cancelled = true;
    try {
      const result = target?.cancel?.();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {}
  };
}

const SAFE_FAILURES = new Set(['credential_or_request', 'deadline_or_network', 'upstream_http', 'response_shape']);
function notify(callback, kind, status) {
  if (!SAFE_FAILURES.has(kind) || typeof callback !== 'function') return;
  try { callback(Object.freeze(status === undefined ? {kind} : {kind, status})); } catch {}
}

export async function postResponses(request, {fetch: injectedFetch, apiKey, deadlineMs, onFailure} = {}) {
  if (!validRequest(request) || typeof injectedFetch !== 'function' || typeof apiKey !== 'string' ||
      !apiKey.length || /[\r\n]/.test(apiKey) ||
      deadlineMs !== undefined && (!Number.isSafeInteger(deadlineMs) || deadlineMs <= 0 || deadlineMs > MAX_DEADLINE_MS)) {
    notify(onFailure, 'credential_or_request');
    return SAFE_UNAVAILABLE;
  }
  let body;
  try { body = JSON.stringify(request); } catch { notify(onFailure, 'credential_or_request'); return SAFE_UNAVAILABLE; }
  const timeout = deadlineMs ?? DEFAULT_DEADLINE_MS;
  const controller = new AbortController();
  let timedOut = false;
  let response = null;
  let reader = null;
  let failure = 'deadline_or_network';
  let cancel = () => {};
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { timedOut = true; controller.abort(); cancel(); reject(new Error('deadline')); }, timeout);
  });
  const operation = (async () => {
    response = await injectedFetch(ENDPOINT, {
      method:'POST', redirect:'error', signal:controller.signal,
      headers:{Accept:'application/json','Accept-Encoding':'identity','Content-Type':'application/json',Authorization:`Bearer ${apiKey}`}, body
    });
    if (timedOut) { cancel = cancelOnce(response?.body); cancel(); throw new Error('deadline'); }
    failure = 'response_shape';
    if (!response || response.url !== ENDPOINT || response.redirected !== false) throw new Error('response');
    if (response.status !== 200) {
      if (Number.isInteger(response.status) && response.status >= 400 && response.status <= 599) failure = 'upstream_http';
      throw new Error('response');
    }
    const headers = response.headers;
    const type = headers?.get?.('content-type');
    const encoding = headers?.get?.('content-encoding');
    const lengthValue = headers?.get?.('content-length');
    if (typeof type !== 'string' || !/^application\/json\s*(?:;|$)/i.test(type) ||
        encoding !== null && encoding !== '' && encoding.toLowerCase() !== 'identity') throw new Error('response');
    let declared = null;
    if (lengthValue !== null) {
      if (!/^\d+$/.test(lengthValue)) throw new Error('response');
      declared = Number(lengthValue);
      if (!Number.isSafeInteger(declared) || declared > MAX_BYTES) throw new Error('response');
    }
    if (!response.body || typeof response.body.getReader !== 'function') throw new Error('response');
    reader = response.body.getReader();
    cancel = cancelOnce(reader);
    const chunks = [];
    let total = 0;
    while (true) {
      const item = await reader.read();
      if (timedOut || controller.signal.aborted) throw new Error('deadline');
      if (!item || typeof item !== 'object') throw new Error('response');
      if (item.done) break;
      if (!(item.value instanceof Uint8Array) || item.value.byteLength === 0) throw new Error('response');
      total += item.value.byteLength;
      if (total > MAX_BYTES) throw new Error('response');
      chunks.push(item.value);
    }
    if (!total || declared !== null && declared !== total) throw new Error('response');
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const raw = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
    return Object.freeze({status:'success', raw});
  })();
  try {
    return await Promise.race([operation, deadline]);
  } catch {
    if (response && !reader) cancel = cancelOnce(response.body);
    cancel();
    const kind = timedOut ? 'deadline_or_network' : failure;
    notify(onFailure, kind, kind === 'upstream_http' ? response.status : undefined);
    return SAFE_UNAVAILABLE;
  } finally {
    clearTimeout(timer);
    if (timedOut) cancel();
  }
}
