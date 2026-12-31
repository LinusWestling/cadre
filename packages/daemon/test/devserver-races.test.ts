import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { DevServerLog, DevServerState, PreviewDriver } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectServers } from '../src/modules/devserver/detect.ts';
import { registerDevServer } from '../src/modules/devserver/index.ts';
import { type PreviewProxy, startPreviewProxy } from '../src/modules/devserver/proxy.ts';
import { stopWindowsListener } from '../src/modules/devserver/windows.ts';
import { device, type TestContext, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { emptyRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';

vi.mock('../src/modules/devserver/windows.ts', () => ({ stopWindowsListener: vi.fn(async () => {}) }));

// The seams: no lsof in these tests, and the proxy factory can be slowed down or made to fail.
vi.mock('../src/modules/devserver/proxy.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/modules/devserver/proxy.ts')>();
  return { ...real, startPreviewProxy: vi.fn(real.startPreviewProxy) };
});
vi.mock('../src/modules/devserver/detect.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/modules/devserver/detect.ts')>();
  return { ...real, detectServers: vi.fn(async () => []) };
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const fakeProxy = (port: number): PreviewProxy & { close: ReturnType<typeof vi.fn> } => ({
  port,
  origin: `http://127.0.0.1:${port}`,
  close: vi.fn(async () => {}),
});

let dev: ReturnType<typeof registerDevServer>;
const preview = vi.fn<PreviewDriver>();
let t: TestContext;
let repoDir: string;
let repoId: string;
const strays: number[] = [];

const stopDaemon = async () => {
  for (const f of t.ctx.onStop.splice(0)) await f();
};
const states = async () => {
  const res = await t.call('devserver.state', { repoId });
  if (!res.ok) throw new Error(res.error.message);
  return res.result as DevServerState[];
};

describe('device access', () => {
  it('rejects dev-server RPCs from a paired device', async () => {
    for (const method of [
      'devserver.takeOver',
      'devserver.configs',
      'devserver.state',
      'devserver.start',
      'devserver.stop',
      'devserver.logs',
      'devserver.logTail',
    ]) {
      await expect(t.call(method, { repoId, configId: 'web' }, device)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
    }
  });
});

beforeEach(async () => {
  t = await testContext();
  preview.mockReset().mockResolvedValue({ text: 'Demo', controls: [] });
  dev = registerDevServer(t.router, t.ctx, { preview, agentProcesses: () => new Map([[77, 'then']]) });
  const repo = await emptyRepo();
  repoDir = repo.dir;
  repoId = (await t.repos.open(repo.dir)).id;
});

afterEach(async () => {
  await stopDaemon();
  // Whatever a broken build left behind.
  for (const pid of strays.splice(0)) {
    if (!(pid > 0)) continue; // kill(0) would hit our own process group
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
  vi.mocked(startPreviewProxy).mockReset();
  vi.mocked(startPreviewProxy).mockImplementation(
    (
      await vi.importActual<typeof import('../src/modules/devserver/proxy.ts')>(
        '../src/modules/devserver/proxy.ts',
      )
    ).startPreviewProxy,
  );
  vi.mocked(detectServers).mockReset();
  vi.mocked(detectServers).mockResolvedValue([]);
});

describe('agent preview access', () => {
  it('discovers the caller’s server on demand before the first desktop poll', async () => {
    const cwd = await realpath(repoDir);
    const caller = await t.sessions.create({ repoId, cwd, provider: 'codex' });
    vi.mocked(detectServers).mockResolvedValue([
      { pid: 51, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd },
    ]);
    await expect(dev.interact(caller, {})).resolves.toMatchObject({ text: 'Demo' });
    expect(detectServers).toHaveBeenCalledOnce();
  });
  it('reads managed state independently of external discovery', async () => {
    const result = await t.call('devserver.state', { repoId, scope: 'managed' });
    expect(result).toMatchObject({ ok: true, result: [] });
    expect(detectServers).not.toHaveBeenCalled();
  });
  it('lets the desktop take over only its current request, without sharing inputs', async () => {
    const cwd = await realpath(repoDir);
    const caller = await t.sessions.create({ repoId, cwd, provider: 'codex' });
    vi.mocked(detectServers).mockResolvedValue([
      { pid: 51, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd },
    ]);
    preview.mockImplementation(
      (_origins, _input, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }),
    );
    const response = expect(
      dev.interact(caller, { steps: [{ action: 'type', selector: '#login', text: 'private' }] }),
    ).rejects.toThrow('cancelled');
    await eventually(() => preview.mock.calls.length === 1, { what: 'agent interaction' });
    const activity = () => t.events.filter((e) => e.topic === 'devserver.activity').map((e) => e.data);
    const { requestId } = activity().at(-1) as { requestId: string };
    expect(activity().at(-1)).toMatchObject({ phase: 'acting', configs: ['detected:4321'] });
    expect(JSON.stringify(activity())).not.toContain('private');
    await t.call('devserver.takeOver', { repoId: 'other', requestId });
    expect(preview.mock.calls[0]?.[2].aborted).toBe(false);
    await t.call('devserver.takeOver', { repoId, requestId });
    await response;
    expect(activity().at(-1)).toMatchObject({ phase: 'failed' });
  });

  it.skipIf(process.platform === 'win32')(
    'waits for the managed launch already in progress, and refreshes tickets without a scan',
    async () => {
      const cwd = await realpath(repoDir);
      const caller = await t.sessions.create({ repoId, cwd, provider: 'codex' });
      const port = await freePort();
      const configs = [
        {
          id: 'web',
          name: 'web',
          port,
          command: `exec node -e "setTimeout(()=>require('net').createServer().listen(${port},'127.0.0.1'),200)"`,
        },
      ];
      await t.call('devserver.saveConfigs', { repoId, configs });
      const started = await t.call('devserver.start', { repoId, configId: 'web' });
      expect(started).toMatchObject({ ok: true, result: { status: 'starting' } });
      await expect(dev.interact(caller, {})).resolves.toMatchObject({ text: 'Demo' });
      const refreshed = await t.call('devserver.state', { repoId, scope: 'known' });
      expect(refreshed).toMatchObject({ ok: true, result: [{ previewUrl: expect.any(String) }] });
      expect(detectServers).not.toHaveBeenCalled();
    },
  );

  it('only offers the live checkout proxy, even for a chat owned by the main project', async () => {
    const root = await realpath(repoDir);
    const caller = await t.sessions.create({ repoId: 'parent', cwd: root, provider: 'codex' });
    await expect(dev.interact(caller, {})).rejects.toThrow('Open Preview');
    const listener = { pid: 51, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd: root };
    vi.mocked(detectServers).mockResolvedValue([
      listener,
      { ...listener, port: 4322, cwd: path.dirname(root) },
    ]);
    vi.mocked(startPreviewProxy)
      .mockResolvedValueOnce(fakeProxy(51000))
      .mockResolvedValueOnce(fakeProxy(51001));
    await states();
    await expect(dev.interact({ ...caller, worktreePath: path.dirname(root) }, {})).rejects.toThrow(
      'Open Preview',
    );
    expect(preview).not.toHaveBeenCalled();
    await expect(dev.interact(caller, { screenshot: true })).resolves.toMatchObject({ text: 'Demo' });
    expect(preview).toHaveBeenCalledWith(
      ['http://127.0.0.1:51000'],
      { screenshot: true },
      expect.any(AbortSignal),
    );
  });

  it('rechecks a detected listener before handing its origin to the desktop', async () => {
    const cwd = await realpath(repoDir);
    const caller = await t.sessions.create({ repoId, cwd, provider: 'codex' });
    const server = { pid: 51, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd };
    vi.mocked(detectServers)
      .mockResolvedValueOnce([server])
      .mockResolvedValueOnce([{ ...server, cwd: path.dirname(cwd) }]);
    await states();
    await expect(dev.interact(caller, {})).rejects.toThrow('Preview changed');
    expect(preview).not.toHaveBeenCalled();
  });

  it('waits for an older poll and then rechecks ownership before previewing', async () => {
    const cwd = await realpath(repoDir);
    const caller = await t.sessions.create({ repoId, cwd, provider: 'codex' });
    const server = { pid: 51, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd };
    let release = () => {};
    const pending = new Promise<(typeof server)[]>((resolve) => {
      release = () => resolve([server]);
    });
    vi.mocked(detectServers)
      .mockResolvedValueOnce([server])
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce([{ ...server, cwd: path.dirname(cwd) }]);
    await states();
    const now = Date.now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 2000);
    try {
      const poll = states();
      await eventually(() => vi.mocked(detectServers).mock.calls.length === 2, { what: 'pending poll' });
      const request = expect(dev.interact(caller, {})).rejects.toThrow('Preview changed');
      release();
      await Promise.all([poll, request]);
      expect(detectServers).toHaveBeenCalledTimes(3);
      expect(preview).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('rejects concurrent edits and cancels pending steps on session removal or shutdown', async () => {
    const cwd = await realpath(repoDir);
    const caller = await t.sessions.create({ repoId, cwd, provider: 'codex' });
    vi.mocked(detectServers).mockResolvedValue([
      { pid: 51, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd },
    ]);
    await states();
    preview.mockImplementation(
      (_origins, _input, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }),
    );
    const first = expect(dev.interact(caller, {})).rejects.toThrow('cancelled');
    await expect(dev.interact(caller, {})).rejects.toThrow('Another agent');
    await eventually(() => preview.mock.calls.length === 1, { what: 'desktop preview request' });
    t.bus.emit('session.removed', { sessionId: caller.id });
    await first;
    const archived = expect(dev.interact({ ...caller, id: 'archive' }, {})).rejects.toThrow('cancelled');
    t.bus.emit('session.updated', { ...caller, id: 'archive', archived: true });
    await archived;
    await expect(dev.interact({ ...caller, archived: true }, {})).rejects.toThrow('no longer active');
    const second = expect(dev.interact({ ...caller, id: 'next' }, {})).rejects.toThrow('cancelled');
    await stopDaemon();
    await second;
  });
});

describe('devserver process races', () => {
  it('starts a new log exactly once per run and streams both output pipes', async () => {
    const configs = [
      { id: 'metro', name: 'Metro', port: await freePort(), command: 'echo bundling; echo warning >&2' },
    ];
    await t.call('devserver.saveConfigs', { repoId, configs });
    for (let run = 1; run <= 2; run++) {
      expect((await t.call('devserver.start', { repoId, configId: 'metro' })).ok).toBe(true);
      await eventually(async () => (await states()).some((s) => s.status === 'stopped'), {
        what: 'the run to finish',
      });
      const chunks = t.events.filter((e) => e.topic === 'devserver.log').map((e) => e.data as DevServerLog);
      expect(new Set(chunks.map((c) => c.runId)).size).toBe(run);
      const runId = chunks.at(-1)?.runId;
      const tail = chunks
        .filter((c) => c.runId === runId)
        .map((c) => c.chunk)
        .join('');
      expect(tail).toContain('bundling\n');
      expect(tail).toContain('warning\n');
      expect(await t.call('devserver.logTail', { repoId, configId: 'metro' })).toMatchObject({
        result: { runId, end: tail.length, chunk: tail },
      });
      expect(await t.call('devserver.logs', { repoId, configId: 'metro' })).toMatchObject({ result: tail });
    }
  });

  it('two concurrent starts of one config spawn once, and stop cleans that one up', async () => {
    const port = await freePort();
    // Never listens: the run stays "starting", the window where a second start used to slip through.
    const configs = [{ id: 'web', name: 'web', port, command: 'echo $$ >> pids.txt; exec sleep 30' }];
    expect((await t.call('devserver.saveConfigs', { repoId, configs })).ok).toBe(true);

    const [a, b] = await Promise.all([
      t.call('devserver.start', { repoId, configId: 'web' }),
      t.call('devserver.start', { repoId, configId: 'web' }),
    ]);
    expect(a.ok && b.ok).toBe(true);

    const pidsFile = path.join(repoDir, 'pids.txt');
    const read = async () =>
      (await readFile(pidsFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
    await eventually(async () => (await read()).length > 0, { what: 'the dev server to spawn' });
    // Give a second spawn, if any, time to write its pid.
    await new Promise((r) => setTimeout(r, 300));
    const pids = await read();
    strays.push(...pids);
    expect(pids).toHaveLength(1);

    await stopDaemon();
    await eventually(() => pids.every((p) => !alive(p)), { what: 'every spawned server to be stopped' });
  });

  it('a dev server whose spawn fails ends crashed, can be restarted, and shutdown does not hang', async () => {
    // A working directory the shell cannot enter: the spawn itself fails (no pid, no 'exit' event).
    const locked = path.join(repoDir, 'locked');
    await mkdir(locked);
    await chmod(locked, 0o000);
    try {
      const configs = [
        { id: 'web', name: 'web', port: await freePort(), command: 'sleep 30', cwd: 'locked' },
      ];
      expect((await t.call('devserver.saveConfigs', { repoId, configs })).ok).toBe(true);
      expect((await t.call('devserver.start', { repoId, configId: 'web' })).ok).toBe(true);
      await eventually(async () => (await states()).find((s) => s.configId === 'web')?.status === 'crashed', {
        what: 'the failed spawn to settle as crashed',
      });
      // Not stuck as "already running": a second start spawns (and fails) again.
      expect((await t.call('devserver.start', { repoId, configId: 'web' })).ok).toBe(true);
      await eventually(async () => (await states()).find((s) => s.configId === 'web')?.status === 'crashed', {
        what: 'the second attempt to settle',
      });
      await Promise.race([
        stopDaemon(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown hung')), 5_000)),
      ]);
    } finally {
      await chmod(locked, 0o700);
    }
  });

  it('concurrent state reads bind one proxy for a detected server, closed on shutdown', async () => {
    vi.mocked(detectServers).mockResolvedValue([
      { pid: 1, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd: repoDir },
    ]);
    const proxies: Array<ReturnType<typeof fakeProxy>> = [];
    vi.mocked(startPreviewProxy).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50));
      const p = fakeProxy(50_000 + proxies.length);
      proxies.push(p);
      return p;
    });

    const [s1, s2] = await Promise.all([states(), states()]);
    expect(startPreviewProxy).toHaveBeenCalledTimes(1);
    expect(s1[0]?.previewUrl).toContain(proxies[0]?.origin);
    expect(s2[0]?.previewUrl).toContain(proxies[0]?.origin);

    await stopDaemon();
    expect(proxies[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('looks in a plain folder too, with what its agents started', async () => {
    const dir = await realpath(await tempDir());
    const folder = (await t.repos.open(dir, true)).id;
    expect((await t.call('devserver.state', { repoId: folder })).ok).toBe(true);
    expect(detectServers).toHaveBeenCalledWith(
      [dir],
      expect.anything(),
      new Map([[77, 'then']]),
      expect.any(AbortSignal),
    );
  });

  it('stops only the detected server the user saw, not the one that has its port now', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    try {
      const server = { name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd: repoDir };
      vi.mocked(startPreviewProxy).mockImplementation(async () => fakeProxy(50_000));
      vi.mocked(detectServers).mockResolvedValue([{ ...server, pid: 999_001 }]);
      const [shown] = await states();
      vi.mocked(detectServers).mockResolvedValue([{ ...server, pid: 999_002 }]);
      const stop = {
        repoId,
        configId: shown?.configId,
        pid: shown?.pid,
        instanceId: shown?.detected?.instanceId,
      };
      expect(await t.call('devserver.stop', stop)).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(kill).not.toHaveBeenCalled();
      const [replacement] = await states();
      expect(
        (
          await t.call('devserver.stop', {
            ...stop,
            pid: 999_002,
            instanceId: replacement?.detected?.instanceId,
          })
        ).ok,
      ).toBe(true);
      expect(kill).toHaveBeenCalledWith(999_002, 'SIGTERM');
    } finally {
      kill.mockRestore();
    }
  });

  it('keeps the proxy if the OS refuses Stop', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('denied'), { code: 'EPERM' });
    });
    try {
      vi.mocked(detectServers).mockResolvedValue([
        { pid: 51, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd: repoDir },
      ]);
      const [shown] = await states();
      expect(
        await t.call('devserver.stop', {
          repoId,
          configId: shown?.configId,
          pid: shown?.pid,
          instanceId: shown?.detected?.instanceId,
        }),
      ).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect((await states())[0]?.detected?.instanceId).toBe(shown?.detected?.instanceId);
    } finally {
      kill.mockRestore();
    }
  });

  it('rejects Stop after PID reuse and retires the old proxy', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    try {
      const server = {
        pid: 999_001,
        name: 'node',
        port: 4321,
        host: '127.0.0.1',
        command: 'node dev',
        cwd: repoDir,
      };
      const proxy = fakeProxy(50_000);
      vi.mocked(startPreviewProxy).mockResolvedValueOnce(proxy);
      vi.mocked(detectServers)
        .mockResolvedValueOnce([{ ...server, started: '100' }])
        .mockResolvedValue([{ ...server, started: '200' }]);
      const [shown] = await states();
      expect(
        await t.call('devserver.stop', {
          repoId,
          configId: shown?.configId,
          pid: shown?.pid,
          instanceId: shown?.detected?.instanceId,
        }),
      ).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(kill).not.toHaveBeenCalled();
      expect(proxy.close).toHaveBeenCalledOnce();
      // Even if the daemon already refreshed its list, a delayed Stop from the old UI must fail.
      vi.mocked(startPreviewProxy).mockResolvedValueOnce(fakeProxy(50_001));
      const [replacement] = await states();
      expect(replacement?.detected?.instanceId).not.toBe(shown?.detected?.instanceId);
      const old = {
        repoId,
        configId: shown?.configId,
        pid: shown?.pid,
        instanceId: shown?.detected?.instanceId,
      };
      expect(await t.call('devserver.stop', { repoId, configId: old.configId, pid: old.pid })).toMatchObject({
        ok: false,
        error: { code: 'conflict' },
      });
      expect(await t.call('devserver.stop', old)).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(kill).not.toHaveBeenCalled();
      expect(
        (await t.call('devserver.stop', { ...old, instanceId: replacement?.detected?.instanceId })).ok,
      ).toBe(true);
      if (process.platform === 'win32') {
        expect(stopWindowsListener).toHaveBeenCalledExactlyOnceWith(
          server.pid,
          '200',
          expect.any(AbortSignal),
        );
        expect(kill).not.toHaveBeenCalled();
      } else {
        expect(stopWindowsListener).not.toHaveBeenCalled();
        expect(kill).toHaveBeenCalledWith(server.pid, 'SIGTERM');
      }
    } finally {
      kill.mockRestore();
    }
  });

  it('keeps an external scan failure when an agent requests a fresh scan', async () => {
    const caller = await t.sessions.create({ repoId, cwd: await realpath(repoDir), provider: 'codex' });
    let reject!: (e: Error) => void;
    vi.mocked(detectServers).mockImplementationOnce(
      () =>
        new Promise((_, no) => {
          reject = no;
        }),
    );
    const poll = t.call('devserver.state', { repoId, scope: 'external' });
    await eventually(() => !!reject);
    const agent = dev.interact(caller, {}).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 80));
    reject(new Error('process list failed'));
    await agent;
    expect(await poll).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
  it('explains how to use a managed server when discovery fails', async () => {
    const caller = await t.sessions.create({ repoId, cwd: await realpath(repoDir), provider: 'codex' });
    vi.mocked(detectServers).mockRejectedValue(new Error('private details'));
    await states();
    await expect(dev.interact(caller, {})).rejects.toThrow(
      'discovery failed. See app_guide for .cadre/run.json',
    );
    expect(preview).not.toHaveBeenCalled();
  });

  it('does not call a server stopped when the process list could not be read', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    try {
      vi.mocked(detectServers).mockRejectedValue(new Error('lsof timed out'));
      const r = await t.call('devserver.stop', { repoId, configId: 'detected:4321', pid: 999_001 });
      expect(r).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('Nothing was stopped') },
      });
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it('joins a scan that is still running, and one that ends after shutdown binds nothing', async () => {
    let finish: () => void = () => {};
    vi.mocked(detectServers).mockImplementation(async () => {
      await new Promise<void>((r) => {
        finish = r;
      });
      return [{ pid: 1, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd: repoDir }];
    });
    const first = states();
    await eventually(() => vi.mocked(detectServers).mock.calls.length === 1, { what: 'the scan' });
    await new Promise((r) => setTimeout(r, 1_700)); // past the cache time
    const second = states();
    await new Promise((r) => setTimeout(r, 100));
    expect(detectServers).toHaveBeenCalledTimes(1);
    await stopDaemon();
    expect(vi.mocked(detectServers).mock.calls[0]?.[3]?.aborted).toBe(true);
    finish();
    expect(await Promise.all([first, second])).toEqual([[], []]);
    expect(startPreviewProxy).not.toHaveBeenCalled();
  });

  it('a detected-server proxy that finishes binding after shutdown began is closed', async () => {
    vi.mocked(detectServers).mockResolvedValue([
      { pid: 1, name: 'node', port: 4321, host: '127.0.0.1', command: 'node dev', cwd: repoDir },
    ]);
    const proxy = fakeProxy(50_000);
    let release: () => void = () => {};
    vi.mocked(startPreviewProxy).mockImplementation(async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return proxy;
    });

    const read = states();
    await eventually(() => vi.mocked(startPreviewProxy).mock.calls.length === 1, { what: 'the proxy bind' });
    const stopped = stopDaemon();
    // Bind finishes once shutdown has already dealt with detected servers.
    await new Promise((r) => setTimeout(r, 50));
    release();
    const [s] = await Promise.all([read, stopped]);
    expect(proxy.close).toHaveBeenCalledTimes(1);
    expect(s[0]?.previewUrl).toBeUndefined();
  });

  it('a proxy that fails to bind stops the dev server instead of leaving it starting', async () => {
    const port = await freePort();
    const server = `require('net').createServer().listen(${port}, '127.0.0.1'); console.log('pid', process.pid)`;
    const configs = [{ id: 'web', name: 'web', port, command: `exec node -e "${server}"` }];
    expect((await t.call('devserver.saveConfigs', { repoId, configs })).ok).toBe(true);
    vi.mocked(startPreviewProxy).mockRejectedValueOnce(new Error('bind failed'));

    const started = await t.call('devserver.start', { repoId, configId: 'web' });
    expect(started.ok).toBe(true);
    const pid = (started.ok && (started.result as DevServerState).pid) || 0;
    strays.push(pid);

    const s = await eventually(
      async () => {
        const web = (await states()).find((x) => x.configId === 'web');
        return web?.status !== 'starting' && web;
      },
      { timeoutMs: 8000, what: 'the run to leave "starting"' },
    );
    expect(s.status).toBe('stopped');
    const logs = await t.call('devserver.logs', { repoId, configId: 'web' });
    expect(logs.ok && logs.result).toContain('Preview proxy failed: bind failed');
    await eventually(() => !alive(pid), { what: 'the dev server to be killed' });
    expect(
      t.events.some((e) => e.topic === 'devserver.state' && (e.data as DevServerState).status === 'stopped'),
    ).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'a server stopped while still starting stays stopped when something else takes its port',
    async () => {
      const port = await freePort();
      const configs = [{ id: 'web', name: 'web', port, command: 'exec sleep 30' }];
      await t.call('devserver.saveConfigs', { repoId, configs });
      expect((await t.call('devserver.start', { repoId, configId: 'web' })).ok).toBe(true);
      await t.call('devserver.stop', { repoId, configId: 'web' });

      const other = net.createServer();
      await new Promise<void>((resolve) => other.listen(port, '127.0.0.1', resolve));
      try {
        // Longer than the interval the stopped run used to go on probing with.
        await new Promise((resolve) => setTimeout(resolve, 900));
        expect((await states()).find((s) => s.configId === 'web')?.status).toBe('stopped');
        expect(startPreviewProxy).not.toHaveBeenCalled();
      } finally {
        other.close();
      }
    },
  );

  // The shell of a compound command dies on SIGTERM while the server it started does not.
  it.skipIf(process.platform === 'win32')(
    'kills a server that ignores SIGTERM even though its shell has already exited',
    async () => {
      const code =
        "process.on('SIGTERM',()=>{});require('fs').writeFileSync('pid',String(process.pid));setInterval(()=>{},1000)";
      await writeFile(path.join(repoDir, 'stubborn.cjs'), code);
      const configs = [
        { id: 'web', name: 'web', port: await freePort(), command: 'node stubborn.cjs; true' },
      ];
      await t.call('devserver.saveConfigs', { repoId, configs });
      expect((await t.call('devserver.start', { repoId, configId: 'web' })).ok).toBe(true);
      const pid = await eventually(
        async () => Number(await readFile(path.join(repoDir, 'pid'), 'utf8').catch(() => '')) || undefined,
        { timeoutMs: 8000, what: 'the server to start' },
      );
      strays.push(pid);

      await stopDaemon();
      // Nothing is left once shutdown has returned.
      await eventually(() => !alive(pid), { timeoutMs: 500, what: 'the stubborn server to be killed' });
    },
    15_000,
  );
});
