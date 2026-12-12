import { unzipSync, strFromU8 } from 'fflate';
import { isBlobUrl, type Entry } from '@/lib/project-files/core';
import { readLocal } from '@/lib/project-files/server';

const maxZip = 15 * 1024 * 1024;
const codePath = /\.(?:tsx?|jsx?|swift|kt|kts|java|dart|py|cs|vue|svelte|sql)$/i;
const generated = /(?:^|\/)(?:node_modules|vendor|build|dist|\.git|\.gradle|Pods)\//i;

export async function submissionCode(entry: Entry) {
  if (!/\.zip$/i.test(entry.pathname) || entry.size > maxZip) return [];
  try {
    let bytes: Uint8Array | undefined;
    if (entry.pathname.startsWith('local/')) {
      bytes = (await readLocal(entry.pathname.slice(6)))?.bytes;
    } else if (isBlobUrl(entry.url, ['zip'])) {
      const response = await fetch(entry.url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (response.ok && response.body) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxZip) { await reader.cancel(); return []; }
          chunks.push(value);
        }
        bytes = Buffer.concat(chunks, size);
      }
    }
    if (!bytes?.length || bytes.byteLength > maxZip) return [];
    let budget = 128 * 1024;
    let count = 0;
    let excerpts = 14000;
    const files = unzipSync(bytes, { filter(file) {
      if (count >= 14 || file.originalSize > 20000 || file.originalSize > budget || generated.test(file.name) || !codePath.test(file.name)) return false;
      count++;
      budget -= file.originalSize;
      return true;
    } });
    return Object.entries(files).flatMap(([path, contents]) => {
      if (excerpts <= 0) return [];
      const code = strFromU8(contents).slice(0, Math.min(excerpts, 2400));
      excerpts -= code.length;
      return [{ path, excerpt: code }];
    });
  } catch {
    return [];
  }
}
