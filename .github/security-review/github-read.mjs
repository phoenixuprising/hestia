const API_ORIGIN = 'https://api.github.com';
const OWNER = 'phoenixuprising';
const REPO = 'hestia';
const SHA = '[a-f0-9]{40}';
const fail = () => { throw new Error('github_read_rejected'); };

function allowed(url) {
  if (url.protocol !== 'https:' || url.origin !== API_ORIGIN || url.username || url.password || url.port || url.hash) return false;
  const path = url.pathname;
  if (path === `/repos/${OWNER}/${REPO}`) return !url.search;
  if (new RegExp(`^/repos/${OWNER}/${REPO}/pulls/(?:[1-9][0-9]*)$`).test(path)) return !url.search;
  if (new RegExp(`^/repos/${OWNER}/${REPO}/compare/${SHA}\\.\\.\\.${SHA}$`).test(path)) return url.search === '?per_page=32';
  if (/^\/repos\/[^/]+\/[^/]+$/.test(path) && !url.search) {
    const [, , owner, repo] = path.split('/');
    return /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(owner) && owner.length <= 39 && /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/.test(repo) && repo.length <= 100 && repo !== '.' && repo !== '..';
  }
  return false;
}

function retryDelay(response, now) {
  const value = response.headers?.get?.('retry-after');
  if (value !== null && value !== undefined && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const seconds = Number(value.trim());
    if (Number.isFinite(seconds) && seconds <= 3) return seconds * 1000;
    return null;
  }
  if (value) {
    const date = Date.parse(value);
    if (Number.isFinite(date)) {
      const ms = date - now;
      return ms >= 0 && ms <= 3000 ? ms : null;
    }
  }
  if (response.headers?.get?.('x-ratelimit-remaining') === '0') {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const ms = reset * 1000 - now;
    if (Number.isFinite(reset) && ms >= 0 && ms <= 3000) return ms;
  }
  return null;
}

function wait(ms, signal) {
  if (signal?.aborted) return Promise.reject(new Error('github_read_aborted'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() { signal?.removeEventListener('abort', abort); resolve(); }
    function abort() { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('github_read_aborted')); }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export function createGitHubReadFetch(token, fetchImpl = globalThis.fetch) {
  if (typeof token !== 'string' || !token.trim() || /[\u0000-\u0020\u007f]/.test(token) || typeof fetchImpl !== 'function') fail();
  return async function githubReadFetch(input, options = {}) {
    let url;
    try { url = new URL(input); } catch { fail(); }
    if (typeof input !== 'string' || input !== url.href || !allowed(url)) fail();
    const method = options.method ?? 'GET';
    if (typeof method !== 'string' || method.toUpperCase() !== 'GET' || options.body != null || options.redirect != null && options.redirect !== 'error') fail();
    const headers = new Headers(options.headers);
    for (const name of headers.keys()) {
      if (!['accept', 'accept-encoding', 'x-github-api-version'].includes(name)) fail();
    }
    headers.set('Authorization', `Bearer ${token}`);
    const signal = options.signal;
    const requestOptions = { method: 'GET', redirect: 'error', headers, signal };
    const response = await fetchImpl(url.href, requestOptions);
    if (response?.url !== url.href || response.redirected !== false) return response;
    const status = response.status;
    const rateLimited = status === 429 || status === 403 && (response.headers?.get?.('x-ratelimit-remaining') === '0' || response.headers?.get?.('retry-after') != null);
    if (!rateLimited) return response;
    const delay = retryDelay(response, Date.now());
    if (delay === null || signal?.aborted) return response;
    try { void response.body?.cancel?.()?.catch?.(() => {}); } catch {}
    await wait(delay, signal);
    if (signal?.aborted) return response;
    return fetchImpl(url.href, requestOptions);
  };
}
