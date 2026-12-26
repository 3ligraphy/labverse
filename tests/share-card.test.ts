import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('a shared link shows a card: title, text and a picture of the size chat apps expect', () => {
  const head = readFileSync('src/layouts/Base.astro', 'utf8');
  for (const name of ['og:title', 'og:description', 'og:url', 'og:image', 'og:image:alt', 'twitter:card']) assert.ok(head.includes(`"${name}"`), `${name} is missing in the page head`);
  const png = readFileSync('public/og.png');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(png.length < 300_000, `the picture is ${png.length} bytes; WhatsApp skips big ones`);
});

test('the picture and the address in the card belong to the live site', () => {
  assert.match(readFileSync('astro.config.mjs', 'utf8'), /site: 'https:\/\/labverse-indol\.vercel\.app'/);
});
