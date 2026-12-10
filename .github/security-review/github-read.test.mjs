import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubReadFetch } from './github-read.mjs';

const pull = 'https://api.github.com/repos/phoenixuprising/hestia/pulls/12';
const compare = `https://api.github.com/repos/phoenixuprising/hestia/compare/${'a'.repeat(40)}...${'b'.repeat(40)}?per_page=32`;
const metadata = 'https://api.github.com/repos/some-owner/a-fork';
const response = (status, headers = {}, url = pull, redirected = false) => ({ status, headers: new Headers(headers), url, redirected, body: { cancel: async () => {} } });

test('allows only the bounded API routes, including fork metadata identity', async () => {
  const calls = [];
  const fetch = createGitHubReadFetch('ghp_test', async url => { calls.push(url); return response(200, {}, url); });
  for (const url of [pull, compare, metadata, 'https://api.github.com/repos/phoenixuprising/hestia']) await fetch(url);
  assert.deepEqual(calls, [pull, compare, metadata, 'https://api.github.com/repos/phoenixuprising/hestia']);
  for (const url of ['https://api.github.com/repos/x/y/issues', `${pull}?x=1`, pull.replace('/12', '/012'), 'https://api.github.com.evil/repos/a/b', 'https://user@api.github.com/repos/a/b', 'https://api.github.com:444/repos/a/b', 'https://api.github.com/repos/a/b#x', 'https://example.com/repos/a/b', 'https://api.github.com/repos/a/b%20c', 'https://api.github.com:443/repos/a/b']) {
    await assert.rejects(fetch(url), /github_read_rejected/);
  }
});

test('keeps credentials private and rejects caller authorization, writes, and redirect changes', async () => {
  const token = 'secret-token-value';
  let seen;
  const fetch = createGitHubReadFetch(token, async (url, options) => { seen = options; return response(200, {}, url); });
  const headers = new Headers({ Accept: 'application/json' });
  await fetch(pull, { headers });
  assert.equal(headers.has('authorization'), false);
  assert.equal(seen.headers.get('authorization'), `Bearer ${token}`);
  assert.equal(seen.redirect, 'error');
  for (const options of [{ headers: { Authorization: 'bad' } }, { method: 'POST' }, { body: 'x' }, { redirect: 'follow' }]) await assert.rejects(fetch(pull, options));
  for (const bad of ['', '   ', 'a\nb', 'a\tb']) assert.throws(() => createGitHubReadFetch(bad), error => error.message === 'github_read_rejected');
  await assert.rejects(fetch('https://provider.invalid/' + token), error => !error.message.includes(token) && !error.message.includes('provider.invalid'));
});

test('returns ordinary 403 unchanged and retries confirmed rate limits at most once', async () => {
  const ordinary = response(403);
  let count = 0;
  const fetch = createGitHubReadFetch('token', async url => { count++; return ordinary; });
  assert.equal(await fetch(pull), ordinary);
  assert.equal(count, 1);
  const retry = response(429, { 'retry-after': '0' });
  const success = response(200, {}, pull);
  count = 0;
  const retryFetch = createGitHubReadFetch('token', async url => ++count === 1 ? retry : success);
  assert.equal(await retryFetch(pull), success);
  assert.equal(count, 2);
  count = 0;
  const exhausted = response(403, { 'x-ratelimit-remaining':'0', 'retry-after':'0' });
  const stillLimited = createGitHubReadFetch('token', async () => { count++; return exhausted; });
  assert.equal(await stillLimited(pull), exhausted);
  assert.equal(count, 2);
});

test('does not retry missing or excessive timing; honors abort and never leaks errors', async () => {
  for (const limited of [response(429), response(429, { 'retry-after': '4' }), response(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 10) })]) {
    let count = 0;
    const fetch = createGitHubReadFetch('private-token', async () => { count++; return limited; });
    assert.equal(await fetch(pull), limited);
    assert.equal(count, 1);
  }
  const controller = new AbortController();
  let count = 0;
  const fetch = createGitHubReadFetch('private-token', async () => { count++; return response(429, { 'retry-after': '2' }); });
  const pending = fetch(pull, { signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, error => !error.message.includes('private-token') && !error.message.includes(pull));
  assert.equal(count, 1);
});
