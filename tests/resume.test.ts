/** "Continue where you left off": the last lab opened in this browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseResume, resumeText } from '../src/lib/lab/resume.ts';

const now = Date.parse('2026-12-26T12:00:00Z');
const saved = { href: '/mobile-development/labs/lab-06', module: 'Mobile Development', title: 'Lab 06 · Storage', part: '3', of: 8, at: now - 3600_000 };

test('a saved lab is offered with the part it was left at', () => {
  const r = parseResume(JSON.stringify(saved), now)!;
  assert.equal(r.href, '/mobile-development/labs/lab-06#part-3');
  assert.equal(resumeText(r), 'Part 3 of 8');
  assert.equal(parseResume(JSON.stringify({ ...saved, part: undefined, of: 0 }), now)!.href, '/mobile-development/labs/lab-06');
  assert.equal(resumeText(parseResume(JSON.stringify({ ...saved, part: undefined }), now)!), '');
});

test('nothing is offered for broken, old or foreign entries', () => {
  assert.equal(parseResume(null, now), null);
  assert.equal(parseResume('{oops', now), null);
  assert.equal(parseResume(JSON.stringify({ ...saved, at: now - 90 * 86400_000 }), now), null, 'older than 60 days');
  assert.equal(parseResume(JSON.stringify({ ...saved, href: 'https://evil.example/x' }), now), null);
  assert.equal(parseResume(JSON.stringify({ ...saved, href: '//evil.example/x' }), now), null);
  assert.equal(parseResume(JSON.stringify({ ...saved, title: '' }), now), null);
  assert.equal(parseResume(JSON.stringify({ ...saved, part: '"><b>' }), now)!.href, '/mobile-development/labs/lab-06', 'a strange part is ignored');
});
