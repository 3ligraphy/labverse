/**
 * "Continue where you left off": the last lab opened in this browser, with the part that was on screen. It is kept
 * in the browser only (no name, no ID), so it also works for students who never sign in.
 */
export const RESUME_KEY = 'buenova:resume';
const KEEP_DAYS = 60;

export type Resume = { href: string; module: string; title: string; part?: string; of?: number; at: number };

/** The saved lab with its link to the right part, or null when there is nothing usable. */
export function parseResume(raw: string | null, now = Date.now()): Resume | null {
  if (!raw) return null;
  let r: Partial<Resume>;
  try { r = JSON.parse(raw) as Partial<Resume>; } catch { return null; }
  if (!r || typeof r.href !== 'string' || !/^\/(?!\/)[^#\s]*$/.test(r.href) || typeof r.title !== 'string' || !r.title.trim()) return null;
  if (typeof r.at !== 'number' || now - r.at > KEEP_DAYS * 86_400_000) return null;
  const part = typeof r.part === 'string' && /^\d{1,2}$/.test(r.part) ? r.part : undefined;
  return { href: part ? `${r.href}#part-${part}` : r.href, module: typeof r.module === 'string' ? r.module : '', title: r.title.trim(), part, of: Number(r.of) || undefined, at: r.at };
}

/** "Part 3 of 8", or nothing when the lab was only opened. */
export const resumeText = (r: Resume) => (r.part ? `Part ${Number(r.part)}${r.of ? ` of ${r.of}` : ''}` : '');
