/**
 * The colours of every code block. GitHub's light theme with four inks made darker, so that each word of code can be
 * read on the site's paper background (contrast 4.5:1 or more); GitHub's dark theme as it is.
 */
import light from '@shikijs/themes/github-light';

const DARKER = { '#d73a49': '#c4283a', '#e36209': '#a84d08', '#6a737d': '#5e6670', '#22863a': '#1b6e30' };

/** @param {any} value @returns {any} the same theme part with the four inks replaced */
const readable = (value) => {
  if (typeof value === 'string') return DARKER[/** @type {keyof typeof DARKER} */ (value.toLowerCase())] ?? value;
  if (Array.isArray(value)) return value.map(readable);
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, readable(v)])) : value;
};

export const codeThemes = { light: { ...readable(light), name: 'buenova-light' }, dark: /** @type {const} */ ('github-dark-default') };
