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

/** The optional account. Only where `domains/account` has something to show, so it is not among the others. */
const ACCOUNT = ['account', 'user', 'Account', 'Application'] as const;

/** Id, icon, name and navigation group of every Settings page that everybody has. */
export const SETTINGS_SECTIONS = SECTIONS;

type Section = (typeof SECTIONS)[number] | typeof ACCOUNT;
export type SettingsSection = Section[0];
const ALL: readonly Section[] = [ACCOUNT, ...SECTIONS];

const grouped = (sections: readonly Section[]) =>
  [...new Set(SECTIONS.map((section) => section[3]))].map((label) => ({
    label,
    sections: sections.filter((section) => section[3] === label),
  }));
export const SETTINGS_GROUPS = grouped(SECTIONS);
const WITH_ACCOUNT = grouped(ALL);
export const settingsGroups = (account: boolean) => (account ? WITH_ACCOUNT : SETTINGS_GROUPS);
export const settingsName = (id: SettingsSection) => ALL.find((section) => section[0] === id)?.[2];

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
  return ALL.find(([id]) => id === section)?.[0] ?? null;
}

export function settingsUrl(url: URL, section: SettingsSection | null): URL {
  const next = new URL(url);
  if (section) next.searchParams.set('settings', section);
  else next.searchParams.delete('settings');
  return next;
}
