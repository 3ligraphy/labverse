/** Remembers the lab on screen, and shows "Continue where you left off" wherever a page has room for it (ResumeLink.astro). */
import { RESUME_KEY, parseResume, resumeText } from '@/lib/lab/resume';

const read = () => { try { return localStorage.getItem(RESUME_KEY); } catch { return null; } };
let stop: (() => void) | null = null;

/** On a lab page: saves the lab, and the part being read as the student scrolls. */
function remember() {
  stop?.();
  stop = null;
  const lab = document.querySelector<HTMLElement>('[data-resume-lab]');
  if (!lab || new URLSearchParams(location.search).has('preview')) return;
  const href = location.pathname.replace(/\/$/, '');
  const parts = [...document.querySelectorAll<HTMLElement>('[id^="part-"]')].filter((p) => /^part-\d+$/.test(p.id));
  const save = (part?: string) => {
    const entry = { href, module: lab.dataset.resumeModule, title: lab.dataset.resumeLab, part, of: parts.length, at: Date.now() };
    try { localStorage.setItem(RESUME_KEY, JSON.stringify(entry)); } catch { /* storage off: nothing to continue */ }
  };
  // opened again at the top: the part it was left at stays until the student reads on
  const before = parseResume(read());
  save(before?.href.split('#')[0] === href ? before.part : undefined);
  let timer = 0;
  const onScroll = () => {
    if (timer) return;
    timer = window.setTimeout(() => {
      timer = 0;
      const line = innerHeight * 0.35;
      const here = parts.filter((p) => p.getBoundingClientRect().top < line).pop();
      if (here) save(here.id.slice('part-'.length));
    }, 600);
  };
  addEventListener('scroll', onScroll, { passive: true });
  stop = () => { removeEventListener('scroll', onScroll); clearTimeout(timer); };
}

function offer() {
  const saved = parseResume(read());
  document.querySelectorAll<HTMLAnchorElement>('[data-resume-link]').forEach((a) => {
    const only = a.dataset.resumeOnly;
    if (!saved || (only && saved.module !== only)) return;
    a.href = saved.href;
    a.querySelector('[data-resume-title]')!.textContent = saved.title;
    a.querySelector('[data-resume-where]')!.textContent = [only ? '' : saved.module, resumeText(saved)].filter(Boolean).join(' · ');
    a.hidden = false;
  });
}

export function initResume() {
  remember();
  offer();
}
