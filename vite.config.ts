import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as { version: string };

// Relative base so the same build works from a dev server, a static host, and an .ehpk package.
export default defineConfig({
  base: './',
  server: { port: 5173 },
  build: { target: 'es2022' },
  define: { __APP_VERSION__: JSON.stringify(version) },
});
