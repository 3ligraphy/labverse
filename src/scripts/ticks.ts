/** Tick lists written as "- [ ] text": a student ticks them, and this browser remembers it for each page. */
const keyOf = (path: string) => `lv:ticks:${path.replace(/\/$/, '')}`;

export function wireTicks(root: ParentNode = document, path = location.pathname) {
  const boxes = [...root.querySelectorAll<HTMLInputElement>('.task-list-item input[type="checkbox"]')];
  if (!boxes.length) return;
  // the words are the key: a step added later does not move the ticks to other lines
  const name = (box: HTMLInputElement) => (box.closest('label')?.textContent ?? '').trim().slice(0, 80);
  let done: string[] = [];
  try { const saved = JSON.parse(localStorage.getItem(keyOf(path)) ?? '[]'); if (Array.isArray(saved)) done = saved.filter((x) => typeof x === 'string'); } catch { /* nothing saved, or storage is off */ }
  for (const box of boxes) {
    box.disabled = false;
    if (done.includes(name(box))) box.checked = true;
    box.addEventListener('change', () => {
      done = boxes.filter((b) => b.checked).map(name);
      try { localStorage.setItem(keyOf(path), JSON.stringify(done)); } catch { /* storage off: the tick lasts until the page is closed */ }
    });
  }
}
