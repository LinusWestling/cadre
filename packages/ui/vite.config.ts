import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { APP_NAME, envVar } from '../shared/src/app.ts';

const DAEMON = `http://127.0.0.1:${process.env[envVar('PORT')] ?? 4870}`;

/**
 * Fills %APP_NAME% (D20). In `vite` dev only, also hands the per-run desktop token from
 * `npm run dev` to the page so the UI can talk to the dev daemon without a manual URL.
 * The built UI never contains a token: Electron passes it in the URL fragment.
 */
function appHtml(): Plugin {
  let serve = false;
  return {
    name: 'app-html',
    configResolved(c) {
      serve = c.command === 'serve';
    },
    transformIndexHtml(html) {
      const token = process.env[envVar('DESKTOP_TOKEN')];
      const meta = serve && token ? `<meta name="dev-token" content="${token}" />` : '';
      return html.replaceAll('%APP_NAME%', APP_NAME).replace('</head>', `${meta}</head>`);
    },
  };
}

export default defineConfig({
  plugins: [react(), appHtml()],
  resolve: {
    alias: { '@aieditor/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: DAEMON, changeOrigin: true },
      '/ws': { target: DAEMON.replace('http', 'ws'), ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: process.env[envVar('BUILD_VERSION')] ? 'hidden' : true,
    target: 'es2023',
  },
});
