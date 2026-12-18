export const SETTINGS_SECTIONS = [
  ['appearance', 'sun', 'Appearance', 'Choose the theme and accent color'],
  ['agents', 'agent', 'Agents', 'Connections and defaults for new sessions'],
  ['approvals', 'shield', 'Approvals', 'Choose what agents may do without asking'],
  ['limits', 'clock', 'Limits', 'Manage concurrent sessions, sub-agents and usage warnings'],
  ['notifications', 'bell', 'Notifications', 'Push alerts on paired devices'],
  ['knowledge', 'skill', 'Knowledge', 'Skills, instructions and repository memory'],
  ['connectors', 'link', 'Connectors', 'MCP servers every agent can use'],
  ['remote', 'phone', 'Remote & devices', 'Connect to this computer from another device'],
  ['faq', 'help', 'FAQ', 'Tasks, model recommendations and agent prompts'],
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number][0];

/** Read a Settings deep link, ignoring unknown section names. */
export function settingsSection(search: string): SettingsSection | null {
  const section = new URLSearchParams(search).get('settings');
  return SETTINGS_SECTIONS.find(([id]) => id === section)?.[0] ?? null;
}

export function settingsUrl(url: URL, section: SettingsSection | null): URL {
  const next = new URL(url);
  if (section) next.searchParams.set('settings', section);
  else next.searchParams.delete('settings');
  return next;
}
