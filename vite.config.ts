import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// The service worker serves its saved index.html, headers and all, until the
// file itself changes. Stamping it with a hash of _headers makes a header-only
// release reach returning visitors.
const headersStamp = createHash('sha256')
  .update(readFileSync(new URL('./public/_headers', import.meta.url)))
  .digest('hex')
  .slice(0, 16);

const enhanceCache = 'cs-enhance-files-v1';

const stampHeaders: Plugin = {
  name: 'cs-headers-stamp',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { name: 'cs-headers', content: headersStamp }, injectTo: 'head' },
  ],
};

export default defineConfig({
  define: {
    __HEADERS_STAMP__: JSON.stringify(headersStamp),
    __ENHANCE_CACHE__: JSON.stringify(enhanceCache),
  },
  plugins: [
    react(),
    stampHeaders,
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.ico',
        'icon.svg',
        'apple-touch-icon-180x180.png',
      ],
      manifest: {
        name: 'Card Stitcher',
        short_name: 'Cards',
        description: 'Scan greeting cards, stitch the pages into a keepsake.',
        theme_color: '#C2603A',
        background_color: '#FAF8F4',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        scope: '/',
        categories: ['lifestyle', 'productivity', 'photo'],
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,ico,webmanifest,woff2}'],
        // The enhancers' files are large and most visits never use them, so they
        // are cached on first use instead of precached.
        globIgnores: ['vendor/**', 'models/**'],
        // The app's page is saved and served as '/', never '/index.html', which Pages
        // redirects to '/'. When the saved copy is gone the worker fetches the page
        // again, and browsers refuse a redirected answer when opening an address.
        modifyURLPrefix: { 'index.html': '/' },
        navigateFallback: '/',
        navigateFallbackDenylist: [/^\/api\//, /^\/vendor\//, /^\/models\//],
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: /\/(vendor|models)\//,
            handler: 'CacheFirst',
            options: {
              cacheName: enhanceCache,
              expiration: { maxEntries: 12 },
              plugins: [
                {
                  // Pages answers a missing file with index.html and status 200.
                  // Stored, it would break the enhancer for good.
                  cacheWillUpdate: async ({ response }) =>
                    response.status === 200 &&
                    !response.headers.get('content-type')?.includes('text/html')
                      ? response
                      : null,
                },
              ],
            },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  worker: { format: 'iife' },
  server: { port: 5173 },
});
