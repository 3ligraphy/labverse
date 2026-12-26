/** All modules: which modules a faculty and a year show. Shared by the page and its filter buttons. */
import { ANY_FACULTY } from '../accounts/core.ts';

/** `faculty` '' and `years` null: not set for this module, so it is only listed when nothing is filtered */
export type Listed = { faculty: string; years: string[] | null };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const inFaculty = (m: Listed, faculty: string) => !faculty || m.faculty === faculty || m.faculty === ANY_FACULTY;
const inYear = (m: Listed, year: string) => !year || (m.years !== null && (!m.years.length || m.years.some((y) => same(y, year))));

/** '' = any faculty / any year */
export const fits = (m: Listed, faculty: string, year: string) => inFaculty(m, faculty) && inYear(m, year);

/** The years that get a button for this faculty: those with modules, and none when every one of them shows the same list. */
export function yearChoices(modules: readonly Listed[], years: readonly string[], faculty: string): string[] {
  const all = modules.filter((m) => fits(m, faculty, ''));
  const lists = years.map((year) => ({ year, list: all.filter((m) => inYear(m, year)) })).filter((y) => y.list.length);
  return lists.every((y) => y.list.length === all.length) ? [] : lists.map((y) => y.year);
}

export const yearsLabel = (years: string[] | null) => (years === null ? '' : years.length ? years.join(', ') : 'Every year');
