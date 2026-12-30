import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NotesView } from '../../domains/plan/NotesView.tsx';
import { TodoView } from './TodoView.tsx';

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({}) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast: vi.fn() }) }));
vi.mock('../../domains/plan/drafts.ts', () => ({ useNoteDrafts: () => ({ all: new Map() }) }));
vi.mock('../../domains/plan/data.ts', () => ({
  useNotes: () => ({ loaded: true, list: [{ id: 'one', title: 'Title', preview: 'Preview', tags: [] }] }),
  useNoteSearch: () => ({}),
  useTodos: () => ({ loaded: true, list: [{ id: 'one', text: 'Task', tags: [], revision: 1 }] }),
}));

it('keeps copying separate from opening a note or editing a to-do', () => {
  const notes = renderToStaticMarkup(createElement(NotesView));
  expect(notes).toMatch(/Preview.*?<\/button><button[^>]+aria-label="Copy note"/s);
  const todos = renderToStaticMarkup(createElement(TodoView, { actions: null, showBoard: vi.fn() }));
  expect(todos).toMatch(/Task<\/button><button[^>]+aria-label="Copy to-do"/);
});

it('offers an inline tag disclosure in Notes and To-do', () => {
  for (const html of [
    renderToStaticMarkup(createElement(NotesView)),
    renderToStaticMarkup(createElement(TodoView, { actions: null, showBoard: vi.fn() })),
  ]) {
    expect(html).toMatch(/<button[^>]+aria-expanded="false"[^>]+aria-controls="[^"]+"[^>]*>.*?All tags/s);
    expect(html).not.toContain('<select class="plan-select"');
  }
});
