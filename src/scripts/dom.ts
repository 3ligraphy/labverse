type Props = Record<string, unknown>;
type Kid = Node | string | null | undefined | false;

/**
 * Builds one element: `text` and `class` are shorthands, `on…` functions become listeners, true is an empty
 * attribute, and null/undefined/false are left out. Children that are null, undefined or false are skipped.
 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') e.textContent = String(v);
    else if (k === 'class') e.className = String(v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v as EventListener);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  if (tag === 'button' && !e.hasAttribute('type')) e.setAttribute('type', 'button');
  for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) e.append(kid);
  return e;
}
