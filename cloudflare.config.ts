import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'blog',
    compatibilityDate: '2026-12-23',
    compatibilityFlags: ['global_fetch_strictly_public'],
    entrypoint: '@astrojs/cloudflare/entrypoints/server',
    env: {
      ASSETS: bindings.assets(),
    },
    observability: {
      enabled: true,
    },
  },
});
