/**
 * POST /api/discussion-upload — issues short-lived Vercel Blob tokens so a discussion admin or TA can upload a
 * group's submission straight from the browser to Blob (@vercel/blob/client `upload`, multipart). The file never
 * passes through a function, so it has no size cap. The discussion API then records and analyses it.
 */
import type { APIRoute } from 'astro';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { access } from '@/lib/accounts/access';
import { json } from '@/lib/progress/server';
import { blobToken } from '@/lib/project-files/server';
import { moduleSlug } from '@/lib/discussion/core';
import { discussionRole } from '@/lib/discussion/server';
import { uploadFolder } from '@/lib/discussion/uploads';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  if (!blobToken()) return json({ error: 'Vercel Blob is not connected.' }, 503);
  const a = await access(cookies);
  try {
    const body = (await request.json()) as HandleUploadBody;
    const result = await handleUpload({
      body,
      request,
      token: blobToken(),
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const { module, group } = JSON.parse(clientPayload ?? '{}') as { module?: string; group?: number };
        if (!module || !moduleSlug(module) || !Number.isInteger(group) || !discussionRole(a, module)) throw new Error('Staff sign-in required.');
        if (!pathname.startsWith(`${uploadFolder(module, group!)}/`) || pathname.includes('..')) throw new Error('Invalid file path.');
        // no maximumSizeInBytes: a whole project (with assets) can be uploaded
        return { addRandomSuffix: true };
      },
    });
    return json(result);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Upload failed.' }, 400);
  }
};
