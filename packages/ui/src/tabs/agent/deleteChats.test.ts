import { expect, it, vi } from 'vitest';
import { deleteArchived } from './deleteChats.ts';

it('dismisses confirmation while agent cleanup is pending and reports the result later', async () => {
  const dismiss = vi.fn();
  const toast = vi.fn();
  let finish!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const done = deleteArchived(
    { ids: ['chat'], tasks: [] },
    vi.fn(),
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

const mixed = {
  ids: ['chat'],
  tasks: [
    { repoId: 'repo', task: { title: 'task', revision: 4, sessionIds: [], criteria: [], completed: false } },
  ],
};
it('never requests chat deletion when the task revision was refused', async () => {
  const dismiss = vi.fn();
  const removeChats = vi.fn();
  await deleteArchived(mixed, async () => undefined, dismiss, removeChats, vi.fn());
  expect(dismiss).toHaveBeenCalledOnce();
  expect(removeChats).not.toHaveBeenCalled();
});
it('waits for the task deletion to finish before deleting any chats', async () => {
  let finish!: (allowed: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const removeTasks = vi.fn(() => pending);
  const removeChats = vi.fn(async () => ({ deleted: 1, keptBy: [] }));
  const done = deleteArchived(mixed, removeTasks, vi.fn(), removeChats, vi.fn());
  expect(removeTasks).toHaveBeenCalledWith(mixed.tasks);
  expect(removeChats).not.toHaveBeenCalled();
  finish(true);
  await done;
  expect(removeChats).toHaveBeenCalledExactlyOnceWith(mixed.ids);
});
