/**
 * A student's hand-in for one published item (public; one per student ID, replaceable from any browser).
 *   GET  ?studentId=…&deviceKey=…   { submitted, at, late } so the page can warn before uploading
 *   POST JSON { name, studentId, group, note, deviceKey, url }   url = the file already uploaded to Blob
 *   POST multipart (same fields + file)                          on a laptop without Blob
 *        → { ok, at, late, replaced, group }  group: on the course's items, the student's group number on the
 *          proposal (what the hand-in is filed under everywhere), or null when they are in no group there yet
 */
import type { APIRoute } from 'astro';
import { clientIp } from '@/lib/attendance/server';
import { getProgressStore, json } from '@/lib/progress/server';
import { HAND_IN_LIMITS, ID_RE, canSubmit, describeTypes, extensionsFor, handInThrottle, isBlobUrl, isLate, matchesSignature, maxBytes, needsGroup, parseEntry, pastCutoff, safeFileName, typeForName } from '@/lib/project-files/core';
import { isLocked } from '@/lib/accounts/enrolment';
import { deleteStored, entryFolder, getFilesStore, saveLocal, storageMode, verifyUpload } from '@/lib/project-files/server';
import { loadCanon } from '@/lib/project-files/course-groups';

export const prerender = false;

export const GET: APIRoute = async ({ params, url }) => {
  const store = getFilesStore();
  if (!store) return json({ error: 'Submissions are not available yet.' }, 503);
  const studentId = (url.searchParams.get('studentId') ?? '').trim().toUpperCase();
  if (!ID_RE.test(studentId)) return json({ submitted: false });
  try {
    const file = await store.get(params.id ?? '');
    if (!file) return json({ error: 'Not found.' }, 404);
    const entry = await store.findEntry(file.id, studentId);
    if (!entry) return json({ submitted: false });
    return json({ submitted: true, at: entry.updated_at, late: isLate(file, entry.updated_at), size: entry.size });
  } catch (error) {
    console.error('[submissions] status failed', error);
    return json({ error: 'Could not check your submission.' }, 500);
  }
};

export const POST: APIRoute = async ({ params, request, clientAddress }) => {
  const store = getFilesStore();
  if (!store) return json({ error: 'Submissions are not available yet.' }, 503);
  const tries = (await getProgressStore()?.hit(`submit:${clientIp(request, clientAddress)}`, HAND_IN_LIMITS.windowSec).catch(() => 0)) ?? 0;
  const wait = handInThrottle({ network: tries, student: 0 }); // tries per student are counted when the upload starts (upload.ts)
  if (wait) return json({ error: wait }, 429);

  try {
    const file = await store.get(params.id ?? '');
    if (!file) return json({ error: 'Not found.' }, 404);

    let fields: Record<string, unknown>;
    let local: { name: string; bytes: Uint8Array } | null = null;
    if ((request.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
      if (storageMode() !== 'local') return json({ error: 'Invalid request.' }, 400);
      const form = await request.formData();
      fields = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string'));
      const upload = form.get('file');
      if (!(upload instanceof File) || !upload.size) return json({ error: 'Choose your file.' }, 400);
      const kind = typeForName(upload.name, file.accept_types);
      if (!kind) return json({ error: `Hand in a ${describeTypes(file.accept_types)} file.` }, 400);
      if (upload.size > maxBytes(file)) return json({ error: `The file must be ${file.max_mb} MB or smaller.` }, 400);
      const bytes = new Uint8Array(await upload.arrayBuffer());
      if (!matchesSignature(kind.ext, bytes, file.accept_types)) return json({ error: `That file isn't a real ${kind.ext.toUpperCase()} file.` }, 400);
      local = { name: safeFileName(upload.name, kind.ext), bytes };
    } else {
      fields = ((await request.json().catch(() => null)) as Record<string, unknown> | null) ?? {};
    }

    // Anything rejected below leaves an orphan upload behind; remove it (only ever inside this item's folder).
    const url = typeof fields.url === 'string' ? fields.url : '';
    const reject = async (error: string, status: number) => {
      if (url && isBlobUrl(url, extensionsFor(file.accept_types)) && new URL(url).pathname.slice(1).startsWith(`${entryFolder(file.id)}/`)) await deleteStored({ url, pathname: url });
      return json({ error }, status);
    };

    if (!canSubmit(file)) return reject(pastCutoff(file, Date.now()) ? 'The cut-off has passed. Hand-ins are closed.' : 'This submission is closed.', 403);
    if (await isLocked(file.module).catch(() => false)) return reject('This module is locked by your teaching team for now.', 403);
    const who = parseEntry(fields, needsGroup(file));
    if (!who.ok) return reject(who.error, 400);
    const existing = await store.findEntry(file.id, who.value.studentId);

    let stored: { url: string; pathname: string; size: number };
    if (local) {
      stored = { ...(await saveLocal(local.name, local.bytes)), size: local.bytes.length };
    } else {
      if (!isBlobUrl(url, extensionsFor(file.accept_types))) return json({ error: 'Upload your file first.' }, 400);
      const upload = await verifyUpload(url, entryFolder(file.id), maxBytes(file), file.accept_types);
      if (!upload.ok) return json({ error: upload.error }, 400);
      stored = upload.file;
    }

    const { entry, replaced } = await store.saveEntry(file.id, who.value, stored);
    if (replaced) await deleteStored(replaced);
    // the course's items: the student's group on the proposal, which their hand-in is filed under (whatever they typed)
    const key = needsGroup(file) ? (await loadCanon(store).catch(() => null))?.members[who.value.studentId] : undefined;
    const group = key ? Number(key.slice(1)) : null;
    return json({ ok: true, at: entry.updated_at, late: isLate(file, entry.updated_at), replaced: Boolean(existing), group }, existing ? 200 : 201);
  } catch (error) {
    console.error('[submissions] hand-in failed', error);
    return json({ error: 'Could not save your submission. Try again.' }, 500);
  }
};
