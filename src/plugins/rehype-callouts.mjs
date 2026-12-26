/**
 * Turns GitHub-style alert blockquotes into styled callouts.
 *
 *   > [!TIP]
 *   > Run the emulator before `npx expo start`.
 *
 * Supported: NOTE, TIP, IMPORTANT, WARNING, CAUTION
 *
 * Also: "- [ ] text" becomes a box with its own label (src/scripts/ticks.ts makes it tickable).
 */
const TYPES = {
  NOTE: 'Note',
  TIP: 'Tip',
  IMPORTANT: 'Important',
  WARNING: 'Warning',
  CAUTION: 'Caution',
};

function walk(node, fn) {
  fn(node);
  if (node.children) node.children.forEach((c) => walk(c, fn));
}

/** <li><input> words</li> → <li><label><input><span>words</span></label></li>; a list inside the item stays outside the label. */
function labelBox(li) {
  const host = li.children[0]?.tagName === 'p' ? li.children[0] : li; // a list with empty lines between its items puts the words in a <p>
  const at = host.children.findIndex((c) => c.tagName === 'input');
  if (at < 0) return;
  const isList = (c) => c.tagName === 'ul' || c.tagName === 'ol';
  const words = host.children.slice(at + 1).filter((c) => !isList(c));
  if (words[0]?.type === 'text') words[0].value = words[0].value.trimStart();
  const last = words.at(-1);
  if (last?.type === 'text') last.value = last.value.trimEnd();
  const el = (tagName, children) => ({ type: 'element', tagName, properties: {}, children });
  host.children = [el('label', [host.children[at], el('span', words)]), ...host.children.slice(at + 1).filter(isList)];
}

export default function rehypeCallouts() {
  return (tree) => {
    walk(tree, (node) => {
      // "## Step 3 — Title" → numbered step heading
      if (node.type === 'element' && node.tagName === 'h2') {
        const t = node.children[0];
        const sm = t && t.type === 'text' && t.value.match(/^Step\s+(\d+)\s*[—–:-]+\s*/i);
        if (sm) {
          t.value = t.value.slice(sm[0].length);
          const rest = t.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
          node.properties = { ...(node.properties || {}), id: `step-${sm[1]}-${rest}`, className: ['step-h'], dataStep: sm[1].padStart(2, '0') };
          node.children.unshift({ type: 'element', tagName: 'span', properties: { className: ['step-num'], ariaHidden: 'true' }, children: [{ type: 'text', value: sm[1].padStart(2, '0') }] }, { type: 'element', tagName: 'span', properties: { className: ['sr-only'] }, children: [{ type: 'text', value: `Step ${sm[1]}: ` }] });
        }
        return;
      }
      if (node.type === 'element' && node.tagName === 'li' && node.properties?.className?.includes?.('task-list-item')) return labelBox(node);
      if (node.type !== 'element' || node.tagName !== 'blockquote') return;
      const p = node.children.find((c) => c.type === 'element' && c.tagName === 'p');
      if (!p) return;
      const first = p.children[0];
      if (!first || first.type !== 'text') return;
      const m = first.value.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i);
      if (!m) return;
      const kind = m[1].toUpperCase();
      first.value = first.value.slice(m[0].length);
      node.tagName = 'div'; // role=note: an <aside> inside <main> would be a nested complementary landmark
      node.properties = { ...(node.properties || {}), className: ['callout', `callout-${kind.toLowerCase()}`], role: 'note' };
      node.children.unshift({
        type: 'element',
        tagName: 'p',
        properties: { className: ['callout-title'] },
        children: [{ type: 'text', value: TYPES[kind] }],
      });
    });
  };
}
