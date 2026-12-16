import { describe, expect, it } from 'vitest';
import { attachmentDrafts } from './attachments.ts';
import type { PromptImage } from './logic.ts';

const file = (name = 'a') => ({ name, type: 'image/png', size: 10 }) as File;
const image = (data = 'x'): PromptImage => ({ mimeType: 'image/png', data });

/** Drafts whose reads finish when the test says so. */
function rig() {
  const open: { ok: () => void; fail: () => void }[] = [];
  const drafts = attachmentDrafts(
    (f) =>
      new Promise((resolve, reject) =>
        open.push({ ok: () => resolve(image(f.name)), fail: () => reject(new Error('bad')) }),
      ),
  );
  return { drafts, open };
}

describe('attachmentDrafts', () => {
  it('says a picture is still being read until it is in the draft', async () => {
    const { drafts, open } = rig();
    const added = drafts.add('s', [file()]);
    expect(drafts.get('s')).toEqual({ images: [], reading: 1 });
    open[0]?.ok();
    expect(await added).toBe('');
    expect(drafts.get('s')).toEqual({ images: [image('a')], reading: 0 });
    expect(drafts.get('other').images).toEqual([]);
  });

  it('is ready again when a picture cannot be read, and keeps the ones that could', async () => {
    const { drafts, open } = rig();
    const added = drafts.add('s', [file('a'), file('b')]);
    open[0]?.fail();
    open[1]?.ok();
    expect(await added).toBe('That image could not be read');
    expect(drafts.get('s')).toEqual({ images: [image('b')], reading: 0 });
  });

  it('keeps to five pictures when two picks finish together', async () => {
    const { drafts, open } = rig();
    const three = [file(), file(), file()];
    const both = [drafts.add('s', three), drafts.add('s', three)];
    for (const r of open) r.ok();
    expect(await Promise.all(both)).toEqual(['', 'At most 5 images per message']);
    expect(drafts.get('s').images).toHaveLength(5);
  });

  it('tells listeners, and forgets an emptied draft', () => {
    const { drafts } = rig();
    let n = 0;
    const off = drafts.subscribe(() => n++);
    drafts.set('s', () => [image()]);
    drafts.set('s', () => []);
    expect(n).toBe(2);
    off();
    expect(drafts.get('s').images).toEqual([]);
  });
});
