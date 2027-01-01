/** Id, icon, name and navigation group of every Settings page. */
export const SETTINGS_SECTIONS = [
  ['agents', 'agent', 'Agents & models', 'Agents'],
  ['approvals', 'shield', 'Approvals', 'Agents'],
  ['limits', 'clock', 'Limits & resources', 'Agents'],
  ['knowledge', 'skill', 'Skills & guidance', 'Tools & guidance'],
  ['integrations', 'link', 'Integrations', 'Tools & guidance'],
  ['remote', 'phone', 'Remote & devices', 'Devices'],
  ['notifications', 'bell', 'Notifications', 'Devices'],
  ['appearance', 'sun', 'Appearance', 'Application'],
  ['faq', 'help', 'Help', 'Application'],
] as const;

export const SETTINGS_GROUPS = [...new Set(SETTINGS_SECTIONS.map((section) => section[3]))].map((label) => ({
  label,
  sections: SETTINGS_SECTIONS.filter((section) => section[3] === label),
}));

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number][0];

/** Read a Settings deep link, ignoring unknown section names. */
export function settingsSection(search: string): SettingsSection | null {
  const section = new URLSearchParams(search).get('settings');
  // Older links: automation access is part of Integrations.
  if (section === 'connectors' || section === 'automations') return 'integrations';
  return SETTINGS_SECTIONS.find(([id]) => id === section)?.[0] ?? null;
}

export function settingsUrl(url: URL, section: SettingsSection | null): URL {
  const next = new URL(url);
  if (section) next.searchParams.set('settings', section);
  else next.searchParams.delete('settings');
  return next;
}
