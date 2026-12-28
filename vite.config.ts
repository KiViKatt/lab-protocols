import { defineConfig } from 'vite';

// Relative base so the same build works from a dev server, a static host, and an .ehpk package.
export default defineConfig({
  base: './',
  server: { port: 5173 },
  build: { target: 'es2022' },
});
