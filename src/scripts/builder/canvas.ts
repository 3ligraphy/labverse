/**
 * Node builder — an n8n-style canvas for modules and labs (/admin/builder).
 *   Palette: drag a node onto the canvas, or click it to add after the selected node (auto-connected,
 *            inserted between it and its next node).
 *   Canvas:  drag nodes; drag from a node's right port to another node to connect them (a chain: one way
 *            in, one way out; connecting replaces the old link); hover a link and click × to cut it;
 *            drag the background to pan; wheel to zoom; Fit / Auto-layout in the toolbar.
 *   Nodes:   the number on a node is its place in the lab/module (following the links from the root);
 *            unconnected nodes are drafts and are not shown to students.
 *   Keys:    Delete removes the selection · Ctrl+D duplicates · Ctrl+S saves · Esc deselects.
 * Phones:  an app layout (Canvas.astro): a Steps list (tap to edit, ↑/↓ to reorder, + between steps to insert,
 *          drafts added back with one tap) or the canvas (pinch to zoom, tap a node to edit), a bottom tab bar,
 *          and the palette, inspector and tools as bottom sheets.
 * The flow is saved as JSON through the admin API and validated again on the server (lib/platform/core).
 */
import { ANY_FACULTY, type Faculty } from '@/lib/accounts/core';
import { nodeDefs, orderFlow, parseChecks, parseQuizOptions, safeUrl, videoEmbed, type Field, type Flow, type FlowKind, type FlowNode, type NodeDef } from '@/lib/platform/core';
import { guardUnsaved } from '@/scripts/unsaved';
import { safeFetch } from '@/scripts/net';

export type CanvasConfig = {
  kind: FlowKind;
  flow: Flow;
  saveUrl: string;
  published: boolean;
  previewHref: string;
  /** module canvas: the module's labs, for lab nodes */
  module?: string;
  labs?: { slug: string; title: string; published: boolean }[];
  /** Valid catalogue choices for module audience fields (faculty: a select; specializations: that faculty's). */
  audienceOptions?: { years: string[]; specializations: string[]; faculties?: Faculty[] };
  /** lab canvas: the components the admin allows in this module (missing = every one). Existing nodes stay editable. */
  allowed?: string[];
  /** module canvas, for the catalogue admin: where the module's canvas components are chosen */
  componentsHref?: string;
};

const GRID = 20;
const NODE_W = 220;
const snap = (v: number) => Math.round(v / GRID) * GRID;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const uid = () => Math.random().toString(36).slice(2, 10);
const excerpt = (s: string, n = 90) => {
  const t = s.replace(/[#*_`>\[\]]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function mountCanvas(root: HTMLElement, cfg: CanvasConfig) {
  const defs = nodeDefs(cfg.kind);
  const flow: Flow = structuredClone(cfg.flow);
  const view = { x: 40, y: 40, k: 1 };
  let selected: string | null = null;
  let dirty = false;
  let published = cfg.published;
  const labs = new Map((cfg.labs ?? []).map((l) => [l.slug, l]));
  const allowed = cfg.kind === 'lab' && cfg.allowed ? new Set(cfg.allowed) : null;
  /** builders may add (and duplicate) only the components the admin allows for this module */
  const canAdd = (type: string) => !allowed || allowed.has(type);

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const stage = $('[data-cv-stage]');
  const world = $('[data-cv-world]');
  const svg = root.querySelector<SVGSVGElement>('[data-cv-edges]')!;
  const inspector = $('[data-cv-inspector]');
  const status = $('[data-cv-status]');
  const warningsBox = $('[data-cv-warnings]');
  const publishBtn = $<HTMLButtonElement>('[data-cv-publish]');
  const zoomLabel = $('[data-cv-zoom]');
  const outline = $('[data-cv-outline]');
  const phone = matchMedia('(max-width: 900px)'); // the same number as in Canvas.astro
  /** Phone "+" between two steps: the new node goes after this one. */
  let insertAfter: string | null = null;

  /** Smallest zoom of the first view: below it the words on the nodes cannot be read. */
  const READABLE = 0.7;

  /* ------------------------------------------------------------ helpers */

  const nodeById = (id: string) => flow.nodes.find((n) => n.id === id);
  const isRoot = (n: FlowNode) => Boolean(defs[n.type]?.root);
  const outOf = (id: string) => flow.edges.find((e) => e.from === id);
  const intoOf = (id: string) => flow.edges.find((e) => e.to === id);
  const title = (n: FlowNode): string => {
    if (n.type === 'lab') return labs.get(n.data.slug)?.title ?? (n.data.slug ? `Missing lab “${n.data.slug}”` : 'Unlinked lab');
    return n.data.title || n.data.code || defs[n.type].label;
  };
  const summary = (n: FlowNode): string => {
    const d = n.data;
    switch (n.type) {
      case 'start': return [d.difficulty, d.estimatedTime].filter(Boolean).join(' · ');
      case 'module': return [d.code, d.term].filter(Boolean).join(' · ');
      case 'part': case 'task': return [d.time, excerpt(d.body ?? '', 70)].filter(Boolean).join(' · ');
      case 'text': case 'checkpoint': return excerpt(d.body ?? '');
      case 'callout': return `${d.tone} · ${excerpt(d.body ?? '', 70)}`;
      case 'code': return `${d.title || d.lang} · ${(d.code ?? '').split('\n').length} lines`;
      case 'terminal': return excerpt((d.lines ?? '').split('\n')[0] ?? '');
      case 'exercise': {
        const c = parseChecks(d.checks ?? '');
        return c.ok ? (c.value.length ? `${c.value.length} check${c.value.length === 1 ? '' : 's'} · graded` : 'no checks · live demo') : '⚠ checks need fixing';
      }
      case 'lab': { const l = labs.get(d.slug); return l ? (l.published ? 'published' : 'draft') + ` · /${d.slug}` : 'not found'; }
      case 'divider': return 'groups the labs after it';
      case 'image': {
        const src = safeUrl(d.src);
        if (!src) return '⚠ needs an https:// image URL';
        return (d.alt ?? '').trim() ? excerpt(d.caption || d.alt, 70) : `⚠ no alt text · ${new URL(src).hostname}`;
      }
      case 'video': {
        const embed = videoEmbed(d.url);
        return embed ? `${embed.includes('vimeo') ? 'Vimeo' : 'YouTube'}${d.title ? ` · ${excerpt(d.title, 60)}` : ''}` : '⚠ use a YouTube or Vimeo https link';
      }
      case 'link': { const url = safeUrl(d.url); return url ? `${new URL(url).hostname} · “${d.cta || 'Open'}”` : '⚠ needs an https:// link'; }
      case 'quiz': {
        const o = parseQuizOptions(d.options ?? '');
        const right = o.filter((x) => x.correct).length;
        return `${o.length < 2 || !right ? '⚠ ' : ''}${o.length} option${o.length === 1 ? '' : 's'} · ${right} correct`;
      }
      case 'prompt': return (d.prompt ?? '').trim() ? `${d.tool || 'ChatGPT'} · ${excerpt(d.prompt, 60)}` : '⚠ the prompt is empty';
      case 'browser': return [d.url, d.height, d.html ? `${d.html.split('\n').length} lines` : 'empty page'].filter(Boolean).join(' · ');
      case 'websandbox': return `live HTML/CSS · ${(d.starter ?? '').split('\n').length} starter lines`;
      case 'clickpath': { const steps = (d.steps ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean); return steps.length ? steps.join(' › ') : 'no steps yet (hidden)'; }
      default: return defs[n.type].hint;
    }
  };

  const setDirty = (v = true) => {
    dirty = v;
    status.textContent = v ? 'Unsaved changes' : 'All changes saved';
    status.dataset.state = v ? 'dirty' : 'saved';
    root.querySelector<HTMLElement>('[data-cv-save-m]')?.setAttribute('data-state', v ? 'dirty' : 'saved');
  };

  /** Module flows remain a chain on disk, but the editor treats each Week + following labs as one group. */
  const weekGroups = () => {
    if (cfg.kind !== 'module') return [] as { week: FlowNode; labs: FlowNode[] }[];
    const groups: { week: FlowNode; labs: FlowNode[] }[] = [];
    let current: { week: FlowNode; labs: FlowNode[] } | null = null;
    for (const n of orderFlow(flow, cfg.kind)) {
      if (n.type === 'divider') { current = { week: n, labs: [] }; groups.push(current); }
      else if (n.type === 'lab' && current) current.labs.push(n);
    }
    return groups;
  };

  const weekForNode = (id: string) => weekGroups().find((group) => group.week.id === id || group.labs.some((lab) => lab.id === id));

  function renderWeekGroups() {
    world.querySelectorAll('[data-week-group]').forEach((el) => el.remove());
    for (const group of weekGroups()) {
      const members = [group.week, ...group.labs];
      const minX = Math.min(...members.map((n) => n.x)) - 22;
      const minY = Math.min(...members.map((n) => n.y)) - 24;
      const maxX = Math.max(...members.map((n) => n.x)) + NODE_W + 22;
      const maxY = Math.max(...members.map((n) => n.y)) + 118;
      const box = document.createElement('div');
      box.className = 'cv-week-group';
      box.dataset.weekGroup = group.week.id;
      box.style.transform = `translate(${minX}px, ${minY}px)`;
      box.style.width = `${maxX - minX}px`;
      box.style.height = `${maxY - minY}px`;
      box.innerHTML = `<span>${esc(group.week.data.title || 'Week')}</span>`;
      world.insertBefore(box, svg.nextSibling);
    }
  }
  const applyView = () => {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    stage.style.backgroundPosition = `${view.x}px ${view.y}px`;
    stage.style.backgroundSize = `${GRID * view.k}px ${GRID * view.k}px`;
    zoomLabel.textContent = `${Math.round(view.k * 100)}%`;
  };
  const toWorld = (cx: number, cy: number) => {
    const r = stage.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
  };

  /* ------------------------------------------------------------- render */

  function renderNodes() {
    const order = orderFlow(flow, cfg.kind);
    const pos = new Map(order.map((n, i) => [n.id, i]));
    world.querySelectorAll('[data-node]').forEach((el) => { if (!nodeById((el as HTMLElement).dataset.node!)) el.remove(); });
    for (const n of flow.nodes) {
      const def = defs[n.type];
      let el = world.querySelector<HTMLElement>(`[data-node="${n.id}"]`);
      if (!el) {
        el = document.createElement('div');
        el.className = 'cv-node';
        el.dataset.node = n.id;
        world.append(el);
      }
      const i = pos.get(n.id);
      el.style.setProperty('--nc', n.type === 'module' && n.data.color ? n.data.color : def.color);
      el.style.transform = `translate(${n.x}px, ${n.y}px)`;
      el.classList.toggle('is-selected', selected === n.id);
      el.classList.toggle('is-draft', i === undefined);
      el.classList.toggle('is-root', Boolean(def.root));
      el.innerHTML = `
        ${def.root ? '' : '<span class="cv-port in" data-port="in" aria-hidden="true"></span>'}
        <div class="cv-node-head"><span class="cv-glyph">${esc(def.glyph)}</span><span class="cv-type">${esc(def.label)}</span>
          <span class="cv-order mono">${i === undefined ? 'draft' : def.root ? 'start' : `#${i}`}</span></div>
        <div class="cv-node-title">${esc(title(n))}</div>
        <div class="cv-node-sum">${esc(summary(n))}</div>
        ${def.terminal ? '' : `<span class="cv-port out" data-port="out" title="Drag to connect"></span>`}`;
    }
    renderWeekGroups();
    renderEdges();
    refreshWeekPicker();
    renderOutline();
  }

  /* --------------------------------------------------- phone: Steps list */

  /** The flow as a vertical list in reading order, then the drafts (not connected, not shown to students). */
  function renderOutline() {
    const order = orderFlow(flow, cfg.kind);
    const inChain = new Set(order.map((n) => n.id));
    const drafts = flow.nodes.filter((n) => !inChain.has(n.id));
    const lastMovable = order.length - 1 - (order.length > 1 && defs[order.at(-1)!.type].terminal ? 1 : 0);
    const counts = new Map<string, number>();
    for (const n of order) if (!isRoot(n)) counts.set(defs[n.type].label, (counts.get(defs[n.type].label) ?? 0) + 1);
    const card = (n: FlowNode, i: number | null) => {
      const def = defs[n.type];
      const color = n.type === 'module' && n.data.color ? n.data.color : def.color;
      const move = i === null || isRoot(n) || def.terminal ? '' : `<span class="cv-step-move">
          <button type="button" data-move="${esc(n.id)}" data-dir="-1" aria-label="Move up" ${i <= 1 ? 'disabled' : ''}>↑</button>
          <button type="button" data-move="${esc(n.id)}" data-dir="1" aria-label="Move down" ${i >= lastMovable ? 'disabled' : ''}>↓</button></span>`;
      return `<li class="cv-step ${n.type === 'divider' ? 'is-week' : ''} ${i === null ? 'cv-o-draft' : ''} ${selected === n.id ? 'is-selected' : ''}" data-step="${esc(n.id)}" style="--nc:${esc(color)}">
          <span class="cv-glyph">${esc(def.glyph)}</span>
          <span class="cv-step-main"><span class="cv-step-k">${esc(def.label)}${i === null ? '<i>draft</i>' : isRoot(n) ? '<i>start</i>' : `<i>#${i}</i>`}</span>
            <span class="cv-step-t">${esc(title(n))}</span>${summary(n) ? `<span class="cv-step-s">${esc(summary(n))}</span>` : ''}</span>
          ${i === null ? `<button type="button" class="cv-o-add" data-add-draft="${esc(n.id)}">Add to flow</button>` : move}
        </li>`;
    };
    const gap = (after: FlowNode) => defs[after.type].terminal ? ''
      : `<li class="cv-gap"><button type="button" data-insert-after="${esc(after.id)}" aria-label="Add a step after ${esc(title(after))}"><span>+</span>Add here</button></li>`;
    outline.innerHTML = `
      <div class="cv-o-sum">${[...counts].map(([label, n]) => `<span class="cv-o-pill"><b>${n}</b> ${esc(label.toLowerCase())}${n === 1 ? '' : 's'}</span>`).join('')}
        ${drafts.length ? `<span class="cv-o-pill warn"><b>${drafts.length}</b> draft${drafts.length === 1 ? '' : 's'}</span>` : ''}</div>
      <ol class="cv-steps">${order.map((n, i) => card(n, i) + gap(n)).join('')}</ol>
      ${order.length <= 1 ? '<p class="cv-o-empty">Nothing here yet. Tap ＋ to add the first step.</p>' : ''}
      ${drafts.length ? `<p class="cv-o-h">Drafts · not shown to students</p><ol class="cv-steps">${drafts.map((n) => card(n, null)).join('')}</ol>` : ''}`;
  }

  /** Puts the chain in a new order (one way in, one way out) and lays it out again. */
  function reorder(ids: string[]) {
    const inChain = new Set(ids);
    flow.edges = flow.edges.filter((e) => !inChain.has(e.from) && !inChain.has(e.to));
    for (let k = 0; k < ids.length - 1; k++) flow.edges.push({ from: ids[k], to: ids[k + 1] });
    relayout();
    renderNodes();
    setDirty();
  }
  function moveStep(id: string, dir: number) {
    const ids = orderFlow(flow, cfg.kind).map((n) => n.id);
    const i = ids.indexOf(id), j = i + dir;
    if (i < 1 || j < 1 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    if (ids.slice(0, -1).some((x) => defs[nodeById(x)!.type].terminal)) return; // an end node stays last
    reorder(ids);
  }
  /** A draft goes to the end of the flow (before an end node, if there is one). */
  function addDraft(id: string) {
    const ids = orderFlow(flow, cfg.kind).map((n) => n.id);
    const end = ids.length > 1 && defs[nodeById(ids.at(-1)!)!.type].terminal ? ids.pop()! : null;
    flow.edges = flow.edges.filter((e) => e.from !== id && e.to !== id);
    reorder([...ids, id, ...(end ? [end] : [])]);
  }
  /** The last node a new step can follow (the one before an end node). */
  const appendPoint = () => {
    const order = orderFlow(flow, cfg.kind);
    const last = order.at(-1);
    return last && defs[last.type].terminal && order.length > 1 ? order.at(-2)! : last ?? null;
  };

  /* ------------------------------------------------------ phone: sheets */

  let sheetOpenedAt = 0;
  const openSheet = (name: 'palette' | 'inspector' | 'more') => {
    root.dataset.sheet = name;
    sheetOpenedAt = Date.now();
    const sheet = root.querySelector<HTMLElement>(name === 'palette' ? '.cv-palette' : name === 'inspector' ? '.cv-inspector' : '.cv-more');
    if (sheet) { sheet.scrollTop = 0; sheet.style.transform = ''; }
  };
  const closeSheet = () => { root.dataset.sheet = ''; insertAfter = null; };
  function setMode(mode: 'outline' | 'canvas') {
    root.dataset.mode = mode;
    root.querySelectorAll<HTMLElement>('[data-cv-mode-btn]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cvModeBtn === mode)));
    if (mode === 'canvas') requestAnimationFrame(() => { renderEdges(); fit(READABLE); });
  }

  const portPos = (n: FlowNode, side: 'in' | 'out') => {
    const el = world.querySelector<HTMLElement>(`[data-node="${n.id}"]`);
    const h = el?.offsetHeight ?? 80;
    return { x: n.x + (side === 'out' ? NODE_W : 0), y: n.y + Math.min(34, h / 2) };
  };
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const dx = Math.max(60, Math.abs(b.x - a.x) / 2);
    return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
  };

  function renderEdges(temp?: { from: FlowNode; to: { x: number; y: number } }) {
    const parts: string[] = [];
    for (const e of flow.edges) {
      const a = nodeById(e.from), b = nodeById(e.to);
      if (!a || !b) continue;
      const p = portPos(a, 'out'), q = portPos(b, 'in');
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      parts.push(`<g class="cv-edge" data-edge="${esc(e.from)}">
        <path class="cv-edge-hit" d="${curve(p, q)}" /><path class="cv-edge-line" d="${curve(p, q)}" />
        <g class="cv-edge-cut" data-cut="${esc(e.from)}" transform="translate(${mx},${my})"><circle r="10" /><path d="M-3.5,-3.5 L3.5,3.5 M3.5,-3.5 L-3.5,3.5" /></g></g>`);
    }
    if (temp) parts.push(`<path class="cv-edge-line temp" d="${curve(portPos(temp.from, 'out'), temp.to)}" />`);
    svg.innerHTML = parts.join('');
  }

  /* ---------------------------------------------------------- inspector */

  /** the specializations a module may target: its faculty's, or every faculty's for “All faculties” */
  const specializationsFor = (faculty: string | undefined) => {
    const fac = cfg.audienceOptions?.faculties?.find((x) => x.slug === faculty);
    return fac ? fac.specializations : cfg.audienceOptions?.specializations;
  };

  function fieldInput(f: Field, value: string, data: Record<string, string> = {}): string {
    const id = `f-${f.key}`;
    const help = f.help ? `<small class="cv-help">${esc(f.help)}</small>` : '';
    const label = `<label for="${id}">${esc(f.label)}</label>`;
    const faculties = cfg.kind === 'module' ? cfg.audienceOptions?.faculties : undefined;
    if (f.key === 'faculty' && faculties?.length) {
      const opts = [...faculties.map((x) => ({ v: x.slug, t: x.name })), { v: ANY_FACULTY, t: 'All faculties' }];
      if (value && !opts.some((o) => o.v === value)) opts.push({ v: value, t: `${value} (not in the catalogue)` });
      return `${label}<select class="input" id="${id}" data-field="${f.key}">${opts.map((o) => `<option value="${esc(o.v)}" ${o.v === value ? 'selected' : ''}>${esc(o.t)}</option>`).join('')}</select>${help}`;
    }
    const audience = f.key === 'years' ? cfg.audienceOptions?.years : f.key === 'specializations' ? specializationsFor(data.faculty) : null;
    if (audience) {
      const selected = new Set(value.split(',').map((item) => item.trim()).filter(Boolean));
      return `${label}<div class="cv-choices">${audience.map((option) => `<label><input type="checkbox" data-field="${f.key}" value="${esc(option)}" ${selected.has(option) ? 'checked' : ''} /><span>${esc(option)}</span></label>`).join('')}</div>${help}`;
    }
    switch (f.kind) {
      case 'select': return `${label}<select class="input" id="${id}" data-field="${f.key}">${(f.options ?? []).map((o) => `<option ${o === value ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>${help}`;
      case 'number': return `${label}<input class="input" type="number" id="${id}" data-field="${f.key}" value="${esc(value)}" />${help}`;
      case 'color': return `${label}<span class="cv-color"><input type="color" id="${id}" data-field="${f.key}" value="${esc(value || '#7cb1ff')}" /><span class="mono">${esc(value)}</span></span>${help}`;
      case 'textarea': case 'lines': return `${label}<textarea class="input" rows="4" id="${id}" data-field="${f.key}" ${f.max ? `maxlength="${f.max}"` : ''}>${esc(value)}</textarea>${help}`;
      case 'markdown': return `${label}<textarea class="input" rows="7" id="${id}" data-field="${f.key}" ${f.max ? `maxlength="${f.max}"` : ''}>${esc(value)}</textarea><small class="cv-help">Markdown: **bold**, \`code\`, lists, tables, &gt; [!TIP] callouts, \`\`\`code blocks\`\`\`</small>`;
      case 'code': return `${label}<textarea class="input mono cv-code" rows="10" spellcheck="false" id="${id}" data-field="${f.key}" ${f.max ? `maxlength="${f.max}"` : ''}>${esc(value)}</textarea>${help}`;
      case 'checks': return `${label}<textarea class="input mono cv-code" rows="5" spellcheck="false" id="${id}" data-field="${f.key}">${esc(value)}</textarea>${help}<p class="cv-check-msg" data-check-msg></p>`;
      default: return `${label}<input class="input" id="${id}" data-field="${f.key}" value="${esc(value)}" ${f.max ? `maxlength="${f.max}"` : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} />${help}`;
    }
  }

  const sheetHead = (label: string) => `<div class="cv-sheet-head" data-cv-sheet-head><span class="cv-grab" aria-hidden="true"></span><b>${esc(label)}</b><button type="button" class="cv-x" data-cv-close aria-label="Close">✕</button></div>`;

  function renderInspector() {
    const n = selected ? nodeById(selected) : null;
    if (!n) {
      const order = orderFlow(flow, cfg.kind);
      inspector.innerHTML = `${sheetHead('Inspector')}<p class="cv-k mono">Inspector</p><h2>Nothing selected</h2>
        <p class="muted">Click a node to edit it. Drag from a node's right-hand port to another node to connect them.</p>
        <dl class="cv-stats"><div><dt>Nodes</dt><dd>${flow.nodes.length}</dd></div><div><dt>In order</dt><dd>${order.length}</dd></div><div><dt>Drafts</dt><dd>${flow.nodes.length - order.length}</dd></div></dl>`;
      return;
    }
    const def: NodeDef = defs[n.type];
    const fields = n.type === 'lab' ? [] : def.fields;
    const labInfo = n.type === 'lab' ? labs.get(n.data.slug) : null;
    inspector.innerHTML = `${sheetHead(`Edit ${def.label.toLowerCase()}`)}<p class="cv-k mono" style="--nc:${def.color}"><span class="cv-glyph">${esc(def.glyph)}</span> ${esc(def.label)} node</p>
      <h2>${esc(title(n))}</h2>
      ${n.type === 'lab' ? (labInfo
        ? `<p class="muted">/${esc(cfg.module ?? '')}/${esc(n.data.slug)} · ${labInfo.published ? 'published' : 'draft'}</p>
           <a class="btn btn-primary btn-sm" href="/admin/builder/${encodeURIComponent(cfg.module ?? '')}/${encodeURIComponent(n.data.slug)}" data-open-lab>Open lab canvas →</a>`
        : '<p class="muted">This node points at a lab that no longer exists. Delete it.</p>') : ''}
      <form class="cv-form" data-cv-form>${fields.map((f) => `<div class="cv-field">${fieldInput(f, n.data[f.key] ?? '', n.data)}</div>`).join('')}</form>
      ${canAdd(n.type) || def.root ? '' : '<p class="cv-help">The admin switched this component off for this module: this node still works and can be edited, but new ones cannot be added.</p>'}
      ${def.root ? '<p class="cv-help">This is the starting node. It cannot be deleted.</p>' : `
        <div class="cv-node-actions">${canAdd(n.type) ? '<button type="button" class="btn btn-ghost btn-sm" data-dup>Duplicate</button>' : ''}
        <button type="button" class="btn btn-ghost btn-sm cv-danger" data-del>Delete node</button></div>`}`;
    const checkMsg = inspector.querySelector<HTMLElement>('[data-check-msg]');
    const validateChecks = () => {
      if (!checkMsg) return;
      const r = parseChecks(n.data.checks ?? '');
      checkMsg.textContent = r.ok ? (r.value.length ? `✓ ${r.value.length} check${r.value.length === 1 ? '' : 's'} understood` : 'No checks: shown as an ungraded live demo.') : `⚠ ${r.error}`;
      checkMsg.dataset.ok = String(r.ok);
    };
    validateChecks();
    inspector.querySelector('[data-cv-form]')?.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (!t.dataset.field) return;
      n.data[t.dataset.field] = t.type === 'checkbox'
        ? [...inspector.querySelectorAll<HTMLInputElement>(`input[data-field="${t.dataset.field}"]:checked`)].map((input) => input.value).join(', ')
        : t.value;
      if (t.type === 'color') t.nextElementSibling!.textContent = t.value;
      if (t.dataset.field === 'faculty' && cfg.audienceOptions?.faculties?.length) {
        // only the new faculty's specializations stay chosen; the picker then offers just those
        const valid = new Set(specializationsFor(t.value) ?? []);
        n.data.specializations = (n.data.specializations ?? '').split(',').map((x) => x.trim()).filter((x) => x && valid.has(x)).join(', ');
        renderNodes();
        setDirty();
        renderInspector();
        inspector.querySelector<HTMLElement>('[data-field="faculty"]')?.focus();
        return;
      }
      inspector.querySelector('h2')!.textContent = title(n);
      validateChecks();
      renderNodes();
      setDirty();
    });
    inspector.querySelector('[data-del]')?.addEventListener('click', () => removeNode(n.id));
    inspector.querySelector('[data-dup]')?.addEventListener('click', () => duplicate(n.id));
    inspector.querySelector<HTMLAnchorElement>('[data-open-lab]')?.addEventListener('click', async (e) => {
      if (!dirty) return;
      e.preventDefault();
      if (await save()) location.href = (e.currentTarget as HTMLAnchorElement).href;
    });
  }

  function select(id: string | null) {
    selected = id;
    world.querySelectorAll('.cv-node').forEach((el) => el.classList.toggle('is-selected', (el as HTMLElement).dataset.node === id));
    renderInspector();
    refreshWeekPicker();
    outline.querySelectorAll<HTMLElement>('[data-step]').forEach((el) => el.classList.toggle('is-selected', el.dataset.step === id));
  }

  /* -------------------------------------------------------------- edits */

  function addNode(type: string, at?: { x: number; y: number }, data: Record<string, string> = {}) {
    const def = defs[type];
    if (!def || def.root || !canAdd(type)) return null;
    let after = !at && selected ? nodeById(selected) : null;
    // A new week selected from the palette belongs after the selected week and all of its labs.
    if (cfg.kind === 'module' && type === 'divider' && !at) {
      if (after) {
        const group = weekForNode(after.id);
        if (group) after = group.labs.at(-1) ?? group.week;
      } else {
        after = orderFlow(flow, cfg.kind).at(-1) ?? null;
      }
    }
    const position = at ?? (after ? { x: after.x + NODE_W + 60, y: after.y } : (() => {
      const r = stage.getBoundingClientRect();
      return toWorld(r.left + r.width / 2 - NODE_W / 2, r.top + r.height / 2 - 40);
    })());
    const n: FlowNode = { id: uid(), type, x: snap(position.x), y: snap(position.y), data: { ...def.defaults, ...data } };
    flow.nodes.push(n);
    // clicked from the palette with a node selected: insert after it (selected → new → its old next)
    if (after && !defs[after.type].terminal) {
      const old = outOf(after.id);
      flow.edges = flow.edges.filter((e) => e !== old);
      flow.edges.push({ from: after.id, to: n.id });
      if (old && !def.terminal) flow.edges.push({ from: n.id, to: old.to });
      if (old) shiftRight(old.to, n);
    }
    if (cfg.kind === 'module' && type === 'divider') layoutModuleGroups();
    renderNodes();
    select(n.id);
    setDirty();
    return n;
  }
  /** make room after an insert: push the following nodes on the same row right, one after another, until there's no overlap */
  function shiftRight(fromId: string, inserted: FlowNode) {
    const seen = new Set<string>();
    let prevX = inserted.x;
    for (let cur = nodeById(fromId); cur && !seen.has(cur.id); cur = nodeById(outOf(cur.id)?.to ?? '')) {
      seen.add(cur.id);
      if (Math.abs(cur.y - inserted.y) >= 100 || cur.x >= prevX + NODE_W + 40) break;
      cur.x = prevX + NODE_W + 60;
      prevX = cur.x;
    }
  }


  function removeNode(id: string) {
    const n = nodeById(id);
    if (!n || isRoot(n)) return;
    const inE = intoOf(id), outE = outOf(id);
    flow.nodes = flow.nodes.filter((x) => x.id !== id);
    flow.edges = flow.edges.filter((e) => e.from !== id && e.to !== id);
    if (inE && outE) flow.edges.push({ from: inE.from, to: outE.to }); // keep the chain whole
    selected = null;
    if (root.dataset.sheet === 'inspector') closeSheet();
    renderNodes();
    renderInspector();
    setDirty();
  }

  function duplicate(id: string) {
    const n = nodeById(id);
    if (!n || isRoot(n)) return;
    if (!canAdd(n.type)) {
      status.textContent = `${defs[n.type].label} is switched off for this module, so it can't be duplicated.`;
      status.dataset.state = 'error';
      return;
    }
    const copy: FlowNode = { ...structuredClone(n), id: uid(), x: n.x + 40, y: n.y + 120 };
    flow.nodes.push(copy);
    renderNodes();
    select(copy.id);
    setDirty();
  }

  function connect(from: string, to: string) {
    const a = nodeById(from), b = nodeById(to);
    if (!a || !b || from === to || isRoot(b) || defs[a.type].terminal) return;
    flow.edges = flow.edges.filter((e) => e.from !== from && e.to !== to);
    flow.edges.push({ from, to });
    // break a cycle if this link closed one
    const order = orderFlow(flow, cfg.kind).map((n) => n.id);
    if (order.indexOf(to) !== -1 && order.indexOf(to) < order.indexOf(from)) flow.edges = flow.edges.filter((e) => !(e.from === from && e.to === to));
    renderNodes();
    setDirty();
  }

  /** chain in reading order on rows of four, drafts parked underneath */
  function autoLayout() {
    relayout();
    renderNodes();
    fit();
    setDirty();
  }
  function relayout() {
    if (cfg.kind === 'module') { layoutModuleGroups(); return; }
    const order = orderFlow(flow, cfg.kind);
    const inChain = new Set(order.map((n) => n.id));
    const perRow = 4;
    order.forEach((n, i) => {
      const row = Math.floor(i / perRow);
      const col = i % perRow;
      n.x = 40 + (row % 2 ? perRow - 1 - col : col) * (NODE_W + 80);
      n.y = 40 + row * 200;
    });
    const rows = Math.ceil(order.length / perRow);
    flow.nodes.filter((n) => !inChain.has(n.id)).forEach((n, i) => { n.x = 40 + (i % perRow) * (NODE_W + 80); n.y = 80 + (rows + Math.floor(i / perRow)) * 200; });
  }

  /** Three week columns per row, with every lab stacked beneath its week heading. */
  function layoutModuleGroups() {
    const groups = weekGroups();
    const grouped = new Set(groups.flatMap((group) => [group.week.id, ...group.labs.map((lab) => lab.id)]));
    const rootNode = flow.nodes.find(isRoot);
    if (rootNode) { rootNode.x = 40; rootNode.y = 40; }
    const columns = 3;
    let y = 240;
    for (let start = 0; start < groups.length; start += columns) {
      const row = groups.slice(start, start + columns);
      const depth = Math.max(1, ...row.map((group) => group.labs.length + 1));
      row.forEach((group, column) => {
        const x = 40 + column * (NODE_W + 90);
        group.week.x = x;
        group.week.y = y;
        group.labs.forEach((lab, index) => { lab.x = x; lab.y = y + 140 * (index + 1); });
      });
      y += depth * 140 + 100;
    }
    flow.nodes.filter((n) => !isRoot(n) && !grouped.has(n.id)).forEach((n, index) => {
      n.x = 40 + (index % columns) * (NODE_W + 90);
      n.y = y + Math.floor(index / columns) * 160;
    });
  }

  /** Everything on the screen, but never smaller than `least`: a flow that is longer than that starts with its first node. */
  function fit(least = 0.3) {
    if (!flow.nodes.length) return;
    const xs = flow.nodes.map((n) => n.x), ys = flow.nodes.map((n) => n.y);
    const minX = Math.min(...xs) - 40, minY = Math.min(...ys) - 40;
    const maxX = Math.max(...xs) + NODE_W + 40, maxY = Math.max(...ys) + 160;
    const r = stage.getBoundingClientRect();
    const w = maxX - minX, h = maxY - minY;
    view.k = Math.max(least, Math.min(1.2, r.width / w, r.height / h));
    view.x = Math.max(0, (r.width - w * view.k) / 2) - minX * view.k;
    view.y = Math.max(0, (r.height - h * view.k) / 2) - minY * view.k;
    applyView();
  }

  function zoomAt(factor: number, cx?: number, cy?: number) {
    const r = stage.getBoundingClientRect();
    const px = cx ?? r.left + r.width / 2, py = cy ?? r.top + r.height / 2;
    const before = toWorld(px, py);
    view.k = Math.max(0.25, Math.min(2, view.k * factor));
    view.x = px - r.left - before.x * view.k;
    view.y = py - r.top - before.y * view.k;
    applyView();
  }

  /* ------------------------------------------------------------ pointer */

  type Drag =
    | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
    | { kind: 'move'; id: string; ox: number; oy: number; moved: boolean }
    | { kind: 'link'; from: string }
    | { kind: 'pinch'; d0: number; k0: number; wx: number; wy: number };
  let drag: Drag | null = null;
  let lastDown = { id: '', at: 0 };
  /** Fingers on the stage, for pinch-to-zoom. */
  const touches = new Map<number, { x: number; y: number }>();
  const pinchInfo = () => {
    const [a, b] = [...touches.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };

  /** Keeps getting a pointer's moves while it is outside the stage (some browsers refuse for synthetic pointers). */
  const capture = (id: number) => { try { stage.setPointerCapture(id); } catch { /* not an active pointer */ } };

  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      // second finger: whatever the first one started becomes a pinch
      world.querySelectorAll('.cv-node.is-target').forEach((el) => el.classList.remove('is-target'));
      if (drag?.kind === 'link') renderEdges();
      const { d, mx, my } = pinchInfo();
      const w = toWorld(mx, my);
      drag = { kind: 'pinch', d0: d, k0: view.k, wx: w.x, wy: w.y };
      capture(e.pointerId);
      return;
    }
    if (touches.size > 2) return;
    const t = e.target as Element;
    const cut = t.closest('[data-cut]');
    if (cut) {
      flow.edges = flow.edges.filter((x) => x.from !== (cut as HTMLElement).dataset.cut);
      renderNodes();
      setDirty();
      return;
    }
    const nodeEl = t.closest<HTMLElement>('[data-node]');
    if (nodeEl && t.closest('[data-port="out"]')) {
      drag = { kind: 'link', from: nodeEl.dataset.node! };
    } else if (nodeEl) {
      const n = nodeById(nodeEl.dataset.node!)!;
      // double-click a lab node (module canvas) to open its lab canvas; detected here because
      // pointer capture can retarget the native dblclick event
      if (lastDown.id === n.id && Date.now() - lastDown.at < 350 && n.type === 'lab') {
        lastDown = { id: '', at: 0 };
        inspector.querySelector<HTMLAnchorElement>('[data-open-lab]')?.click();
        return;
      }
      lastDown = { id: n.id, at: Date.now() };
      const w = toWorld(e.clientX, e.clientY);
      drag = { kind: 'move', id: n.id, ox: w.x - n.x, oy: w.y - n.y, moved: false };
      if (selected !== n.id) select(n.id);
    } else {
      drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
      stage.classList.add('is-panning');
    }
    capture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!drag) return;
    if (drag.kind === 'pinch') {
      if (touches.size < 2) return;
      const { d, mx, my } = pinchInfo();
      const r = stage.getBoundingClientRect();
      view.k = Math.max(0.25, Math.min(2, drag.k0 * (d / drag.d0)));
      view.x = mx - r.left - drag.wx * view.k;
      view.y = my - r.top - drag.wy * view.k;
      applyView();
    } else if (drag.kind === 'pan') {
      view.x = drag.vx + e.clientX - drag.sx;
      view.y = drag.vy + e.clientY - drag.sy;
      applyView();
    } else if (drag.kind === 'move') {
      const n = nodeById(drag.id)!;
      const w = toWorld(e.clientX, e.clientY);
      const nx = snap(w.x - drag.ox), ny = snap(w.y - drag.oy);
      if (nx !== n.x || ny !== n.y) {
        n.x = nx; n.y = ny; drag.moved = true;
        world.querySelector<HTMLElement>(`[data-node="${n.id}"]`)!.style.transform = `translate(${n.x}px, ${n.y}px)`;
        renderEdges();
      }
    } else {
      renderEdges({ from: nodeById(drag.from)!, to: toWorld(e.clientX, e.clientY) });
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node]');
      world.querySelectorAll('.cv-node.is-target').forEach((el) => el.classList.remove('is-target'));
      if (over && over.dataset.node !== drag.from) over.classList.add('is-target');
    }
  });
  const endDrag = (e: PointerEvent) => {
    touches.delete(e.pointerId);
    if (!drag) return;
    if (drag.kind === 'pinch') { if (!touches.size) drag = null; return; }
    if (drag.kind === 'link') {
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node]');
      world.querySelectorAll('.cv-node.is-target').forEach((el) => el.classList.remove('is-target'));
      if (over) connect(drag.from, over.dataset.node!);
      else renderEdges();
    } else if (drag.kind === 'move' && drag.moved) setDirty();
    else if (drag.kind === 'move' && phone.matches) openSheet('inspector'); // a tap on a node edits it
    else if (drag.kind === 'pan' && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 4) select(null);
    stage.classList.remove('is-panning');
    drag = null;
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY); }, { passive: false });

  /* ------------------------------------------------------------ palette */

  root.querySelectorAll<HTMLElement>('[data-palette]').forEach((item) => {
    item.addEventListener('dragstart', (e) => { e.dataTransfer!.setData('text/x-node', item.dataset.palette!); e.dataTransfer!.effectAllowed = 'copy'; });
    item.addEventListener('click', () => {
      if (!phone.matches) { addNode(item.dataset.palette!); return; }
      // phone: after the "+" that was tapped, or at the end of the flow
      const after = insertAfter ?? appendPoint()?.id ?? null;
      selected = after;
      const n = addNode(item.dataset.palette!);
      insertAfter = null;
      if (n) { relayout(); renderNodes(); openSheet('inspector'); }
    });
  });
  stage.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('text/x-node') || e.dataTransfer?.types.includes('text/x-lab')) e.preventDefault(); });
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    const w = toWorld(e.clientX, e.clientY);
    const at = { x: w.x - NODE_W / 2, y: w.y - 30 };
    const lab = e.dataTransfer?.getData('text/x-lab');
    if (lab) { placeLabInWeek(lab, selected ? weekForNode(selected)?.week.id : undefined); refreshUnplaced(); return; }
    const type = e.dataTransfer?.getData('text/x-node');
    if (type) addNode(type, at);
  });

  /* ------------------------------------------------- module: lab nodes */

  const unplacedBox = root.querySelector<HTMLElement>('[data-cv-unplaced]');
  const weekPicker = root.querySelector<HTMLSelectElement>('[data-cv-week]');

  function refreshWeekPicker() {
    if (!weekPicker) return;
    const groups = weekGroups();
    const selectedWeek = selected ? weekForNode(selected)?.week.id : undefined;
    const preferred = selectedWeek ?? weekPicker.value;
    weekPicker.innerHTML = groups.length
      ? groups.map((group) => `<option value="${esc(group.week.id)}">${esc(group.week.data.title || 'Week')}</option>`).join('')
      : '<option value="">Week 1 (created automatically)</option>';
    if (preferred && groups.some((group) => group.week.id === preferred)) weekPicker.value = preferred;
  }

  function createFirstWeek(): FlowNode {
    const rootNode = flow.nodes.find(isRoot)!;
    const old = outOf(rootNode.id);
    const week: FlowNode = { id: uid(), type: 'divider', x: rootNode.x, y: rootNode.y + 160, data: { ...defs.divider.defaults, title: 'Week 1' } };
    flow.nodes.push(week);
    flow.edges = flow.edges.filter((edge) => edge !== old);
    flow.edges.push({ from: rootNode.id, to: week.id });
    if (old) flow.edges.push({ from: week.id, to: old.to });
    return week;
  }

  /** Put a lab at the end of one week while retaining the compatible linear flow saved by the API. */
  function placeLabInWeek(slug: string, requestedWeek?: string) {
    let groups = weekGroups();
    if (!groups.length) { createFirstWeek(); groups = weekGroups(); }
    const group = groups.find((item) => item.week.id === (requestedWeek || weekPicker?.value)) ?? groups[0];
    const anchor = group.labs.at(-1) ?? group.week;
    const old = outOf(anchor.id);
    const def = defs.lab;
    const lab: FlowNode = { id: uid(), type: 'lab', x: anchor.x, y: anchor.y + 140, data: { ...def.defaults, slug } };
    flow.nodes.push(lab);
    flow.edges = flow.edges.filter((edge) => edge !== old);
    flow.edges.push({ from: anchor.id, to: lab.id });
    if (old) flow.edges.push({ from: lab.id, to: old.to });
    layoutModuleGroups();
    renderNodes();
    select(lab.id);
    setDirty();
    return lab;
  }

  /** Older module canvases could have labs immediately after the module root; wrap those in Week 1. */
  function groupLeadingLabs(): boolean {
    if (cfg.kind !== 'module') return false;
    const order = orderFlow(flow, cfg.kind);
    if (!order.some((node) => node.type === 'lab')) return false;
    const firstContent = order.find((node) => !isRoot(node));
    if (!firstContent || firstContent.type === 'divider') return false;
    createFirstWeek();
    return true;
  }

  function refreshUnplaced() {
    if (!unplacedBox) return;
    const placed = new Set(flow.nodes.filter((n) => n.type === 'lab').map((n) => n.data.slug));
    const rest = [...labs.values()].filter((l) => !placed.has(l.slug));
    unplacedBox.innerHTML = rest.length
      ? rest.map((l) => `<button type="button" class="cv-pal" draggable="true" data-unplaced="${esc(l.slug)}" style="--nc:#7cb1ff"><span class="cv-glyph">⚗</span><span><b>${esc(l.title)}</b><small>not on the canvas · drag or click</small></span></button>`).join('')
      : '<p class="cv-help">Every lab is on the canvas.</p>';
    unplacedBox.querySelectorAll<HTMLElement>('[data-unplaced]').forEach((b) => {
      b.addEventListener('dragstart', (e) => e.dataTransfer!.setData('text/x-lab', b.dataset.unplaced!));
      b.addEventListener('click', () => { placeLabInWeek(b.dataset.unplaced!, weekPicker?.value); refreshUnplaced(); });
    });
  }
  refreshUnplaced();
  root.querySelector<HTMLFormElement>('[data-cv-newlab]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const input = form.querySelector('input')!;
    const msg = form.querySelector<HTMLElement>('[data-newlab-msg]')!;
    if (!input.value.trim()) return;
    const res = await safeFetch('/api/admin/platform/labs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ module: cfg.module, title: input.value }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { msg.textContent = data.error ?? 'Could not create the lab.'; return; }
    msg.textContent = '';
    input.value = '';
    labs.set(data.lab.slug, { slug: data.lab.slug, title: data.lab.title, published: false });
    placeLabInWeek(data.lab.slug, weekPicker?.value);
    refreshUnplaced();
    await save();
  });

  /* ------------------------------------------------------- save, publish */

  async function save(): Promise<boolean> {
    status.textContent = 'Saving…';
    status.dataset.state = 'saving';
    try {
      const res = await safeFetch(cfg.saveUrl, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flow }) });
      if (res.status === 401) { location.reload(); return false; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? 'Could not save.');
      setDirty(false);
      showWarnings(data.warnings ?? [], data.stats);
      return true;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not save.';
      status.dataset.state = 'error';
      return false;
    }
  }
  function showWarnings(list: string[], stats?: { tasks: number; exercises: number }) {
    const phoneBox = root.querySelector<HTMLElement>('[data-cv-warnings-m]');
    if (phoneBox) {
      phoneBox.hidden = !list.length && !stats;
      phoneBox.innerHTML = `${stats ? `<p class="mono">${stats.tasks} task${stats.tasks === 1 ? '' : 's'} · ${stats.exercises} exercise${stats.exercises === 1 ? '' : 's'}</p>` : ''}${list.map((w) => `<p>⚠ ${esc(w)}</p>`).join('')}`;
    }
    warningsBox.hidden = !list.length && !stats;
    warningsBox.innerHTML = `${stats ? `<p class="mono">${stats.tasks} task${stats.tasks === 1 ? '' : 's'} · ${stats.exercises} exercise${stats.exercises === 1 ? '' : 's'}</p>` : ''}${list.map((w) => `<p>⚠ ${esc(w)}</p>`).join('')}`;
  }
  const renderPublish = () => {
    publishBtn.textContent = published ? 'Published ✓' : 'Publish';
    publishBtn.classList.toggle('btn-primary', !published);
    publishBtn.title = published ? 'Click to unpublish (hide from students)' : 'Make it visible to students';
  };
  renderPublish();
  publishBtn.addEventListener('click', async () => {
    if (dirty && !(await save())) return;
    publishBtn.disabled = true;
    const res = await safeFetch(cfg.saveUrl, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ published: !published }) });
    publishBtn.disabled = false;
    if (res.ok) { published = !published; renderPublish(); status.dataset.state = 'saved'; status.textContent = published ? 'Published: students can see it' : 'Unpublished: hidden from students'; return; }
    status.textContent = (await res.json().catch(() => ({}))).error ?? `Could not ${published ? 'unpublish' : 'publish'}. Try again.`;
    status.dataset.state = 'error';
  });

  $('[data-cv-save]').addEventListener('click', () => void save());
  $('[data-cv-fit]').addEventListener('click', () => fit());
  $('[data-cv-layout]').addEventListener('click', autoLayout);
  $('[data-cv-zoom-in]').addEventListener('click', () => zoomAt(1.2));
  $('[data-cv-zoom-out]').addEventListener('click', () => zoomAt(1 / 1.2));
  root.querySelectorAll<HTMLAnchorElement>('[data-cv-preview]').forEach((a) => a.addEventListener('click', async (e) => {
    if (!dirty) return;
    e.preventDefault();
    const href = (e.currentTarget as HTMLAnchorElement).href;
    if (await save()) window.open(href, '_blank', 'noopener');
  }));

  /* ----------------------------------------------------- phone: wiring */

  outline.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const move = t.closest<HTMLElement>('[data-move]');
    if (move) { moveStep(move.dataset.move!, Number(move.dataset.dir)); return; }
    const draft = t.closest<HTMLElement>('[data-add-draft]');
    if (draft) { addDraft(draft.dataset.addDraft!); return; }
    const gap = t.closest<HTMLElement>('[data-insert-after]');
    if (gap) { insertAfter = gap.dataset.insertAfter!; openSheet('palette'); return; }
    const step = t.closest<HTMLElement>('[data-step]');
    if (step) { select(step.dataset.step!); openSheet('inspector'); }
  });
  root.querySelectorAll<HTMLElement>('[data-cv-mode-btn]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.cvModeBtn as 'outline' | 'canvas')));
  root.querySelector('[data-cv-add]')?.addEventListener('click', () => { insertAfter = null; openSheet('palette'); });
  root.querySelector('[data-cv-save-m]')?.addEventListener('click', () => void save());
  root.querySelector('[data-cv-more]')?.addEventListener('click', () => openSheet('more'));
  // The tap that opened a sheet from the canvas is followed by a click that would land on the backdrop.
  root.querySelector('[data-cv-scrim]')?.addEventListener('click', () => { if (Date.now() - sheetOpenedAt > 400) closeSheet(); });
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-cv-close]')) { closeSheet(); return; }
    const proxy = t.closest<HTMLElement>('[data-proxy]');
    if (proxy) {
      closeSheet();
      setMode('canvas'); // the canvas tools act on the canvas, so show it
      requestAnimationFrame(() => root.querySelector<HTMLElement>(proxy.dataset.proxy!)?.click());
    }
  });
  // drag a sheet's handle down to close it
  root.addEventListener('pointerdown', (e) => {
    const head = (e.target as HTMLElement).closest<HTMLElement>('[data-cv-sheet-head]');
    if (!head || (e.target as HTMLElement).closest('button')) return;
    const sheet = head.closest<HTMLElement>('.cv-sheet')!;
    const y0 = e.clientY;
    sheet.classList.add('is-dragging');
    const move = (ev: PointerEvent) => { sheet.style.transform = `translateY(${Math.max(0, ev.clientY - y0)}px)`; };
    const up = (ev: PointerEvent) => {
      sheet.classList.remove('is-dragging');
      sheet.style.transform = '';
      if (ev.clientY - y0 > 80) closeSheet();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  root.querySelector<HTMLElement>('[data-cv-palette-title]')!.textContent = cfg.kind === 'module' ? 'Add to the module' : 'Add a step';

  document.addEventListener('keydown', (e) => {
    if (!root.isConnected) return;
    const typing = (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); return; }
    if (typing) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); removeNode(selected); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selected) { e.preventDefault(); duplicate(selected); }
    else if (e.key === 'Escape') { if (root.dataset.sheet) closeSheet(); else select(null); }
  });
  guardUnsaved(() => dirty);

  const groupedLegacyLabs = groupLeadingLabs();
  if (cfg.kind === 'module') layoutModuleGroups();
  renderNodes();
  renderInspector();
  applyView();
  requestAnimationFrame(() => { renderEdges(); fit(READABLE); });
  // the window changes: what was in the middle stays in the middle
  let across = stage.clientWidth;
  new ResizeObserver(() => {
    const now = stage.clientWidth;
    if (now === across) return;
    if (now && across) { view.x += (now - across) / 2; applyView(); }
    else if (now) { renderEdges(); fit(READABLE); } // it was away: the phone layout showed the list of steps
    across = now;
  }).observe(stage);
  setDirty(groupedLegacyLabs);
  if (groupedLegacyLabs) status.textContent = 'Labs grouped into Week 1 — save changes';
}
