import { BACKEND_PROVIDER, type BackendId, PROVIDERS } from '@aieditor/shared';

// Session removal events update the list and selection. Cleanup of agent history can finish much later.
export async function deleteChats(
  dismiss: () => void,
  remove: () => Promise<{ deleted: number; keptBy: BackendId[] }>,
  toast: (text: string, level: 'info' | 'error') => void,
) {
  dismiss();
  const { deleted, keptBy } = await remove();
  if (deleted > 1) toast(`Deleted ${deleted} chats`, 'info');
  const kept = [...new Set(keptBy.map((b) => PROVIDERS[BACKEND_PROVIDER[b]].label))];
  if (kept.length) toast(`Deleted from this app. ${kept.join(' and ')} still has its own copy.`, 'error');
}
