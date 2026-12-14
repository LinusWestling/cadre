import { describe, expect, it } from 'vitest';
import { parseUpdateNotes, updateCompareUrl } from './updateNotes.ts';

const releasesUrl = 'https://github.com/someone/project/releases';

describe('parseUpdateNotes', () => {
  it('turns a GitHub release entry into a clean title and PR link', () => {
    expect(
      parseUpdateNotes(
        [
          {
            version: '0.2.18',
            note: "## What's Changed\n* Resume parent sessions after usage limits by @LinusWestling in #39\n\n**Full Changelog**: https://github.com/someone/project/compare/v0.2.17...v0.2.18",
          },
        ],
        releasesUrl,
      ),
    ).toEqual([
      {
        version: '0.2.18',
        items: [
          {
            text: 'Resume parent sessions after usage limits',
            pr: { number: '39', url: 'https://github.com/someone/project/pull/39' },
          },
        ],
      },
    ]);
  });

  it('keeps every release newest first and strips HTML and Markdown', () => {
    expect(
      parseUpdateNotes(
        [
          {
            version: '0.2.16',
            note: '<h2>What&#39;s Changed</h2><ul><li><strong>Keep</strong> the sidebar &amp; chat in sync</li></ul><p>Full Changelog: <a href="https://example.test">compare</a></p>',
          },
          {
            version: '0.2.18',
            note: '- Add **grouped** [release notes](https://example.test/docs) by @someone in [#41](https://github.com/someone/project/pull/41)\n- Handle `update-ready` events',
          },
          { version: '0.2.17', note: '- Fix terminal focus' },
        ],
        releasesUrl,
      ),
    ).toEqual([
      {
        version: '0.2.18',
        items: [
          {
            text: 'Add grouped release notes',
            pr: { number: '41', url: 'https://github.com/someone/project/pull/41' },
          },
          { text: 'Handle update-ready events' },
        ],
      },
      { version: '0.2.17', items: [{ text: 'Fix terminal focus' }] },
      { version: '0.2.16', items: [{ text: 'Keep the sidebar & chat in sync' }] },
    ]);
  });
});

describe('numeric entities', () => {
  it('decodes valid code points and leaves one above U+10FFFF as written instead of throwing', () => {
    expect(parseUpdateNotes([{ version: '1.0.0', note: '- Caf&#233; &#x1F600; &#1114111;' }])).toEqual([
      { version: '1.0.0', items: [{ text: `Caf\u00e9 \u{1F600} ${String.fromCodePoint(0x10ffff)}` }] },
    ]);
    expect(parseUpdateNotes([{ version: '1.0.0', note: '- Broken &#1114112; and &#x110000; stay' }])).toEqual(
      [{ version: '1.0.0', items: [{ text: 'Broken &#1114112; and &#x110000; stay' }] }],
    );
  });
});

describe('updateCompareUrl', () => {
  it('links the installed and updated versions', () => {
    expect(updateCompareUrl(releasesUrl, '0.2.13', '0.2.18')).toBe(
      'https://github.com/someone/project/compare/v0.2.13...v0.2.18',
    );
    expect(updateCompareUrl(undefined, '0.2.13', '0.2.18')).toBeUndefined();
  });
});
