/**
 * /api/coursework-sheet — the live coursework marks (Phase 1 + Phase 2 + Presentation & demo) for a module.
 *   GET  ?module=…&format=json|xlsx|csv            staff (course admins and TAs)
 *   GET  ?module=…&format=…&token=<read-only key>  anyone with the private link (read only, e.g. the doctor)
 *   GET  ?module=…&format=link                     admins: the current private link key (null when none)
 *   POST { action: 'link' | 'revoke' }             admins: create/replace the private key, or switch the link off
 *   POST { action: 'edit-link' | 'edit-revoke' }   admins: the same for the private EDIT link (marks can be changed)
 *   POST { action: 'edit', token?, editor, kind, group, … }   edit-link holders (with their name) and admins: change one mark
 *   GET  ?module=…&format=changes[&since=ISO]      admins, staff and edit-link holders: the change log (who, what, when)
 * Always built from the saved marks at request time, so the link and the file are as current as the marking.
 */
import type { APIRoute } from 'astro';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { access } from '@/lib/accounts/access';
import { defaultModule, moduleSlug } from '@/lib/discussion/core';
import { discussionKey, discussionRole } from '@/lib/discussion/server';
import { sheetCsv, sheetWorkbook } from '@/lib/discussion/coursework';
import { courseTitle, loadSheet } from '@/lib/discussion/coursework-server';
import { getFilesStore } from '@/lib/project-files/server';
import { buildXlsx } from '@/lib/xlsx';
import { applyEdit, listChanges } from '@/lib/discussion/coursework-edit';
import { syncSoon } from '@/lib/discussion/onedrive';
import { waitUntil } from '@vercel/functions';

export const prerender = false;
type Link = { token?: string; at?: string; by?: string; editToken?: string; editAt?: string; editBy?: string };
const noStore = { 'cache-control': 'no-store, private', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...noStore, 'content-type': 'application/json' } });
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const handle: APIRoute = async ({ request, url, cookies }) => {
  const module = url.searchParams.get('module') ?? defaultModule;
  if (!moduleSlug(module)) return reply({ error: 'Invalid module.' }, 400);
  const store = getFilesStore();
  if (!store) return reply({ error: 'The coursework sheet needs the database.' }, 503);
  const linkKey = `${discussionKey(module)}:sheet`;
  try {
    const a = await access(cookies);
    const role = discussionRole(a, module);
    if (request.method === 'POST') {
      if (request.headers.get('origin') !== url.origin) return reply({ error: 'Invalid origin.' }, 403);
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      if (body.action === 'edit') {
        const saved = await store.getGroupData<Link | null>(linkKey);
        const given = typeof body.token === 'string' ? body.token : '';
        const byEdit = Boolean(given && saved?.editToken && same(given, saved.editToken));
        if (role !== 'admin' && !byEdit) return reply({ error: given ? 'This edit link was switched off or replaced. Ask the course team for the current link.' : 'Only course admins or the edit link can change marks here.' }, 403);
        const typed = typeof body.editor === 'string' ? body.editor.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60) : '';
        if (role !== 'admin' && typed.length < 2) return reply({ error: 'Enter your name first: every change is recorded with it.' }, 400);
        const editor = role === 'admin' ? (typed && typed !== a.by ? `${typed} · ${a.by}` : a.by) : typed;
        const result = await applyEdit(store, module, body, editor, role === 'admin' ? 'admin' : 'edit link');
        if (!result.ok) return reply({ error: result.error }, result.status ?? 400);
        waitUntil(syncSoon(store, module).catch(() => {}));
        console.info('[coursework-sheet] edit', module, result.change.part, result.change.group, result.change.component, result.change.from, '→', result.change.to, 'by', editor);
        return reply({ change: result.change });
      }
      if (role !== 'admin') return reply({ error: 'Only course admins can manage the sheet links.' }, 403);
      const cur = (await store.getGroupData<Link | null>(linkKey)) ?? {};
      const at = new Date().toISOString();
      const save = async (next: Link) => { await store.setGroupData(linkKey, next.token || next.editToken ? next : null); return reply({ token: next.token ?? null, at: next.at ?? null, editToken: next.editToken ?? null, editAt: next.editAt ?? null }); };
      if (body.action === 'revoke') return save({ ...cur, token: undefined, at: undefined, by: undefined });
      if (body.action === 'link') return save({ ...cur, token: randomBytes(24).toString('base64url'), at, by: a.by });
      if (body.action === 'edit-revoke') return save({ ...cur, editToken: undefined, editAt: undefined, editBy: undefined });
      if (body.action === 'edit-link') return save({ ...cur, editToken: randomBytes(24).toString('base64url'), editAt: at, editBy: a.by });
      return reply({ error: 'Unknown action.' }, 400);
    }
    const format = url.searchParams.get('format') ?? 'json';
    const given = url.searchParams.get('token') ?? '';
    const link = await store.getGroupData<Link | null>(linkKey);
    if (format === 'link') return role === 'admin' ? reply({ token: link?.token ?? null, at: link?.at ?? null, editToken: link?.editToken ?? null, editAt: link?.editAt ?? null }) : reply({ error: 'Admins only.' }, 403);
    const byEdit = Boolean(given && link?.editToken && same(given, link.editToken));
    const byLink = byEdit || Boolean(given && link?.token && same(given, link.token));
    if (format === 'changes') {
      if (!role && !byEdit) return reply({ error: 'Not allowed.' }, 403);
      return reply({ changes: await listChanges(store, module, url.searchParams.get('since')) });
    }
    if (!role && !byLink) return reply({ error: given ? 'This link was switched off or replaced. Ask the course team for the current link.' : 'Staff sign-in or a private link is required.' }, given ? 403 : 401);

    const sheet = await loadSheet(store, module);
    const day = new Date().toISOString().slice(0, 10);
    const base = `${module}-coursework-marks-${day}`;
    if (format === 'csv') return new Response(sheetCsv(sheet), { headers: { ...noStore, 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `${url.searchParams.has('download') ? 'attachment' : 'inline'}; filename="${base}.csv"` } });
    if (format === 'xlsx') {
      const file = await buildXlsx(sheetWorkbook(sheet, courseTitle(module)));
      return new Response(new Blob([file as Uint8Array<ArrayBuffer>]), { headers: { ...noStore, 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${base}.xlsx"` } });
    }
    return reply({ ...sheet, access: role === 'admin' || byEdit ? 'edit' : 'read', admin: role === 'admin' });
  } catch (error) {
    console.error('[coursework-sheet]', error);
    return reply({ error: 'Could not build the coursework sheet.' }, 500);
  }
};

export const GET = handle;
export const POST = handle;
