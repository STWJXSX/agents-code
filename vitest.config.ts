import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'host', include: ['test/**/*.test.ts'], environment: 'node' } },
      {
        plugins: [svelte({ configFile: fileURLToPath(new URL('webview/svelte.config.mjs', import.meta.url)) })],
        resolve: {
          alias: { '@shared': fileURLToPath(new URL('src/shared', import.meta.url)) },
          conditions: ['browser'],
        },
        test: { name: 'webview', include: ['webview/test/**/*.test.ts'], environment: 'jsdom' },
      },
    ],
  },
});
