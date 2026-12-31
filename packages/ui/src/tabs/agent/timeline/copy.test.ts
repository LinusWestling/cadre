import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Timeline } from './Timeline.tsx';

vi.mock('../SlashMenu.tsx', () => ({ useSkills: () => [] }));
vi.mock('../../../api/context.ts', () => ({ useApiContext: () => ({ toast: vi.fn() }) }));

it('offers a single copy action inside each sent message and finished reply, including collapsed text', () => {
  const at = '2026-12-09T10:00:00.000Z';
  const html = renderToStaticMarkup(
    createElement(Timeline, {
      agent: { provider: 'codex', label: 'Codex' },
      items: [
        { id: 'a', at, kind: 'user', text: 'one\n'.repeat(14), source: 'desktop' },
        { id: 'b', at, kind: 'agent', text: '**Result**', streaming: false },
        { id: 'c', at, kind: 'agent', text: 'Typing', streaming: true },
      ],
    }),
  );
  expect(html).toMatch(/<\/details>.*aria-label="Copy message"/s);
  expect(html.match(/data-chat-copy/g)).toHaveLength(2);
  expect(html).toMatch(/Result.*aria-label="Copy reply"/s);
  expect(html.match(/aria-label="Copy /g)).toHaveLength(2);
});
