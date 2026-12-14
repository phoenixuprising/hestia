import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { testDatabase } from './support/database.mjs';
import { testServer } from './support/server.mjs';

async function port() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const value = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return value;
}

// Opt in after npm run build: CALENDAR_BROWSER_TEST=1 node --test tests/calendar-feed-browser.test.mjs
// Requires system chromium/chromedriver, not an npm browser dependency. No screenshots are saved.
test('synthetic calendar subscription browser lifecycle', { skip: process.env.CALENDAR_BROWSER_TEST !== '1', timeout: 90000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hestia-calendar-browser-'));
  let server, driver, session;
  const driverOrigin = 'http://127.0.0.1:' + await port();
  async function webdriver(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(driverOrigin + route, { method, ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }), signal: AbortSignal.timeout(15000) });
    const { value } = await response.json();
    if (!response.ok) throw new Error('WebDriver: ' + JSON.stringify(value));
    return value;
  }
  t.after(async () => {
    try {
      if (session) await webdriver('/session/' + session, undefined, 'DELETE');
    } finally {
      try {
        if (driver && driver.exitCode === null) {
          const exited = once(driver, 'exit');
          driver.kill('SIGTERM');
          await Promise.race([exited, delay(3000)]);
          if (driver.exitCode === null) { driver.kill('SIGKILL'); await exited; }
        }
      } finally {
        try { await server?.stop(); } finally { await rm(dir, { recursive: true, force: true }); }
      }
    }
  });
  const database = await testDatabase(t, dir, 'sqlite3');
  const origin = 'http://127.0.0.1:' + await port();
  server = testServer({ env: { ...database.env, RAILS_ENV: 'test', PORT: new URL(origin).port,
    APP_ORIGIN: origin, BIND_HOST: '127.0.0.1', BOOTSTRAP_TOKEN: 'synthetic-browser-bootstrap',
    HESTIA_CALENDAR_BROWSER_TEST: '1', RUBYOPT: '-r' + path.resolve('tests/support/calendar_browser_fetch.rb') } });
  await server.start();
  driver = spawn(process.env.CHROMEDRIVER_BIN || 'chromedriver', ['--port=' + new URL(driverOrigin).port, '--allowed-ips=127.0.0.1'],
    { stdio: ['ignore', 'ignore', 'ignore'] });
  let spawnError;
  driver.once('error', error => { spawnError = error; });
  for (let attempt = 0; ; attempt++) {
    if (spawnError) throw spawnError;
    try { await webdriver('/status'); break; } catch (error) { if (attempt > 100) throw error; await delay(50); }
  }
  const created = await webdriver('/session', { capabilities: { alwaysMatch: {
    browserName: 'chrome', 'goog:chromeOptions': { ...(process.env.CHROMIUM_BIN ? { binary: process.env.CHROMIUM_BIN } : {}), args: [
      '--headless=new', ...(process.env.CALENDAR_BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), '--disable-dev-shm-usage', '--disable-gpu', '--disable-background-networking',
      '--disable-component-update', '--disable-extensions', '--disable-sync', '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + path.join(dir, 'chromium')
    ] }, 'goog:loggingPrefs': { browser: 'ALL' }
  } } });
  session = created.sessionId;
  const command = (route, body) => webdriver('/session/' + session + route, body);
  const evaluate = (fn, ...args) => command('/execute/sync', { script: 'return (' + fn.toString() + ')(...arguments)', args });
  const wait = async (fn, ...args) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await evaluate(fn, ...args)) return;
      await delay(50);
    }
    throw new Error('Browser condition timed out: ' + fn.toString() + '\n' + await evaluate(() => document.body.innerText));
  };
  const navigate = route => command('/url', { url: origin + route });
  const click = async selector => {
    await wait(selector => !!document.querySelector(selector) && !document.querySelector(selector).disabled, selector);
    const element = await command('/element', { using: 'css selector', value: selector });
    await command('/element/' + element['element-6066-11e4-a52e-4f735466cecf'] + '/click', {});
  };
  const input = (selector, value) => evaluate((selector, value) => {
    const element = document.querySelector(selector);
    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector, value);
  const closed = () => wait(() => !document.querySelector('#modal').open);
  const publicListings = () => fetch(origin + '/api/public-listings?calendar=1').then(response => response.json());
  await navigate('/');
  await wait(() => !!document.querySelector('form[data-mode="setup"]'));
  await evaluate(() => {
    const form = document.querySelector('form[data-form="auth"]');
    const values = { code: 'synthetic-browser-bootstrap', handle: 'syntheticbrowser', name: 'Synthetic Browser',
      password: 'synthetic browser password only', circleName: 'Synthetic browser circle', timeZone: 'America/Denver' };
    for (const [key, value] of Object.entries(values)) form.elements.namedItem(key).value = value;
    form.requestSubmit();
  });
  await wait(() => !!document.querySelector('.sidebar'));
  const workspace = await evaluate(() => location.pathname);
  await navigate(workspace + '/calendar');
  await click('[data-action="add-calendar"]');
  assert.equal(await evaluate(() => document.querySelector('[name="feed-visibility"]').value), 'private');
  assert.equal(await evaluate(() => document.querySelector('[data-feed-save]').disabled), true);
  await input('[name="feed-url"]', 'https://calendar.example.invalid/synthetic-browser.ics');
  await wait(() => document.querySelector('#feed-status')?.textContent.includes('Nothing has been saved'));
  assert.deepEqual((await publicListings()).listings, []);
  assert.equal(await evaluate(() => document.querySelector('[name="feed-name"]').value), 'Synthetic browser source');
  await click('[data-feed-save]');
  await closed();
  await wait(() => !!document.querySelector('[data-action="edit-calendar"]'));
  assert.deepEqual((await publicListings()).listings, []);
  assert.equal(await evaluate(() => document.body.textContent.includes('Not yet · Up to date')), false);
  await click('[data-action="edit-calendar"]');
  await wait(() => !!document.querySelector('[name="feed-visibility"]'));
  assert.equal(await evaluate(() => document.querySelector('[name="feed-visibility"]').value), 'private');
  await input('[name="feed-visibility"]', 'public');
  await click('[data-feed-save]');
  await closed();
  const [listing] = (await publicListings()).listings;
  assert.equal(listing.timeZone, 'America/Denver');
  assert.ok(listing.startsAt);
  const ownerCookies = await command('/cookie');
  const memberState = await fetch(origin + '/api' + workspace, { headers: {
    Cookie: ownerCookies.map(cookie => cookie.name + '=' + cookie.value).join('; ')
  } }).then(response => response.json());
  const memberEvent = memberState.calendarEvents[0];
  assert.equal(memberEvent.startsAt, listing.startsAt);
  assert.equal(memberEvent.date, listing.date);
  assert.equal(memberEvent.time, listing.time);
  assert.equal(memberEvent.timeZone, listing.timeZone);
  await click('[data-action="select-day"][data-id="' + memberEvent.date + '"]');
  const memberTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: listing.timeZone }).format(new Date(listing.startsAt));
  assert.ok((await evaluate(() => document.querySelector('.day-panel').textContent)).includes(memberTime));
  assert.equal(JSON.stringify(listing).includes('synthetic-browser.ics'), false);
  assert.deepEqual((await fetch(origin + '/api/public-listings').then(response => response.json())).listings, []);
  await webdriver('/session/' + session + '/cookie', undefined, 'DELETE');
  const expectedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long', timeZone: listing.timeZone }).format(new Date(listing.startsAt));
  for (const route of ['/public/calendar', '/public/listings/' + listing.id]) {
    await navigate(route);
    await wait(() => document.body.textContent.includes('Synthetic browser gathering'));
    assert.ok((await evaluate(() => document.body.textContent)).includes(expectedDate));
    assert.equal(await evaluate(() => document.querySelector('a[href="https://video.example.invalid/synthetic-room"]') !== null), true);
  }
  for (const cookie of ownerCookies) await command('/cookie', { cookie });
  await navigate(workspace + '/calendar');
  await click('[data-action="refresh-calendar"]');
  await wait(() => document.body.textContent.includes('Up to date') && !document.querySelector('[data-action="refresh-calendar"]').disabled);
  assert.equal((await publicListings()).listings[0].title, 'Refreshed synthetic gathering');
  await navigate('/public/listings/' + listing.id);
  await wait(() => document.body.textContent.includes('Refreshed synthetic gathering'));
  await navigate(workspace + '/calendar');
  await click('[data-action="edit-calendar"]');
  await wait(() => !!document.querySelector('[name="feed-visibility"]'));
  await input('[name="feed-visibility"]', 'private');
  await click('[data-feed-save]');
  await closed();
  assert.deepEqual((await publicListings()).listings, []);
  assert.equal((await fetch(origin + '/api/public-listings/' + listing.id)).status, 404);
  await navigate('/public/listings/' + listing.id);
  await wait(() => document.body.textContent.includes('Listing unavailable'));
  await navigate('/public/calendar');
  await wait(() => document.body.textContent.includes('No public events scheduled'));
  const logs = await command('/log', { type: 'browser' });
  assert.deepEqual(logs.filter(entry => entry.level === 'SEVERE' && !/404/.test(entry.message)), []);
  console.log('Chromium browser lifecycle verified: preview, private default/save, public calendar/direct timing, refresh, revoke.');
});
