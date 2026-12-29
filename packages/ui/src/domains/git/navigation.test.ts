import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { syntaxTree } from '@codemirror/language';
import { Compartment, EditorState } from '@codemirror/state';
import { expect, it } from 'vitest';
import { fallback } from './fallback.ts';
import { callMarks, diffDefinition, diffSource } from './navigation.ts';

async function calls(state: EditorState, imports = false, from = 0) {
  const values: string[] = [];
  (
    await callMarks(
      state,
      [{ from, to: state.doc.length }],
      imports ? { verify: async (t) => t.member === 'clear' } : undefined,
    )
  ).between(0, state.doc.length, (start, end) => {
    values.push(state.sliceDoc(start, end));
  });
  return values;
}

it('marks resolved calls in the visible range, including optional and generic calls', async () => {
  const doc = `function run<T>(x:T){return x}
const queue={ clear(){} }
queue?.clear()
run<string>("queue.clear()")
// run()
unknown.clear()
missing(run)`;
  const state = EditorState.create({ doc, extensions: javascript({ typescript: true }) });
  expect(await calls(state)).toEqual(['clear', 'run']);
  expect(await calls(state, false, doc.indexOf('run<string>'))).toEqual(['run']);
  const start = doc.indexOf('clear');
  const changed = state.update({ changes: { from: start, to: start + 5, insert: 'reset' } }).state;
  expect(await calls(changed)).toEqual(['run']);
});

it('marks imported method calls only where repo lookup is available', async () => {
  const doc = `import { queue } from './queue'
import { other } from 'package'
import * as tools from './tools'
other()
tools.queue.clear()
queue.missing()
queue.clear()`;
  const state = EditorState.create({ doc, extensions: javascript() });
  expect(await calls(state)).toEqual([]);
  expect(await calls(state, true)).toEqual(['clear', 'clear']);
});

it('marks Python method calls on a known receiver', async () => {
  const doc = 'class Queue:\n    def clear(self): pass\nq=Queue()\nq.clear()\nother.clear()';
  expect(await calls(EditorState.create({ doc, extensions: python() }))).toEqual(['Queue', 'clear']);
});

it('resolves calls outside the visible hunk only for matching lines in the working copy', () => {
  const text = '  queue.clear()';
  const state = EditorState.create({ doc: `const queue={ clear(){} }\n${text}`, extensions: javascript() });
  expect(diffDefinition(state, 2, text, 8)?.line).toBe(1);
  expect(diffDefinition(state, 2, text, 2)).toMatchObject({ kind: 'value', line: 1, from: 6 });
  expect(diffDefinition(state, 2, '  other.clear()', 8)).toBeUndefined();
  expect(diffDefinition(state, 3, text, 8)).toBeUndefined();
});

it('finds a declaration outside the initial parser viewport in a diff', () => {
  const text = 'queue.clear()';
  const state = diffSource(
    `${text}\n${'// more context\n'.repeat(350)}const queue={clear(){}}`,
    javascript(),
  );
  expect(state && diffDefinition(state, 1, text, 6)?.line).toBe(352);
});

it('keeps edits and the cursor while upgrading immediate syntax colours to a full parser', async () => {
  const grammar = new Compartment();
  const initial = EditorState.create({ doc: 'function run() {}', extensions: grammar.of(fallback) });
  expect(syntaxTree(initial).toString()).toContain('keyword');
  const doc = initial.doc.length;
  const edited = initial.update({
    changes: { from: doc, insert: '\nrun()' },
    selection: { anchor: doc + 6 },
  }).state;
  const loaded = edited.update({ effects: grammar.reconfigure(javascript()) }).state;
  expect(loaded.doc.toString()).toEqual('function run() {}\nrun()');
  expect(loaded.selection.main.head).toBe(doc + 6);
  expect(await calls(loaded)).toEqual(['run']);
});

it('resolves matching diff context to different documented methods on each side', () => {
  const text = 'queue.clear()';
  for (const label of ['before', 'after']) {
    const state = diffSource(`const queue={\n/** ${label} */\nclear(){}\n}\n${text}`, javascript());
    expect(state && diffDefinition(state, 5, text, 6)).toMatchObject({ description: label, line: 3 });
  }
});
