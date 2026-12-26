/**
 * The drawn charts of /admin/stats (SVG). Every mark carries its numbers in data-tip ("title\nline\nline"), shown on
 * hover, tap or keyboard focus by wireTips(); each chart also has a table on the page.
 */
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number> = {}, text?: string) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
};
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** a column with 4px rounded top corners, standing on the baseline */
const column = (x: number, y: number, w: number, h: number) => {
  const r = Math.min(4, w / 2, h);
  return h <= 0 ? '' : `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};
/** a top value that splits into four whole-number steps (0, 1, 2, 3, 4 · 0, 2, 4, 6, 8 · …) */
const niceMax = (v: number) => {
  const raw = Math.max(1, v / 4);
  const p = 10 ** Math.floor(Math.log10(raw));
  return 4 * [1, 2, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= raw)!;
};

export type Bars = {
  cats: string[]; series: { color: string; values: number[] }[]; tip: (i: number) => string; axis: { x: string; y: string };
  /** widest column in px */ thick?: number;
  /** a histogram: names of the borders between the columns (one more than columns) instead of a name under each */ edges?: string[];
  /** a dashed line at a point of the x axis (0–1 of its width) with its name and number */ mark?: { at: number; label: string };
};
/** Columns, one or two series side by side. */
export function bars(box: HTMLElement, { cats, series, tip, axis, thick = 24, edges, mark }: Bars) {
  const W = Math.max(280, box.clientWidth), H = 236, L = 46, B = 48, T = mark ? 26 : 10;
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': `${axis.y} by ${axis.x}` });
  for (let k = 0; k <= 4; k++) {
    const y = T + ((H - T - B) * k) / 4;
    root.append(svg('line', { x1: L, x2: W, y1: y, y2: y, class: k === 4 ? 'base' : 'grid' }), svg('text', { x: L - 8, y: y + 4, 'text-anchor': 'end', class: 'ax' }, String(Math.round(max - (max * k) / 4))));
  }
  const midY = T + (H - T - B) / 2;
  root.append(
    svg('text', { x: 11, y: midY, 'text-anchor': 'middle', class: 'at', transform: `rotate(-90 11 ${midY})` }, axis.y),
    svg('text', { x: L + (W - L) / 2, y: H - 4, 'text-anchor': 'middle', class: 'at' }, axis.x));
  const slot = (W - L) / cats.length;
  const bw = Math.min(thick, Math.max(4, (slot * 0.84 - 2 * (series.length - 1)) / series.length));
  const every = Math.ceil(cats.length / Math.max(1, Math.floor((W - L) / 46)));
  cats.forEach((c, i) => {
    const g = svg('g', { 'data-tip': tip(i), tabindex: 0, role: 'img', 'aria-label': tip(i).replaceAll('\n', '. ') });
    const x0 = L + slot * i + (slot - bw * series.length - 2 * (series.length - 1)) / 2;
    g.append(svg('rect', { x: L + slot * i, y: T, width: slot, height: H - T - B, fill: 'transparent' }));
    series.forEach((s, j) => {
      const h = ((H - T - B) * s.values[i]) / max;
      const d = column(x0 + j * (bw + 2), H - B - h, bw, h);
      if (d) g.append(svg('path', { d, fill: s.color }));
    });
    root.append(g);
    if (!edges && i % every === 0) root.append(svg('text', { x: L + slot * i + slot / 2, y: H - B + 17, 'text-anchor': 'middle', class: 'ax' }, c));
  });
  edges?.forEach((name, i) => i % 2 === 0 && root.append(svg('text', { x: L + slot * i, y: H - B + 17, 'text-anchor': i === edges.length - 1 ? 'end' : 'middle', class: 'ax' }, name)));
  if (mark) {
    const x = L + (W - L) * Math.min(1, Math.max(0, mark.at));
    const left = x + 6 + mark.label.length * 7 > W;
    root.append(svg('line', { x1: x, x2: x, y1: T - 8, y2: H - B, class: 'mark' }),
      // about 7px a letter: the label goes left of the line when it would run out of the chart
      svg('text', { x: x + (left ? -6 : 6), y: T - 12, 'text-anchor': left ? 'end' : 'start', class: 'vl' }, mark.label));
  }
  box.replaceChildren(root);
}

/** Weekday × hour in one blue ramp, light to dark, with its scale under it. */
export function heat(box: HTMLElement, grid: number[][]) {
  const used = grid.flatMap((r) => r.map((n, h) => (n ? h : -1))).filter((h) => h >= 0);
  const from = Math.min(8, ...used), to = Math.max(20, ...used);
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const max = Math.max(1, ...grid.flat());
  const steps = [1, 2, 3, 4, 5, 6].map((k) => `var(--h${k})`);
  const two = (n: number) => String(n).padStart(2, '0');
  const W = Math.max(300, box.clientWidth), L = 40, T = 4, B = 44;
  const cw = (W - L) / hours.length, ch = Math.min(30, Math.max(18, cw * 0.8)), H = T + 7 * ch + B;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Checks by weekday and hour, Cairo time. The table below has every number.' });
  grid.forEach((row, d) => {
    root.append(svg('text', { x: L - 8, y: T + d * ch + ch / 2 + 4, 'text-anchor': 'end', class: 'ax' }, DAYS[d]));
    hours.forEach((hr, i) => root.append(svg('rect', {
      x: L + i * cw + 1, y: T + d * ch + 1, width: Math.max(1, cw - 2), height: ch - 2, rx: 3,
      fill: row[hr] ? steps[Math.min(5, Math.floor((row[hr] / max) * 6))] : 'var(--track)',
      'data-tip': `${DAYS[d]} ${two(hr)}:00–${two(hr)}:59\n${row[hr]} ${row[hr] === 1 ? 'Check' : 'Checks'}`,
    })));
  });
  const every = cw < 26 ? 3 : cw < 40 ? 2 : 1;
  hours.forEach((hr, i) => i % every === 0 && root.append(svg('text', { x: L + i * cw + cw / 2, y: T + 7 * ch + 16, 'text-anchor': 'middle', class: 'ax' }, two(hr))));
  root.append(svg('text', { x: L + (W - L) / 2, y: H - 4, 'text-anchor': 'middle', class: 'at' }, 'Hour of the day (Cairo time)'));
  const scale = document.createElement('p');
  scale.className = 'st-scale';
  const swatch = (color: string) => Object.assign(document.createElement('i'), { style: `background:${color}` });
  scale.append('1 Check', ...steps.map(swatch), `${max} Checks in an hour`);
  box.replaceChildren(root, scale);
}

/** One tooltip for every mark with data-tip: hover, tap or focus. The first line is the title. */
export function wireTips(root: HTMLElement, tipBox: HTMLElement) {
  const show = (mark: Element | null, x = 0, y = 0) => {
    root.querySelectorAll('.hot').forEach((m) => m.classList.remove('hot'));
    root.querySelectorAll('.hovering').forEach((c) => c.classList.remove('hovering'));
    tipBox.hidden = !mark;
    if (!mark) return;
    mark.classList.add('hot');
    mark.closest('.st-chart')?.classList.add('hovering');
    const [title, ...lines] = mark.getAttribute('data-tip')!.split('\n');
    const b = document.createElement('b');
    b.textContent = title;
    tipBox.replaceChildren(b, ...lines.map((text) => Object.assign(document.createElement('span'), { textContent: text })));
    const w = tipBox.offsetWidth, h = tipBox.offsetHeight;
    tipBox.style.left = `${Math.min(innerWidth - w - 8, Math.max(8, x + 14))}px`;
    tipBox.style.top = `${y - h - 12 < 8 ? y + 18 : y - h - 12}px`;
  };
  const markOf = (e: Event) => (e.target as Element).closest?.('[data-tip]') ?? null;
  root.addEventListener('pointermove', (e) => show(markOf(e), e.clientX, e.clientY));
  root.addEventListener('pointerleave', () => show(null));
  root.addEventListener('focusin', (e) => {
    const m = markOf(e);
    if (m) { const r = m.getBoundingClientRect(); show(m, r.left + r.width / 2, r.top); }
  });
  root.addEventListener('focusout', () => show(null));
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') show(null); });
}
