import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { requestPreview, takePreview } from '../../../state/previewLink.ts';
import { htmlSelections, ShowChatHtml } from './ChatHtml.tsx';
import { Markdown } from './Markdown.tsx';

const repo = { id: 'r', path: '/work' };
const app = {
  api: { role: 'desktop', call: vi.fn() },
  repo,
  repos: [repo],
  showCheckout: vi.fn(),
  setTab: vi.fn(),
};
const action = vi.fn<(run: () => Promise<void>) => unknown>(() => [() => {}, false]);
vi.mock('../../../state/app.tsx', () => ({ useApp: () => app, useAppOptional: () => app }));
vi.mock('../../../api/action.ts', () => ({ useAction: (run: () => Promise<void>) => action(run) }));

afterEach(() => {
  app.api.role = 'desktop';
  app.api.call.mockReset();
  vi.unstubAllGlobals();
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

it('switches back from a linked checkout for a file in the main repository', async () => {
  const item = { repoId: repo.id, path: 'a.png', kind: 'image' };
  Object.assign(app, { checkout: { info: { id: 'linked', path: '/other' } } });
  try {
    app.api.call
      .mockResolvedValueOnce({ desktopPath: '/work/a.png' })
      .mockResolvedValueOnce([item])
      .mockResolvedValueOnce(repo);
    renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text: '[A](/work/a.png)' }));
    await action.mock.calls[0]?.[0]();
    expect(app.showCheckout).toHaveBeenCalledWith(repo);
    expect(takePreview()).toEqual(item);
  } finally {
    Object.assign(app, { checkout: undefined });
  }
});

it.each([
  './marketing/phone/Storefronts.pdf.',
  '`./marketing/phone/Storefronts.pdf`',
  '[PDF](./marketing/phone/Storefronts.pdf)',
])('renders a tappable paired phone PDF for %s', async (text) => {
  app.api.role = 'device';
  const out = renderToStaticMarkup(createElement(Markdown, { sessionId: 's', text }));
  expect(out).toContain('title="./marketing/phone/Storefronts.pdf"');
  expect(out).toContain('<button');
  app.api.call.mockRejectedValueOnce(new Error('unpaired'));
  await expect(action.mock.calls[0]?.[0]()).rejects.toThrow('unpaired');
  expect(app.api.call.mock.calls).toEqual([
    ['session.fileUrl', { sessionId: 's', path: './marketing/phone/Storefronts.pdf' }],
  ]);
  expect(app.setTab).not.toHaveBeenCalled();
});

it('hands only the signed file contents to the phone sheet, never a URL or Preview request', async () => {
  app.api.role = 'device';
  const show = vi.fn();
  const url = '/api/session-files/Profiles.html?s=secret';
  const html = '<script>document.body.textContent="Demo"</script>';
  const fetchFile = vi.fn().mockResolvedValue(new Response(html));
  vi.stubGlobal('location', { origin: 'https://phone.example' });
  vi.stubGlobal('fetch', fetchFile);
  app.api.call.mockResolvedValueOnce({ url });
  const out = renderToStaticMarkup(
    createElement(
      ShowChatHtml.Provider,
      { value: htmlSelections(show) },
      createElement(Markdown, {
        sessionId: 's',
        text: '[Profiles](file:///Users/me/Desktop/Profiles.html) [other](preview:/tmp/b.html)',
      }),
    ),
  );
  expect(out).toContain('title="/Users/me/Desktop/Profiles.html"');
  expect(out.match(/<button/g)).toHaveLength(1);
  await action.mock.calls[0]?.[0]();
  expect(app.api.call.mock.calls).toEqual([
    ['session.fileUrl', { sessionId: 's', path: '/Users/me/Desktop/Profiles.html' }],
  ]);
  expect(fetchFile).toHaveBeenCalledWith(
    new URL(url, location.origin),
    expect.objectContaining({ mode: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer' }),
  );
  expect(show.mock.calls).toEqual([[{ name: 'Profiles.html', html, id: 1 }]]);
  expect(takePreview()).toBeNull();
});

it('keeps only the latest HTML selection even when two paths share a filename', () => {
  const show = vi.fn();
  const viewer = htmlSelections(show);
  const a = viewer.begin();
  const b = viewer.begin();
  const name = 'demo.html';
  b({ name, html: 'second' });
  a({ name, html: 'first' });
  expect(show.mock.calls).toEqual([[{ name, html: 'second', id: 2 }]]);
  viewer.begin()({ name, html: 'third' });
  expect(show).toHaveBeenLastCalledWith({ name, html: 'third', id: 3 });
  const pending = viewer.begin();
  viewer.close();
  pending({ name, html: 'late' });
  expect(show).toHaveBeenLastCalledWith(null);
});
