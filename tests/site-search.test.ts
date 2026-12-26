/** One search over every module, "Maybe you meant…" on the not-found page, and the palette's "In other modules". */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Window } from 'happy-dom';
import { siteSearchItems } from '../src/lib/platform/search.ts';
import { closestItems } from '../src/lib/platform/suggest.ts';
import { compileLab } from '../src/lib/platform/core.ts';
import { psychologyTechnologyLab01 } from '../src/lib/platform/seeds/psychology-technology-lab-01.ts';

const compiled = compileLab(psychologyTechnologyLab01(), 'technology-for-psychology--lab-01');
const psych = { slug: 'technology-for-psychology', title: 'Technology for Psychology', code: 'PSY-TECH', description: 'Tools for psychologists', href: '/technology-for-psychology' };

test('the site index has the site pages, every module, and each module’s sections, labs and tasks with the module’s name', () => {
  const items = siteSearchItems([
    { slug: 'mobile-development', title: 'Mobile Development', code: '25CSCI38H', description: 'Apps', href: '/mobile-development' },
    { ...psych, labs: [{ slug: 'lab-01', compiled }] },
  ]);
  assert.ok(items.some((i) => i.k === 'Page' && i.u === '/modules' && !i.g));
  assert.deepEqual(items.filter((i) => i.k === 'Module').map((i) => i.u), ['/mobile-development', '/technology-for-psychology', '/wireless']);
  assert.ok(items.some((i) => i.k === 'Lab' && i.u === '/technology-for-psychology/lab-01' && i.g === 'Technology for Psychology'));
  assert.ok(items.some((i) => i.u.includes('/lab-01#task-') && i.g === 'Technology for Psychology'));
  assert.ok(items.some((i) => i.k === 'Lecture' && i.u.startsWith('/wireless/') && i.g === 'Wireless Networks'));
  assert.ok(items.every((i) => (i.s ?? '').length <= 400), 'long lab texts are cut, so the index stays small');
});

test('a module without labs to show (locked) keeps its own entry and sections only', () => {
  const items = siteSearchItems([psych]);
  assert.ok(items.some((i) => i.k === 'Module' && i.u === '/technology-for-psychology'));
  assert.ok(!items.some((i) => i.k === 'Lab' && i.g === 'Technology for Psychology'));
});

test('a wrong address suggests the closest pages', () => {
  const items = [
    { k: 'Page', t: 'Attendance', d: '', u: '/mobile-development/attendance' },
    { k: 'Page', t: 'Commands', d: '', u: '/mobile-development/commands' },
    { k: 'Lab', t: 'Lab 06 · Storage in React Native', d: '', u: '/mobile-development/labs/lab-06' },
    { k: 'Lab', t: 'Lab 05 · APIs', d: '', u: '/mobile-development/labs/lab-05' },
    { k: 'Lab', t: 'Task 1.1 · Install', d: '', u: '/mobile-development/labs/lab-06#task-1-1' },
    { k: 'Module', t: 'Mobile Development', d: '', u: '/mobile-development' },
    { k: 'Resource', t: 'Expo docs', d: '', u: 'https://docs.expo.dev/storage' },
  ];
  assert.equal(closestItems(items, '/attendence')[0]?.u, '/mobile-development/attendance');
  assert.equal(closestItems(items, '/mobile-development/comands')[0]?.u, '/mobile-development/commands');
  assert.equal(closestItems(items, '/mobile-development/labs/lab-6')[0]?.u, '/mobile-development/labs/lab-06');
  assert.equal(closestItems(items, '/mobile-development/lab06')[0]?.u, '/mobile-development/labs/lab-06');
  assert.deepEqual(closestItems(items, '/zzzz'), []);
  assert.ok(!closestItems(items, '/storage').some((i) => i.u.startsWith('http')), 'only pages of this site');
});

test('in a module, its own results come first and the rest is under “In other modules”; outside, every module is searched together', async () => {
  const bundle = (await build({ entryPoints: ['src/scripts/search.ts'], bundle: true, write: false, format: 'iife', globalName: 'SearchClient' })).outputFiles[0].text;
  const files: Record<string, unknown> = {
    '/search-index.json': [{ k: 'Page', t: 'Labs', d: 'All labs', u: '/mobile-development/labs', g: 'Mobile Development' }, { k: 'Page', t: 'Attendance', d: 'Check in', u: '/mobile-development/attendance', g: 'Mobile Development' }],
    '/api/search': [
      { k: 'Page', t: 'All modules', d: '', u: '/modules' },
      { k: 'Module', t: 'Introduction to Computing', d: '4 labs', u: '/intro-to-computing' },
      { k: 'Lab', t: 'Task 1.2 · Draw a flowchart', d: 'Lab 1', u: '/intro-to-computing/lab-01#task-1-2', g: 'Introduction to Computing' },
    ],
  };
  const run = async (index: string, more: string, typed: string) => {
    const window = new Window();
    Object.assign(window, { fetch: async (url: string) => ({ ok: true, json: async () => files[url] }), requestIdleCallback: () => 0 });
    window.document.body.innerHTML = `<main></main><div data-search data-search-index="${index}" data-search-more="${more}" hidden><input data-search-input><div data-search-filters></div><div data-search-results></div></div>`;
    window.eval(`${bundle}\nwindow.SearchClient = SearchClient;`);
    const client = (window as unknown as { SearchClient: { initSearch(): void; openSearch(q?: string): void } }).SearchClient;
    client.initSearch();
    client.openSearch(typed);
    await new Promise((r) => setTimeout(r, 20));
    const text = window.document.querySelector('[data-search-results]')!.textContent;
    const links = [...window.document.querySelectorAll('.sp-item')].map((a) => a.getAttribute('href'));
    await window.happyDOM.close();
    return { text, links };
  };
  const inside = await run('/search-index.json', '/api/search', 'flowchart');
  assert.deepEqual(inside.links, ['/intro-to-computing/lab-01#task-1-2']);
  assert.match(inside.text, /In other modules/);
  assert.match(inside.text, /Introduction to Computing/);
  const own = await run('/search-index.json', '/api/search', 'attendance');
  assert.deepEqual(own.links, ['/mobile-development/attendance']);
  assert.doesNotMatch(own.text, /In other modules/);
  const home = await run('/api/search', '/search-index.json', 'attendance');
  assert.deepEqual(home.links, ['/mobile-development/attendance']);
  assert.match(home.text, /Mobile Development/, 'the module is named');
  const empty = await run('/api/search', '/search-index.json', '');
  assert.deepEqual(empty.links, ['/intro-to-computing', '/modules'], 'before typing: the modules and the site’s own pages');
});
