import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { APP_NAME, HTTP, PROTOCOL_VERSION } from '@aieditor/shared';
import { isWithin } from '../core/paths.ts';
import type { OriginPolicy } from './auth.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

/**
 * CSP for the app origin. Dev-server previews are NOT served from this origin (they get their
 * own port/origin, see ARCHITECTURE "Dev preview origin isolation"), so 'self' never includes them.
 */
const cspFor = (chatFrame: string): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    // Dev-server previews live on their own loopback origins (one port each).
    // On the phone permit just the fixed, empty chat frame on the remote host.
    `frame-src http://127.0.0.1:* http://localhost:* ${chatFrame}`.trim(),
    "worker-src 'self'",
    "manifest-src 'self'",
  ].join('; ');
/** Files a browser must re-check on every load (the app shell, the service worker, the manifest). */
const NO_STORE = new Set(['index.html', 'sw.js']);

export interface HttpDeps {
  uiDir: string | null;
  policy: OriginPolicy;
  /** Extension point for modules (hooks, files, install page). Return true if handled. */
  routes: Array<(req: IncomingMessage, res: ServerResponse) => Promise<boolean> | boolean>;
}

export function createHttpHandler(deps: HttpDeps) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!deps.policy.hostOk(req.headers.host)) {
      res.writeHead(421).end('misdirected');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === HTTP.health) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, name: APP_NAME, protocol: PROTOCOL_VERSION }));
      return;
    }
    for (const route of deps.routes) if (await route(req, res)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    if (url.pathname === HTTP.chatHtmlFrame) {
      // No request data, file bytes or scripts here. The app sets only the sandboxed child's
      // srcdoc (phone chat files and desktop Preview HTML). It inherits this policy, and frame-src
      // also blocks navigating that child away. base-uri allows only `about:` so a page's own
      // `<base href="about:srcdoc">` keeps its `#section` links inside the page.
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-dns-prefetch-control': 'off',
        'cross-origin-resource-policy': 'same-origin',
        'content-security-policy': [
          "default-src 'none'",
          "frame-ancestors 'self'",
          "frame-src 'none'",
          'base-uri about:',
          "form-action 'none'",
          "connect-src 'none'",
          "worker-src 'none'",
          "script-src 'unsafe-inline'",
          "style-src 'unsafe-inline'",
          'img-src data:',
          'font-src data:',
          'media-src data:',
          "webrtc 'block'",
        ].join('; '),
      });
      res.end(
        '<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>' +
          '<iframe title="HTML content" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>',
      );
      return;
    }
    const origin = `https://${req.headers.host}`;
    const chatFrame = deps.policy.originOk(origin) ? origin + HTTP.chatHtmlFrame : '';
    await serveStatic(deps.uiDir, url.pathname, res, chatFrame);
  };
}

async function serveStatic(
  uiDir: string | null,
  pathname: string,
  res: ServerResponse,
  chatFrame: string,
): Promise<void> {
  if (!uiDir) {
    res
      .writeHead(404, { 'content-type': 'text/plain' })
      .end('UI not built. Run `npm run build` or use `npm run dev`.');
    return;
  }
  let rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  let file = path.resolve(uiDir, rel);
  if (!isWithin(uiDir, file)) {
    res.writeHead(403).end();
    return;
  }
  let st = await stat(file).catch(() => null);
  if (!st || st.isDirectory()) {
    if (rel.startsWith('assets/')) {
      res.writeHead(404, { 'cache-control': 'no-store' }).end();
      return;
    }
    // SPA fallback.
    rel = 'index.html';
    file = path.join(uiDir, rel);
    st = await stat(file).catch(() => null);
    if (!st) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('UI not built. Run `npm run build`.');
      return;
    }
  }
  const ext = path.extname(file);
  const headers: Record<string, string> = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'content-length': String(st.size),
    'cache-control': NO_STORE.has(rel)
      ? 'no-store'
      : rel.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600',
  };
  if (ext === '.html') {
    headers['content-security-policy'] = cspFor(chatFrame);
    headers['x-frame-options'] = 'DENY';
  }
  res.writeHead(200, headers);
  // Unlike `pipe`, this closes the file when the client goes away, and ends the response if it cannot be read.
  pipeline(createReadStream(file), res, () => {});
}
