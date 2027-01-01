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
      ['Devices', ['remote']],
      ['Application', ['appearance', 'privacy']],
    ]);
  });

  it.each([
    ['connectors', 'integrations'],
    ['automations', 'integrations'],
    ['notifications', 'remote'],
    ['faq', 'knowledge'],
  ])('opens the page that took over %s', (old, page) => {
    expect(settingsSection(`?settings=${old}`)).toBe(page);
  });

  it('opens the desktop Privacy page even when crash reporting is unavailable', () => {
    expect(settingsSection('?settings=privacy')).toBe('privacy');
  });

  it('ignores a missing or unknown section', () => {
    expect(settingsSection('')).toBeNull();
    expect(settingsSection('?settings=missing')).toBeNull();
  });
});
