/** Reading JSON from model replies (server and tests). */
/**
 * Repairs the usual damage in a model's JSON: raw line breaks or tabs inside strings, trailing commas, and a reply
 * cut off mid-way (open strings, arrays and objects are closed).
 */
export function repairJson(text: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  const stack: string[] = [];
  for (const ch of text) {
    if (inStr) {
      if (esc) { esc = false; out += ch; continue; }
      if (ch === '\\') { esc = true; out += ch; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') stack.pop();
    out += ch;
  }
  if (inStr) out += '"';
  // a cut-off reply: drop a dangling key or comma, then close what is open
  out = out.replace(/,\s*"[^"]*"\s*:?\s*$/, '').replace(/[,:]\s*$/, '');
  out += stack.reverse().join('');
  return out.replace(/,\s*([}\]])/g, '$1');
}

/** The model's reply as JSON, also when a model wraps it in prose or a code fence, or the JSON is damaged. */
export function parseJson(text: string) {
  try { return JSON.parse(text); } catch { /* fall through */ }
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  const startAt = clean.indexOf('{');
  if (startAt < 0) return null;
  const body = clean.slice(startAt);
  const end = body.lastIndexOf('}');
  for (const candidate of [end > 0 ? body.slice(0, end + 1) : '', body]) {
    if (!candidate) continue;
    try { return JSON.parse(candidate); } catch { /* try repairing */ }
    try { return JSON.parse(repairJson(candidate)); } catch { /* next */ }
  }
  return null;
}
