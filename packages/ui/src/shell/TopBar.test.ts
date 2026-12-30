import type { GitStatus } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { TopBar } from './TopBar.tsx';

vi.mock('../state/app.tsx', () => ({ useApp: () => ({ tab: 'agent' }) }));
vi.mock('../state/plan.ts', () => ({ usePlanMode: () => ['todos'] }));
vi.mock('../state/overlays.ts', () => ({ useOverlays: () => ({}) }));
vi.mock('../features/palette/Palette.tsx', () => ({ PaletteButton: () => null }));
vi.mock('../features/terminal/Terminal.tsx', () => ({ TerminalButton: () => null }));
vi.mock('../features/remote/RemotePill.tsx', () => ({ RemotePill: () => null }));
vi.mock('../tabs/review/gitToast.tsx', () => ({ GitToasts: () => null }));
vi.mock('./Prompts.tsx', () => ({ UpdateChip: () => null }));

it.each([0, 999, 1000])('keeps the Review tab compact with %i changes', (count) => {
  const status = { entries: Array(count) } as GitStatus;
  const html = renderToStaticMarkup(createElement(TopBar, { status, home: null }));
  expect(html).toContain(count > 999 ? 'title="Code review (1000)"' : 'title="Code review"');
  expect(html.includes('class="badge"')).toBe(count > 0);
  if (count) expect(html).toContain(`class="vh">${count > 999 ? '999+' : count}</span>`);
});
