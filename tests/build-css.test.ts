import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(css|astro)$/.test(e.name) ? [join(dir, e.name)] : []));

/**
 * The build's CSS tool keeps only `-webkit-backdrop-filter` when it stands after the plain property. Chrome, Edge and
 * Firefox do not know that name, so the blur was gone on the live site and page text shone through the menu bar.
 */
test('blurred backgrounds are written once, with the name every browser knows', () => {
  assert.deepEqual(files('src').filter((f) => readFileSync(f, 'utf8').includes('-webkit-backdrop-filter')), []);
});
