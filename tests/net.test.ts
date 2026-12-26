import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { OFFLINE, answer, notDownloaded, notLoaded, plain, safeFetch } from '../src/scripts/net.ts';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const html = () => new Response('<!DOCTYPE html><title>Error</title>', { status: 500, headers: { 'content-type': 'text/html' } });

test('with the connection gone a page gets a refused answer that says so in plain words', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const r = await safeFetch('/api/x', { method: 'POST' });
  assert.equal(r.ok, false);
  const d = await r.json();
  assert.equal(d.error, OFFLINE); // the two names our endpoints use for the reason
  assert.equal(d.message, OFFLINE);
  assert.doesNotMatch(OFFLINE, /fetch/i);
});

test('an answer from the server is passed on untouched, a refused one too', async () => {
  const sent: unknown[] = [];
  globalThis.fetch = async (url, init) => { sent.push(url, init); return new Response('{"error":"The module is locked."}', { status: 403 }); };
  const init = { method: 'PATCH', body: '{}' };
  const r = await safeFetch('/api/x?a=1', init);
  assert.deepEqual(sent, ['/api/x?a=1', init]);
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, 'The module is locked.');
});

test('a request the page itself stopped still counts as stopped', async () => {
  globalThis.fetch = async () => { throw new DOMException('The user aborted a request.', 'AbortError'); };
  await assert.rejects(safeFetch('/api/x'), { name: 'AbortError' });
});

test('answer(): the JSON, or an error with the reason in words, never the parser’s', async () => {
  assert.deepEqual(await answer(new Response('{"a":1}'), 'Could not load.'), { a: 1 });
  await assert.rejects(answer(new Response('{"error":"Not yours."}', { status: 403 }), 'Could not load.'), { message: 'Not yours.' });
  await assert.rejects(answer(new Response('{"message":"Sign in again."}', { status: 401 }), 'Could not load.'), { message: 'Sign in again.' });
  await assert.rejects(answer(html(), 'Could not load.'), { message: 'Could not load.' });
  await assert.rejects(answer(new Response('<p>hello</p>', { status: 200 }), 'Could not load.'), { message: 'Could not load.' });
});

test('notLoaded(): the reason and a way to load again, safe to put in a page', () => {
  Object.assign(globalThis, { location: { pathname: '/admin/stats', search: '?module=a&b="1"' } });
  const html = notLoaded(new Error('No <b> here.'));
  assert.match(html, /No &#60;b&#62; here\./);
  assert.match(html, /<a href="\/admin\/stats\?module=a&#38;b=&#34;1&#34;" data-astro-reload>Load again<\/a>/);
  assert.match(notLoaded(new TypeError('Failed to fetch')), new RegExp(OFFLINE));
  Reflect.deleteProperty(globalThis, 'location');
});

test('notDownloaded(): a file that is gone and one that may come in a moment, without a status number', () => {
  for (const status of [403, 404, 410]) assert.equal(notDownloaded(status), 'This file is not in the storage any more.');
  for (const status of [408, 429, 500, 503]) assert.equal(notDownloaded(status), 'The file could not be downloaded. Try again in a moment.');
});

test('plain(): every browser’s words for a lost connection become ours, a reason in words stays', () => {
  for (const words of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'The Internet connection appears to be offline.', 'Network request failed', 'Network request timed out']) assert.equal(plain(new TypeError(words)), OFFLINE);
  assert.equal(plain(new Error('Choose at least one file.')), 'Choose at least one file.');
  assert.equal(plain(new Error('')), 'Something went wrong. Try again.');
  assert.equal(plain('odd', 'Could not save.'), 'Could not save.');
  assert.equal(plain(new TypeError('Failed to fetch dynamically imported module: http://localhost/_astro/a.js')), 'A part of this page did not load. Check your connection, then reload the page.');
  // a fault in our own code is not a lost connection, and its words are no use to a person either
  assert.equal(plain(new TypeError("Cannot read properties of undefined (reading 'x')"), 'Could not save.'), 'Could not save.');
});
