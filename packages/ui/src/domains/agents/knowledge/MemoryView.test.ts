import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { MemoryDraft } from './data.ts';
import { MemoryView } from './MemoryView.tsx';

const memory = {
  id: 'existing',
  name: 'Existing memory',
  type: 'feedback',
  provider: 'claude',
  description: 'Summary',
  body: 'Full memory',
  updatedAt: '2026-01-01T10:00:00Z',
};
let editing: MemoryDraft | null = null;
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const state = react.useState(initial === false ? true : initial);
      return initial === null ? [editing, state[1]] : state;
    },
  };
});
vi.mock('./data.ts', () => ({ useMemory: () => ({ list: { memories: [memory] } }) }));
vi.mock('../../sessions/components/Markdown.tsx', () => ({ Markdown: () => null }));

it('keeps competing memory views and Add unavailable while a draft is open', () => {
  const render = () =>
    renderToStaticMarkup(createElement(MemoryView, { repo: { id: 'repo', name: 'Repo' } }));
  expect(render()).toContain('Add memory');
  editing = { type: 'feedback', name: 'Unsaved name', description: '', body: '' };
  const markup = render();
  expect(markup).toContain('Unsaved name');
  expect(markup).toMatch(/aria-label="View Existing memory" disabled=""/);
  expect(markup).not.toContain('Add memory');
});
