/**
 * Collects things that arrive one by one and hands them over together: `quiet` ms after the last one, and at the
 * latest `most` ms after the first. The editor uses it for the type files of packages. Every hand-over makes the type
 * checker look at the whole project again; one per file (several hundred for a phone app) kept it busy for nothing.
 */
export function basket<T>(handOver: (items: T[]) => void, quiet = 300, most = 2000) {
  let items: T[] = [];
  let first = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    if (!items.length) return;
    const all = items;
    items = [];
    handOver(all);
  };
  return {
    add(item: T) {
      if (!items.length) first = Date.now();
      items.push(item);
      clearTimeout(timer);
      timer = setTimeout(flush, Math.max(0, Math.min(quiet, first + most - Date.now())));
    },
    flush,
  };
}
