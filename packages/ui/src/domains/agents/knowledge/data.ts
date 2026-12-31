import type {
  BackendId,
  InstructionFileInfo,
  MemoryEntry,
  MemoryType,
  MethodName,
  MethodParams,
  MethodResult,
  SkillInfo,
} from '@aieditor/shared';
import { useAction } from '../../../api/action.ts';
import { useEvent, useRpc } from '../../../api/hooks.ts';
import {
  createLiveStore,
  type LiveFamily,
  type LiveSnapshot,
  liveFamily,
  useLiveList,
  useLiveStore,
} from '../../../api/live.ts';
import { useApp } from '../../../state/app.tsx';

export const skillKey = (s: SkillInfo) => `${s.scope}:${s.source ?? ''}:${s.plugin ?? ''}:${s.name}`;
/** How Claude Code calls it: `/name`, a plugin's skill as `/plugin:name`. */
export const callName = (s: SkillInfo) => (s.source === 'plugin' ? `/${s.plugin}:${s.name}` : `/${s.name}`);

/** A value per repo, loaded while someone reads it and dropped when nobody does. */
function perRepo<M extends MethodName>(
  method: M,
  params: (repoId: string) => MethodParams<M>,
): LiveFamily<MethodResult<M> | undefined> {
  return liveFamily(
    (api, key) => ({ initial: undefined, load: () => api.call(method, params(key)), on: {} }),
    true,
  );
}

const IDLE: LiveSnapshot<undefined> = { data: undefined, loaded: false, loading: false, error: undefined };

function usePerRepo<V>(family: LiveFamily<V | undefined>, repoId: string | null) {
  const { api } = useApp();
  const store = repoId === null ? null : family(api, repoId);
  return { snap: useLiveStore<V | undefined>(store, IDLE), store };
}

/* ---------------- skills ---------------- */

/** One list per repo ('' = no repo): Settings, the profile menu and its drill-ins share it. */
const skillsFamily = createLiveStore({
  method: 'skills.list',
  params: (repoId: string) => (repoId ? { repoId } : {}),
  id: skillKey,
  upsertOn: {},
});

/**
 * The skills the agents can load (D26), and link/unlink into Claude Code. `skills` is undefined until the first
 * answer and when it failed. `active: false` reads nothing (a composer whose controls are locked).
 */
export function useSkills(repoId: string | undefined, active = true) {
  const { api } = useApp();
  const key = repoId ?? '';
  const l = useLiveList(skillsFamily, active ? key : null);
  const [link, busy] = useAction(async (s: SkillInfo, on: boolean) => {
    const next = await api.call(on ? 'skills.link' : 'skills.unlink', {
      repoId,
      name: s.name,
      scope: s.scope,
    });
    skillsFamily(api, key).set(next);
    return next;
  });
  const skills = l.loaded && !(l.error && l.list.length === 0) ? l.list : undefined;
  return { skills, error: l.error, link, busy };
}

/* ---------------- instruction files ---------------- */

const instructionsFamily = perRepo('skills.instructions', (repoId) => ({ repoId }));

/** AGENTS.md and each CLI's own instruction file in a repo, with the one-click fix (shown first, D26). */
export function useInstructions(repoId: string | undefined, active = true) {
  const { api, toast } = useApp();
  const { snap, store } = usePerRepo(instructionsFamily, repoId && active ? repoId : null);
  const [fix, busy] = useAction(async (f: InstructionFileInfo) => {
    if (!repoId || f.file === 'AGENTS.md') return undefined;
    const next = await api.call('skills.instructions.fix', { repoId, file: f.file });
    store?.set(next);
    toast(`Updated ${f.file}`);
    return next;
  });
  return { files: snap.data, error: snap.error, fix, busy };
}

/* ---------------- memory ---------------- */

export type MemoryDraft = { id?: string; type: MemoryType; name: string; description: string; body: string };

const memoryFamily = perRepo('memory.list', (repoId) => ({ repoId }));

/** What agents saved for a repo, with save / forget / share-to-AGENTS.md. Errors are toasted. */
export function useMemory(repoId: string | undefined, active = true) {
  const { api, toast } = useApp();
  const { snap, store } = usePerRepo(memoryFamily, repoId && active ? repoId : null);
  const keep = (r: MethodResult<'memory.list'>) => {
    store?.set(r);
    return r;
  };
  const [save] = useAction(async (d: MemoryDraft) =>
    repoId ? keep(await api.call('memory.save', { repoId, ...d })) : undefined,
  );
  const [forget] = useAction(async (m: MemoryEntry) => {
    if (!repoId) return undefined;
    const r = keep(await api.call('memory.delete', { repoId, id: m.id }));
    toast(`Forgot “${m.name}”`);
    return r;
  });
  const [share] = useAction(async (m: MemoryEntry) => {
    if (!repoId) return undefined;
    const r = await api.call('memory.share', { repoId, id: m.id });
    toast('Added to AGENTS.md: every agent reads it');
    return r;
  });
  return { list: snap.data, error: snap.error, save, forget, share };
}

/** Repo-aware tools and configuration for a harness. */
export function useAgentTools(backend: BackendId, repoId: string | undefined) {
  const tools = useRpc('agents.tools', { backend, ...(repoId ? { repoId } : {}) });
  useEvent('connectors.changed', tools.reload);
  return tools;
}
