/**
 * Runs `fn` once for each element, when it comes close to the screen. Long lab pages have dozens of demos and code
 * boxes: measuring all of them while the page opens froze slow phones for seconds.
 */
export function whenNear<T extends Element>(elements: Iterable<T>, fn: (el: T) => void, margin = 900) {
  if (typeof IntersectionObserver === 'undefined') { for (const el of elements) fn(el); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); fn(e.target as T); }
  }, { rootMargin: `${margin}px 0px` });
  for (const el of elements) io.observe(el);
}
