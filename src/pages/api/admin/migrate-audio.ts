/**
 * TEMPORARY (2026-12-16): moves discussion recordings that were stored inline (base64) in the old database into
 * Vercel Blob. A local script posts one clip at a time; the clip is saved with the site's own Blob token, exactly as
 * a new recording is (src/lib/discussion/audio.ts), and its group-data row is written without the base64.
 * Guarded by MIGRATE_AUDIO_SECRET; does nothing when that variable is unset. Remove after the move.
 */
import type { APIRoute } from 'astro';
import { timingSafeEqual } from 'node:crypto';
import { blobToken, getFilesStore } from '@/lib/project-files/server';
import { del } from '@vercel/blob';
import { storeAudio } from '@/lib/discussion/audio';

export const prerender = false;

const KEY = /^discussion:v1:([a-z0-9-]{1,80}):group:(\d{1,4}):audio:([A-Za-z0-9-]{1,80})$/;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function allowed(given: string | null) {
  const secret = process.env.MIGRATE_AUDIO_SECRET ?? '';
  if (secret.length < 24 || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const POST: APIRoute = async ({ request }) => {
  if (!allowed(request.headers.get('x-migrate-secret'))) return json({ error: 'Not found.' }, 404);
  if (!blobToken()) return json({ error: 'No Blob token.' }, 503);
  const store = getFilesStore();
  if (!store) return json({ error: 'No database.' }, 503);
  const body = (await request.json().catch(() => null)) as { key?: string; row?: Record<string, unknown>; deleteOld?: string } | null;
  const m = KEY.exec(String(body?.key ?? ''));
  const row = body?.row;
  if (!m || !row || typeof row.base64 !== 'string' || typeof row.mime !== 'string') return json({ error: 'Bad clip.' }, 400);
  const [, module, group, clipId] = m;
  const bytes = Uint8Array.from(Buffer.from(row.base64, 'base64'));
  if (!bytes.length) return json({ error: 'Empty clip.' }, 400);
  const saved = await storeAudio(module, Number(group), clipId, row.mime, bytes);
  if (!saved.url) return json({ error: 'Blob upload did not return a url.' }, 502);
  const { base64: _drop, ...meta } = row;
  const { url: _oldUrl, pathname: _oldPath, ...clean } = meta as Record<string, unknown>;
  await store.setGroupData(body!.key!, { ...clean, url: saved.url, pathname: saved.pathname });
  // the copy that went to the site's (full, Hobby) store: delete it there to free space for submissions
  let deleted: boolean | string = false;
  const old = String(body?.deleteOld ?? '');
  if (/^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\//.test(old) && old !== saved.url) {
    deleted = await del(old, { token: blobToken() }).then(() => true, (e: Error) => e.message.slice(0, 160));
  }
  return json({ ok: true, url: saved.url, bytes: bytes.length, deleted });
};
