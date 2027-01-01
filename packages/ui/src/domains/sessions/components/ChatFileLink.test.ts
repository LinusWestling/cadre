import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { requestPreview, takePreview } from '../../../state/previewLink.ts';
import { Markdown } from './Markdown.tsx';

const repo = { id: 'r', path: '/work' };
const nested = { id: 'app', path: '/work/app' };
const app = {
  api: { role: 'desktop', call: vi.fn() },
  repo,
  repos: [repo, nested],
  setPreviewRepo: vi.fn(),
  showCheckout: vi.fn(),
  setTab: vi.fn(),
};
const action = vi.fn<(run: () => Promise<void>) => unknown>(() => [() => {}, false]);
vi.mock('../../../state/app.tsx', () => ({ useApp: () => app, useAppOptional: () => app }));
vi.mock('../../../api/action.ts', () => ({ useAction: (run: () => Promise<void>) => action(run) }));

afterEach(() => {
  app.api.call.mockReset();
  vi.clearAllMocks();
  takePreview();
});

it.each([
  ['./init/index.html', 'init/index.html', 'html'],
  ['/work/init/Today.png', 'init/Today.png', 'image'],
])('opens the Markdown destination %s in the built-in viewer', async (path, relative, kind) => {
  const item = { repoId: repo.id, path: relative, kind };
  app.api.call
    .mockResolvedValueOnce({ desktopPath: `/work/${relative}`, url: '/signed' })
    .mockResolvedValueOnce([item]);
  const out = renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text: `[Open](${path})` }));
  expect(out).toContain(`title="Open ${path} in Preview"`);
  expect(out).not.toContain('href=');
  const handle = action.mock.calls[0]?.[0];
  expect(handle).toBeDefined();
  await handle?.();
  expect(takePreview()).toEqual(item);
  expect(app.showCheckout).not.toHaveBeenCalled();
  expect(app.setTab).toHaveBeenCalledWith('preview');
});

it.each(['preview:', ''])(
  'opens %s source links through the session without changing projects',
  async (scheme) => {
    const path = '/elsewhere/HomeView.swift';
    app.api.call.mockResolvedValueOnce({
      desktopPath: path,
      url: '/signed',
      desktopPreview: { kind: 'text', size: 14, mtimeMs: 1 },
    });
    renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text: `[Today](${scheme}${path})` }));
    await action.mock.calls[0]?.[0]();
    expect(takePreview()).toMatchObject({ repoId: repo.id, path, kind: 'text', chatUrl: '/signed' });
    expect(app.showCheckout).not.toHaveBeenCalled();
    expect(app.setTab).toHaveBeenCalledWith('preview');
  },
);

it('keeps the recent-repo lookup for missing preview links but respects authorization failures', async () => {
  renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text: '[Link](preview:docs/a.md)' }));
  const open = action.mock.calls[0]?.[0];
  app.api.call.mockRejectedValueOnce({ code: 'not_found' });
  await open?.();
  expect(takePreview()).toBe('docs/a.md');
  app.api.call.mockRejectedValueOnce({ code: 'forbidden' });
  await expect(open?.()).rejects.toMatchObject({ code: 'forbidden' });
  expect(takePreview()).toBeNull();
});

it('rejects unsupported files in the app and leaves web links external', async () => {
  app.api.call
    .mockResolvedValueOnce({ desktopPath: '/work/tool.bin', url: '/signed' })
    .mockResolvedValueOnce([]);
  const out = renderToStaticMarkup(
    createElement(Markdown, { sessionId: 's', text: '[Tool](tool.bin) [Docs](https://example.com)' }),
  );
  expect(out).toContain('href="https://example.com" target="_blank"');
  expect(out).not.toContain('href="tool.bin"');
  await expect(action.mock.calls[0]?.[0]()).rejects.toThrow('not listed in Preview');
  expect(app.setTab).not.toHaveBeenCalled();
  expect(takePreview()).toBeNull();
});

it('does not replace a newer Preview request when the old lookup completes', async () => {
  const item = { repoId: repo.id, path: 'old.png', kind: 'image' };
  app.api.call.mockResolvedValueOnce({ desktopPath: '/work/old.png' }).mockResolvedValueOnce([item]);
  renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text: '[Old](old.png)' }));
  const pending = action.mock.calls[0]?.[0]();
  requestPreview('preview:new.png');
  await pending;
  expect(takePreview()).toBe('new.png');
  expect(app.showCheckout).not.toHaveBeenCalled();
  expect(app.setTab).not.toHaveBeenCalled();
});

it('keeps the active worktree and its comparison base intact', async () => {
  const info = { id: 'linked', path: '/other' };
  const checkout = { info, base: 'feature' };
  const item = { repoId: info.id, path: 'a.png', kind: 'image' };
  Object.assign(app, { checkout });
  try {
    app.api.call.mockResolvedValueOnce({ desktopPath: '/other/a.png' }).mockResolvedValueOnce([item]);
    renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text: '[A](a.png)' }));
    await action.mock.calls[0]?.[0]();
    expect(takePreview()).toEqual(item);
    expect(app.showCheckout).not.toHaveBeenCalled();
  } finally {
    Object.assign(app, { checkout: undefined });
  }
});

it('opens a nested repository’s map in Preview without switching the chat workspace', async () => {
  const item = { repoId: nested.id, path: 'map.html', kind: 'html' };
  app.api.call
    .mockResolvedValueOnce({ desktopPath: '/work/app/map.html' })
    .mockResolvedValueOnce([item])
    .mockResolvedValueOnce(nested);
  renderToStaticMarkup(
    createElement(Markdown, { sessionId: 's', text: '[Map](preview:/work/app/map.html)' }),
  );
  await action.mock.calls[0]?.[0]();
  expect(app.showCheckout).not.toHaveBeenCalled();
  expect(app.setPreviewRepo).toHaveBeenCalledWith(nested);
  expect(takePreview()).toEqual(item);
  expect(app.setTab).toHaveBeenCalledWith('preview');
});

it('shows a main repository file without switching away from the chat worktree', async () => {
  const item = { repoId: repo.id, path: 'a.png', kind: 'image' };
  Object.assign(app, { checkout: { info: { id: 'linked', path: '/other' } } });
  try {
    app.api.call
      .mockResolvedValueOnce({ desktopPath: '/work/a.png' })
      .mockResolvedValueOnce([item])
      .mockResolvedValueOnce(repo);
    renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text: '[A](/work/a.png)' }));
    await action.mock.calls[0]?.[0]();
    expect(app.showCheckout).not.toHaveBeenCalled();
    expect(app.setPreviewRepo).toHaveBeenCalledWith(repo);
    expect(takePreview()).toEqual(item);
  } finally {
    Object.assign(app, { checkout: undefined });
  }
});
