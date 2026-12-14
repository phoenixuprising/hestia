import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindCalendarPreview, calendarFeedDialog, createCalendarPreview, validFeedName } from '../web/calendar-feed-preview.mjs';
import { renderPublic, renderWorkspace } from '../web/views.mjs';

const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

function modalFixture(edit = false) {
  const elements = new Map();
  function element(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', hidden: false, disabled: false, textContent: '', listeners: {},
      addEventListener(type, callback) { this.listeners[type] = callback; },
      setAttribute(name, value) { this[name] = value; },
      replaceChildren() { this.textContent = ''; },
      dispatch(type) { this.listeners[type]?.(); }
    });
    return elements.get(selector);
  }
  const root = {
    removed: false,
    querySelector(selector) { return selector === '[data-feed-remove]' && !edit ? null : element(selector); },
    setAttribute(name, value) { this[name] = value; },
    remove() { this.removed = true; }
  };
  return { root, element, modal: { querySelector() { return root; } } };
}

test('visibility defaults private and public views show only released event fields', () => {
  const dialog = calendarFeedDialog();
  assert.match(dialog, /value="private" selected>Private/);
  assert.match(dialog, /Choosing Public publishes/);
  assert.match(dialog, /ongoing events and the next 366 days/);
  assert.match(dialog, /hourly even when no browser is open/);
  assert.match(dialog, /future updates, including future video links, without another review/);
  assert.doesNotMatch(dialog, /initial snapshot|automatic refresh is not enabled/);
  assert.match(dialog, /video link/);
  assert.match(dialog, /Private, confidential and unknown-class/);
  assert.match(calendarFeedDialog({ name: 'Source', visibility: 'public' }), /value="public" selected>Public/);
  const listing = { id: 'opaque-id', title: '<Event>', sourceName: '<Source>', summary: '<Summary>',
    date: '2030-03-12', time: '10:00', location: '<Location>', videoLink: 'https://video.example.test/room' };
  for (const page of ['public-calendar', 'public-listing']) {
    const html = renderPublic({ page, listings: [listing] }, false);
    assert.match(html, /&lt;Source&gt; · Public/);
    assert.match(html, /&lt;Summary&gt;/);
    assert.match(html, /&lt;Location&gt;/);
    assert.match(html, /Join video call/);
    assert.doesNotMatch(html, /feed-url|edit-calendar|data-feed-private-url/);
  }
});

test('imported public times carry the same instant and explicit event zone, leaving ordinary listings unchanged', () => {
  const listing = { id: 'synthetic', title: 'Synthetic event', date: '2030-03-12', time: '23:30',
    startsAt: '2030-03-13T05:30:00Z', timeZone: 'America/Denver', allDay: false };
  const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long', timeZone: listing.timeZone }).format(new Date(listing.startsAt));
  for (const page of ['public-calendar', 'public-listing']) {
    const html = renderPublic({ page, listings: [listing] }, false);
    assert.ok(html.includes(expected));
    assert.doesNotMatch(html, /local time/);
    const ordinary = renderPublic({ page, listings: [{ id: 'ordinary', title: 'Ordinary', date: listing.date, time: listing.time }] }, false);
    assert.match(ordinary, /local time/);
  }
});

test('save eligibility requires the latest successful preview and a valid non-URL name', async () => {
  let value;
  let resolve;
  const preview = createCalendarPreview({ delay: 0, update: next => { value = next; },
    fetchPreview: () => new Promise(done => { resolve = done; }) });
  preview.input('https://calendar.example.test/private');
  preview.name('Source');
  assert.equal(value.canSave, false);
  await tick();
  resolve({ name: 'Publisher' });
  await tick();
  assert.equal(value.canSave, true);
  preview.name('  ');
  assert.equal(value.canSave, false);
  preview.name('Use webcal://calendar.example.test/private');
  assert.equal(value.canSave, false);
  preview.name('My source');
  assert.equal(value.canSave, true);
  preview.input('https://calendar.example.test/changed');
  assert.equal(value.canSave, false);
  preview.close();
  assert.equal(validFeedName('https://calendar.example.test/private'), false);
});

test('save shows a spinner, retains names and errors, and closing scrubs private URL DOM', async () => {
  const f = modalFixture(true);
  const name = f.element('[name="feed-name"]');
  const url = f.element('[name="feed-url"]');
  name.value = 'My source';
  let reject;
  let submitted;
  const dispose = bindCalendarPreview(f.modal, () => assert.fail('edit must not preview'), {
    feed: { url: 'https://calendar.example.test/private', name: name.value },
    save: input => { submitted = input; return new Promise((_, fail) => { reject = fail; }); }
  });
  assert.equal(f.element('[data-feed-private-url]').textContent, 'https://calendar.example.test/private');
  const save = f.element('[data-feed-save]');
  assert.equal(save.disabled, false);
  assert.equal(f.element('[name="feed-visibility"]').value, 'private');
  f.element('[name="feed-visibility"]').value = 'public';
  save.dispatch('click');
  assert.equal(submitted.visibility, 'public');
  assert.equal(f.element('[data-feed-spinner]').hidden, false);
  assert.equal(name.disabled, true);
  assert.equal(save.disabled, true);
  assert.equal(submitted.name, 'My source');
  reject(new Error('Synthetic save failure'));
  await tick();
  assert.equal(name.value, 'My source');
  assert.equal(f.element('#feed-status').textContent, 'Synthetic save failure');
  assert.equal(save.disabled, false);
  assert.equal(f.element('[data-feed-spinner]').hidden, true);
  url.value = 'synthetic private URL';
  dispose();
  assert.equal(url.value, '');
  assert.equal(name.value, '');
  assert.equal(f.element('[data-feed-private-url]').textContent, '');
  assert.equal(f.root.removed, true);
});

test('create submits only the checked URL, with pending previews disabled and errors retained', async () => {
  const f = modalFixture();
  let resolve;
  let submitted;
  const dispose = bindCalendarPreview(f.modal, () => new Promise(done => { resolve = done; }), {
    save: async input => { submitted = input; throw new Error('Synthetic server validation'); }
  });
  const url = f.element('[name="feed-url"]');
  const name = f.element('[name="feed-name"]');
  const save = f.element('[data-feed-save]');
  url.value = 'https://calendar.example.test/private';
  url.dispatch('input');
  assert.equal(save.disabled, true);
  await tick(380);
  resolve({ name: 'Synthetic source' });
  await tick();
  assert.equal(save.disabled, false);
  save.dispatch('click');
  await tick();
  assert.deepEqual(submitted, { url: url.value, name: 'Synthetic source', visibility: 'private' });
  assert.equal(url.value, 'https://calendar.example.test/private');
  assert.equal(name.value, 'Synthetic source');
  assert.equal(f.element('#feed-status').textContent, 'Synthetic server validation');
  url.value = 'https://calendar.example.test/other';
  url.dispatch('input');
  assert.equal(save.disabled, true);
  dispose();
});

test('remove is separate from save and late errors cannot populate a disposed modal', async () => {
  const f = modalFixture(true);
  let reject;
  let removed = 0;
  const dispose = bindCalendarPreview(f.modal, () => assert.fail(), {
    feed: { url: 'https://calendar.example.test/private' },
    save: () => assert.fail('must remove, not save'),
    remove: () => { removed++; return new Promise((_, fail) => { reject = fail; }); }
  });
  f.element('[data-feed-remove]').dispatch('click');
  assert.equal(removed, 1);
  const status = f.element('#feed-status').textContent;
  dispose();
  reject(new Error('Late private failure'));
  await tick();
  assert.equal(f.element('#feed-status').textContent, status);
  assert.equal(f.root.removed, true);
  assert.doesNotMatch(calendarFeedDialog({ name: '<Synthetic>', url: 'https://calendar.example.test/private' }), /https:\/\/calendar|<Synthetic>/);
});

test('imported events render in grid and agenda as escaped private source rows, never signup activities', () => {
  const state = { account: { id: 'synthetic', name: 'Synthetic' }, circles: [], route: { page: 'calendar' },
    month: '2030-03', day: '2030-03-12', circle: { id: 'circle', name: 'Synthetic circle', timeZone: 'America/Denver',
      members: [], plugins: [], records: [], canManage: true, calendarFeeds: [{ id: 'feed', name: '<Source>', lastAttemptAt: 1899540000000, lastSuccessAt: 1899530000000, lastCheckStatus: 'failed' }],
      calendarEvents: [{ id: 'feed:event', title: '<script>event</script>', description: '<b>Description</b>',
        sourceName: '<Source>', location: '<Location>', date: '2030-03-12', endDate: '2030-03-12',
        time: '10:00', endTime: '11:00', allDay: false, videoLink: 'https://video.example.test/room' }] } };
  const html = renderWorkspace(state);
  assert.match(html, /&lt;script&gt;event&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;Description&lt;\/b&gt;/);
  assert.match(html, /&lt;Location&gt;/);
  assert.match(html, /&lt;Source&gt; · Private/);
  assert.match(html, /10:00|10 AM|10:00 AM/);
  assert.match(html, /rel="noopener noreferrer" referrerpolicy="no-referrer"/);
  assert.match(html, /data-action="edit-calendar"/);
  assert.match(html, /data-action="refresh-calendar"/);
  assert.match(html, /Refresh now|Last checked:|Last successful check:/);
  assert.match(html, /Check unsuccessful; previous events retained/);
  assert.doesNotMatch(html, /<script>|data-action="commit"|\/activity\//);
  state.circle.calendarFeeds[0].lastAttemptAt = null;
  state.circle.calendarFeeds[0].lastCheckStatus = 'success';
  const initial = renderWorkspace(state);
  assert.ok(initial.includes('Last checked: ' + new Date(state.circle.calendarFeeds[0].lastSuccessAt).toLocaleString()));
  assert.doesNotMatch(initial, /Not yet · Up to date/);
  state.circle.calendarEvents[0].videoLink = 'javascript:alert(1)';
  assert.doesNotMatch(renderWorkspace(state), /Join video call|javascript:/);
  state.circle.canManage = false;
  assert.doesNotMatch(renderWorkspace(state), /data-action="edit-calendar"|data-action="add-calendar"|data-action="refresh-calendar"|Last checked:|Last successful check:|Check unsuccessful/);
});
