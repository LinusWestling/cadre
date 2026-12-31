import { describe, expect, it } from 'vitest';
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, settingsSection, settingsUrl } from './settingsSections.ts';

describe('Settings deep links', () => {
  it('round-trips every section and preserves other URL parameters and fragments', () => {
    const original = new URL('http://localhost/?simulateUpdate=error#token=local');
    for (const [section] of SETTINGS_SECTIONS) {
      const link = settingsUrl(original, section);
      expect(settingsSection(link.search)).toBe(section);
      expect(settingsUrl(link, null).href).toBe(original.href);
    }
  });

  it('groups the original deep links by task in navigation order', () => {
    expect(SETTINGS_GROUPS.map(({ label, sections }) => [label, sections.map(([id]) => id)])).toEqual([
      ['Agents', ['agents', 'approvals', 'limits']],
      ['Tools & guidance', ['knowledge', 'integrations']],
      ['Devices', ['remote', 'notifications']],
      ['Application', ['appearance', 'faq']],
    ]);
  });

  it('opens Help independently of Skills & guidance and Agents & models', () => {
    expect(settingsSection('?settings=faq')).toBe('faq');
    expect(settingsSection('?settings=knowledge')).toBe('knowledge');
    expect(settingsSection('?settings=agents')).toBe('agents');
  });

  it('keeps the previous Connectors deep link', () => {
    expect(settingsSection('?settings=connectors')).toBe('integrations');
  });

  it('opens Integrations for the removed Plan imports link', () => {
    expect(settingsSection('?settings=automations')).toBe('integrations');
  });

  it('ignores a missing or unknown section', () => {
    expect(settingsSection('')).toBeNull();
    expect(settingsSection('?settings=missing')).toBeNull();
  });
});
