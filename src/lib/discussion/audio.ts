/**
 * Discussion recordings: the bytes go to Vercel Blob, the group-data row keeps only metadata (mime, url, pathname,
 * snr, prints, speaker, transcript, voice). Rows written before this (base64 inline) keep working everywhere.
 * Without a Blob token (a laptop) the bytes stay inline as before.
 */
import { del, put } from '@vercel/blob';
import { blobFolder, blobToken } from '@/lib/project-files/server';
import { audioBlobs, audioPath, type AudioRow } from './core';

/** The token for recordings: their own store on the Pro team (no 1 GB cap), else the site's store. */
const audioToken = () => process.env.AUDIO_BLOB_READ_WRITE_TOKEN || blobToken();

/** Saves a new clip's bytes: Blob when connected (url, pathname), else inline base64. */
export async function storeAudio(module: string, group: number, clipId: string, mime: string, bytes: Uint8Array): Promise<Pick<AudioRow, 'url' | 'pathname' | 'base64'>> {
  // recordings have a Blob store of their own on the Pro team (AUDIO_BLOB_READ_WRITE_TOKEN); else the site's store
  const token = audioToken();
  if (!token) return { base64: Buffer.from(bytes).toString('base64') };
  try {
    // the store is public: the random suffix keeps the address unguessable (playback still goes through the API)
    const blob = await put(audioPath(blobFolder(), module, group, clipId, mime), Buffer.from(bytes), { access: 'public', contentType: mime, token, addRandomSuffix: true });
    return { url: blob.url, pathname: blob.pathname };
  } catch (error) {
    // a full or unreachable store must never lose a live recording: keep the bytes inline, as before Blob
    console.error('[discussion] Blob upload failed, keeping the recording inline', error);
    return { base64: Buffer.from(bytes).toString('base64') };
  }
}

/** The clip's bytes, from the row (old rows) or Blob; null when they cannot be read. */
export async function audioBytes(row: Pick<AudioRow, 'base64' | 'url'>): Promise<Uint8Array<ArrayBuffer> | null> {
  if (row.base64) return Uint8Array.from(Buffer.from(row.base64, 'base64'));
  if (!row.url) return null;
  const res = await fetch(row.url).catch(() => null);
  return res?.ok ? new Uint8Array(await res.arrayBuffer()) : null;
}

/** Deletes the Blob files of recording rows; failures are logged, not thrown. */
export async function deleteAudio(rows: readonly (Partial<AudioRow> | null | undefined)[]) {
  const urls = audioBlobs(rows).map((b) => b.url);
  const token = audioToken();
  if (!urls.length || !token) return;
  for (let i = 0; i < urls.length; i += 500) {
    await del(urls.slice(i, i + 500), { token }).catch((e) => console.error('[discussion] could not delete recordings', e));
  }
}
