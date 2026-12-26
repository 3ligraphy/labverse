/**
 * Sends progress events to the server (POST /api/lab/progress) for the instructor's /admin view.
 * If the network drops (campus Wi-Fi…), events wait in localStorage and are re-sent later.
 */
import { idle } from '../../lib/lab/idle.ts';
import { deviceId, getStudent, storage } from './store.ts';

export type LabEvent = {
  lab: string;
  event: 'start' | 'check' | 'hint';
  exercise?: string;
  result?: 'pass' | 'partial' | 'fail';
  score?: number;
};

type Queued = LabEvent & { name: string; studentId: string; deviceId: string; group: string; sessionId: string; at: number };

const QUEUE = 'lab:queue';

function readQueue(): Queued[] {
  try {
    return JSON.parse(storage.get(QUEUE) ?? '[]');
  } catch {
    return [];
  }
}

function writeQueue(q: Queued[]) {
  storage.set(QUEUE, JSON.stringify(q.slice(-200)));
}

async function post(item: Queued): Promise<boolean> {
  try {
    const res = await fetch('/api/lab/progress', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(item),
      keepalive: true,
    });
    // 4xx means the event itself is bad (don't retry it forever); 5xx / network → retry later
    return res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429);
  } catch {
    return false;
  }
}

let flushing = false;
export async function flushQueue() {
  if (flushing) return;
  flushing = true;
  try {
    let q = readQueue();
    while (q.length) {
      if (!(await post(q[0]))) break;
      q = readQueue().slice(1);
      writeQueue(q);
    }
  } finally {
    flushing = false;
  }
}

export function track(event: LabEvent) {
  const student = getStudent();
  if (!student) return; // not signed in: nothing to report yet
  const item: Queued = { ...event, name: student.name, studentId: student.id, deviceId: deviceId(), group: student.group, sessionId: student.sessionId, at: Date.now() };
  writeQueue([...readQueue(), item]);
  void flushQueue();
}

let started = false;
let activeLab = '';
let heartbeat: number | undefined;
export function startTracker(lab: string) {
  activeLab = lab;
  if (started) return;
  started = true;
  window.addEventListener('online', () => void flushQueue());
  setInterval(() => void flushQueue(), 30_000);
  const seen = () => {
    if (document.visibilityState === 'visible' && !idle.asleep && activeLab && getStudent()) track({ lab: activeLab, event: 'start' });
  };
  heartbeat = window.setInterval(seen, 300_000); // "still here" every 5 min (was 45 s); visibility changes still report at once
  document.addEventListener('visibilitychange', seen);
  window.addEventListener('lab:student', seen);
  window.addEventListener('lab:wake', seen); // "Continue" after a pause (StillWorking.astro)
  seen();
  void flushQueue();
}
