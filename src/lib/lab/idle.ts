/** After this long without a click, a key or a scroll, a lab asks "Are you still working?" and stops counting time. */
export const SLEEP_MS = 30 * 60_000;

export function createIdle(limit = SLEEP_MS, start = Date.now()) {
  let last = start;
  let asleep = false;
  /** pauses when the limit has passed; true only at that moment, so the question is asked once */
  const check = (now = Date.now()) => {
    if (asleep || now - last < limit) return false;
    asleep = true;
    return true;
  };
  return {
    get asleep() { return asleep; },
    check,
    /** Something happened on the page. Returns true when it came too late (a computer that slept): the lab is paused. */
    touch(now = Date.now()) {
      if (check(now)) return true;
      if (!asleep) last = now;
      return false;
    },
    /** "Continue" */
    wake(now = Date.now()) {
      asleep = false;
      last = now;
    },
  };
}

/** The lab on this page. While it is paused nothing is counted or reported (tracker.ts, scripts/progress.ts). */
export const idle = createIdle();
