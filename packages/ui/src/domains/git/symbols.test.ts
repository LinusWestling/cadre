import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { definitionAt, namedExport, SYMBOL_LIMIT } from './symbols.ts';

const ts = javascript({ typescript: true });
function editor(doc: string, extensions = ts) {
  return EditorState.create({ doc, extensions });
}

describe('definitionAt', () => {
  it('resolves this and constructed instances to the documented TypeScript method', () => {
    const doc = `class Queue {
  /**
   * Empty the queue.
   */
  clear(force: boolean): void {}
  reset() { this.clear(true) }
}
const queue = new Queue()
queue.clear(false)`;
    const state = editor(doc);
    for (const call of ['clear(true)', 'clear(false)']) {
      const from = doc.indexOf(call);
      expect(definitionAt(state, from)).toMatchObject({
        from,
        to: from + 5,
        definition: {
          from: doc.indexOf('clear'),
          to: doc.indexOf('clear') + 5,
          line: 5,
          signature: 'clear(force: boolean): void',
          description: 'Empty the queue.',
        },
      });
    }
  });

  it('distinguishes JavaScript object methods from unrelated receivers and free functions', () => {
    const doc = `function run() {}
const a = { run() {} }
const b = {
  // Start B
  run() {}
}
b.run()
unknown.run()
a.stop()`;
    const state = editor(doc, javascript());
    expect(definitionAt(state, doc.indexOf('b.run') + 3)?.definition).toMatchObject({
      line: 5,
      description: 'Start B',
    });
    expect(definitionAt(state, doc.lastIndexOf('run'))).toBeUndefined();
    expect(definitionAt(state, doc.indexOf('stop'))).toBeUndefined();
  });

  it('finds Python methods on self and instances and extracts the docstring', () => {
    const doc = `class Queue:
    def clear(self):
        """Empty the queue."""
        pass

    def reset(self):
        self.clear()

queue = Queue()
queue.clear()
other.clear()`;
    const state = editor(doc, python());
    for (const receiver of ['self.', 'queue.']) {
      expect(definitionAt(state, doc.lastIndexOf(receiver) + receiver.length)?.definition).toMatchObject({
        line: 2,
        signature: 'def clear(self)',
        description: 'Empty the queue.',
      });
    }
    expect(definitionAt(state, doc.lastIndexOf('clear'))).toBeUndefined();
  });

  it('keeps a shadowing parameter local to its function', () => {
    const doc = 'const item = 1;\nfunction show(item: number) { return item }\nshow(item)';
    const state = editor(doc);
    expect(definitionAt(state, doc.indexOf('item }'))?.definition.from).toBe(doc.indexOf('item:'));
    expect(definitionAt(state, doc.lastIndexOf('item'))?.definition.from).toBe(doc.indexOf('item'));
  });

  it('ignores comments and strings and does not attach a detached comment', () => {
    const doc = '// old notes\n\nconst item = 1;\n// item\n"item"\nitem';
    const state = editor(doc);
    expect(definitionAt(state, doc.indexOf('// item') + 4)).toBeUndefined();
    expect(definitionAt(state, doc.indexOf('"item') + 2)).toBeUndefined();
    expect(definitionAt(state, doc.lastIndexOf('item'))?.definition.description).toBe('');
  });

  it('reindexes after editing a declaration without affecting the old revision', () => {
    const before = editor('const one = 1;\none');
    expect(definitionAt(before, 16)?.definition.from).toBe(6);
    const after = before.update({ changes: { from: 6, to: 9, insert: 'two' } }).state;
    expect(definitionAt(after, 16)).toBeUndefined();
    expect(definitionAt(before, 16)?.definition.from).toBe(6);
  });

  it('records the original name of a relative import but ignores package targets', () => {
    const doc = `import { run as start } from '../actions'
import { stop } from 'lib'
start()
stop()`;
    const state = editor(doc);
    expect(definitionAt(state, doc.lastIndexOf('start'))?.definition.imported).toEqual({
      source: '../actions',
      name: 'run',
    });
    expect(definitionAt(state, doc.lastIndexOf('stop'))?.definition).toMatchObject({ line: 2 });
    expect(definitionAt(state, doc.lastIndexOf('stop'))?.definition.imported).toBeUndefined();
  });
});

it('rejects incomplete trees and oversized documents even when the export is at the start', () => {
  const source = 'export const item = 1;';
  const parser = ts.language.parser;
  const tree = parser.parse(source);
  expect(namedExport(tree, Text.of([source]), 'item')?.from).toBe(source.indexOf('item'));
  expect(namedExport(tree, Text.of([source, 'more()']), 'item')).toBeUndefined();
  const large = source.padEnd(SYMBOL_LIMIT + 1);
  expect(namedExport(parser.parse(large), Text.of([large]), 'item')).toBeUndefined();
});

it('uses the specific parameter type for a method and displays only that parameter', () => {
  const doc = 'class A { go() {} }\nclass B { go() {} }\nfunction show(a: A,b: B) { b.go() }';
  const state = editor(doc);
  expect(definitionAt(state, doc.lastIndexOf('go'))?.definition.line).toBe(2);
  expect(definitionAt(state, doc.indexOf('b.go'))?.definition.signature).toBe('b: B');
});

describe('binding scopes', () => {
  it.each(['var', 'let', 'const'])('looks up %s after the declaring block', (keyword) => {
    const doc = `let item = 1; function f(){ if (true) { ${keyword} item = 2; } return item; }`;
    expect(definitionAt(editor(doc), doc.lastIndexOf('item'))?.definition.from).toBe(
      keyword === 'var' ? doc.indexOf('item = 2') : doc.indexOf('item = 1'),
    );
  });

  it.each(['let i=0; i<10; i++', 'const i of list', 'let i in obj'])('keeps %s in the loop', (header) => {
    const doc = `let i=10; for (${header}) { log(i); } log(i);`;
    const state = editor(doc);
    expect(definitionAt(state, doc.indexOf('i);'))?.definition.from).toBe(
      doc.indexOf(' i', doc.indexOf('for')) + 1,
    );
    expect(definitionAt(state, doc.lastIndexOf('i);'))?.definition.from).toBe(doc.indexOf('i=10'));
  });

  it('keeps var in an object method even through a for loop', () => {
    const doc = 'let key; const obj = { scan(){ for (var key in obj) {} return key; } }; log(key);';
    const state = editor(doc);
    expect(definitionAt(state, doc.indexOf('key; }'))?.definition.from).toBe(doc.indexOf('key in'));
    expect(definitionAt(state, doc.lastIndexOf('key'))?.definition.from).toBe(doc.indexOf('key'));
  });

  it('keeps Python assignments in function or module scope through control flow', () => {
    const doc =
      'if ready:\n    x = 1\ndef f():\n    for i in items:\n        if i:\n            x = 2\n    return x\nprint(x)';
    const state = editor(doc, python());
    expect(definitionAt(state, doc.indexOf('x\nprint'))?.definition.line).toBe(6);
    expect(definitionAt(state, doc.lastIndexOf('x'))?.definition.line).toBe(2);
  });
});

it('ends for-loop scope exactly after the closing brace', () => {
  const doc = 'let i=10; for(let i=0;i<5;i++){}i++';
  expect(definitionAt(editor(doc), doc.lastIndexOf('i'))?.definition.from).toBe(doc.indexOf('i=10'));
});
