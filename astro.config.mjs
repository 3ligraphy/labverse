// @ts-check
import { defineConfig } from 'astro/config';
import {
  transformerNotationHighlight,
  transformerNotationDiff,
  transformerNotationFocus,
  transformerMetaHighlight,
} from '@shikijs/transformers';
import { unified } from '@astrojs/markdown-remark';
import mdx from '@astrojs/mdx';
import vercel from '@astrojs/vercel';
import rehypeCallouts from './src/plugins/rehype-callouts.mjs';
import { codeThemes } from './src/plugins/code-theme.mjs';
import runner from './src/integrations/runner.mjs';
import { labRuntime } from './scripts/lab-runtime.mjs';

export default defineConfig({
  site: 'https://labverse-indol.vercel.app',
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  // Each module has its own address: the built-in course is /mobile-development, builder modules /<slug>.
  // The old addresses (shared in chats, QR codes and bookmarks) forward to the new ones.
  redirects: {
    '/course': '/mobile-development',
    ...Object.fromEntries(
      ['labs', 'coursework', 'tools', 'setup', 'project', 'commands', 'resources', 'troubleshooting', 'extra', 'attendance'].map((s) => [`/${s}`, `/mobile-development/${s}`]),
    ),
    ...Object.fromEntries(['labs', 'coursework', 'tools', 'setup', 'submit'].map((s) => [`/${s}/[id]`, `/mobile-development/${s}/[id]`])),
    '/m/[module]': '/[module]',
    '/m/[module]/[lab]': '/[module]/[lab]',
  },
  // runner(): builds the Lab playground runtime (public/runner/runtime.js)
  integrations: [mdx(), runner()],
  // Static site; only /admin and /api/* run on the server (they set `prerender = false`).
  adapter: vercel({ maxDuration: 300 }),
  // Astro's own cross-site form check has no exceptions, and Apple's sign-in answers with a cross-site form POST:
  // src/middleware.ts makes the same check on every on-demand route, except that one address.
  security: { checkOrigin: false },
  // builds public/lab-runtime/runtime.js (the interactive labs' preview) and rebuilds it in dev
  vite: {
    plugins: [
      labRuntime(),
      {
        // dev only: the IDE page is cross-origin isolated, so its scripts and workers need the same headers
        // (in production vercel.json sets them on /ide and /_astro/*)
        name: 'ide-isolation-headers',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            const dest = req.headers['sec-fetch-dest'];
            const page = dest === 'document' || dest === 'iframe';
            if (!page || (req.url ?? '').startsWith('/ide')) {
              res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
              res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
            }
            next();
          });
        },
      },
    ],
    // The rubric and submission tools load PDF.js on the first import. Prebundle it at startup so that import
    // does not invalidate the dependency URLs already used by the open dashboard.
    optimizeDeps: { include: ['pdfjs-dist/legacy/build/pdf.mjs'], exclude: ['monaco-editor'] },
    // dev only: the dev server adds no CORS headers of its own, so the APIs answer cross-origin requests (and their
    // OPTIONS preflights) exactly as in production — the lab previews (sandboxed iframes, origin "null") call them.
    // (With its own CORS on, both added Access-Control-Allow-Origin and the browser refused the answer.)
    server: { cors: false },
  },
  markdown: {
    shikiConfig: {
      themes: codeThemes,
      defaultColor: false,
      wrap: false,
      transformers: [
        {
          // ```tsx title="App.tsx"  → shows the filename in the code header
          name: 'meta-title',
          pre(node) {
            const m = this.options.meta?.__raw?.match(/title="([^"]+)"/);
            if (m) node.properties['data-title'] = m[1];
          },
        },
        transformerMetaHighlight(),
        transformerNotationHighlight(),
        transformerNotationDiff(),
        transformerNotationFocus(),
      ],
    },
    processor: unified({ rehypePlugins: [rehypeCallouts] }),
  },
});
