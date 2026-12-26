/**
 * Endless animations (blinking cursors, glowing dots, demos that loop) stop while they are off the screen. The browser
 * goes on calculating them otherwise: one blinking cursor far down a lab kept a slow phone 60 % busy all the time.
 * The element gets `data-away`; the rule that pauses it is in global.css.
 */
const watched = new WeakSet<Element>();
let io: IntersectionObserver | null = null;

function watch(el: Element) {
  if (watched.has(el) || !io) return;
  watched.add(el);
  io.observe(el);
}

export function wireCalm() {
  if (typeof IntersectionObserver === 'undefined' || typeof document.getAnimations !== 'function') return;
  if (!io) {
    io = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) target.toggleAttribute('data-away', !isIntersecting);
    }, { rootMargin: '100px' });
    // demos start their loop later, when they come into view or when a button is pressed
    document.addEventListener('animationstart', (e) => {
      const el = e.target;
      if (!(el instanceof Element) || watched.has(el)) return;
      if (getComputedStyle(el, e.pseudoElement || null).animationIterationCount.includes('infinite')) watch(el);
    });
  }
  for (const a of document.getAnimations()) {
    const fx = a.effect;
    if (fx instanceof KeyframeEffect && fx.target && fx.getTiming().iterations === Infinity) watch(fx.target);
  }
}
