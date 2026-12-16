import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => ({
  base: './',
  build: { target: 'es2020', chunkSizeWarningLimit: 4000, sourcemap: false },
  worker: { format: 'es' },
  plugins: [
    VitePWA({
      disable: mode === 'android',
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['icons/*.png', 'fonts/*.ttf'],
      manifest: {
        name: 'DocsStudio',
        short_name: 'DocsStudio',
        description: 'PDF, Word, Excel i PowerPoint na tvom uređaju, i bez interneta.',
        lang: 'sr-Latn',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'any',
        background_color: '#f3f4f7',
        theme_color: '#2f5bea',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        file_handlers: [{ action: './', accept: { 'application/pdf': ['.pdf'], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'], 'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'] } }],
      } as any,
      workbox: {
        globIgnores: ['**/LICENSE*'],
        globPatterns: ['**/*.{js,mjs,css,html,png,svg,ttf,webmanifest,wasm,bcmap,pfb,icc}'],
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
      },
    }),
  ],
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any));
