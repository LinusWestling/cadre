import { isValidElement, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CodeEditor } from '../../domains/git/CodeEditor.tsx';
import { hasUnsavedWork } from '../../state/unsaved.ts';
import { EditorPane } from './EditorPane.tsx';

// Just enough of React to drive one component instance: state by call order, effects run by hand.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], i: 0, effects: [] as (() => unknown)[] }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (init: unknown) => {
    const i = hooks.i++;
    if (!(i in hooks.slots)) hooks.slots[i] = typeof init === 'function' ? init() : init;
    const set = (v: unknown) => {
      hooks.slots[i] = typeof v === 'function' ? v(hooks.slots[i]) : v;
    };
    return [hooks.slots[i], set];
  },
  useRef: (init: unknown) => {
    const i = hooks.i++;
    hooks.slots[i] ??= { current: init };
    return hooks.slots[i];
  },
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useEffect: (fn: () => unknown) => void hooks.effects.push(fn),
}));
const files: Record<string, string> = { 'a.ts': 'one', 'b.ts': 'two' };
const api = {
  call: vi.fn(async (method: string, p: { path: string; content?: string }) => {
    if (method === 'fs.read') return { content: files[p.path], binary: false, mtimeMs: 1 };
    if (method === 'fs.write') return { content: p.content, binary: false, mtimeMs: 2 };
    if (method === 'git.status') return { entries: [] };
    return [];
  }),
  on: () => () => {},
};
vi.mock('../../state/app.tsx', () => ({
  useApp: () => ({ api, repo: { id: 'r' }, toast: vi.fn() }),
}));
vi.mock('../../domains/git/CodeEditor.tsx', () => ({ CodeEditor: () => null }));
vi.mock('../../domains/git/data.ts', () => ({ useImportLookup: () => undefined }));
vi.mock('../../domains/sessions/components/AskAi.tsx', () => ({
  useAskAi: () => ({ open: vi.fn(), layer: null }),
}));

type EditorProps = { value: string; onChange: (text: string) => void; onSave: () => void };

function findEditor(node: ReactNode): EditorProps | undefined {
  if (Array.isArray(node)) return node.map(findEditor).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === CodeEditor) return node.props as unknown as EditorProps;
  return findEditor(node.props.children);
}

/** Open a file in a fresh editor instance, as the review tab does when the path changes. */
async function open(path: string, onDirty = vi.fn()) {
  const render = () => {
    hooks.i = 0;
    hooks.effects = [];
    return findEditor(EditorPane({ path, onDefinition: vi.fn(), onDirty, onSaved: vi.fn() }));
  };
  hooks.slots = [];
  render();
  // The first effects are the unmount cleanup and the load.
  for (const effect of hooks.effects.slice(0, 2)) effect();
  await new Promise((r) => setTimeout(r, 0));
  return render as () => EditorProps;
}

afterEach(() => vi.unstubAllGlobals());

// The stale-build reload asks hasUnsavedWork(). The draft is only in memory, so it has to hold that
// reload itself: the review tab's own mark goes away with another file or a hidden tab.
it('counts an edit as unsaved work until it is saved or undone, on any file', async () => {
  vi.stubGlobal('document', { querySelectorAll: () => [] });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });

  const a = await open('a.ts');
  expect(hasUnsavedWork()).toBe(false);
  a().onChange('one, edited');
  await open('b.ts');
  expect(hasUnsavedWork()).toBe(true);

  const again = await open('a.ts');
  expect(again().value).toBe('one, edited');
  again().onSave();
  await new Promise((r) => setTimeout(r, 0));
  expect(hasUnsavedWork()).toBe(false);

  again().onChange('typed');
  again().onChange('one, edited');
  expect(hasUnsavedWork()).toBe(false);
});

it('keeps what was typed while a save was on its way', async () => {
  vi.stubGlobal('document', { querySelectorAll: () => [] });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });

  const b = await open('b.ts');
  b().onChange('two, saved');
  b().onSave();
  b().onChange('two, saved and more');
  await new Promise((r) => setTimeout(r, 0));

  expect(hasUnsavedWork()).toBe(true);
  expect((await open('b.ts'))().value).toBe('two, saved and more');
});

it('drops a draft the disk has caught up with', async () => {
  vi.stubGlobal('document', { querySelectorAll: () => [] });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  files['c.ts'] = 'three';
  const before = hasUnsavedWork();
  (await open('c.ts'))().onChange('three, edited');
  files['c.ts'] = 'three, edited';
  await open('c.ts');
  expect(hasUnsavedWork()).toBe(before);
});

it('a save that finishes after the editor closed says nothing about the next file', async () => {
  vi.stubGlobal('document', { querySelectorAll: () => [] });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  files['d.ts'] = 'four';
  const onDirty = vi.fn();
  const d = await open('d.ts', onDirty);
  d().onChange('four, saved');
  // The effects of this render: the first one's cleanup is the unmount.
  const close = hooks.effects[0]?.() as () => void;
  d().onSave();
  close();
  onDirty.mockClear();
  await new Promise((r) => setTimeout(r, 0));
  expect(onDirty).not.toHaveBeenCalled();
});
