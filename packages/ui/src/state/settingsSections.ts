import { APP_NAME } from '@aieditor/shared';

export const SETTINGS_SECTIONS = [
  ['agents', 'agent', 'Agents & models', 'Manage the agents available on this computer.', 'Agents'],
  ['approvals', 'shield', 'Approvals', 'Choose when agents ask before taking action.', 'Agents'],
  [
    'limits',
    'clock',
    'Limits & resources',
    `Control how much work ${APP_NAME} runs on this computer.`,
    'Agents',
  ],
  [
    'knowledge',
    'skill',
    'Skills & guidance',
    `Choose what agents know and how ${APP_NAME} guides them.`,
    'Tools & guidance',
  ],
  [
    'integrations',
    'link',
    'Integrations',
    'Tools and services your agents can use, in chats and automations.',
    'Tools & guidance',
  ],
  ['remote', 'phone', 'Remote & devices', 'Connect another device to this computer.', 'Devices'],
  ['notifications', 'bell', 'Notifications', 'Get a push alert when your work needs attention.', 'Devices'],
  ['appearance', 'sun', 'Appearance', `Choose how ${APP_NAME} looks on this computer.`, 'Application'],
  ['faq', 'help', 'Help', 'Answers about tasks, model recommendations and prompts.', 'Application'],
] as const;

export const SETTINGS_GROUPS = [...new Set(SETTINGS_SECTIONS.map((section) => section[4]))].map((label) => ({
  label,
  sections: SETTINGS_SECTIONS.filter((section) => section[4] === label),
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
