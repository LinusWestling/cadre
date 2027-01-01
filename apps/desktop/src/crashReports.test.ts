import { createServer } from 'node:http';
import path from 'node:path';
import { APP_SLUG, describeCrashError } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import { crashEvent, scrubCrashError, scrubCrashExit } from './crashEvent.ts';
import { createCrashReporter, desktopCrashReports } from './crashReports.ts';
import { createCrashTransport } from './crashTransport.ts';

const build = { version: '1.1.0-beta.99', osName: 'macOS', osVersion: '26.2', arch: 'arm64' };
const rendererAsset = 'http://127.0.0.1:34012/assets/index-AZiu.js';
const files = new Map([[rendererAsset, 'ui/assets/index-AZiu.js']]);
const error = {
  name: 'TypeError',
  code: 'ENOENT',
  stack: `TypeError\n    at openWindow (${rendererAsset}:12:34)`,
};

describe('desktop crash reports', () => {
  it('requires a current consent generation, cancels in-flight requests and sends no history', () => {
    const send = vi.fn();
    const reporter = createCrashReporter(send, build);
    reporter.capture('renderer', reporter.generation(), error, files);
    reporter.mainError(new Error('before consent'), files);
    reporter.exit('daemon', 'unexpected-exit', 13);
    expect(send).not.toHaveBeenCalled();

    reporter.setChoice(true);
    const granted = reporter.generation();
    reporter.capture('renderer', 0, error, files);
    expect(send).not.toHaveBeenCalled();
    reporter.capture('renderer', granted, error, files);
    expect(send).toHaveBeenCalledTimes(1);
    const signal = send.mock.calls[0]?.[1] as AbortSignal;
    expect(signal.aborted).toBe(false);

    reporter.setChoice(false);
    expect(signal.aborted).toBe(true);
    reporter.capture('renderer', granted, {}, files);
    reporter.mainError(new Error('after opt-out'), files);
    reporter.exit('daemon', 'unexpected-exit', 14);
    reporter.setChoice(true);
    reporter.capture('daemon', granted, error, files);
    expect(send).toHaveBeenCalledTimes(1);
    reporter.capture('daemon', reporter.generation(), error, files);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('persists an answer for the next launch and turns off before saving finishes', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(path.join(tmpdir(), 'crash-consent-'));
    const dsn = 'http://fake@127.0.0.1:1/1';
    try {
      const first = await desktopCrashReports(dsn, build, dir);
      expect(first.choice()).toBe(null);
      await first.saveChoice(true);
      const next = await desktopCrashReports(dsn, build, dir);
      expect(next.choice()).toBe(true);
      const write = next.saveChoice(false);
      expect(next.generation()).toBe(0);
      await write;
      expect((await desktopCrashReports(dsn, build, dir)).choice()).toBe(false);
      const unconfigured = await desktopCrashReports(undefined, build, dir);
      await unconfigured.saveChoice(true);
      expect(unconfigured.choice()).toBeUndefined();
      expect(unconfigured.generation()).toBe(0);
      expect((await desktopCrashReports(dsn, build, dir)).choice()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the session quota across consent changes and deduplicates sanitized errors', () => {
    const send = vi.fn(() => {
      throw new Error('transport failed');
    });
    const reporter = createCrashReporter(send, build);
    reporter.setChoice(true);
    for (let n = 0; n < 30; n++)
      reporter.capture('main', reporter.generation(), { ...error, message: n }, files);
    expect(send).toHaveBeenCalledTimes(1);
    for (let n = 0; n < 30; n++) reporter.exit('daemon', 'unexpected-exit', n);
    reporter.setChoice(false);
    reporter.setChoice(true);
    reporter.exit('renderer', 'oom', 1);
    expect(send).toHaveBeenCalledTimes(12);
  });

  it.each([
    ['1.1.0-beta.99', 'beta'],
    ['1.1.0', 'official'],
  ])('tags release %s', (version, channel) => {
    expect(crashEvent({ ...build, version }, 'daemon', scrubCrashExit('unexpected-exit', 15))).toMatchObject({
      environment: channel,
      release: `${APP_SLUG}@${version}`,
      tags: { channel, process: 'daemon', arch: 'arm64' },
      contexts: { os: { name: 'macOS', version: '26.2' } },
      sdk: { settings: { infer_ip: 'never' } },
      exception: { values: [{ type: 'ProcessExit', value: 'unexpected-exit (15)' }] },
    });
  });

  it('allowlists app locations, names and codes and bounds circular causes and aggregates', () => {
    const secrets = [
      '/Users/alice/private-repo/customer.txt',
      'C:\\Users\\alice\\private-repo\\customer.txt',
      '/home/alice/private-repo/customer.txt',
      'sk-token-123',
      'please read my secret prompt',
      'https://example.test/?q=secret#token=fragment-token',
    ];
    const leaf = Object.assign(new TypeError(secrets.join(' ')), { code: 'ENOENT' });
    leaf.stack = `TypeError: ${secrets.join(' ')}\n${secrets.map((s) => `    at token (${s}:2:3)`).join('\n')}
    at ${secrets[3]} (${rendererAsset}:22:33)
    at openWindow (${rendererAsset}:12:34)
    at startDaemon (${rendererAsset}#token=fragment-token:4:5)`;
    const cause = new Error('another secret');
    cause.name = 'PrivateRepoError';
    const big = Object.assign(new Error(), { stack: 'x'.repeat(1_000_000), code: 'SECRET_CODE' });
    const aggregate = new AggregateError(
      [leaf, big, 'private prompt', ...Array(100).fill(new Error())],
      secrets[0],
      { cause },
    );
    cause.cause = aggregate;
    const values = scrubCrashError(describeCrashError(aggregate), files);
    expect(values).toHaveLength(6);
    expect(values.at(-1)).toMatchObject({ type: 'AggregateError', mechanism: { is_exception_group: true } });
    expect(values[0]).toMatchObject({ type: 'Error', mechanism: { source: 'cause' } });
    expect(values[1]).toMatchObject({ type: 'TypeError', value: 'ENOENT', mechanism: { source: 'errors' } });
    expect(values[1]?.stacktrace?.frames).toEqual([
      {
        filename: 'ui/assets/index-AZiu.js',
        abs_path: 'app:///ui/assets/index-AZiu.js',
        function: 'openWindow',
        lineno: 12,
        colno: 34,
        in_app: true,
      },
      {
        filename: 'ui/assets/index-AZiu.js',
        abs_path: 'app:///ui/assets/index-AZiu.js',
        function: undefined,
        lineno: 22,
        colno: 33,
        in_app: true,
      },
    ]);
    const sent = JSON.stringify(values);
    for (const secret of [...secrets, 'PrivateRepoError', 'SECRET_CODE', 'alice', 'fragment-token']) {
      expect(sent).not.toContain(secret);
    }
    const circular = { cause: {} };
    circular.cause = circular;
    expect(scrubCrashError(circular, files)).toHaveLength(1);
    expect(scrubCrashExit('crashed /private-file', 1)).toEqual([]);
  });

  it('sends one error envelope to a fake DSN and rejects unsafe or missing DSNs', async () => {
    expect(createCrashTransport(undefined)).toBeUndefined();
    expect(createCrashTransport('http://fake@192.0.2.1/42')).toBeUndefined();
    expect(createCrashTransport('https://fake@o123.ingest.de.sentry.io.example.test/42')).toBeUndefined();
    const receive = vi.fn();
    const server = createServer((req, res) => {
      req.setEncoding('utf8');
      let body = '';
      req.on('data', (part) => {
        body += part;
      });
      req.on('end', () => {
        receive(req.url, req.headers, body);
        res.end();
      });
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing local server');
      const transport = createCrashTransport(`http://fake@127.0.0.1:${address.port}/42`);
      const reporter = createCrashReporter(transport, build);
      reporter.setChoice(true);
      reporter.capture('renderer', reporter.generation(), error, files);
      await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
      const [url, headers, body] = receive.mock.calls[0] ?? [];
      expect(url).toBe('/api/42/envelope/');
      expect(headers).toMatchObject({ 'x-sentry-auth': 'Sentry sentry_version=7, sentry_key=fake' });
      const [envelope, item, event] = (body as string).split('\n').map((line) => JSON.parse(line));
      expect(envelope).toEqual({ event_id: event.event_id });
      expect(item).toEqual({ type: 'event' });
      expect(event).toEqual({
        ...crashEvent(build, 'renderer', scrubCrashError(error, files)),
        event_id: expect.any(String),
        timestamp: expect.any(Number),
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
