import type { UpdateEvent } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import { storeUpdate } from './storeUpdate.ts';

function setup(...answers: (string | Error)[]) {
  const events: UpdateEvent[] = [];
  const run = vi.fn(async (_command: string, _signal: AbortSignal) => {
    const next = answers.shift();
    if (typeof next !== 'string') throw next;
    return next;
  });
  const update = storeUpdate((event) => events.push(event), run);
  return { update, events, run };
}

describe('Microsoft Store package updates', () => {
  it('only installs an offered update on request and ignores duplicate actions', async () => {
    const { update, events, run } = setup('available', 'completed');
    await update.install();
    await Promise.all([update.check(), update.check()]);
    expect(events).toEqual([{ state: 'checking' }, { state: 'store' }]);
    await Promise.all([update.install(), update.install(), update.check()]);
    await update.install();
    expect(run.mock.calls.map(([command]) => command)).toEqual(['check', 'install']);
    expect(events.slice(2)).toEqual([{ state: 'store', installing: true }, { state: 'none' }]);
  });

  it('keeps cancellations retryable and handles an update installed elsewhere', async () => {
    const { update, events } = setup('available', 'canceled', new Error('offline'), 'none');
    await update.check();
    await update.install();
    expect(events.at(-1)).toEqual({ state: 'store' });
    await update.install();
    expect(events.at(-1)).toMatchObject({ state: 'store', installError: expect.any(String) });
    await update.install();
    expect(events.at(-1)).toEqual({ state: 'none' });
  });

  it('can retry a failed Store check and never points to a different distribution', async () => {
    const { update, events } = setup('bad response', 'none');
    await update.check();
    expect(events.at(-1)).toEqual({ state: 'error', error: expect.stringContaining('Microsoft Store') });
    await update.check();
    expect(events.at(-1)).toEqual({ state: 'none' });
  });

  it('aborts the helper on quit and ignores a late result', async () => {
    const { update, events, run } = setup('available');
    const pending = update.check();
    update.stop();
    await pending;
    await update.check();
    expect(run.mock.calls[0]?.[1].aborted).toBe(true);
    expect(events).toEqual([{ state: 'checking' }]);
  });
});
