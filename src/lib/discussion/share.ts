/**
 * Private share links for one group's discussion analysis (AI report, analysis, tapes, podcast script).
 * Each group has its own random key, so a link opens that group only; admins create, replace or switch it off.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { discussionKey, type Store } from './server.ts';

export type ShareLink = { token: string; at: string; by: string };
export type ShareLinks = Record<string, ShareLink>;

export const shareKey = (module: string) => `${discussionKey(module)}:shares`;
export const newShareToken = () => randomBytes(24).toString('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** true when `token` is the current share key of that group */
export async function shareAllowed(store: Store, module: string, group: number, token: string | null): Promise<boolean> {
  if (!token) return false;
  const links = (await store.getGroupData<ShareLinks>(shareKey(module))) ?? {};
  const link = links[String(group)];
  return Boolean(link?.token && same(token, link.token));
}

export const shareUrl = (origin: string, module: string, group: number, token: string) =>
  `${origin}/discussion-report?module=${encodeURIComponent(module)}&group=${group}&key=${encodeURIComponent(token)}`;
