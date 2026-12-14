/** Loads everything the coursework sheet is built from (server only): used by the sheet API and the OneDrive sync. */
import { defaultModule, studentId } from './core.ts';
import { configFor, discussionKey, staffRoster, studentNames, type Store } from './server.ts';
import { buildSheet, sheetWorkbook, type Session, type Sheet } from './coursework.ts';
import { defaultSource, loadMarking, markGroups } from '../marking/server.ts';
import { emptyDoc } from '../marking/doc.ts';
import { buildXlsx } from '../xlsx.ts';

export const courseTitle = (module: string) => module === 'wireless' ? 'Wireless Networks' : module.replaceAll('-', ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export async function loadSheet(store: Store, module: string): Promise<Sheet> {
  const key = discussionKey(module);
  const config = await configFor(store, module);
  const [sessions, staff, phase1] = await Promise.all([
    store.listGroupData<Session>(config.teams.map((t) => `${key}:group:${t.number}`), ['group', 'status', 'scores', 'memberScores', 'memberAi', 'aiShare', 'explainPenalty', 'absent']),
    staffRoster(module),
    module === defaultModule ? loadMarking(store) : Promise.resolve(emptyDoc()),
  ]);
  // names from the Phase 1 marking groups
  const names: Record<string, string> = {};
  if (module === defaultModule) {
    const source = phase1.source ?? await defaultSource(store);
    if (source) for (const g of await markGroups(store, source)) for (const m of g.members) {
      const id = String(m.id ?? '').trim().toUpperCase();
      if (studentId(id) && m.name?.trim()) names[id] = m.name.trim();
    }
  }
  else Object.assign(names, await studentNames(config.teams.flatMap((t) => [t.leader, ...(t.members ?? [])]).filter(Boolean)));
  return buildSheet({ config, sessions: sessions.filter(Boolean), names, phase1, staff: Object.fromEntries(staff.map((s) => [s.email, s.name])), module });
}

export const sheetFile = async (store: Store, module: string) => buildXlsx(sheetWorkbook(await loadSheet(store, module), courseTitle(module)));
