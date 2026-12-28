import type { SessionSummary } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SwitchingChat } from './SwitchingChat.tsx';

vi.mock('../../domains/sessions/data.ts', () => ({
  useTranscript: (id: string) => ({
    items: [
      ...Array.from({ length: 10 }, (_, i) => ({ id: String(i), kind: 'user', text: `${id} prompt ${i}` })),
      { kind: 'user', id: 'removed', text: 'discarded', delivery: 'discarded' },
      { kind: 'user', id: 'queued', text: 'queued', delivery: 'queued' },
    ],
  }),
}));

it('shows only recent delivered messages for the destination while its repository opens', () => {
  const session = { id: 'destination', title: 'New project', provider: 'codex' } as SessionSummary;
  const html = renderToStaticMarkup(createElement(SwitchingChat, { session }));
  expect(html).toContain('New project');
  expect(html).toContain('destination prompt 9');
  expect(html).not.toContain('destination prompt 0');
  expect(html).not.toMatch(/discarded|queued|textarea|button/);
  expect(html).toContain('inert');
});
