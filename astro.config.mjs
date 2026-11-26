// @ts-check
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

export default defineConfig({
  site: 'https://actress.lukejohnson.io',
  integrations: [react()],
  // 4321 is mainframe and 4322 the Strudel rig; both are often up at once.
  server: { port: 4323 },
});
