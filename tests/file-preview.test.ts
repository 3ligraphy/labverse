// In-browser file preview helpers (src/scripts/file-preview.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/', width: 1280, height: 800 });
const { documentView, downloadUrl, extOf, fileNameOf, kindOf, zipList } = await import('../src/scripts/file-preview.ts');

test('every hand-in type maps to a viewer; anything else falls back to download', () => {
  assert.equal(kindOf('Proposal.PDF'), 'pdf');
  assert.equal(kindOf('screen.jpeg'), 'image');
  assert.equal(kindOf('report.docx'), 'docx');
  assert.equal(kindOf('deck.pptx'), 'pptx');
  assert.equal(kindOf('team-7.zip'), 'zip');
  assert.equal(kindOf('app.apk'), 'other');
  assert.equal(extOf('https://x.public.blob.vercel-storage.com/submissions/a/b.pdf?v=2'), 'pdf');
});

test('the file name comes from the item, else the URL path', () => {
  assert.equal(fileNameOf({ fileName: 'Mine.docx', url: 'https://x/y.pdf' }), 'Mine.docx');
  assert.equal(fileNameOf({ url: 'https://abc.public.blob.vercel-storage.com/submissions/p1/Team%207%20proposal.pdf' }), 'Team 7 proposal.pdf');
});

test('Vercel Blob files download as attachments; other links are left alone', () => {
  assert.equal(downloadUrl('https://abc.public.blob.vercel-storage.com/a/b.pdf'), 'https://abc.public.blob.vercel-storage.com/a/b.pdf?download=1');
  assert.equal(downloadUrl('https://example.com/brief.pdf'), 'https://example.com/brief.pdf');
});

test('Word and PowerPoint text shows slides as headings, rows as tables and bullets as lists', () => {
  const doc = documentView(['§ Slide 1', 'App idea', '• Track habits', '• Remind daily', 'Name | ID | Role', 'Mariam | 123456 | Lead'], 'pptx');
  assert.equal(doc.querySelector('h3')?.textContent, 'Slide 1');
  assert.equal(doc.querySelectorAll('li').length, 2);
  assert.equal(doc.querySelectorAll('tr').length, 2, 'consecutive rows share one table');
  assert.equal(doc.querySelectorAll('td')[4]?.textContent, '123456');
  assert.match(doc.querySelector('.fp-note')?.textContent ?? '', /PowerPoint/);
  const empty = documentView([], 'docx');
  assert.match(empty.textContent ?? '', /no readable text/);
});

test('a big ZIP lists its first 200 files, and the button brings the rest', () => {
  const files = new Map(Array.from({ length: 230 }, (_, i) => [`shots/${String(i + 1).padStart(3, '0')}.png`, new Uint8Array(10)]));
  let opened = '';
  const box = zipList(files, (name) => { opened = name; });
  assert.match(box.textContent ?? '', /230 files in this ZIP/);
  assert.equal(box.querySelectorAll('.fp-entry').length, 200);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Show all 230 files')!.click();
  assert.equal(box.querySelectorAll('.fp-entry').length, 230);
  assert.equal(box.querySelectorAll('li').length, 230, 'the button is gone');
  [...box.querySelectorAll<HTMLButtonElement>('.fp-entry')].at(-1)!.click();
  assert.equal(opened, 'shots/230.png');
});

test('a small ZIP has no such button; an empty one says so', () => {
  assert.equal(zipList(new Map([['a.pdf', new Uint8Array(3)]]), () => {}).querySelectorAll('button').length, 1);
  assert.match(zipList(new Map(), () => {}).textContent ?? '', /This ZIP is empty/);
});
