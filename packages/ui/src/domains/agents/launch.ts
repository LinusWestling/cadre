import type { AgentBackendInfo, BackendId, ModelOption, ProviderId, Settings } from '@aieditor/shared';
import { PROVIDERS } from '@aieditor/shared';

/** Backends of a provider worth offering: the ones the computer reports (all of them until it has). */
export function backendsFor(
  p: ProviderId,
  agents: AgentBackendInfo[] | null | undefined,
  settings?: Pick<Settings, 'backends'>,
): BackendId[] {
  const all = PROVIDERS[p].backends.filter((id) => settings?.backends[id]?.enabled !== false);
  if (!agents) return all;
  const known = all.filter((b) => agents.some((a) => a.backend === b));
  return known.length ? known : all;
}

/** The backend a provider starts with: the picked one if still offered, else the first ready one. */
export function pickBackend(
  p: ProviderId,
  agents: AgentBackendInfo[] | null | undefined,
  chosen: BackendId | null,
  settings?: Pick<Settings, 'backends'>,
): BackendId | undefined {
  const list = backendsFor(p, agents, settings);
  if (chosen && list.includes(chosen)) return chosen;
  const mine = (agents ?? []).filter((a) => a.provider === p && list.includes(a.backend));
  const ready =
    mine.find((a) => a.installed && a.login.status === 'signed-in') ??
    mine.find((a) => a.installed && a.login.status !== 'signed-out') ??
    mine.find((a) => a.installed);
  return ready?.backend ?? list[0];
}

/**
 * Model options for the picker: what the backend lists, the default (empty id) first. A saved default the
 * backend did not list stays selectable, so the computer's setting is never silently dropped.
 */
export function modelChoices(
  listed: ModelOption[] | null | undefined,
  selected: string,
): Array<{ id: string; label: string }> {
  const out = [
    { id: '', label: 'CLI default' },
    ...(listed ?? []).map((m) => ({ id: m.id, label: m.label })),
  ];
  if (selected && !out.some((o) => o.id === selected)) out.push({ id: selected, label: selected });
  return out;
}

/** The effort to preselect: the computer's default if this backend takes it, else none (the CLI's own). */
export function initialEffort(efforts: string[] | undefined, preferred: string | undefined): string {
  return preferred && efforts?.includes(preferred) ? preferred : '';
}
