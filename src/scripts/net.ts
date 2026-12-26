/**
 * Requests from a page, with failures a person can read. The browser's own fetch throws when there is no connection, in
 * its own words ("Failed to fetch"), and an error page from the host is not JSON ("Unexpected token '<'"): pages showed
 * those words, or nothing at all. Use `safeFetch` to save or load, and `answer` when the page needs the JSON.
 */
export const OFFLINE = 'Could not reach the server. Check your connection and try again.';

/** fetch() that always answers: with no connection it is a refused answer that carries OFFLINE under both names our endpoints use. */
export async function safeFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error; // the page stopped it itself
    return new Response(JSON.stringify({ error: OFFLINE, message: OFFLINE }), { status: 503, headers: { 'content-type': 'application/json' } });
  }
}

/** The answer's JSON. Refused or unreadable: an Error with the server's own reason, else `fallback`. */
export async function answer<T>(res: Response, fallback: string): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new Error(data?.error ?? data?.message ?? fallback);
  return data as T;
}

const NO_CONNECTION = /failed to fetch|fetch failed|network ?error|network request|load failed|appears to be offline/i;
/** A script of the site that did not arrive: no connection, or the site was updated after the page was opened. */
const NO_SCRIPT = /dynamically imported module|importing a module script|fake worker/i;
export const RELOAD = 'A part of this page did not load. Check your connection, then reload the page.';

/** Is this about something that could not be fetched? It may work in a moment, and it says nothing about the file itself. */
export const notFetched = (error: unknown) => error instanceof Error && (NO_CONNECTION.test(error.message) || NO_SCRIPT.test(error.message));

/** A file that is gone stays gone; every other refusal may pass. */
export const fileGone = (status: number) => [403, 404, 410].includes(status);
export const notDownloaded = (status: number) => (fileGone(status) ? 'This file is not in the storage any more.' : 'The file could not be downloaded. Try again in a moment.');

/** An error as a sentence for people: every browser's words for a lost connection become ours, a fault in our own code the fallback. */
export function plain(error: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (!(error instanceof Error)) return fallback;
  if (NO_SCRIPT.test(error.message)) return RELOAD;
  if (error instanceof TypeError) return NO_CONNECTION.test(error.message) ? OFFLINE : fallback;
  return error.message || fallback;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** HTML for a list that could not be loaded, in place of "Loading…": the reason, and a link that loads the page again. */
export const notLoaded = (error: unknown, fallback = 'Could not load this list.') =>
  `<span role="alert">${esc(plain(error, fallback))} <a href="${esc(location.pathname + location.search)}" data-astro-reload>Load again</a></span>`;
