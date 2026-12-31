import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NoteEditor, NotesView } from './NotesView.tsx';
import { TodoView } from './TodoView.tsx';

vi.mock('../../state/app.tsx', () => ({
  useApp: () => ({
    api: { call: vi.fn() },
    toast: vi.fn(),
    repos: [{ id: 'repo', path: '/tmp/repo', name: 'repo' }],
    labelOf: (r: { name?: string }) => r.name ?? '',
  }),
}));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast: vi.fn() }) }));
const drafts = new Map();
vi.mock('./drafts.ts', () => ({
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
const notes = [
  {
    id: 'one',
    title: 'Title',
    preview: 'Preview',
    tags: [],
    repoId: 'repo',
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  },
  {
    id: 'two',
    title: 'Personal',
    preview: '',
    tags: [],
    repoId: null,
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  },
];
const todos = [
  {
    id: 'one',
    text: 'Task',
    tags: [],
    revision: 1,
    repoId: 'repo',
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  },
  {
    id: 'two',
    text: 'Finished',
    tags: [],
    revision: 1,
    repoId: null,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: 5,
  },
];
vi.mock('./data.ts', () => ({
  useNotes: () => ({ loaded: true, list: notes }),
  useNoteSearch: () => ({}),
  useNote: () => ({
    data: {
      id: 'one',
      text: 'Title\nPreview',
      tags: [],
      repoId: 'repo',
      revision: 1,
      createdAt: 0,
      updatedAt: 0,
      archivedAt: null,
    },
  }),
  useTodos: () => ({ loaded: true, list: todos }),
}));
vi.mock('./RepoPicker.tsx', () => ({
  RepoPicker: ({ value }: { value: string }) =>
    createElement('span', { className: 'repo-picker' }, value || 'No repository'),
}));

const editor = (phone: boolean) =>
  renderToStaticMarkup(
    createElement(NoteEditor, {
      target: { id: 'one' },
      exists: true,
      close: vi.fn(),
      phone,
      scope: undefined,
    }),
  );

it('keeps copying and archiving outside the button that opens a note', () => {
  const html = renderToStaticMarkup(createElement(NotesView));
  expect(html).toMatch(
    /class="note-link"[\s\S]*?<\/button>\s*<span class="note-actions"><button[^>]+aria-label="Copy note"[\s\S]*?<button[^>]+aria-label="Archive Title"/,
  );
  const list = renderToStaticMarkup(createElement(TodoView, { actions: null, showBoard: vi.fn() }));
  expect(list).toMatch(/Task<\/button>[\s\S]*?<\/div><button[^>]+aria-label="Copy to-do"/);
});

it('keeps Copy, Export and Archive in the note editor header and off the note body', () => {
  const html = editor(false);
  expect(html).toMatch(
    /class="plan-row note-head">[\s\S]*?aria-label="Copy note"[\s\S]*?aria-label="Export text"[\s\S]*?aria-label="Archive note"/,
  );
  expect(html.slice(html.indexOf('aria-label="Note text"'))).not.toContain('aria-label="Copy note"');
  // The phone has no archive at all: not in the header, not on a row, not in a dialog.
  expect(editor(true)).not.toContain('aria-label="Archive note"');
  const phone = renderToStaticMarkup(createElement(NotesView, { phone: true }));
  expect(phone).not.toContain('Archive');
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
    note: { id: 'one', text: 'Edited title', tags: ['changed'], repoId: 'repo' },
  });
  drafts.set('three', { status: 'pending', note: { id: 'three', text: 'New draft', tags: ['new'] } });
  try {
    const html = renderToStaticMarkup(createElement(NotesView));
    expect(html).toContain('Edited title');
    expect(html).toContain('New draft');
    expect(html).toContain('#changed');
    expect(html).toContain('#new');
    expect(html.match(/class="note-row(?: selected)?"/g)).toHaveLength(3);
  } finally {
    drafts.clear();
  }
});

it('shows every note, only unlinked ones, or the notes of one repository', () => {
  const all = renderToStaticMarkup(createElement(NotesView));
  expect(all).toContain('Title');
  expect(all).toContain('Personal');
  const repo = renderToStaticMarkup(createElement(NotesView, { scope: 'repo' }));
  expect(repo).toContain('Title');
  expect(repo).not.toContain('Personal');
  const unlinked = renderToStaticMarkup(createElement(NotesView, { scope: '' }));
  expect(unlinked).not.toContain('>Title<');
  expect(unlinked).toContain('Personal');
  const none = renderToStaticMarkup(createElement(NotesView, { scope: 'other' }));
  expect(none).toContain('No matching notes');
});

it('filters to-dos by repository link and keeps desktop-only actions off the phone', () => {
  const repo = renderToStaticMarkup(
    createElement(TodoView, { actions: null, showBoard: vi.fn(), scope: 'repo' }),
  );
  expect(repo).toContain('Task');
  expect(repo).not.toContain('Finished');
  const phone = renderToStaticMarkup(
    createElement(TodoView, { actions: null, showBoard: vi.fn(), phone: true }),
  );
  expect(phone).not.toContain('Import from GitHub');
  expect(phone).not.toContain('Delete');
  const desktop = renderToStaticMarkup(createElement(TodoView, { actions: null, showBoard: vi.fn() }));
  expect(desktop).toContain('Delete all completed');
});

it('offers the repository link in both editors, with no repository as the empty choice', () => {
  expect(editor(false)).toContain('<span class="repo-picker">repo</span>');
  const list = renderToStaticMarkup(createElement(TodoView, { actions: null, showBoard: vi.fn() }));
  expect(list).toContain('aria-label="New to-do"');
});
