// A hub message to a session busy with a turn answers queued at once (PromptDelivery.#queueWhileBusy). The
// sender was told the message is kept, so when the backend lets go of it the body must survive as a note,
// unless the CLI may already have it (steering accepted but not confirmed), where a note would send it twice.
import { describe, expect, it, vi } from 'vitest';
import { RpcFailure } from '../src/core/errors.ts';
import { createLogger } from '../src/core/log.ts';
import { type DeliveryHost, PromptDelivery } from '../src/modules/sessions/promptDelivery.ts';
import type { Entry } from '../src/modules/sessions/store.ts';

function rig(rejectWith: (stop: AbortController) => unknown) {
  const stop = new AbortController();
  const entry = {
    summary: { id: 'parent', provider: 'codex', state: 'running' },
    hubStop: stop,
    live: {
      isAlive: () => true,
      deliverHubMessage: () => Promise.reject(rejectWith(stop)),
    },
  } as unknown as Entry;
  const host = {
    log: createLogger('test', true),
    item: vi.fn(),
    save: () => {},
    claimSlot: vi.fn(),
    limit: () => undefined,
  } as unknown as DeliveryHost;
  return { entry, host, delivery: new PromptDelivery(host), stop };
}

const msg = { fromSessionId: 'child', toSessionId: 'parent', direction: 'report' as const, text: 'done' };
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('hub message held for a busy session', () => {
  it('becomes a note when the backend drops it on a usage pause or shutdown', async () => {
    const { entry, delivery } = rig((stop) => {
      stop.abort(new Error('limit reached'));
      return stop.signal.reason;
    });
    expect(await delivery.hub(entry, msg, 'done')).toMatchObject({ delivered: false, queued: true });
    await settle();
    // Before: an aborted signal returned early and the acknowledged report was lost.
    expect(entry.notes).toEqual(['done']);
  });

  it('is not replayed as a note when the CLI may already have taken it', async () => {
    const { entry, host, delivery } = rig(
      () => new RpcFailure('agent_failed', 'Could not confirm', { delivery: 'unconfirmed' }),
    );
    expect(await delivery.hub(entry, msg, 'done')).toMatchObject({ queued: true });
    await settle();
    expect(entry.notes).toBeUndefined();
    expect(host.item).toHaveBeenCalledWith(
      entry,
      'append',
      expect.objectContaining({ code: 'hub-unconfirmed' }),
    );
  });

  it('becomes a note when the CLI refused it outright', async () => {
    const { entry, delivery } = rig(() => new Error('ACP connection is closed'));
    await delivery.hub(entry, msg, 'done');
    await settle();
    expect(entry.notes).toEqual(['done']);
  });
});

it('retries a refused direct message once through the hub transport', async () => {
  const { entry, host, delivery } = rig(() => new Error('unreachable'));
  entry.summary.state = 'idle';
  host.limit = () => ({ windowId: 'session', message: 'quota' });
  const direct = { ...msg, direction: 'message' as const, keepForRetry: true };
  expect(await delivery.hub(entry, direct, 'wrapped')).toMatchObject({ queued: true, delivered: false });
  host.limit = () => undefined;
  const deliver = vi.fn(async () => {});
  entry.live!.deliverHubMessage = deliver;
  await delivery.retryHub(entry, entry.hubStop!.signal);
  await delivery.retryHub(entry, entry.hubStop!.signal);
  expect(deliver).toHaveBeenCalledExactlyOnceWith('wrapped', 'child', expect.any(AbortSignal));
});

it('keeps a quota refusal that races the abort from the session pause', async () => {
  const { entry, delivery } = rig((stop) => {
    entry.summary.state = 'paused';
    stop.abort(new Error('usage pause'));
    return Object.assign(new Error('quota'), { failure: { code: 'limit' } });
  });
  entry.summary.state = 'idle';
  expect(await delivery.hub(entry, { ...msg, direction: 'message' }, 'direct')).toMatchObject({
    queued: true,
  });
  expect(entry.pendingHub).toEqual([{ fromSessionId: 'child', body: 'direct' }]);
});

it('reports ambiguous direct delivery without retaining a duplicate for Retry', async () => {
  const { entry, host, delivery } = rig(
    () => new RpcFailure('agent_failed', 'steering timed out', { delivery: 'unconfirmed' }),
  );
  entry.summary.state = 'idle';
  expect(await delivery.hub(entry, { ...msg, direction: 'message' }, 'check')).toMatchObject({
    unconfirmed: true,
    delivered: false,
    started: false,
  });
  expect(entry.pendingHub).toBeUndefined();
  expect(host.item).toHaveBeenCalledWith(
    entry,
    'append',
    expect.objectContaining({ code: 'hub-unconfirmed' }),
  );
});

it('retains a direct message stopped while waiting for launch, before CLI handover', async () => {
  const { entry, delivery, stop } = rig(() => new Error('unexpected handover'));
  entry.summary.state = 'starting';
  let release!: () => void;
  entry.starting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = delivery.hub(entry, { ...msg, direction: 'message' }, 'direct');
  stop.abort(new Error('Session was stopped'));
  release();
  expect(await pending).toMatchObject({ queued: true, delivered: false });
  expect(entry.pendingHub).toEqual([{ fromSessionId: 'child', body: 'direct' }]);
});
