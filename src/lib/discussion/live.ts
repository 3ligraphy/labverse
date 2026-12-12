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

/**
 * One database poll per group per function instance, shared by every connection watching it (the database has a
 * connection limit: a poll per socket twice a second exhausted it). Changes made on this instance arrive at once
 * through the bus; changes made elsewhere within POLL_MS.
 */
const POLL_MS = 3000;
type Poller = { listeners: Set<(v: string | null) => void>; last: string | null | undefined; timer?: ReturnType<typeof setTimeout> };
const pollers = new Map<string, Poller>();

/** Calls `onChange` whenever the group changes, until the returned function is called. */
export function watch(store: Store, module: string, group: number, onChange: () => void, _everyMs = POLL_MS) {
  const key = pulseKey(module, group);
  let last: string | null | undefined;
  const seen = (value: string | null) => {
    if (value === last) return;
    const first = last === undefined;
    last = value;
    if (!first) onChange();
  };
  const local = (value: string) => seen(value);
  bus.on(key, local);
  let poller = pollers.get(key);
  if (!poller) {
    const p: Poller = { listeners: new Set(), last: undefined };
    poller = p;
    pollers.set(key, p);
    const check = async () => {
      if (!p.listeners.size) return;
      try {
        const v = await store.getGroupData<string>(key);
        p.last = v;
        for (const l of p.listeners) l(v);
      } catch { /* busy database: try again next tick */ }
      if (p.listeners.size) p.timer = setTimeout(check, POLL_MS);
    };
    p.listeners.add(seen);
    void check();
  } else {
    poller.listeners.add(seen);
    if (poller.last !== undefined) seen(poller.last);
  }
  const mine = poller;
  return () => {
    bus.off(key, local);
    mine.listeners.delete(seen);
    if (!mine.listeners.size) { clearTimeout(mine.timer); pollers.delete(key); }
  };
}
