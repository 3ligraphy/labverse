/**
 * How many items of a row fit in `room` pixels, counted from the first. When they do not all fit, `more` pixels are
 * kept free for the "More" button that holds the rest (src/scripts/fit-row.ts).
 */
export function fitCount(widths: readonly number[], room: number, gap = 0, more = 0): number {
  const slack = 0.5; // browsers round widths to parts of a pixel
  const all = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1);
  if (all <= room + slack) return widths.length;
  let used = more;
  let n = 0;
  for (const w of widths) {
    used += w + gap;
    if (used > room + slack) break;
    n++;
  }
  return n;
}
