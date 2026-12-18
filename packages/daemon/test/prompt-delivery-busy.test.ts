// A hub message to a session busy with a turn answers queued at once (PromptDelivery.#queueWhileBusy). The
// sender was told the message is kept, so when the backend lets go of it the body must survive as a note,
// unless the CLI may already have it (steering accepted but not confirmed), where a note would send it twice.
import { describe, expect, it } from 'vitest';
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
    save: () => {},
    limit: () => undefined,
  } as unknown as DeliveryHost;
  return { entry, delivery: new PromptDelivery(host), stop };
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
    const { entry, delivery } = rig(
      () => new RpcFailure('agent_failed', 'Could not confirm', { delivery: 'unconfirmed' }),
    );
    expect(await delivery.hub(entry, msg, 'done')).toMatchObject({ queued: true });
    await settle();
    expect(entry.notes).toBeUndefined();
  });

  it('becomes a note when the CLI refused it outright', async () => {
    const { entry, delivery } = rig(() => new Error('ACP connection is closed'));
    await delivery.hub(entry, msg, 'done');
    await settle();
    expect(entry.notes).toEqual(['done']);
  });
});
