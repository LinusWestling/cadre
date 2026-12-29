import type { SessionSummary } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { writeDraft } from './composerDraft.ts';
import { SwitchingChat } from './SwitchingChat.tsx';
import { TranscriptStatus } from './TranscriptStatus.tsx';

vi.mock('./SlashMenu.tsx', () => ({ useSkills: () => [] }));

vi.mock('../../domains/sessions/data.ts', () => ({
  useTranscript: (id: string) =>
    id === 'waiting'
      ? { items: [], loaded: false }
      : id === 'failed'
        ? { items: [], loaded: true, error: new Error('Unavailable') }
        : {
            loaded: true,
            items: [
              ...Array.from({ length: 10 }, (_, i) => ({
                id: String(i),
                kind: 'user',
                text: `${id} prompt ${i}`,
              })),
              { kind: 'user', id: 'removed', text: 'discarded', delivery: 'discarded' },
              { kind: 'user', id: 'queued', text: 'queued', delivery: 'queued' },
            ],
          },
}));

it('shows only recent delivered messages for the destination while its repository opens', () => {
  const session = {
    id: 'destination',
    title: 'New project',
    provider: 'codex',
    mode: 'ask',
  } as SessionSummary;
  const html = renderToStaticMarkup(createElement(SwitchingChat, { session }));
  expect(html).toContain('New project');
  expect(html).toContain('destination prompt 9');
  expect(html).not.toContain('destination prompt 0');
  expect(html).not.toMatch(/discarded|queued/);
  expect(html).toContain('inert');
  expect(html).toContain('data-testid="composer"');
  expect(html).toMatch(/<textarea[^>]*disabled/);
  expect(html).not.toMatch(/<button(?![^>]*disabled)/);
});

it('keeps the destination draft and a loading state visible before the first message arrives', () => {
  writeDraft('waiting', 'Unsent reply');
  try {
    const session = { id: 'waiting', title: 'Destination', provider: 'codex', mode: 'ask' } as SessionSummary;
    const html = renderToStaticMarkup(createElement(SwitchingChat, { session }));
    expect(html).toContain('Loading messages…');
    expect(html).toMatch(/<textarea[^>]*disabled[^>]*>Unsent reply<\/textarea>/);
    expect(html).toContain('Opening repository…');
    const failed = renderToStaticMarkup(
      createElement(SwitchingChat, { session: { ...session, id: 'failed' } }),
    );
    expect(failed).toContain('Unavailable');
    expect(failed).not.toContain('Unsent reply');
  } finally {
    writeDraft('waiting', '');
  }
});

it('distinguishes an empty transcript from one still loading or starting', () => {
  const status = (loaded: boolean, starting?: string) =>
    renderToStaticMarkup(createElement(TranscriptStatus, { loaded, starting, error: null }));
  expect(status(false)).toContain('Loading messages…');
  expect(status(true)).toContain('No messages yet');
  expect(status(true, 'Codex')).toContain('Starting Codex…');
});
