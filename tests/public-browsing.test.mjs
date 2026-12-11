import test from "node:test";
import assert from "node:assert/strict";
import { publicStatusMessage, renderPublic } from "../web/views.mjs";

test("persistent public status copy covers lifecycle and incremental loads", () => {
  assert.equal(publicStatusMessage({ page: "public", listings: [], loading: true }), "Loading public board…");
  assert.equal(publicStatusMessage({ page: "public-calendar", listings: [], loading: true, next: "cursor" }), "Loading more public listings…");
  assert.equal(publicStatusMessage({ page: "public-calendar", listings: [] }), "No public events scheduled.");
  assert.equal(publicStatusMessage({ page: "public-listing", failure: "unavailable" }), "This public listing is unavailable.");
  assert.equal(publicStatusMessage({ page: "public", failure: "retryable" }), "Couldn’t load the public board.");
  assert.equal(publicStatusMessage({ page: "public", listings: [{}, {}] }), "2 public listings loaded.");
  assert.equal(publicStatusMessage({ page: "public", listings: [{}, {}, {}], addedCount: 1 }), "1 more public listing loaded.");
});

test("public listing distinguishes unavailable from retryable detail failures", () => {
  const unavailable = renderPublic({ page: "public-listing", listings: [], next: null, loading: false, failure: "unavailable" }, false);
  assert.match(unavailable, /<h1>Listing unavailable<\/h1>/);
  assert.match(unavailable, /doesn’t lead to a current public listing/);
  assert.match(unavailable, /href="\/public">Back to public board/);
  assert.doesNotMatch(unavailable, />Try again</);

  const retryable = renderPublic({ page: "public-listing", listings: [], next: null, loading: false, failure: "retryable" }, false);
  assert.match(retryable, /<h1>Public listing<\/h1>/);
  assert.match(retryable, /Couldn’t load this public listing/);
  assert.doesNotMatch(retryable, /Listing unavailable|Back to public board/);
  assert.match(retryable, />Try again</);
});

test("public calendar keeps submitted copy visible while loading or retrying the next page", () => {
  const listing = { id: "x", title: "Community meal", summary: "Bring a dish", privateNote: "Private fixture note" };
  const state = { page: "public-calendar", listings: [listing], next: "2028-12-14/x" };
  const loading = renderPublic({ ...state, loading: true }, false);
  const failed = renderPublic({ ...state, loading: false, failure: "retryable" }, false);
  for (const html of [loading, failed]) {
    assert.match(html, /Community meal/);
    assert.match(html, /Bring a dish/);
    assert.doesNotMatch(html, /Private fixture note|>Load more<|No public events scheduled/);
  }
  assert.match(loading, /id="public-loading"[^>]*>Loading more public listings/);
  assert.doesNotMatch(loading, /id="public-loading"[^>]*role="status"/);
  assert.match(failed, /<p>Couldn’t load more public listings/);
  assert.doesNotMatch(failed, /role="alert">Couldn’t load more public listings/);
  assert.match(failed, />Try again</);
});

test("empty board and calendar use different copy and mark the matching destination", () => {
  const state = { listings: [], next: null, loading: false };
  const board = renderPublic({ ...state, page: "public" }, false);
  const calendar = renderPublic({ ...state, page: "public-calendar" }, false);
  assert.match(board, /No public listings/);
  assert.match(board, /aria-current="page">Public board/);
  assert.match(calendar, /No public events scheduled/);
  assert.match(calendar, /aria-current="page">Public calendar/);
  assert.doesNotMatch(calendar, /No public listings/);
  const failed = renderPublic({ ...state, page: "public-calendar", failure: "retryable" }, false);
  assert.match(failed, /<p>Couldn’t load the public calendar/);
  assert.doesNotMatch(failed, /No public events scheduled/);
});
