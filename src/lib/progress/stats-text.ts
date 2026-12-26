/** Words for the statistics: shared by the page (in the browser) and its downloads. No imports besides types. */
import type { Help, Verdict } from './stats.ts';

/** 45 s · 4 min · 1 h 12 min */
export const span = (sec: number): string => {
  if (sec < 60) return `${Math.round(sec)} s`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : [`${Math.floor(min / 60)} h`, min % 60 && `${min % 60} min`].filter(Boolean).join(' ');
};

export const times = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why a student is on the "may need help" list, in one line. */
export function helpText(help: Help | null): string {
  if (!help) return '';
  if (help.kind === 'none') return 'Started the lab, no question tried yet';
  if (help.kind === 'behind') return `Far behind the class, stopped in Part ${help.part}`;
  const [first, ...rest] = help.on;
  return `Stuck on ${first.label} ${first.title} (${times(first.tries, 'Check')})${rest.length ? ` and ${rest.length} more` : ''}`;
}

export const VERDICT: Record<Verdict, { word: string; why: string }> = {
  yes: { word: 'Yes', why: 'Students who do well on the rest of the lab get this one right the first time; the others don’t.' },
  little: { word: 'A little', why: 'It goes together with the rest of the lab, but only loosely.' },
  no: { word: 'No', why: 'Getting it right says little about how a student does on the rest: often a question that is very easy, very hard, or about something else.' },
  check: { word: 'Check it', why: 'Students who do well on the rest get this one wrong more often. Look at the wording and at its checks.' },
  unknown: { word: '–', why: 'Too few answers to say (it needs 10 students, with at least 3 right and 3 wrong the first time).' },
};
