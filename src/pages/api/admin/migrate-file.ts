/**
 * TEMPORARY (2026-12-16): stores a hand-in file in the Pro team's Blob store while the site's own store (Hobby) is
 * blocked. A local script posts the raw bytes with ?path=<pathname>; the response is the new public url, which the
 * script writes into the hand-in's row. Guarded by MIGRATE_AUDIO_SECRET; does nothing when it is unset. Remove after.
 */
import type { APIRoute } from 'astro';
import { timingSafeEqual } from 'node:crypto';
import { put } from '@vercel/blob';

export const prerender = false;

const PATH = /^project-files\/[A-Za-z0-9/_.-]{1,300}\.(zip|pdf|docx|pptx|png|jpe?g)$/;
const TYPES: Record<string, string> = { zip: 'application/zip', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function allowed(given: string | null) {
  const secret = process.env.MIGRATE_AUDIO_SECRET ?? '';
  if (secret.length < 24 || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const POST: APIRoute = async ({ request, url }) => {
  if (!allowed(request.headers.get('x-migrate-secret'))) return json({ error: 'Not found.' }, 404);
  const token = process.env.AUDIO_BLOB_READ_WRITE_TOKEN;
  if (!token) return json({ error: 'No Pro Blob token.' }, 503);
  const path = url.searchParams.get('path') ?? '';
  if (!PATH.test(path) || path.includes('..')) return json({ error: 'Bad path.' }, 400);
  const bytes = Buffer.from(await request.arrayBuffer());
  if (!bytes.length) return json({ error: 'Empty file.' }, 400);
  const ext = path.split('.').pop()!.toLowerCase();
  const blob = await put(path, bytes, { access: 'public', contentType: TYPES[ext], token, addRandomSuffix: true });
  return json({ ok: true, url: blob.url, pathname: blob.pathname, size: bytes.length });
};
