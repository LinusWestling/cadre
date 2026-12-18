import { describe, expect, it } from 'vitest';
import { SETTINGS_SECTIONS, settingsSection, settingsUrl } from './sections.ts';

describe('Settings deep links', () => {
  it('round-trips every section and preserves other URL parameters and fragments', () => {
    const original = new URL('http://localhost/?simulateUpdate=error#token=local');
    for (const [section] of SETTINGS_SECTIONS) {
      const link = settingsUrl(original, section);
      expect(settingsSection(link.search)).toBe(section);
      expect(settingsUrl(link, null).href).toBe(original.href);
    }
  });

  it('opens the FAQ independently of the Agents editor', () => {
    expect(settingsSection('?settings=faq')).toBe('faq');
    expect(settingsSection('?settings=agents')).toBe('agents');
  });

  it('ignores a missing or unknown section', () => {
    expect(settingsSection('')).toBeNull();
    expect(settingsSection('?settings=missing')).toBeNull();
  });
});
