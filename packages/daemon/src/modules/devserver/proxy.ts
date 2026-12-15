import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request,
  type Server,
  type ServerResponse,
} from 'node:http';
import net from 'node:net';
import { APP_NAME } from '@aieditor/shared';
import type { Signer } from '../../core/signing.ts';

export const PREVIEW_COOKIE = `${APP_NAME}_preview`;
export const TICKET_PARAM = '__preview_ticket';
const SESSION_TTL_MS = 8 * 3600_000;
export const TICKET_TTL_MS = 60_000;

/**
 * Response headers for the preview frame. A page that refuses to be framed (`X-Frame-Options`,
 * `frame-ancestors`) would stay blank in it. Here that refusal guards nothing: this origin answers only a
 * browser that holds our SameSite cookie, which a page of another site cannot make it send. The rest of the
 * page's policy stays as it is.
 */
export function framable(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const out = { ...headers };
  delete out['x-frame-options'];
  const csp = out['content-security-policy'];
  if (csp !== undefined) {
    // Several policies arrive joined by commas; each is a list of directives.
    const kept = String(csp)
      .split(',')
      .map((policy) =>
        policy
          .split(';')
          .filter((d) => d.trim() && !/^\s*frame-ancestors(\s|$)/i.test(d))
          .join(';')
          .trim(),
      )
      .filter(Boolean)
      .join(', ');
    if (kept) out['content-security-policy'] = kept;
    else delete out['content-security-policy'];
  }
  return out;
}

export interface PreviewProxy {
  port: number;
  /** `http://127.0.0.1:<port>` */
  origin: string;
  close(): Promise<void>;
}

/**
 * A reverse proxy for ONE dev server, on its OWN loopback port (= its own origin, ARCHITECTURE §4.6).
 * The app never serves dev-server content, so its JS cannot read the app's storage or reach /ws
 * with the app's credentials. Access needs a signed cookie that is only ever minted for this
 * (repo, config); the cookie is not a device token and `/ws` never looks at cookies.
 */
export async function startPreviewProxy(opts: {
  signer: Signer;
  scope: string;
  /** Resolves the live target each request (the dev server may bind 127.0.0.1 or ::1). */
  target: () => { host: string; port: number };
  /** Extra Host headers to accept, read per request (the remote preview origin comes and goes, W5). */
  allowedHosts?: string[] | (() => string[]);
}): Promise<PreviewProxy> {
  const { signer, scope } = opts;
  let port = 0;
  const hostOk = (h: string | undefined) =>
    !!h &&
    [
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `[::1]:${port}`,
      ...((typeof opts.allowedHosts === 'function' ? opts.allowedHosts() : opts.allowedHosts) ?? []),
    ].includes(h);

  const hasSession = (req: IncomingMessage) => {
    const jar = String(req.headers.cookie ?? '');
    for (const part of jar.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === PREVIEW_COOKIE && signer.verify(v.join('='), 'preview-session')?.s === scope) return true;
    }
    return false;
  };
  /** Our cookie must never reach the untrusted dev server. */
  const cleanCookie = (raw: string | undefined) =>
    raw
      ?.split(';')
      .filter((p) => p.trim().split('=')[0] !== PREVIEW_COOKIE)
      .join(';')
      .trim() || undefined;

  const headersFor = (req: IncomingMessage, t: { host: string; port: number }) => {
    const host = `${t.host.includes(':') ? `[${t.host}]` : t.host}:${t.port}`;
    const h = { ...req.headers, host };
    // The page's own requests carry this proxy's origin: to the server they are same-origin, and one that
    // checks (HMR sockets, forms) would refuse them. Any other origin passes through untouched.
    if (h.origin && hostOk(h.origin.replace(/^https?:\/\//, ''))) h.origin = `http://${host}`;
    const c = cleanCookie(req.headers.cookie);
    if (c) h.cookie = c;
    else delete h.cookie;
    return h;
  };

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('referrer-policy', 'no-referrer');
    if (!hostOk(req.headers.host)) {
      res.writeHead(421).end('misdirected');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x');
    const ticket = url.searchParams.get(TICKET_PARAM);
    if (ticket) {
      if (signer.verify(ticket, 'preview-ticket')?.s !== scope) {
        res.writeHead(403, { 'content-type': 'text/plain' }).end('invalid or expired preview link');
        return;
      }
      const { token } = signer.sign({ k: 'preview-session', s: scope }, SESSION_TTL_MS);
      url.searchParams.delete(TICKET_PARAM);
      res.writeHead(302, {
        'set-cookie': `${PREVIEW_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
        location: `${url.pathname}${url.search}`,
        'cache-control': 'no-store',
      });
      res.end();
      return;
    }
    if (!hasSession(req)) {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('preview access needed: open it from the app');
      return;
    }
    const t = opts.target();
    const up = request(
      { host: t.host, port: t.port, method: req.method, path: req.url, headers: headersFor(req, t) },
      (ur) => {
        const headers = framable(ur.headers);
        const loc = headers.location;
        if (typeof loc === 'string') {
          headers.location = loc.replace(
            new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${t.port}`),
            // Relative: resolves against whichever origin the browser used (loopback or the remote preview host).
            '',
          );
        }
        res.writeHead(ur.statusCode ?? 502, headers);
        ur.pipe(res);
      },
    );
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('dev server not reachable');
    });
    req.pipe(up);
  });

  // WebSocket / HMR upgrades: same checks, then a raw pipe.
  server.on('upgrade', (req, socket, head) => {
    if (!hostOk(req.headers.host) || !hasSession(req)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const t = opts.target();
    const up = net.connect(t.port, t.host, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      const h = headersFor(req, t);
      for (const [k, v] of Object.entries(h)) {
        if (v === undefined) continue;
        for (const x of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${x}`);
      }
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
    socket.on('close', () => up.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  port = (server.address() as net.AddressInfo).port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
