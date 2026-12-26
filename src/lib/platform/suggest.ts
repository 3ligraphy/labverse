/** "Maybe you meant…" on the not-found page: the pages of this site whose address or title is closest to a wrong address. */
import type { SearchItem } from './search.ts';

const SKIP = new Set(['', 'html', 'php', 'index', 'www', 'the', 'and', 'of', 'to', 'in', 'a']);

/** "/mobile-development/labs/lab-06" → mobile, development, labs, lab, 6 (numbers without leading zeros) */
const words = (text: string) => {
  let plain = text;
  try { plain = decodeURIComponent(text); } catch { /* a broken % sequence: read as it is */ }
  return plain.toLowerCase().replace(/([a-z])(\d)/g, '$1 $2').split(/[^a-z0-9]+/).map((w) => (/^\d+$/.test(w) ? String(Number(w)) : w)).filter((w) => !SKIP.has(w));
};

/** how many letters differ (Levenshtein), given up above `max` */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** 1 for the same word, less for a near one, 0 when they have nothing to do with each other */
function near(a: string, b: string): number {
  if (a === b) return 1;
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return 0;
  const long = Math.max(a.length, b.length);
  if (long < 4) return 0;
  const max = long >= 8 ? 2 : 1;
  const d = distance(a, b, max);
  if (d <= max) return 0.85 - d * 0.1;
  return a.length >= 4 && b.startsWith(a) ? 0.6 : 0;
}

export function closestItems(items: readonly SearchItem[], path: string, count = 4): SearchItem[] {
  const asked = words(path);
  if (!asked.length) return [];
  const seen = new Set<string>();
  return items
    .filter((i) => i.u.startsWith('/') && !i.u.includes('#'))
    .map((item) => {
      const have = [...new Set([...words(item.u), ...words(item.t)])];
      // the last words of an address say the most ("…/labs/lab-6")
      const score = asked.reduce((sum, w, i) => sum + Math.max(0, ...have.map((h) => near(w, h))) * (1 + i / asked.length), 0);
      const total = asked.reduce((sum, _, i) => sum + 1 + i / asked.length, 0);
      return { item, score: score / total - words(item.u).length * 0.01 };
    })
    .filter((x) => x.score > 0.42)
    .sort((a, b) => b.score - a.score)
    .filter(({ item }) => !seen.has(item.u) && Boolean(seen.add(item.u)))
    .slice(0, count)
    .map((x) => x.item);
}
