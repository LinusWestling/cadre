import { describe, expect, it, vi } from 'vitest';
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
      ['Application', ['appearance']],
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

  it('has Privacy only in an app that can send crash reports', async () => {
    expect(settingsSection('?settings=privacy')).toBeNull();
    for (const crashReportChoice of [null, false]) {
      vi.resetModules();
      vi.doMock('./desktop.ts', () => ({ desktop: { crashReportChoice } }));
      const app = await import('./settingsSections.ts');
      expect(app.settingsSection('?settings=privacy')).toBe('privacy');
      expect(app.SETTINGS_GROUPS.at(-1)?.sections.map(([id]) => id)).toEqual(['appearance', 'privacy']);
    }
    vi.doUnmock('./desktop.ts');
  });

  it('ignores a missing or unknown section', () => {
    expect(settingsSection('')).toBeNull();
    expect(settingsSection('?settings=missing')).toBeNull();
  });
});
