import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NotesView } from '../../domains/plan/NotesView.tsx';
import { TodoView } from './TodoView.tsx';

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({}) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast: vi.fn() }) }));
const drafts = new Map();
vi.mock('../../domains/plan/drafts.ts', () => ({
  useNoteDrafts: () => ({ all: drafts }),
  emptyNote: (id: string, tags: string[] = []) => ({
    id,
    text: '',
    tags,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
    revision: 0,
  }),
}));
vi.mock('../../domains/plan/data.ts', () => ({
  useNotes: () => ({ loaded: true, list: [{ id: 'one', title: 'Title', preview: 'Preview', tags: [] }] }),
  useNoteSearch: () => ({}),
  useNote: () => ({
    data: {
      id: 'one',
      text: 'Title\nPreview',
      tags: [],
      revision: 1,
      createdAt: 0,
      updatedAt: 0,
      archivedAt: null,
    },
  }),
  useTodos: () => ({ loaded: true, list: [{ id: 'one', text: 'Task', tags: [], revision: 1 }] }),
}));

it('keeps copying and archiving outside the button that opens a note', () => {
  const notes = renderToStaticMarkup(createElement(NotesView));
  expect(notes).toMatch(
    /class="note-link"[\s\S]*?<\/button>\s*<span class="note-actions"><button[^>]+aria-label="Copy note"[\s\S]*?<button[^>]+aria-label="Archive Title"/,
  );
  const todos = renderToStaticMarkup(createElement(TodoView, { actions: null, showBoard: vi.fn() }));
  expect(todos).toMatch(/Task<\/button><\/div><button[^>]+aria-label="Copy to-do"/);
});

it('keeps Copy, Export and Archive in the note editor header and off the note body', () => {
  const html = renderToStaticMarkup(
    createElement(NotesView, { mobile: { back: vi.fn(), open: vi.fn(), target: { id: 'one' } } }),
  );
  expect(html).toMatch(
    /class="plan-row note-head">[\s\S]*?aria-label="Copy note"[\s\S]*?aria-label="Export text"[\s\S]*?aria-label="Archive note"/,
  );
  expect(html.slice(html.indexOf('aria-label="Note text"'))).not.toContain('aria-label="Copy note"');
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

it('keeps unsaved notes and their updated tags in the unfiltered sidebar', () => {
  drafts.set('one', {
    status: 'failed',
    error: true,
    note: { id: 'one', text: 'Edited title', tags: ['changed'] },
  });
  drafts.set('two', { status: 'pending', note: { id: 'two', text: 'New draft', tags: ['new'] } });
  try {
    const html = renderToStaticMarkup(createElement(NotesView));
    expect(html).toContain('Edited title');
    expect(html).toContain('New draft');
    expect(html).toContain('#changed');
    expect(html).toContain('#new');
    expect(html.match(/class="note-row(?: selected)?"/g)).toHaveLength(2);
  } finally {
    drafts.clear();
  }
});
