import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { OFFLINE } from '../src/scripts/net.ts';
import { whyNotUploaded } from '../src/scripts/blob-upload.ts';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const refused = new Error('Vercel Blob: Failed to  retrieve the client token');
const options = { handleUploadUrl: '/api/submissions/upload', clientPayload: '{"fileId":"a1"}' };

test('a refused hand-in says what the site said, not the upload library’s words', async () => {
  let asked: { url?: unknown; body?: unknown } = {};
  globalThis.fetch = async (url, init) => { asked = { url, body: JSON.parse(String(init?.body)) }; return new Response('{"error":"This submission is closed."}', { status: 400 }); };
  assert.equal(await whyNotUploaded(refused, 'files/a1/231234.pdf', options), 'This submission is closed.');
  // the same question the library asked, so the same answer comes back
  assert.deepEqual(asked, { url: '/api/submissions/upload', body: { type: 'blob.generate-client-token', payload: { pathname: 'files/a1/231234.pdf', clientPayload: '{"fileId":"a1"}', multipart: false } } });
});

test('accepted at the second try: the file was not sent, so say try again', async () => {
  globalThis.fetch = async () => new Response('{"type":"blob.generate-client-token","clientToken":"x"}');
  assert.equal(await whyNotUploaded(refused, 'f.pdf', options), 'The upload did not start. Try again.');
});

test('no connection, before or while asking', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal(await whyNotUploaded(new TypeError('Failed to fetch'), 'f.pdf', options), OFFLINE);
  assert.equal(await whyNotUploaded(refused, 'f.pdf', options), OFFLINE);
});

test('the file store’s own refusals lose the product name and keep the reason', async () => {
  globalThis.fetch = async () => { throw new Error('nothing to ask here'); };
  assert.equal(await whyNotUploaded(new Error('Vercel Blob: File is too large, maximum allowed size is 20 MB.'), 'f.pdf', options), 'The file was not uploaded: File is too large, maximum allowed size is 20 MB.');
  assert.equal(await whyNotUploaded(new Error('Vercel Blob: Client token has expired.'), 'f.pdf', options), 'The upload took too long. Try again.');
  assert.equal(await whyNotUploaded('odd', 'f.pdf', options), 'The file was not uploaded. Try again.');
});
