import type { BackendId, ProviderId } from '@aieditor/shared';
import { readPref, usePref } from '../../design/hooks/usePref.ts';

function hiddenIds(raw: string): Set<string> {
  try {
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids)) return new Set(ids.filter((id): id is string => typeof id === 'string'));
  } catch {
    // Invalid local preferences fall back to showing every model.
  }
  return new Set();
}

function modelKeys(provider: ProviderId, backend: BackendId | undefined) {
  const legacy = `agent.hiddenModels.${provider}`;
  const key = backend ? `agent.hiddenModels.${backend}` : legacy;
  return { key, legacy };
}

export function readHiddenModels(provider: ProviderId, backend: BackendId | undefined) {
  const { key, legacy } = modelKeys(provider, backend);
  return hiddenIds(readPref(key, readPref(legacy, '[]')));
}

export function useHiddenModels(provider: ProviderId, backend: BackendId | undefined) {
  const { key, legacy } = modelKeys(provider, backend);
  const [stored, setStored] = usePref(key, readPref(legacy, '[]'));
  const setVisible = (id: string, visible: boolean) => {
    const next = hiddenIds(readPref(key, stored));
    if (visible) next.delete(id);
    else next.add(id);
    setStored(JSON.stringify([...next]));
  };
  return { hidden: hiddenIds(stored), setVisible };
}
