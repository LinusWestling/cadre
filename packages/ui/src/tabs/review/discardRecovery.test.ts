import { expect, it, vi } from 'vitest';
import { FakeApi } from '../../../test/support/fakeApi.ts';
import { ApiError } from '../../api/client.ts';
import { discardSnapshot, offerDiscardedText } from './discardRecovery.ts';
import type { pushToast } from './gitToast.tsx';

it('allows Git to discard a link entry and stops on temporary read failures', async () => {
  const api = new FakeApi();
  api.setState('open');
  api.answer('fs.read', () => {
    throw new ApiError({ code: 'forbidden', message: 'external link' });
  });
  expect(await discardSnapshot(api, 'r', 'link')).toBeNull();
  api.answer('fs.read', () => {
    throw new Error('offline');
  });
  await expect(discardSnapshot(api, 'r', 'text')).rejects.toThrow('offline');
});

it('keeps the snapshot through rejected and superseded copies until the copy succeeds', async () => {
  const notify = vi.fn<typeof pushToast>().mockReturnValue(1);
  const copy = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  offerDiscardedText('unsaved text', 'changed', notify, copy);
  for (let i = 0; i < 3; i++) {
    const action = notify.mock.calls.at(-1)?.[0].actions?.[0];
    expect(action?.label).toBe('Copy discarded version');
    await action!.run();
    expect(copy).toHaveBeenNthCalledWith(i + 1, 'unsaved text');
  }
  expect(notify.mock.calls.at(-1)?.[0]).toMatchObject({ ok: true, title: 'Copied discarded version' });
});
