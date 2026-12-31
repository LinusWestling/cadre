import {
  type ApprovalMode,
  type BackendId,
  DEFAULT_APPROVAL_MODE,
  type MethodParams,
  resolveDefaultMode,
  type Settings,
} from '@aieditor/shared';
import { useCallback } from 'react';
import { attempt, useAction } from '../../api/action.ts';
import { createLiveValue, useLiveValue } from '../../api/live.ts';
import { useApp } from '../../state/app.tsx';

type BackendSettings = NonNullable<Settings['backends'][BackendId]>;

/** The computer's settings, one shared store kept current by `settings.changed`. */
export const settingsStore = createLiveValue({
  method: 'settings.get',
  params: {},
  on: { 'settings.changed': (s) => s },
});

/** Separate from permission requests, including when a parent session can answer those. Desktop only. */
export const promptProposalsStore = createLiveValue({
  method: 'settings.prompt.list',
  params: {},
  on: { 'settings.prompt.changed': (pending) => pending },
});

export function usePromptProposals() {
  const { api } = useApp();
  const { value, error } = useLiveValue(promptProposalsStore);
  const [respond, busy] = useAction((requestId: string, decision: 'apply' | 'reject') =>
    api.call('settings.prompt.respond', { requestId, decision }),
  );
  return { proposals: value ?? [], error, respond, busy };
}

/**
 * Edits of one backend's settings, one at a time. The daemon replaces the whole backend entry, so each edit is
 * built from what the edit before it left (`read`), never from what a control showed when it was clicked.
 */
export function createBackendEdits() {
  const last = new Map<BackendId, Promise<void>>();
  return (
    id: BackendId,
    change: Partial<BackendSettings>,
    read: () => BackendSettings | undefined,
    save: (backends: Record<string, BackendSettings>) => Promise<void>,
  ): Promise<void> => {
    const edit = (last.get(id) ?? Promise.resolve()).then(() =>
      save({ [id]: { enabled: true, ...read(), ...change } }),
    );
    last.set(
      id,
      edit.catch(() => {}),
    );
    return edit;
  };
}
const editBackend = createBackendEdits();

/** App settings with a `patch` that shows the daemon's validation errors as a toast and resolves to success. */
export function useSettings(): {
  settings: Settings | undefined;
  patch: (
    p: Record<string, unknown>,
    expectedPrompts?: MethodParams<'settings.set'>['expectedPrompts'],
  ) => Promise<boolean>;
  /** Save without a toast, for a control that says itself that it failed. Rejects when it was not saved. */
  save: (p: Record<string, unknown>) => Promise<void>;
  /** Change one backend's settings after the edits before it. Rejects when it was not saved. */
  saveBackend: (id: BackendId, change: Partial<BackendSettings>) => Promise<void>;
} {
  const { api, toast } = useApp();
  const { value, set } = useLiveValue(settingsStore);
  const patch = useCallback(
    async (p: Record<string, unknown>, expectedPrompts?: MethodParams<'settings.set'>['expectedPrompts']) => {
      const r = await attempt(() => api.call('settings.set', { patch: p, expectedPrompts }), toast);
      if (r.ok) set(r.value);
      return r.ok;
    },
    [api, toast, set],
  );
  const save = useCallback(
    async (p: Record<string, unknown>) => set(await api.call('settings.set', { patch: p })),
    [api, set],
  );
  const saveBackend = useCallback(
    (id: BackendId, change: Partial<BackendSettings>) =>
      editBackend(
        id,
        change,
        () => settingsStore(api).getSnapshot().data?.backends[id],
        async (backends) => set(await api.call('settings.set', { patch: { backends } })),
      ),
    [api, set],
  );
  return { settings: value, patch, save, saveBackend };
}

const FALLBACK: Parameters<typeof resolveDefaultMode>[0] = {
  defaultMode: DEFAULT_APPROVAL_MODE,
  perProviderMode: {},
  backends: {},
};

/**
 * Default approval mode for new sessions (Settings → Approvals). With a backend it is that backend's own
 * default, else its provider's, else the app default (D34).
 */
export function useDefaultMode(backend?: BackendId): ApprovalMode {
  const s = useLiveValue(settingsStore).value ?? FALLBACK;
  return backend ? resolveDefaultMode(s, backend) : s.defaultMode;
}
