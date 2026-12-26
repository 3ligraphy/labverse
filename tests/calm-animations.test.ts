import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * An endless animation of anything but transform and opacity makes the browser paint the page again 60 times a second.
 * One glowing dot kept slow phones 50 % busy on pages nobody touched. Use `<span class="glow-dot">` (global.css) for a dot.
 */
const CHEAP = new Set(['transform', 'opacity', 'translate', 'scale', 'rotate']);

/** Loops that may stay: a demo or a loading bar that is on the screen for a moment, or the staff discussion room. */
const ALLOWED = new Set([
  'asf-glow', 'ct-same', 'sl-active', 'sl-count', 'wl-travel', // demos, resting while off the screen (src/scripts/calm.ts)
  'cx-blink', // a C++ program waits for input
  'soon-pulse', // a lab that is not published yet
  'shimmer', 'bk-shimmer', 'dz-shimmer', 'tp-shine', // loading
  'st-alarm', 'st-bar', 'st-ping', 'st-spin', // discussion room
]);

function styleFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return styleFiles(path);
    return /\.(astro|css)$/.test(e.name) ? [path] : [];
  });
}

export function costlyLoops(sources: string[]): string[] {
  const changes = new Map<string, Set<string>>();
  const endless = new Set<string>();
  for (const css of sources) {
    for (const [, name, body] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
      const props = changes.get(name) ?? new Set<string>();
      for (const [, prop] of body.matchAll(/[{;]\s*(-{0,2}[a-z][a-z-]*)\s*:/g)) props.add(prop);
      changes.set(name, props);
    }
    for (const [, value] of css.matchAll(/animation:\s*([^;}]*)/g)) {
      for (const one of value.split(/,(?![^(]*\))/)) {
        if (/\binfinite\b/.test(one)) for (const word of one.match(/[A-Za-z][\w-]*/g) ?? []) endless.add(word);
      }
    }
  }
  return [...endless].filter((name) => [...(changes.get(name) ?? [])].some((prop) => !CHEAP.has(prop))).sort();
}

test('a glowing box-shadow loop is found, a growing ring is not', () => {
  assert.deepEqual(costlyLoops(['.a { animation: glow 2s infinite; } @keyframes glow { to { box-shadow: 0 0 0 9px red; } }']), ['glow']);
  assert.deepEqual(costlyLoops(['.a { animation: ring 2s infinite; } @keyframes ring { to { transform: scale(3); opacity: 0; } }']), []);
  assert.deepEqual(costlyLoops(['.a { animation: once 2s; } @keyframes once { to { box-shadow: none; } }']), []);
});

test('no new endless animation repaints the page', () => {
  const found = costlyLoops(styleFiles('src').map((f) => readFileSync(f, 'utf8')));
  assert.deepEqual(found.filter((name) => !ALLOWED.has(name)), []);
});
