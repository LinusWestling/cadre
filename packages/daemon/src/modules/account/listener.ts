import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { secretEquals } from '../../core/signing.ts';
import { ticket } from './api.ts';

const PATH = '/signed-in';
const MOST_BYTES = 4096;
/** From the moment the link can exist. */
const WAIT_MS = 60 * 60_000;
/** For the headers and for the whole request. */
const REQUEST_MS = 10_000;

export interface Listener {
  /** Where the browser brings the answer. */
  redirect: string;
  /** Ends the wait if the hour has passed without an answer. For whoever looks before the timer does. */
  check(): void;
  /** Does nothing once the answer is here: the browser's page is still on its way then, and the port closes by itself. */
  close(): void;
}

const style =
  'body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:20vh auto;padding:0 1.5rem}h1{font-size:1.5rem}';
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(style).digest('base64')}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  Connection: 'close',
};

/** Always the same, because nobody knows yet whether the sign-in will finish. */
const page = (name: string) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Go back to ${name}</title><style>${style}</style>
<h1>Go back to ${name}</h1><p>You can close this page. If you aren’t signed in there, press Sign in again.</p></html>
`;

async function text(req: IncomingMessage): Promise<string | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST_BYTES) return;
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** The code, if this is exactly the form that the sign-in page sends to the app that waits with `state`. */
async function codeOf(req: IncomingMessage, host: string, state: string): Promise<string | undefined> {
  const hosts = req.rawHeaders.filter((_, i, all) => i % 2 === 1 && all[i - 1]!.toLowerCase() === 'host');
  if (req.method !== 'POST' || req.url !== PATH || hosts.length !== 1 || hosts[0] !== host) return;
  const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return;
  const body = await text(req);
  if (body === undefined) return;
  const fields = new URLSearchParams(body);
  const code = fields.get('code');
  // Two fields, and both names are there: so neither stands there twice.
  if ([...fields].length !== 2 || !secretEquals(fields.get('state') ?? '', state)) return;
  return ticket.safeParse(code).data;
}

/**
 * Milliseconds on a clock that nobody can set and that goes on while the computer sleeps. Node's own does on macOS
 * and Windows. On Linux it stands still then, and the time since the computer started does not.
 */
const steady = () => (process.platform === 'linux' ? os.uptime() * 1000 : performance.now());

interface Wait {
  name: string;
  state: string;
  /** Called at most once. */
  take(code: string): void;
  /** Nobody came within `WAIT_MS`. Called at most once, by whoever notices first: a call, `check` or the timer. */
  late?(): void;
  elapsed?: () => number;
}

/**
 * Waits on a free port of 127.0.0.1 for the one answer with `state`. Every other call gets a 404 and changes nothing.
 * After the answer, the hour or `close`, nothing listens here.
 */
export async function listen({ name, state, take, late, elapsed = steady }: Wait): Promise<Listener> {
  let open = true;
  let host = '';
  let end = 0;
  const over = () => open && elapsed() >= end;
  /** Nothing is accepted from here on. `last` still goes out before the connections are closed. */
  const shut = (last?: ServerResponse) => {
    open = false;
    clearTimeout(timer);
    server.close();
    if (last) last.once('close', () => server.closeAllConnections());
    else server.closeAllConnections();
  };
  const expire = (last?: ServerResponse) => {
    shut(last);
    late?.();
  };
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const code = await codeOf(req, host, state).catch(() => undefined);
    if (over()) expire(res);
    if (!code || !open) {
      res.writeHead(404, headers).end();
      return;
    }
    shut(res);
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(page(name));
    take(code);
  };
  const server = createServer(
    {
      headersTimeout: REQUEST_MS,
      requestTimeout: REQUEST_MS,
      connectionsCheckingInterval: REQUEST_MS / 2,
      // Without one it is a wrong call like any other.
      requireHostHeader: false,
    },
    (req, res) => void answer(req, res),
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve);
  });
  // One failed connection must not end the wait.
  server.on('error', () => {});
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  end = elapsed() + WAIT_MS;
  // It can be late itself, after sleep for example. So whoever asks compares the time.
  const timer = setTimeout(expire, WAIT_MS).unref();
  return {
    redirect: `http://${host}${PATH}`,
    check: () => void (over() && expire()),
    close: () => void (open && shut()),
  };
}
