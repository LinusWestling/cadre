const credentials = {
  macos: ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'],
  windows: ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD'],
  linux: [],
};

/** Reject a partial signing setup before building anything. */
export function signingKeys(platform, env) {
  const keys = credentials[platform];
  if (!keys) throw new Error('Unknown release platform');
  const required =
    env.REQUIRE_SIGNING === 'true' || env[`REQUIRE_${platform.toUpperCase()}_SIGNING`] === 'true';
  if (!required && !keys.some((key) => env[key]?.trim())) return [];
  const missing = keys.filter((key) => !env[key]?.trim());
  if (missing.length) throw new Error(`Missing signing settings: ${missing.join(', ')}`);
  return keys;
}

if (import.meta.main) {
  const platform = process.argv[2];
  if (!signingKeys(platform, process.env).length && platform !== 'linux') {
    console.warn('::warning::Publishing without a developer certificate');
  }
}
