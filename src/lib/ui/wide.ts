/** The numbers behind the bar of a wide list (src/scripts/wide.ts): which part is on the screen, and where it goes. */

/** A box that scrolls sideways: how far it is scrolled, how much of it shows, and how wide everything in it is. */
export interface Sideways { left: number; view: number; all: number }

/** Smaller than this is hard to grab with a finger. */
const SMALLEST = 44;

/** Size and place of the bar's handle on a track of `track` pixels. */
export function barFor({ left, view, all }: Sideways, track: number): { size: number; at: number } {
  if (all <= view) return { size: track, at: 0 };
  const size = Math.min(track, Math.max(SMALLEST, Math.round((track * view) / all)));
  const part = Math.min(1, Math.max(0, left / (all - view)));
  return { size, at: Math.round(part * (track - size)) };
}

/** The other way round: the handle was dragged to `at`, so scroll the list there. */
export function scrollAt(at: number, list: Sideways, track: number): number {
  const range = track - barFor(list, track).size;
  if (range <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, at / range)) * (list.all - list.view));
}

/** How far one press on an arrow goes: most of what shows, less the column that stays in place (`held`). */
export const stepFor = (view: number, held = 0) => Math.max(60, Math.round((view - held) * 0.8));
