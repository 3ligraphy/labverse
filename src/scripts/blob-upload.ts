/**
 * Uploads from the browser straight to Vercel Blob, with a reason a person can read when it fails. The library first asks
 * our endpoint for permission; when that says no ("This submission is closed.") the library throws its own words
 * ("Vercel Blob: Failed to retrieve the client token") and drops ours.
 */
import { upload } from '@vercel/blob/client';
import { OFFLINE, plain, safeFetch } from './net.ts';

type Options = Parameters<typeof upload>[2];

export async function uploadFile(pathname: string, file: Parameters<typeof upload>[1], options: Options): ReturnType<typeof upload> {
  try {
    return await upload(pathname, file, options);
  } catch (error) {
    throw new Error(await whyNotUploaded(error, pathname, options));
  }
}

/** Why an upload failed, in words. A refused permission is asked for once more, to read our endpoint's reason. */
export async function whyNotUploaded(error: unknown, pathname: string, options: Pick<Options, 'handleUploadUrl' | 'clientPayload' | 'multipart'>): Promise<string> {
  const words = plain(error, '').replace(/^Vercel Blob:\s*/, '');
  if (words === OFFLINE) return OFFLINE;
  if (/client token/i.test(words) && !/expired/i.test(words)) {
    const res = await safeFetch(options.handleUploadUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'blob.generate-client-token', payload: { pathname, clientPayload: options.clientPayload ?? null, multipart: Boolean(options.multipart) } }),
    });
    if (res.ok) return 'The upload did not start. Try again.';
    return (await res.json().catch(() => null))?.error ?? 'The site did not accept the upload. Try again.';
  }
  if (/expired/i.test(words)) return 'The upload took too long. Try again.';
  return words ? `The file was not uploaded: ${words}` : 'The file was not uploaded. Try again.';
}
