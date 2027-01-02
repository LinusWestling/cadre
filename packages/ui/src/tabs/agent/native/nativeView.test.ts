import type { NativeAttention, SessionSummary } from '@aieditor/shared';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NativeSwitch } from './NativeSwitch.tsx';

const state = vi.hoisted(() => ({
  role: 'desktop',
  conn: 'open',
  block: undefined as string | undefined,
  attention: null as NativeAttention | null,
}));
vi.mock('../../../state/app.tsx', () => ({
  useApp: () => ({ api: { role: state.role }, conn: state.conn }),
}));
vi.mock('../../../api/action.ts', () => ({ useAction: () => [vi.fn(), false] }));
vi.mock('../../../domains/sessions/data.ts', () => ({
  useSessionActions: () => ({}),
  useAttention: () => state.attention,
}));
vi.mock('../../../design/hooks/usePref.ts', () => ({ usePref: () => ['terminal', vi.fn()] }));

const trust = {
  title: 'Do you trust the files in this folder?',
  options: [
    { n: 1, label: 'Yes, proceed', selected: true },
    { n: 2, label: 'No, exit', selected: false },
  ],
  reply: { id: 'question', context: 'trust' },
};
function show(
  dialog: NativeAttention['dialog'],
  role = 'desktop',
  transcript: NativeAttention['transcript'] = 'ok',
  conn = 'open',
  blockedDraft = false,
  returnedDraft?: { id: string },
) {
  state.role = role;
  state.conn = conn;
  state.attention = {
    sessionId: 's',
    terminalId: 't',
    dialog,
    queued: 'hello',
    blockedDraft,
    ...(returnedDraft ? { returnedDraft } : {}),
    transcript,
  };
  return renderToStaticMarkup(
    createElement(NativeSwitch, {
      s: { id: 's', worktreePath: '/Projects/<demo> & Co' } as SessionSummary,
      chat: ({
        aboveComposer,
        nativeBlock,
      }: {
        aboveComposer: ReactNode;
        nativeBlock: string | undefined;
      }) => {
        state.block = nativeBlock;
        return aboveComposer;
      },
      terminal: () => 'raw terminal',
    }),
  );
}

it('ignores a saved terminal preference and shows the folder with two explicit choices', () => {
  const html = show(trust);
  expect(html).toContain('Do you trust this folder?');
  expect(html).toContain('/Projects/&lt;demo&gt; &amp; Co');
  expect(html).toMatch(/Don’t trust.*Trust folder/);
  expect(html).not.toMatch(/terminal|native-ask-cur|autofocus|Cancel|Send now/i);
  expect(html.match(/<button/g)).toHaveLength(2);
  expect(show(trust, 'desktop', 'ok', 'connecting').match(/disabled=""/g)).toHaveLength(2);
});
it('keeps unfamiliar prompts answerable in chat and limits the automatic fallback to desktop', () => {
  const html = show({ title: null, options: [], reply: { id: 'other', context: 'Select a project' } });
  expect(html).toContain('Select a project');
  expect(html).toContain('aria-label="Enter"');
  expect(html).not.toContain('terminal');
  expect(show(null, 'desktop', 'broken')).toBe('raw terminal');
  expect(show(null, 'device', 'broken')).not.toContain('raw terminal');
});

it('only recovers a blocked draft on desktop', () => {
  expect(show(null, 'desktop', 'ok', 'open', true)).toBe('raw terminal');
  expect(show(null, 'device', 'ok', 'open', true)).not.toContain('raw terminal');
});

it('presents the flagged prompt with Claude’s exact choices, never as folder trust', () => {
  const dialog = {
    title: 'Details: `[cyber]`',
    options: [
      { n: 1, label: 'Switch to Opus 4.8', selected: true },
      { n: 2, label: 'Edit prompt and retry with Opus 5.6', selected: false },
    ],
    reply: { id: 'flagged', context: 'Claude flagged this prompt' },
  };
  const html = show(dialog);
  expect(html).toContain('Claude flagged this prompt');
  expect(html).toContain('Cybersecurity');
  expect(state.block).toContain('Choose how');
  expect(
    show({
      ...dialog,
      title: null,
      options: dialog.options.toReversed(),
      reply: { id: 'reversed', context: 'Details: [cyber]' },
    }),
  ).toContain('Cybersecurity');
  expect(show({ ...dialog, title: ' │ Details: [cyber]   │ ' })).toContain('Cybersecurity');
  expect(show({ ...dialog, title: 'Details:\n[cyber]' })).toContain('Full prompt and keys');
  expect(show({ ...dialog, title: 'Choose a model' })).toContain('Full prompt and keys');
  expect(show({ ...dialog, options: dialog.options.map((o) => ({ ...o, selected: false })) })).toContain(
    'Full prompt and keys',
  );
  expect(html).toContain('Switch to Opus 4.8');
  expect(html).toContain('Edit prompt and retry with Opus 5.6');
  expect(html).not.toMatch(/Trust folder|Full prompt and keys|terminal|autofocus/i);
  expect(
    show({ ...dialog, options: [...dialog.options, { n: 3, label: 'Another option', selected: false }] }),
  ).toContain('Full prompt and keys');
});

it('keeps the normal chat open for a verified returned draft, even while disconnected', () => {
  const html = show(null, 'desktop', 'ok', 'open', true, { id: 'draft' });
  expect(html).toContain('Clear Claude’s draft');
  expect(state.block).toContain('Clear Claude’s draft');
  show(null);
  expect(state.block).toBeUndefined();
  expect(html).not.toContain('raw terminal');
  expect(show(null, 'desktop', 'ok', 'connecting', true, { id: 'draft' })).toMatch(
    /disabled=""[^>]*>Clear Claude’s draft/,
  );
});
