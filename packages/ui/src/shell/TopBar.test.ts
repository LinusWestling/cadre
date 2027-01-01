import type { GitStatus, RepoInfo } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { TopBar } from './TopBar.tsx';

let chatPath: string | null | undefined;
vi.mock('../state/app.tsx', () => ({
  useApp: () => ({ tab: 'agent', chatPath, labelOf: (r: { name: string }) => r.name }),
}));
let settings: string | undefined;
vi.mock('../state/overlays.ts', () => ({ useOverlays: () => ({ settings }) }));
vi.mock('./StatusIsland.tsx', () => ({ StatusIsland: () => null }));
vi.mock('../features/terminal/Terminal.tsx', () => ({ TerminalButton: () => null }));
vi.mock('../features/remote/RemotePill.tsx', () => ({ RemotePill: () => 'Remote pill' }));
vi.mock('../tabs/review/gitToast.tsx', () => ({ GitToasts: () => null }));
vi.mock('./Prompts.tsx', () => ({ UpdateChip: () => null }));

it('cannot open a second pairing panel over Remote & devices', () => {
  const view = () => renderToStaticMarkup(createElement(TopBar, { status: undefined, home: null }));
  expect(view()).toContain('Remote pill');
  settings = 'remote';
  expect(view()).not.toContain('Remote pill');
  settings = undefined;
});

it.each([0, 999, 1000])('keeps the Review tab compact with %i changes', (count) => {
  const status = { entries: Array(count) } as GitStatus;
  const html = renderToStaticMarkup(createElement(TopBar, { status, home: null }));
  expect(html).toContain(count > 999 ? 'title="Code review (1000)"' : 'title="Code review"');
  expect(html.includes('class="badge"')).toBe(count > 0);
  if (count) expect(html).toContain(`class="vh">${count > 999 ? '999+' : count}</span>`);
});

it.each([
  ['no chat', null, true, false],
  ['a chat', '/dev/shop', false, true],
  ['sessions still loading', undefined, false, false],
])('names the repository of the open chat, not the last used one: %s', (_, path, unselected, named) => {
  chatPath = path;
  const home = { id: 'shop', name: 'Shop', path: '/dev/shop', kind: 'folder' } as unknown as RepoInfo;
  const html = renderToStaticMarkup(createElement(TopBar, { status: undefined, home }));
  expect(html.includes('Not selected')).toBe(unselected);
  expect(html.includes('Shop')).toBe(named);
});
