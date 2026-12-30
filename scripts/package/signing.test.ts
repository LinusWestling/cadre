import { expect, it } from 'vitest';
import { signingKeys } from './signing.mjs';

it('allows unprovisioned builds until signing is required', () => {
  expect(signingKeys('windows', {})).toEqual([]);
  expect(signingKeys('linux', { REQUIRE_SIGNING: 'true' })).toEqual([]);
  expect(() => signingKeys('windows', { REQUIRE_SIGNING: 'true' })).toThrow('WIN_CSC_LINK');
  expect(() => signingKeys('macos', { CSC_LINK: 'certificate' })).toThrow('APPLE_TEAM_ID');
  expect(signingKeys('windows', { WIN_CSC_LINK: 'certificate', WIN_CSC_KEY_PASSWORD: 'pass' })).toHaveLength(
    2,
  );
  expect(
    signingKeys('macos', {
      CSC_LINK: 'cert',
      CSC_KEY_PASSWORD: 'pass',
      APPLE_TEAM_ID: 'team',
      APPLE_ID: 'email',
      APPLE_APP_SPECIFIC_PASSWORD: 'pass',
    }),
  ).toHaveLength(5);
});

it('can require one platform without blocking the other or weakening the global policy', () => {
  const macOnly = { REQUIRE_MACOS_SIGNING: 'true' };
  const winOnly = { REQUIRE_WINDOWS_SIGNING: 'true' };
  expect(() => signingKeys('macos', macOnly)).toThrow('CSC_LINK');
  expect(signingKeys('windows', macOnly)).toEqual([]);
  expect(() => signingKeys('windows', winOnly)).toThrow('WIN_CSC_LINK');
  expect(signingKeys('macos', winOnly)).toEqual([]);
  expect(() => signingKeys('macos', { REQUIRE_SIGNING: 'true', REQUIRE_MACOS_SIGNING: 'false' })).toThrow(
    'CSC_LINK',
  );
});
