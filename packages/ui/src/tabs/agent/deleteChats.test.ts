import { expect, it, vi } from 'vitest';
import { deleteChats } from './deleteChats.ts';

it('dismisses confirmation while agent cleanup is pending and reports the result later', async () => {
  const dismiss = vi.fn();
  const toast = vi.fn();
  let finish!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const done = deleteChats(
    dismiss,
    async () => {
      await cleanup;
      return { deleted: 59, keptBy: ['claude-native'] };
    },
    toast,
  );
  expect(dismiss).toHaveBeenCalledOnce();
  expect(toast).not.toHaveBeenCalled();
  finish();
  await done;
  expect(dismiss).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith('Deleted 59 chats', 'info');
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('still has its own copy'), 'error');
});
