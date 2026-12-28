/** One message of the TypeScript compiler: a text, or a text with more texts below it. */
type Answer = { messageText: unknown; relatedInformation?: Answer[] };

const words = (text: unknown): unknown => (text && typeof text === 'object'
  ? Object.fromEntries(Object.entries(text).filter(([, v]) => typeof v !== 'function').map(([k, v]) => [k, k === 'next' && Array.isArray(v) ? v.map(words) : v]))
  : text);

/** The compiler's answers without the functions it leaves inside some messages: a worker can send everything else. */
export const sendable = <T extends Answer>(answers: T[]): T[] => answers.map((a) => ({
  ...a,
  messageText: words(a.messageText),
  ...(a.relatedInformation ? { relatedInformation: sendable(a.relatedInformation) } : {}),
}));
