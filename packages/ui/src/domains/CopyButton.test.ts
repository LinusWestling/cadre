import { afterEach, expect, it, vi } from 'vitest';
import { copyText } from './CopyButton.tsx';

afterEach(() => vi.unstubAllGlobals());

it('writes the original text verbatim and reports failures instead of confirming them', async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const text = '  **hello**\n\nworld\n';
  expect(await copyText(text)).toBe(true);
  expect(writeText).toHaveBeenCalledWith(text);
  await expect(copyText(text)).rejects.toThrow('Could not copy');
  vi.stubGlobal('navigator', {});
  await expect(copyText(text)).rejects.toThrow('Clipboard unavailable');
});

it('hands a pending note to the clipboard in the click, before its text arrives', async () => {
  const write = vi.fn(async ([item]: Array<Record<string, Promise<Blob>>>) => {
    expect(await (await item!['text/plain']!).text()).toBe('complete note');
  });
  vi.stubGlobal('navigator', { clipboard: { write } });
  vi.stubGlobal(
    'ClipboardItem',
    class {
      constructor(data: object) {
        Object.assign(this, data);
      }
    },
  );
  let finish!: (value: string) => void;
  const result = copyText(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  expect(write).toHaveBeenCalledOnce();
  finish('complete note');
  expect(await result).toBe(true);
});

it('does not overwrite a later copy while waiting for a note on writeText-only browsers', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  let finish!: (value: string) => void;
  const result = copyText(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  await copyText('later message');
  finish('old note');
  expect(await result).toBe(false);
  expect(writeText.mock.calls).toEqual([['later message']]);
});
