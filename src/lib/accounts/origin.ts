/**
 * Is this a form that another site is posting to us? The same rule as Astro's `security.checkOrigin` (off in
 * astro.config.mjs, applied in src/middleware.ts). JSON requests pass: a browser asks first (CORS preflight).
 */
const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];

export function crossSiteForm(request: Request, origin: string): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || request.headers.get('origin') === origin) return false;
  const type = request.headers.get('content-type')?.toLowerCase();
  return type === undefined || FORM_TYPES.some((t) => type.includes(t));
}
