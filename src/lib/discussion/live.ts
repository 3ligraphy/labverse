/**
 * Realtime for a discussion: every saved change to a group bumps its "pulse" (a tiny row in the group data store),
 * and open WebSocket connections (src/pages/api/discussion-live.ts) tell their page to reload at once.
 *
 * A TA laptop and the students' screen may be connected to different function instances, so the pulse lives in the
 * database, not in memory: each watcher checks it twice a second. A change made on the same instance is pushed
 * immediately through an in-process event as well.
 */
import { EventEmitter } from 'node:events';
import { discussionKey, type Store } from './server';

const bus = new EventEmitter();
bus.setMaxListeners(0);

export const pulseKey = (module: string, group: number) => `${discussionKey(module)}:pulse:${group}`;

/** Marks the group as changed: watchers on this instance hear it now, others within half a second. */
export async function pulse(store: Store, module: string, group: number) {
  if (!Number.isInteger(group) || group <= 0) return;
  const key = pulseKey(module, group);
  const value = `${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  bus.emit(key, value);
  await store.setGroupData(key, value).catch((e) => console.warn('[discussion] could not save the live pulse', e));
}

/** Calls `onChange` whenever the group changes, until the returned function is called. */
export function watch(store: Store, module: string, group: number, onChange: () => void, everyMs = 500) {
  const key = pulseKey(module, group);
  let last: string | null | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const seen = (value: string | null) => {
    if (stopped || value === last) return;
    const first = last === undefined;
    last = value;
    if (!first) onChange();
  };
  const local = (value: string) => seen(value);
  bus.on(key, local);
  const check = async () => {
    if (stopped) return;
    try { seen(await store.getGroupData<string>(key)); } catch { /* a slow read: try again next tick */ }
    if (!stopped) timer = setTimeout(check, everyMs);
  };
  void check();
  return () => { stopped = true; clearTimeout(timer); bus.off(key, local); };
}
