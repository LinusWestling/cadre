import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createLogger, daemonLogFile, describeError, LOG_FILE_MAX } from '../src/core/log.ts';
import { tempDir } from './support/tmp.ts';

describe('daemon log file', () => {
  it('keeps every line on disk, child scopes and quiet info lines included', async () => {
    const file = daemonLogFile(await tempDir());
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const log = createLogger('daemon', true, file);
    log.info('started', { port: 1 });
    log.child('hub').warn('delivery failed', { reason: 'limit' });
    expect(spy).toHaveBeenCalledTimes(1); // quiet: only the warning reaches the console
    spy.mockRestore();
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/ info daemon: started \{"port":1\}$/);
    expect(lines[1]).toMatch(/ warn daemon\/hub: delivery failed \{"reason":"limit"\}$/);
  });

  it('starts a new file past the size limit and keeps the old one', async () => {
    const file = daemonLogFile(await tempDir());
    const log = createLogger('daemon', true, file);
    log.info('first');
    writeFileSync(file, 'x'.repeat(LOG_FILE_MAX + 1));
    log.info('after');
    expect(readFileSync(file, 'utf8')).toMatch(/ info daemon: after\n$/);
    expect(readFileSync(`${file}.1`, 'utf8')).toHaveLength(LOG_FILE_MAX + 1);
  });

  it('a log that cannot be written never throws', () => {
    const log = createLogger('daemon', true, path.join('/dev/null', 'no', 'daemon.log'));
    expect(() => log.info('still fine')).not.toThrow();
  });

  it('describes whatever was thrown', () => {
    expect(describeError(new TypeError('bad'))).toMatchObject({ error: 'TypeError: bad' });
    expect(describeError('plain')).toEqual({ error: 'plain' });
  });
});
