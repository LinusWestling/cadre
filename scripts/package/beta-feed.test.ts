import { describe, expect, it } from 'vitest';
import { feed } from './beta-feed.mjs';

const yml = `version: 1.1.0-beta.2
files:
  - url: App-Beta-1.1.0-beta.2-mac-arm64.zip
    sha512: abc/def==
    size: 5
path: App-Beta-1.1.0-beta.2-mac-arm64.zip
sha512: abc/def==
releaseDate: '2027-01-01T12:00:00.000Z'
`;
const at = 'https://github.com/o/r/releases/download/v1.1.0-beta.2/App-Beta-1.1.0-beta.2-mac-arm64.zip';

describe('the beta update feed', () => {
  it('points at the files of that beta and carries only the notes of betas', () => {
    const out = feed(yml, 'o/r', 'v1.1.0-beta.2', [
      { tag_name: 'v1.1.0-beta.2', body: '## What\'s Changed\n* "Quoted": a fix' },
      { tag_name: 'v1.0.62', body: 'Official' },
      { tag_name: 'beta-feed', body: 'Feed' },
    ]);
    expect(out).toContain(`  - url: ${at}\n`);
    expect(out).toContain(`\npath: ${at}\n`);
    expect(out).toContain('sha512: abc/def==');
    const notes = JSON.parse(out.match(/^releaseNotes: (.*)$/m)?.[1] ?? '');
    expect(notes).toEqual([{ version: '1.1.0-beta.2', note: '## What\'s Changed\n* "Quoted": a fix' }]);
  });

  it('refuses an official release, another version and a file without an installer', () => {
    expect(() => feed(yml, 'o/r', 'v1.1.0', [])).toThrow('Not a beta');
    expect(() => feed(yml, 'o/r', 'v1.1.0-beta.20', [])).toThrow('not for');
    expect(() => feed('version: 1.1.0-beta.2\n', 'o/r', 'v1.1.0-beta.2', [])).toThrow('no installer');
  });
});
