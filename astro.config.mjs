import { writeFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import tailwind from '@astrojs/tailwind';

const BUILD_ID = String(Date.now());

export default defineConfig({
  output: 'static',
  integrations: [
    tailwind({ applyBaseStyles: false }),
    {
      name: 'write-version-json',
      hooks: {
        'astro:build:done': ({ dir }) => {
          writeFileSync(new URL('version.json', dir), JSON.stringify({ buildId: BUILD_ID }));
        }
      }
    }
  ],
  build: { format: 'directory' },
  vite: {
    define: {
      __APP_BUILD_ID__: JSON.stringify(BUILD_ID)
    },
    build: {
      rollupOptions: {
        external: [/^https:\/\/www\.gstatic\.com\/firebasejs\/.*/]
      }
    }
  }
});