import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { CrashEvent } from './crashEvent.ts';

export type CrashTransport = (event: CrashEvent, signal: AbortSignal) => void;

export function createCrashTransport(dsn: string | undefined): CrashTransport | undefined {
  if (!dsn) return;
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return;
  }
  const loopback = url.hostname === '127.0.0.1' && url.protocol === 'http:';
  const project = /^\/(\d+)$/.exec(url.pathname)?.[1];
  if (
    !project ||
    !/^[a-zA-Z0-9]+$/.test(url.username) ||
    url.password ||
    url.search ||
    url.hash ||
    (!loopback &&
      (url.protocol !== 'https:' || !/^o\d+\.ingest\.de\.sentry\.io$/.test(url.hostname) || url.port))
  )
    return;
  const request = loopback ? httpRequest : httpsRequest;
  const key = url.username;
  const endpoint = new URL(`/api/${project}/envelope/`, url.origin);
  return (event, signal) => {
    const event_id = randomUUID().replaceAll('-', '');
    const body = [
      JSON.stringify({ event_id }),
      JSON.stringify({ type: 'event' }),
      JSON.stringify({ ...event, event_id, timestamp: Date.now() / 1000 }),
    ].join('\n');
    // No ambient identity headers, cookies, redirect handling, retries or socket pooling.
    const req = request(
      endpoint,
      {
        method: 'POST',
        agent: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'Content-Length': Buffer.byteLength(body),
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${key}`,
        },
      },
      (response) => response.resume(),
    );
    req.on('error', () => {});
    req.on('socket', (socket) => socket.unref());
    req.end(body);
  };
}
