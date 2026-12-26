/**
 * POST /api/submissions/upload — issues short-lived Vercel Blob tokens so a student's browser can upload
 * their file straight to Blob. Only while the item accepts hand-ins (open, before any cut-off), only its
 * accepted file types and size limit; rate-limited per student and per network (HAND_IN_LIMITS).
 * The browser sends clientPayload = JSON { fileId, studentId }.
 */
import type { APIRoute } from 'astro';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { clientIp } from '@/lib/attendance/server';
import { getProgressStore, json } from '@/lib/progress/server';
import { HAND_IN_LIMITS, ID_RE, canSubmit, handInThrottle, maxBytes, mimesFor, typeForName } from '@/lib/project-files/core';
import { blobToken, entryFolder, getFilesStore } from '@/lib/project-files/server';
import { isLocked } from '@/lib/accounts/enrolment';

export const prerender = false;

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const store = getFilesStore();
  if (!blobToken() || !store) return json({ error: 'Submissions are not available yet.' }, 503);
  try {
    const body = (await request.json()) as HandleUploadBody;
    const result = await handleUpload({
      body,
      request,
      token: blobToken(),
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const asked = JSON.parse(clientPayload ?? '{}') as { fileId?: unknown; studentId?: unknown };
        const fileId = String(asked.fileId ?? '');
        const file = fileId ? await store.get(fileId) : null;
        if (!file || !canSubmit(file)) throw new Error('This submission is closed.');
        if (await isLocked(file.module).catch(() => false)) throw new Error('This module is locked by your teaching team for now.');
        if (!pathname.startsWith(`${entryFolder(file.id)}/`)) throw new Error('Invalid file path.');
        if (!typeForName(pathname, file.accept_types)) throw new Error('That file type is not accepted here.');
        const studentId = String(asked.studentId ?? '').trim().toUpperCase();
        const hits = async (key: string) => (await getProgressStore()?.hit(`submit-upload:${key}`, HAND_IN_LIMITS.windowSec).catch(() => 0)) ?? 0;
        const wait = handInThrottle({ network: await hits(clientIp(request, clientAddress)), student: ID_RE.test(studentId) ? await hits(`${file.id}:${studentId}`) : 0 });
        if (wait) throw new Error(wait);
        return { allowedContentTypes: mimesFor(file.accept_types), maximumSizeInBytes: maxBytes(file), addRandomSuffix: true };
      },
    });
    return json(result);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Upload failed.' }, 400);
  }
};
