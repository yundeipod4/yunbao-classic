import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ command }) => {
  const isDevServer = command === 'serve';
  return {
    // Dev (tauri dev + vite) uses absolute paths; the production app bundle needs relative assets.
    base: isDevServer ? '/' : './',
    plugins: [react(), tailwindcss()],
    // Discover the worker graph before the first navigation.
    // Pre-bundling it late can swap React while a tool receipt is mounting.
    optimizeDeps: {
      entries: ['index.html', 'src/workers/shikiHighlighterEngine.ts'],
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/@codemirror/') || id.includes('/@lezer/')) return 'editor';
            if (id.includes('/@xyflow/')) return 'graph';
            if (id.includes('/motion/')) return 'motion';
            if (id.includes('/@tauri-apps/')) return 'tauri';
            return 'vendor';
          },
        },
      },
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.{ts,tsx}'],
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    server: {
      port: 3000,
      strictPort: true,
      // Two checkouts can serve the same commit. Identify the directory without publishing its path.
      headers: {
        'X-Yunbao-Dev-Workspace': createHash('sha256')
          .update(realpathSync.native(__dirname).split(path.sep).join('/'))
          .digest('hex'),
      },
      // The development proxy forwards local file and session requests.
      host: '127.0.0.1',
      proxy: {
        '/health': {
          target: 'http://127.0.0.1:8124',
          changeOrigin: true,
        },
        '/api': {
          target: 'http://127.0.0.1:8124',
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyReq', (upstream, _request, response) => {
              // A closed browser response must close the upstream request too;
              // otherwise ASGI never sees disconnect and read-only generation
              // keeps consuming the model after its Dialog has been cancelled.
              response.once('close', () => {
                if ('writableEnded' in response && !response.writableEnded) upstream.destroy();
              });
            });
          },
        },
        '/ws': {
          target: 'ws://127.0.0.1:8124',
          ws: true,
        },
      },
      hmr: process.env.DISABLE_HMR !== 'true',
      watch:
        process.env.DISABLE_HMR === 'true'
          ? null
          : {
              ignored: ['**/src-tauri/**'],
            },
    },
  };
});
