/**
 * Who is speaking: the students' voice profiles of a group and matching a clip's voiceprints against them
 * (prints come from the browser, src/scripts/voiceprint.ts). Profiles start from a short sample each student
 * records when joining the students' screen, plus the TA's own calibration, and keep learning from clips that were
 * clearly theirs. A heuristic: the result is used only on a clear majority of a clip's windows.
 */
export type Profile = { print: number[]; n: number; at: string };
export type Voices = { members?: Record<string, Profile>; tas?: Record<string, Profile> };
export type Speaker = { member: string; share: number; windows: number };

const DIMS = 24;
const ok = (p: unknown): p is number[] => Array.isArray(p) && p.length === DIMS && p.every((v) => typeof v === 'number' && Number.isFinite(v));
export const cleanPrints = (prints: unknown): number[][] => (Array.isArray(prints) ? prints.filter(ok).slice(0, 15) : []);
export const cleanPrint = (p: unknown): number[] | null => (ok(p) ? p : null);

/** per-dimension scale from the profiles, so means and spreads weigh alike */
function scales(profiles: number[][]) {
  return Array.from({ length: DIMS }, (_, i) => {
    const vals = profiles.map((p) => p[i]);
    const mean = vals.reduce((a, v) => a + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length);
    return Math.max(sd, 0.5);
  });
}
const dist = (a: number[], b: number[], s: number[]) => Math.sqrt(a.reduce((acc, v, i) => acc + ((v - b[i]) / s[i]) ** 2, 0));

/**
 * The student most of a clip's windows sound like, ignoring windows that sound like a TA. Needs voice profiles for
 * at least two candidates (or one and a TA), 2+ student windows, and 60%+ of them for the winner.
 */
export function identify(prints: number[][], voices: Voices | null | undefined, candidates: string[]): Speaker | null {
  const members = Object.entries(voices?.members ?? {}).filter(([m, p]) => candidates.includes(m) && ok(p.print));
  const tas = Object.values(voices?.tas ?? {}).filter((p) => ok(p.print));
  if (!prints.length || !members.length || members.length + tas.length < 2) return null;
  const s = scales([...members.map(([, p]) => p.print), ...tas.map((p) => p.print)]);
  const votes = new Map<string, number>();
  let counted = 0;
  for (const w of prints) {
    const nearMember = members.map(([m, p]) => ({ m, d: dist(w, p.print, s) })).sort((a, b) => a.d - b.d)[0];
    const nearTa = tas.length ? Math.min(...tas.map((p) => dist(w, p.print, s))) : Infinity;
    if (nearTa < nearMember.d) continue; // the TA speaking (asking the question)
    counted++;
    votes.set(nearMember.m, (votes.get(nearMember.m) ?? 0) + 1);
  }
  const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best || counted < 2) return null;
  const share = best[1] / counted;
  return share >= 0.6 ? { member: best[0], share: Math.round(share * 100) / 100, windows: counted } : null;
}

/** Moves a profile toward new prints (a running mean that settles after ~30 samples). */
export function learn(profile: Profile | undefined, prints: number[][]): Profile | undefined {
  const good = prints.filter(ok);
  if (!good.length) return profile;
  let print = profile?.print.slice() ?? good[0].slice();
  let n = profile?.n ?? 0;
  for (const p of good) {
    n = Math.min(n + 1, 30);
    print = print.map((v, i) => Math.round((v + (p[i] - v) / n) * 100) / 100);
  }
  return { print, n, at: new Date().toISOString() };
}

/** Prints of a clip's windows that are not the TA's (what a student's profile learns from). */
export function studentWindows(prints: number[][], voices: Voices | null | undefined): number[][] {
  const tas = Object.values(voices?.tas ?? {}).filter((p) => ok(p.print));
  const members = Object.values(voices?.members ?? {}).filter((p) => ok(p.print));
  if (!tas.length) return prints;
  const s = scales([...members.map((p) => p.print), ...tas.map((p) => p.print)]);
  return prints.filter((w) => {
    const ta = Math.min(...tas.map((p) => dist(w, p.print, s)));
    const st = members.length ? Math.min(...members.map((p) => dist(w, p.print, s))) : Infinity;
    return st <= ta || (!members.length && ta > 3);
  });
}
