import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { downloadZip } from 'client-zip';
import { readDocText, unreadable } from '../src/scripts/doc-text.ts';
import { OFFLINE } from '../src/scripts/net.ts';
import { SCAN_VERSION, cleanPlan, extractIdeas, needsReading } from '../src/lib/project-files/groups.ts';

GlobalRegistrator.register({ url: 'http://localhost/' });

test('ZIP scanning reads every document and preserves more than twelve ideas when saved', async () => {
  const files = await Promise.all(Array.from({ length: 14 }, async (_, i) => ({
    name: `proposal-${i}.docx`,
    input: await downloadZip([{ name: 'word/document.xml', input: `<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Idea 1: Campus Tool ${i}</w:t></w:r></w:p></w:body></w:document>` }]).arrayBuffer(),
  })));
  const bytes = await downloadZip(files).arrayBuffer();
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(bytes);
  try {
    const result = await readDocText('http://localhost/proposals.zip');
    assert.ok('lines' in result);
    const ideas = extractIdeas(result.lines);
    assert.equal(ideas.length, 14);
    assert.equal(cleanPlan({ scans: { entry: { updatedAt: 'today', ids: [], ideas } } }).scans.entry.ideas.length, 14);
  } finally { globalThis.fetch = original; }
});

test('unreadable files inside ZIP submissions are reported instead of silently skipped', async () => {
  const bytes = await downloadZip([{ name: 'broken.docx', input: 'not a Word file' }]).arrayBuffer();
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(bytes);
  try {
    const result = await readDocText('http://localhost/proposals.zip');
    assert.ok('error' in result);
  } finally { globalThis.fetch = original; }
});

test('a file that cannot be fetched now is not a file that cannot be read', async () => {
  const original = globalThis.fetch;
  const read = (answer: () => Response, name: string) => { globalThis.fetch = async () => answer(); return readDocText(`http://localhost/${name}`); };
  try {
    for (const name of ['report.pdf', 'report.docx', 'project.zip']) {
      assert.deepEqual(await read(() => { throw new TypeError('Failed to fetch'); }, name), { error: OFFLINE, again: true }, name);
      assert.deepEqual(await read(() => new Response('busy', { status: 503 }), name), { error: 'The file could not be downloaded. Try again in a moment.', again: true }, name);
      assert.deepEqual(await read(() => new Response('', { status: 404 }), name), { error: 'This file is not in the storage any more.' }, name);
    }
  } finally { globalThis.fetch = original; }
  // the PDF reader is a file of the site too: when it cannot be loaded, nothing is known about the hand-in
  for (const words of ['Failed to fetch dynamically imported module: http://localhost/_astro/pdf.js', 'error loading dynamically imported module', 'Importing a module script failed.', 'Setting up fake worker failed: "Failed to fetch".'])
    assert.equal((unreadable('PDF', new TypeError(words)) as { again?: true }).again, true, words);
  assert.deepEqual(unreadable('PDF', new Error('Invalid PDF structure.')), { error: 'The PDF file could not be read (Invalid PDF structure.).' });
});

test('needsReading(): not read yet, handed in again, read by an older reader, or a lost download that an older page stored', () => {
  const entry = { updated_at: '2026-12-01T10:00:00.000Z' };
  const scan = { updatedAt: entry.updated_at, v: SCAN_VERSION, ids: [], ideas: [] };
  assert.equal(needsReading(undefined, entry), true);
  assert.equal(needsReading(scan, entry), false);
  assert.equal(needsReading({ ...scan, updatedAt: '2026-11-30T10:00:00.000Z' }, entry), true);
  assert.equal(needsReading({ ...scan, v: SCAN_VERSION - 1 }, entry), true);
  assert.equal(needsReading({ ...scan, error: 'Download failed.' }, entry), true);
  assert.equal(needsReading({ ...scan, error: 'Download failed (503).' }, entry), true);
  assert.equal(needsReading({ ...scan, error: "RAR files can't be read; add the members and ideas by hand." }, entry), false);
});
