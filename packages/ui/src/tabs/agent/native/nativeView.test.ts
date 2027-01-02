import type { NativeAttention, SessionSummary } from '@aieditor/shared';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NativeSwitch } from './NativeSwitch.tsx';

const state = vi.hoisted(() => ({
  role: 'desktop',
  conn: 'open',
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
) {
  state.role = role;
  state.conn = conn;
  state.attention = { sessionId: 's', terminalId: 't', dialog, queued: 'hello', transcript };
  return renderToStaticMarkup(
    createElement(NativeSwitch, {
      s: { id: 's', worktreePath: '/Projects/<demo> & Co' } as SessionSummary,
      chat: ({ aboveComposer }: { aboveComposer: ReactNode }) => aboveComposer,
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
