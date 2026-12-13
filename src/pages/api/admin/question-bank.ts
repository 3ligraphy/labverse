/**
 * Discussion question banks — TA ONLY (students and signed-out users get nothing).
 *   GET  ?module=…   { role, me, rubric, cards } — one card per discussion group, in schedule order: slot, room, TAs,
 *                    members, what the group handed in (the Discussion source item), and its bank (or null)
 *   POST ?module=…   { action: 'import', banks: [...] }  admin: validate and save each group's bank (bankFrom)
 *                    { action: 'remove', group }          admin: delete one group's bank
 *                    { action: 'generate', group, replace? }  admin: the assistant drafts the group's bank from its
 *                                                         submission, in the style of the banks already there
 *                                                         (src/lib/question-bank/generate.ts); saved "by … (AI draft)"
 * Banks live only in the database (project-files group data, bankKey); the repository holds no student content.
 */
import type { APIRoute } from 'astro';
import { access } from '@/lib/accounts/access';
import { getFilesStore } from '@/lib/project-files/server';
import { withGroups } from '@/lib/project-files/course-groups';
import { isLate } from '@/lib/project-files/core';
import { defaultModule, moduleSlug, type Slot } from '@/lib/discussion/core';
import { configFor, discussionRole, staffRoster } from '@/lib/discussion/server';
import { bankFrom, bankKey, bankRole, type Bank } from '@/lib/question-bank/core';
import { generateBank } from '@/lib/question-bank/generate';
import { analysisAvailable } from '@/lib/discussion/server';
import { DiscussionError } from '@/lib/discussion/core';

export const prerender = false;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } });
const FIELDS = ['group', 'title', 'summary', 'features', 'stack', 'architecture', 'pros', 'cons', 'checks', 'members', 'questions', 'at', 'by'];

const handle: APIRoute = async ({ request, url, cookies }) => {
  const module = url.searchParams.get('module') ?? defaultModule;
  if (!moduleSlug(module)) return json({ error: 'Invalid module.' }, 400);
  const a = await access(cookies);
  const role = bankRole(discussionRole(a, module));
  if (!role) return json({ error: a.user ? 'Only TAs and admins can open the question bank.' : 'Staff sign-in required.' }, a.user ? 403 : 401);
  const store = getFilesStore();
  if (!store) return json({ error: 'The question bank needs the database.' }, 503);
  try {
    const config = await configFor(store, module);

    if (request.method === 'POST') {
      if (request.headers.get('origin') !== url.origin) return json({ error: 'Invalid origin.' }, 403);
      if (role !== 'admin') return json({ error: 'Only admins can import or remove banks.' }, 403);
      const body = await request.json().catch(() => null) as { action?: string; banks?: unknown; group?: unknown; replace?: unknown } | null;
      if (body?.action === 'remove') {
        const group = Number(body.group);
        if (!Number.isInteger(group) || group < 1) return json({ error: 'Choose a group.' }, 400);
        await store.deleteGroupData([bankKey(module, group)]);
        return json({ removed: group });
      }
      if (body?.action === 'generate') {
        // "Generate questions": the assistant drafts the bank from the group's submission, in the style of the others
        const group = Number(body.group);
        if (!Number.isInteger(group) || !config.teams.some((t) => t.number === group)) return json({ error: 'Choose a group.' }, 400);
        if (!analysisAvailable()) return json({ error: 'The assistant is not configured on this server (DISCUSSION_AI_KEY).' }, 503);
        const existing = (await store.listGroupData<Bank>([bankKey(module, group)], ['group']))[0];
        if (existing && body.replace !== true) return json({ error: `Group ${group} already has a question bank.` }, 409);
        try {
          const bank = await generateBank(store, module, config, group);
          await store.setGroupData(bankKey(module, group), { ...bank, at: new Date().toISOString(), by: `${a.by} (AI draft)` });
          return json({ saved: [group], questions: bank.questions.length });
        } catch (error) {
          if (error instanceof DiscussionError) return json({ error: error.message }, error.status);
          throw error;
        }
      }
      if (body?.action !== 'import') return json({ error: 'Unknown action.' }, 400);
      const list = Array.isArray(body.banks) ? body.banks : body.banks ? [body.banks] : [];
      if (!list.length) return json({ error: 'No bank in the file.' }, 400);
      if (list.length > 60) return json({ error: 'At most 60 banks at once.' }, 400);
      const saved: number[] = [];
      const errors: { group: unknown; error: string }[] = [];
      for (const raw of list) {
        const r = bankFrom(raw, config.rubric.length);
        if (!r.ok) { errors.push({ group: (raw as { group?: unknown } | null)?.group ?? null, error: r.error }); continue; }
        await store.setGroupData(bankKey(module, r.value.group), { ...r.value, at: new Date().toISOString(), by: a.by });
        saved.push(r.value.group);
      }
      return json({ saved, errors }, saved.length || !errors.length ? 200 : 400);
    }

    // what each group handed in: the Discussion source item (Phase 2), with the course group of every hand-in
    const source = config.source ? await store.get(config.source) : null;
    const entries = source ? await withGroups(store, source, await store.listEntries(source.id)) : [];
    const groups = [...new Set(config.teams.map((t) => t.number))];
    const banks = await store.listGroupData<Bank>(groups.map((g) => bankKey(module, g)), FIELDS);
    const bankOf = new Map(banks.filter((b) => b && Number.isInteger(b.group)).map((b) => [b.group, b]));
    const staff = await staffRoster(module);
    const staffName = (email?: string) => (email ? staff.find((s) => s.email === email)?.name ?? email : '');
    const slotOf = new Map<number, Slot>();
    for (const s of [...config.slots].sort((x, y) => x.start.localeCompare(y.start))) if (s.group && !slotOf.has(s.group)) slotOf.set(s.group, s);
    const cairoDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
    const cards = config.teams.map((t) => {
      const slot = slotOf.get(t.number);
      const mine = entries.filter((e) => e.group === `G${t.number}`);
      return {
        group: t.number,
        start: slot?.start ?? null, minutes: slot?.minutes ?? null,
        location: slot ? config.locations?.[cairoDay(slot.start)] ?? '' : '',
        tas: [t.ta, t.ta2].filter(Boolean).map((e) => ({ email: e as string, name: staffName(e) })),
        members: (t.members ?? []).length,
        handIns: mine.map((e) => ({ name: e.name, size: e.size, at: e.updated_at, late: source ? isLate(source, e.updated_at) : false })),
        bank: bankOf.get(t.number) ?? null,
      };
    }).sort((x, y) => (x.start ?? '9999').localeCompare(y.start ?? '9999') || x.group - y.group);
    return json({ role, me: (a.user?.email ?? '').toLowerCase(), source: source ? { id: source.id, title: source.title } : null, rubric: config.rubric, cards });
  } catch (error) {
    console.error('[question-bank]', error instanceof Error ? error.message : error);
    return json({ error: 'Could not load the question bank.' }, 500);
  }
};

export const GET = handle;
export const POST = handle;
