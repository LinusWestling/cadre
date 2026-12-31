import { randomBytes } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fail } from '../../core/errors.ts';
import { mimeOf } from '../../core/fileMime.ts';
import { sensitivePath } from '../../core/linkedFiles.ts';
import { isWithin, resolveOutsideGit } from '../../core/paths.ts';
import { sendFile } from './files.ts';
import { kindOf } from './kinds.ts';

/** Largest file a page may load, and largest page. Files are streamed: this only stops a runaway one. */
const MAX_MB = 100;
const MAX_BYTES = MAX_MB * 1024 * 1024;
/** Pages that keep answering. The one unused for longest goes first: a view does not say when it closes. */
const MAX_PAGES = 32;
const MAX_MISSING = 50;
const MAX_REPORT = 64 * 1024;

/** What `mimeOf` leaves as text or a download, because its files are never run. `nosniff` needs the real type. */
const PAGE_MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

interface Page {
  id: string;
  /** Checkout and HTML file, symlinks followed. */
  root: string;
  file: string;
  /** Every file below it may be read. Null: the HTML file alone. */
  folder: string | null;
  /** Images and styles the HTML itself names, relative to `root`. They may lie elsewhere in the checkout. */
  named: Set<string>;
  missing: Set<string>;
}

const slashed = (p: string) => p.split(path.sep).join('/');
const encoded = (rel: string) => rel.split('/').map(encodeURIComponent).join('/');

function decoded(p: string): string | null {
  try {
    return decodeURIComponent(p);
  } catch {
    return null;
  }
}

/** An element that can name a file, and an attribute that holds the name. */
const NAMES = /^(?:img|source|link|video)\b/i;
const ATTR = /\s(src|href|srcset|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

/**
 * Files named by an <img>, <source>, <link> or <video poster>, resolved against the page's own folder inside the
 * checkout. One tag at a time: matching the whole document instead made every `<` after an unterminated `<img`
 * rescan the rest of the page, which takes minutes per megabyte and holds the daemon's event loop throughout.
 */
export function namedFiles(html: string, rel: string): Set<string> {
  const out = new Set<string>();
  const dir = path.posix.dirname(rel);
  const add = (ref: string): void => {
    const value = ref.trim();
    if (!value || /^(?:[a-z][a-z0-9+.-]*:|[/\\#?])/i.test(value)) return;
    // A browser reads `\` as `/` in a path, so a name written for Windows resolves as the page resolved it.
    const name = decoded(value.split(/[?#]/)[0]?.replaceAll('\\', '/') ?? '');
    if (name) out.add(path.posix.join(dir, name));
  };
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) {
    const end = html.indexOf('>', at + 1);
    if (end < 0) break;
    const tag = html.slice(at + 1, end);
    at = end;
    if (!NAMES.test(tag)) continue;
    for (const [, attr = '', a, b, c] of tag.matchAll(ATTR)) {
      const value = a ?? b ?? c ?? '';
      if (attr.toLowerCase() !== 'srcset') {
        add(value);
        continue;
      }
      // A srcset is a comma-separated list of candidates, each naming a file. A data: URL holds commas of its own.
      if (/^[a-z][a-z0-9+.-]*:/i.test(value.trim())) continue;
      for (const candidate of value.split(',')) add(candidate.trim().split(/\s/)[0] ?? '');
    }
  }
  return out;
}

/**
 * Put before the page's own markup. Some engines do not enforce CSP's WebRTC directive yet, so its constructors go
 * first. The frame's policy stops a link from reaching another document, but Chromium replaces the page with
 * about:blank#blocked in the process: cancel that default action. Click handlers and `#section` links stay intact.
 */
const PRELUDE = `<!doctype html><script>for (const name of ['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection'])
  Object.defineProperty(window, name, {value: undefined, configurable: false, writable: false});
addEventListener('click', event => {
  if (event.defaultPrevented) return;
  const link = event.composedPath().find(node => node instanceof Element && node.matches('a, area'));
  if (!link) return;
  const href = link.getAttribute('href') ?? link.getAttribute('xlink:href');
  if (href === null) return;
  try {
    const url = new URL(href, document.baseURI);
    if (url.protocol === 'javascript:') return;
    if (url.href.includes('#') && url.href.split('#')[0] === location.href.split('#')[0]) return;
  } catch {}
  event.preventDefault();
});</script>`;

/**
 * HTML files from a checkout, on a loopback port of their own (never the app's origin) and in an opaque origin.
 * Each opened page gets an unguessable address that reaches its own folder and nothing else:
 *
 * - `/frame/<id>` is the document the app shows. It holds the page in a sandbox and pins it to its own address.
 * - `/page/<id>/<path in the checkout>` is the page and the files it loads, so relative names work by themselves.
 * - `/report/<id>` is where the browser says what the page's policy blocked.
 */
export class PageServer {
  #pages = new Map<string, Page>();
  #server: Promise<{ server: Server; origin: string }> | null = null;
  #stopped = false;
  #onMissing: (pageId: string, files: string[]) => void;

  /** `onMissing` hears every file a page asked for and did not get, once per change. */
  constructor(onMissing: (pageId: string, files: string[]) => void) {
    this.#onMissing = onMissing;
  }

  /** `root` is the checkout. Without one, the page gets nothing but itself. */
  async open(abs: string, root: string | null): Promise<{ id: string; url: string }> {
    const { origin } = await this.#listen();
    const file = await realpath(abs);
    const base = root ? await realpath(root) : path.dirname(file);
    if (kindOf(file) !== 'html' || !isWithin(base, file)) fail('bad_request', 'not an HTML file');
    if ((await stat(file)).size > MAX_BYTES) fail('bad_request', `the file is over ${MAX_MB} MB`);
    const rel = slashed(path.relative(base, file));
    const page: Page = {
      id: randomBytes(24).toString('base64url'),
      root: base,
      file,
      folder: root ? path.dirname(file) : null,
      named: root ? namedFiles(await readFile(file, 'utf8'), rel) : new Set(),
      missing: new Set(),
    };
    // A stop between the first await and here closed the server: the address would answer nothing.
    if (this.#stopped) fail('internal', 'shutting down');
    this.#pages.set(page.id, page);
    for (const id of this.#pages.keys()) {
      if (this.#pages.size <= MAX_PAGES) break;
      this.#pages.delete(id);
    }
    return { id: page.id, url: `${origin}/frame/${page.id}` };
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#pages.clear();
    const running = await this.#server?.catch(() => null);
    if (!running) return;
    await new Promise<void>((done) => {
      running.server.close(() => done());
      running.server.closeAllConnections();
    });
  }

  #listen() {
    if (this.#stopped) fail('internal', 'shutting down');
    this.#server ??= new Promise((ready, failed) => {
      const server = createServer((req, res) => {
        this.#answer(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
      });
      server.on('error', (error) => {
        // Once it listens it stays ours to close: a connection it could not accept does not end it.
        if (!server.listening) this.#server = null;
        failed(error);
      });
      server.listen(0, '127.0.0.1', () =>
        ready({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
      );
    });
    return this.#server;
  }

  async #answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { origin } = await this.#listen();
    const deny = (code: number) => void res.writeHead(code, { 'cache-control': 'no-store' }).end();
    // DNS rebinding: a foreign name that resolves here is not this server.
    if (`http://${req.headers.host}` !== origin) return deny(421);
    const { pathname } = new URL(req.url ?? '/', origin);
    const [, area, id = '', ...rest] = pathname.split('/');
    const page = this.#pages.get(id);
    if (!page) return deny(404);
    this.#pages.delete(id);
    this.#pages.set(id, page);
    if (area === 'report' && req.method === 'POST') {
      this.#blocked(page, await body(req), origin);
      return deny(204);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405);
    if (area === 'frame') return frame(page, origin, res);
    if (area !== 'page') return deny(404);

    const rel = decoded(rest.join('/'));
    const file = rel === null ? null : await reachable(page, rel);
    const size = file ? await stat(file).then((s) => (s.isFile() ? s.size : null)) : null;
    if (!file || size === null) {
      this.#miss(page, nameIn(page, rel ?? rest.join('/')));
      return deny(404);
    }
    // Ahead of the page itself: one that grew past the limit since it was opened must not be read whole.
    if (size > MAX_BYTES) {
      this.#miss(page, `${nameIn(page, rel ?? '')} (over ${MAX_MB} MB)`, true);
      return deny(413);
    }
    if (file === page.file) {
      const html = `${PRELUDE}${(await readFile(file, 'utf8')).replace(/^\uFEFF/, '')}`;
      res.writeHead(200, {
        ...FILE_HEADERS,
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-dns-prefetch-control': 'off',
        'content-security-policy': pagePolicy(page, origin),
      });
      res.end(req.method === 'HEAD' ? undefined : html);
      return;
    }
    sendFile(req, res, file, size, {
      ...FILE_HEADERS,
      'content-type': PAGE_MIME[path.extname(file).toLowerCase()] ?? mimeOf(file),
      // The address is new each time a page is opened, so nothing stale can come back.
      'cache-control': 'private, max-age=3600',
      'content-security-policy': "sandbox; default-src 'none'",
    });
  }

  /** A CSP report: something outside the page's folder, on the network, or read by `fetch`. */
  #blocked(page: Page, json: string, origin: string): void {
    let uri: unknown;
    try {
      uri = JSON.parse(json)['csp-report']['blocked-uri'];
    } catch {
      return;
    }
    // Also `inline`, `eval` or a bare scheme: not a file.
    if (typeof uri !== 'string' || !/^(?:https?|wss?):\/\//i.test(uri) || !URL.canParse(uri)) return;
    const url = new URL(uri);
    const own = `/page/${page.id}/`;
    if (url.origin !== origin) this.#miss(page, `${url.host}${url.pathname}`);
    else if (url.pathname.startsWith(own)) {
      const rel = url.pathname.slice(own.length);
      this.#miss(page, nameIn(page, decoded(rel) ?? rel));
    } else this.#miss(page, decoded(url.pathname) ?? url.pathname);
  }

  /** `first`: ahead of the rest, so a short message still names it. */
  #miss(page: Page, name: string, first = false): void {
    const short = name.slice(0, 300);
    if (page.missing.has(short) || page.missing.size >= MAX_MISSING) return;
    page.missing = new Set(first ? [short, ...page.missing] : [...page.missing, short]);
    this.#onMissing(page.id, [...page.missing]);
  }
}

const FILE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  // The page has an opaque origin, so to the browser its own files are cross-origin. Fonts and modules need CORS.
  'cross-origin-resource-policy': 'cross-origin',
  'access-control-allow-origin': 'null',
};

function frame(page: Page, origin: string, res: ServerResponse): void {
  const src = `${origin}/page/${page.id}/${encoded(slashed(path.relative(page.root, page.file)))}`;
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // `frame-src` also decides where the page can navigate itself: nowhere but to its own address.
    'content-security-policy': [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      `frame-src ${src}`,
      'frame-ancestors http://127.0.0.1:* http://localhost:*',
      "base-uri 'none'",
      "form-action 'none'",
      'sandbox allow-scripts',
    ].join('; '),
  });
  res.end(
    '<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>' +
      `<iframe title="HTML content" sandbox="allow-scripts" referrerpolicy="no-referrer" src="${src.replaceAll('&', '&amp;')}"></iframe>`,
  );
}

/** No `frame-ancestors` here: the sandboxed frame around the page has an opaque origin, which matches no source. */
function pagePolicy(page: Page, origin: string): string {
  const own = `${origin}/page/${page.id}/`;
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${own}`,
    `style-src 'unsafe-inline' ${own}`,
    `img-src data: blob: ${own}`,
    `font-src data: ${own}`,
    `media-src data: blob: ${own}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    `base-uri ${own}`,
    "webrtc 'block'",
    'sandbox allow-scripts',
    `report-uri ${origin}/report/${page.id}`,
  ].join('; ');
}

/** The real file behind a name the page asked for, or null when it may not have it. */
async function reachable(page: Page, rel: string): Promise<string | null> {
  try {
    const file = await realpath(await resolveOutsideGit(page.root, rel));
    if (file === page.file) return file;
    if (sensitivePath(rel) || sensitivePath(path.relative(page.root, file))) return null;
    if (page.folder && isWithin(page.folder, file)) return file;
    const visual = ['image', 'svg'].includes(kindOf(file)) || path.extname(file).toLowerCase() === '.css';
    return visual && page.named.has(rel) ? file : null;
  } catch {
    return null;
  }
}

/** As the page would write it: relative to its own folder. */
const nameIn = (page: Page, rel: string): string =>
  path.posix.relative(slashed(path.relative(page.root, path.dirname(page.file))), rel) || rel;

async function body(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > MAX_REPORT) return '';
  }
  return text;
}
