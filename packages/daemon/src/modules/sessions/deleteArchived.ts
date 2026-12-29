import type { BackendId } from '@aieditor/shared';
import type { SessionRegistry } from './registry.ts';

type Reg = Pick<SessionRegistry, 'list' | 'removeArchived' | 'backend' | 'externalIds' | 'erasing'>;

/**
 * Delete archived sessions for good (session.delete): chat, images and pastes, with their children, and then
 * the conversation each CLI keeps of them itself. Only archived sessions go, and only when nothing below them
 * is still active: an unarchived child would otherwise be removed with its parent. Returns how many sessions
 * were removed in all, and the CLIs that still have their own copy.
 */
export async function deleteArchived(
  reg: Reg,
  ids: readonly string[],
): Promise<{ deleted: number; keptBy: BackendId[] }> {
  const before = reg.list().map((s) => ({ s, external: reg.externalIds(s.id) }));
  const removedIds = new Set<string>();
  for (const id of ids) {
    for (const removed of await reg.removeArchived(id)) removedIds.add(removed);
  }
  const left = reg.list();
  const removed = before.filter(({ s }) => removedIds.has(s.id));

  // Two chats can continue the same conversation (resumed twice): it stays as long as one of them does.
  const inUse = new Set(left.flatMap((s) => reg.externalIds(s.id)));
  const byBackend = new Map<BackendId, { own: Set<string>; agents: Set<string> }>();
  for (const { s, external } of removed) {
    const group = byBackend.get(s.backend) ?? { own: new Set(), agents: new Set() };
    byBackend.set(s.backend, group);
    for (const id of external)
      if (!inUse.has(id)) (s.origin === 'subagent' ? group.agents : group.own).add(id);
  }
  const keptBy: BackendId[] = [];
  await Promise.all(
    [...byBackend].map(async ([id, { own, agents }]) => {
      if (!own.size && !agents.size) return;
      const erase = reg.backend(id)?.deleteExternal;
      const asked = [...own, ...agents];
      // Nobody may resume one of these while its files go.
      const release = reg.erasing(id, asked);
      try {
        const kept = erase
          ? await erase.call(reg.backend(id), [...own], [...agents]).catch(() => asked)
          : asked;
        if (kept.length) keptBy.push(id);
      } finally {
        release();
      }
    }),
  );
  return { deleted: removed.length, keptBy };
}
