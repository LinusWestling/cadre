import { desktop } from './desktop.ts';

const SECTIONS = [
  ['agents', 'agent', 'Agents & models', 'Agents'],
  ['approvals', 'shield', 'Approvals', 'Agents'],
  ['limits', 'clock', 'Limits & resources', 'Agents'],
  ['knowledge', 'skill', 'Skills & guidance', 'Tools & guidance'],
  ['integrations', 'link', 'Integrations', 'Tools & guidance'],
  ['remote', 'phone', 'Remote & devices', 'Devices'],
  ['appearance', 'sun', 'Appearance', 'Application'],
  ['privacy', 'lock', 'Privacy', 'Application'],
] as const;

/** Id, icon, name and navigation group of every Settings page. Privacy needs an app that can send crash reports. */
export const SETTINGS_SECTIONS = SECTIONS.filter(
  ([id]) => id !== 'privacy' || desktop?.crashReportChoice !== undefined,
);

export const SETTINGS_GROUPS = [...new Set(SETTINGS_SECTIONS.map((section) => section[3]))].map((label) => ({
  label,
  sections: SETTINGS_SECTIONS.filter((section) => section[3] === label),
}));

export type SettingsSection = (typeof SECTIONS)[number][0];

/** Pages that are part of another one now. Their links still work. */
const MOVED: Partial<Record<string, SettingsSection>> = {
  connectors: 'integrations',
  automations: 'integrations',
  notifications: 'remote',
  faq: 'knowledge',
};

/** Read a Settings deep link, ignoring unknown section names. */
export function settingsSection(search: string): SettingsSection | null {
  const section = new URLSearchParams(search).get('settings');
  const moved = section && MOVED[section];
  if (moved) return moved;
  return SETTINGS_SECTIONS.find(([id]) => id === section)?.[0] ?? null;
}

export function settingsUrl(url: URL, section: SettingsSection | null): URL {
  const next = new URL(url);
  if (section) next.searchParams.set('settings', section);
  else next.searchParams.delete('settings');
  return next;
}
