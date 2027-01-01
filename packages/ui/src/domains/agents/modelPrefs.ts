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

export function hiddenModels(stored: string, defaultModel: string | undefined) {
  const hidden = hiddenIds(stored);
  if (defaultModel) hidden.delete(defaultModel);
  return hidden;
}

export function useHiddenModels(provider: ProviderId, backend: BackendId | undefined, defaultModel?: string) {
  const legacy = `agent.hiddenModels.${provider}`;
  const key = backend ? `agent.hiddenModels.${backend}` : legacy;
  const [stored, setStored] = usePref(key, readPref(legacy, '[]'));
  const setVisible = (id: string, visible: boolean) => {
    if (id === defaultModel) return;
    const next = hiddenIds(readPref(key, stored));
    if (visible) next.delete(id);
    else next.add(id);
    setStored(JSON.stringify([...next]));
  };
  return { hidden: hiddenModels(stored, defaultModel), setVisible };
}
