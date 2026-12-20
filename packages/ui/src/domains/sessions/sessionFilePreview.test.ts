import { describe, expect, it, vi } from 'vitest';
import { sessionFilePreview } from './sessionFilePreview.ts';

const roots = [
  { id: 'main', path: '/repo' },
  { id: 'checkout', path: '/repo/work' },
];

describe('local chat file to Preview', () => {
  it.each([
    ['./init/index.html', 'init/index.html'],
    ['/repo/work/init/Today.png', 'init/Today.png'],
    ['./100%25.png', '100%.png'],
  ])('selects %s from the workspace containing the authorized file', async (path, relative) => {
    const item = { repoId: 'checkout', path: relative };
    const call = vi
      .fn()
      .mockResolvedValueOnce({ desktopPath: `/repo/work/${relative}` })
      .mockResolvedValueOnce([item]);
    expect(await sessionFilePreview({ call }, 'session', path, roots)).toBe(item);
    expect(call.mock.calls).toEqual([
      ['session.fileUrl', { sessionId: 'session', path }],
      ['preview.list', { repoId: 'checkout', target: relative }],
    ]);
  });

  it('matches Windows checkout paths to slash-separated file entries', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({ desktopPath: 'C:\\repo\\init\\Today.png' })
      .mockResolvedValueOnce([{ path: 'init/Today.png' }]);
    expect(
      await sessionFilePreview({ call }, 's', './init/Today.png', [{ id: 'main', path: 'C:\\repo' }]),
    ).toMatchObject({ path: 'init/Today.png' });
  });

  it.each([undefined, '/repo-copy/outside.png'])(
    'declines a signed URL without a workspace match',
    async (desktopPath) => {
      const call = vi.fn().mockResolvedValueOnce({ desktopPath, url: '/signed' });
      await expect(sessionFilePreview({ call }, 's', './file', roots)).rejects.toThrow();
      expect(call).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the single-file grant for a source link outside the open workspace', async () => {
    const desktopPath = '/elsewhere/HomeView.swift';
    const desktopPreview = { kind: 'text', size: 14, mtimeMs: 1 };
    const call = vi.fn().mockResolvedValueOnce({ desktopPath, desktopPreview, url: '/signed' });
    expect(await sessionFilePreview({ call }, 's', desktopPath, roots)).toMatchObject({
      repoId: 'main',
      path: desktopPath,
      kind: 'text',
      chatUrl: '/signed',
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('surfaces unsupported files and authorization failures', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({ desktopPath: '/repo/app.exe', url: '/signed' })
      .mockResolvedValueOnce([]);
    await expect(sessionFilePreview({ call }, 's', './app.exe', roots)).rejects.toThrow(
      'not listed in Preview',
    );
    call.mockRejectedValueOnce(new Error('File is unavailable'));
    await expect(sessionFilePreview({ call }, 's', '../file', roots)).rejects.toThrow('File is unavailable');
    expect(call).toHaveBeenCalledTimes(3);
  });
});
