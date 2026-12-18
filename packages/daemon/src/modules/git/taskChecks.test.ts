import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { testContext } from '../../../test/support/context.ts';
import { eventually } from '../../../test/support/eventually.ts';
import { newRepo } from '../../../test/support/git.ts';
import * as task from './task.ts';
import { projectChecks } from './taskChecks.ts';
import * as commands from './taskProcess.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

it.each(['ready', 'busy', 'disabled', 'cancelled', 'unchanged', 'blocked', 'manifest changed'])(
  'rechecks the latest completed turn after an older run settles (%s)',
  async (scenario) => {
    const { ctx, sessions } = await testContext();
    const { ref } = await newRepo({ 'package.json': JSON.stringify({ scripts: { test: 'echo ok' } }) });
    const session = await sessions.create({ repoId: ref.id, cwd: ref.path, provider: 'codex' });
    const update = (state: 'running' | 'idle') => {
      sessions.setState(session.id, state);
      sessions.emitUpdated(session.id);
    };
    const initial = await task.checkoutSnapshot(ref);
    let latest = initial;
    vi.spyOn(task, 'checkoutSnapshot').mockImplementation(async () => latest);
    vi.spyOn(task, 'checkPlan').mockResolvedValue(initial.plan);
    const success = { code: 0, stdout: '', stderr: '' };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const command = vi
      .spyOn(commands, 'taskProcess')
      .mockResolvedValue(success)
      .mockImplementationOnce(async () => {
        await gate;
        return success;
      });
    const notify = vi.fn(async () => {});
    const checks = projectChecks(ctx, notify);
    try {
      await checks.change(ref, { repoId: ref.id, action: 'enable', trust: true, revision: initial.revision });
      for (const revision of ['b', 'c']) {
        update('running');
        if (scenario !== 'unchanged') latest = { ...initial, revision: revision.repeat(64) };
        update('idle');
        await setImmediate();
      }
      expect(command).toHaveBeenCalledTimes(1);
      if (scenario === 'busy') update('running');
      if (scenario === 'blocked') latest = { ...latest, blocked: 'Merge in progress' };
      if (scenario === 'manifest changed') latest = { ...latest, plan: { ...initial.plan, key: 'other' } };
      if (scenario === 'disabled') await checks.change(ref, { repoId: ref.id, action: 'disable' });
      if (scenario === 'cancelled') await checks.change(ref, { repoId: ref.id, action: 'cancel' });
      release();
      await eventually(() => notify.mock.calls.length > 0);
      if (scenario === 'manifest changed') expect(checks.state(ref, initial).automatic).toBe(false);
      if (scenario === 'ready') {
        expect(command).toHaveBeenCalledTimes(2);
        expect(checks.state(ref, latest).state).toBe('passed');
      } else {
        expect(command).toHaveBeenCalledTimes(1);
      }
    } finally {
      release();
      for (const stop of ctx.onStop) await stop();
    }
  },
);
