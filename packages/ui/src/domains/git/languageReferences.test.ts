import type { DiffLine, GitDiffFile } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { importDefinition } from './importDefinition.ts';
import { languageFor } from './languages.ts';
import { diffDefinition, diffSource } from './navigation.ts';
import { diffSyntax } from './staticSyntax.tsx';
import { definitionAt } from './symbols.ts';

async function parse(ext: string, text: string) {
  const grammar = await languageFor(ext)!.load();
  return { grammar, state: diffSource(text, grammar)! };
}

it.each([
  ['js', 'const count = 1;', 'save(count);'],
  ['tsx', 'const count: number = 1;', 'save(count);'],
  ['py', 'count = 1', 'save(count)'],
  ['cs', 'int count = 1;', 'Save(count);'],
  ['java', 'int count = 1;', 'save(count);'],
  ['kt', 'val count = 1', 'save(count)'],
  ['scala', 'val count = 1', 'save(count)'],
  ['swift', 'let count = 1', 'save(count)'],
  ['dart', 'final count = 1;', 'save(count);'],
  ['go', 'count := 1', 'save(count)'],
  ['rs', 'let mut count = 1;', 'save(count);'],
  ['cpp', 'auto count = 1;', 'save(count);'],
  ['c', 'int count = 1;', 'save(count);'],
  ['m', 'NSInteger count = 1;', 'save(count);'],
  ['mm', 'auto count = 1;', 'save(count);'],
  ['php', '$count = 1;', 'save($count);'],
  ['rb', 'count = 1', 'save(count)'],
  ['lua', 'local count = 1', 'save(count)'],
  ['r', 'count <- 1', 'save(count)'],
  ['sql', 'DECLARE @count INT = 1;', 'SELECT @count;'],
  ['sh', 'count=1', 'echo $count'],
  ['ps1', '$count = 1', 'Write-Output $count'],
])('resolves %s values in the editor and both full-revision diff layouts', async (ext, decl, text) => {
  const doc = `${decl}\n${text}`;
  const { grammar, state } = await parse(ext, doc);
  const col = text.search(/[$@]?count/);
  const from = decl.search(/[$@]?count/);
  expect(definitionAt(state, doc.lastIndexOf('count') + 2)?.definition.from).toBe(from);
  const row: DiffLine = { kind: 'context', text, oldNo: 2, newNo: 2 };
  const file: GitDiffFile = {
    path: `a.${ext}`,
    status: 'modified',
    binary: false,
    additions: 0,
    deletions: 0,
    hunks: [{ id: 'one', header: '', oldStart: 2, newStart: 2, oldLines: 1, newLines: 1, lines: [row] }],
  };
  const seen: string[] = [];
  const syntax = diffSyntax(
    file,
    grammar,
    (line, start, word, side) => {
      if (start === col && diffDefinition(state, 2, line.text, start)?.from === from) seen.push(side + word);
    },
    undefined,
    { old: state, new: state },
  );
  syntax.get(row, 'old');
  expect(syntax.get(row)).toBe(syntax.get(row, 'new'));
  const word = text.match(/[$@]?count/)![0];
  expect(seen).toEqual([`old${word}`, `new${word}`]);
  expect(diffDefinition(state, 2, ` ${text}`, col)).toBeUndefined();
});

it.each([
  ['ts', 'interface Store {}', 'class Shop implements Store {}'],
  ['java', 'interface Store {}', 'class Shop implements Store {}'],
  ['kt', 'interface Store {}', 'class Shop : Store {}'],
  ['scala', 'trait Store {}', 'class Shop extends Store {}'],
  ['swift', 'protocol Store {}', 'class Shop: Store {}'],
  ['rs', 'trait Store {}', 'impl Store for Shop {}'],
  ['cpp', 'struct Store {};', 'class Shop : public Store {};'],
  ['go', 'type Store interface {}', 'var shop Store'],
  ['dart', 'abstract class Store {}', 'class Shop implements Store {}'],
  ['php', 'interface Store {}', 'class Shop implements Store {}'],
  ['m', '@protocol Store\n@end', '@interface Shop : NSObject <Store>\n@end'],
  ['py', 'class Store: pass', 'class Shop(Store): pass'],
])('links %s base types, traits or protocols to their declaration', async (ext, decl, use) => {
  const text = `${decl}\n${use}`;
  const { state } = await parse(ext, text);
  const at = text.lastIndexOf('Store');
  expect(definitionAt(state, at + 1)?.definition.from).toBe(decl.indexOf('Store'));
  expect(
    diffDefinition(
      state,
      state.doc.lineAt(at).number,
      state.doc.lineAt(at).text,
      at - state.doc.lineAt(at).from,
    )?.from,
  ).toBe(decl.indexOf('Store'));
});

it.each([
  [
    'java',
    'interface Store { void save(int n); }',
    'class Shop implements Store { void run(Store store) { store.save(1); } }',
  ],
  [
    'kt',
    'interface Store { fun save(n: Int) }',
    'class Shop : Store { fun run(store: Store) { store.save(1) } }',
  ],
  [
    'swift',
    'protocol Store { func save(_ n: Int) }',
    'class Shop: Store { func run(store: Store) { store.save(1) } }',
  ],
  [
    'scala',
    'trait Store { def save(n: Int): Unit }',
    'class Shop extends Store { def run(store: Store) { store.save(1) } }',
  ],
  [
    'php',
    'interface Store { function save($n); }',
    'class Shop implements Store { function run(Store $store) { $store->save(1); } }',
  ],
  [
    'dart',
    'abstract class Store { void save(int n); }',
    'class Shop implements Store { void run(Store store) { store.save(1); } }',
  ],
  ['go', 'type Store interface { Save(n int) }', 'func run(store Store) { store.Save(1) }'],
  [
    'rs',
    'trait Store { fn save(&self, n: i32); }',
    'impl Store for Shop { fn run(store: Store) { store.save(1); } }',
  ],
  [
    'cpp',
    'class Store { public: virtual void save(int n) = 0; };',
    'class Shop : public Store { void run(Store& store) { store.save(1); } };',
  ],
])('verifies %s types and their methods across folders', async (ext, decl, text) => {
  const { state } = await parse(ext, text);
  const file = `api/Store.${ext}`;
  for (const word of ['Store', ext === 'go' ? 'Save' : 'save']) {
    const target = definitionAt(state, text.indexOf(word) + 1)?.definition.imported;
    expect(target, word).toBeDefined();
    const found = await importDefinition(
      `app/Shop.${ext}`,
      target!,
      async (path) => (path === file ? decl : undefined),
      () => true,
      async () => [file],
    );
    expect(found, word).toMatchObject({ name: word, path: file, from: decl.indexOf(word) });
  }
});

it.each([
  ['java', 'class A { void run(int count){ save(count); } void next() { save(count); } }'],
  ['kt', 'class A { fun run(count: Int) { save(count) } fun next() { save(count) } }'],
  ['rust', 'fn run(count: i32) { save(count); } fn next() { save(count); }'],
  ['go', 'func run(count int) { save(count) }\nfunc next() { save(count) }'],
  ['swift', 'func run(_ count: Int) { save(count) }\nfunc next() { save(count) }'],
  ['php', 'function run($count) { save($count); } function next() { save($count); }'],
  ['rb', 'def run(count)\n save(count)\nend\ndef next()\n save(count)\nend'],
  ['lua', 'function run(count)\n save(count)\nend\nfunction next()\n save(count)\nend'],
  ['r', 'run <- function(count) { save(count) }\nnext <- function() { save(count) }'],
])('keeps %s parameters inside their function', async (ext, text) => {
  const { state } = await parse(ext, text);
  const at = [...text.matchAll(/count/g)].map((m) => definitionAt(state, m.index + 1)?.definition.from);
  expect(at[1]).toBeDefined();
  expect(at).toEqual([at[0], at[0], undefined]);
});

it.each([
  ['java', 'int value = 2; // value\nlog("value");'],
  ['kt', 'val value = 2 // value\nlog("value")'],
  ['go', 'value := 2 // value\nlog("value")'],
  ['php', "$value = 2; # $value\nlog('$value');"],
  ['rb', "value = 2 # value\nlog('value')"],
  ['sql', "DECLARE @value INT; -- @value\nSELECT '@value';"],
  ['sh', "value=2 # $value\necho '$value'"],
])('skips %s literals and comments', async (ext, text) => {
  const { state } = await parse(ext, text);
  const defs = [...text.matchAll(/value/g)].map((m) => definitionAt(state, m.index + 1));
  expect(defs[0]).toBeDefined();
  expect(defs.slice(1)).toEqual([undefined, undefined]);
});

it.each([
  [
    'ts',
    'import {Store as S} from "../api/store";\nclass Shop implements S {}\nfunction run(x:S){x.save()}',
    'export interface Store { save():void }',
    'api/store.ts',
  ],
  [
    'py',
    'from ..api.store import Store as S\nclass Shop(S): pass\nx = S()\nx.save()',
    'class Store:\n    def save(self): pass',
    'api/store.py',
  ],
])('resolves %s imported base types and calls through an alias', async (ext, text, decl, file) => {
  const { state } = await parse(ext, text);
  for (const [at, name] of [
    [text.indexOf('S', text.indexOf('Shop') + 4), 'Store'],
    [text.lastIndexOf('save'), 'save'],
  ] as const) {
    const target = definitionAt(state, at)?.definition.imported;
    expect(target).toBeDefined();
    expect(
      await importDefinition(
        `app/page.${ext}`,
        target!,
        async (path) => (path === file ? decl : undefined),
        () => true,
      ),
    ).toMatchObject({ name, path: file, from: decl.indexOf(name) });
  }
});

it.each([
  ['rb', 'count = 1\nsave(count)\ncount = 2\nsave(count)'],
  ['sh', 'count=1\necho $count\ncount=2\necho $count'],
  ['rs', 'let count = 1;\nsave(count);\nlet count = 2;\nsave(count);'],
])('resolves %s uses before and after a second binding', async (ext, text) => {
  const { state } = await parse(ext, text);
  expect([...text.matchAll(/count/g)].map((m) => definitionAt(state, m.index + 1)?.definition.line)).toEqual([
    1, 1, 3, 3,
  ]);
});

it.each([
  ['page.cpp', 'api/Store.hpp', 'class Store {};'],
  ['page.go', 'api/store.go', 'type Store interface {}'],
  ['page.rs', 'api/store.rs', 'trait Store {}'],
  ['page.dart', 'api/store.dart', 'abstract class Store {}'],
])('checks companion headers or conventional filenames for %s', async (path, file, decl) => {
  const target = { name: 'Store', source: 'Store', typeOnly: true };
  const lookup = async (paths: string[]) =>
    importDefinition(
      path,
      target,
      async (p) => (p === file ? decl : undefined),
      () => true,
      async () => paths,
    );
  expect(await lookup([file])).toMatchObject({ name: 'Store', path: file });
  expect(await lookup([file, `other/${file}`])).toBeUndefined();
});

it.each(['cs', 'java', 'cpp', 'c'])(
  'indexes %s comma declarations and confines loop names to their loop',
  async (ext) => {
    const text = 'void run(){ int a=F(1,2), b=3, c; use(b,c); for(int i=0; i<10; i++){use(i);} use(i); }';
    const { state } = await parse(ext, text);
    const at = (s: string) => definitionAt(state, text.indexOf(s))?.definition.from;
    expect(at('b,c')).toBe(text.indexOf('b='));
    expect(at('c);')).toBe(text.indexOf('c;'));
    expect(at('i<')).toBe(text.indexOf('i='));
    expect(at('i);}')).toBe(text.indexOf('i='));
    expect(definitionAt(state, text.lastIndexOf('i)'))).toBeUndefined();
  },
);

it('keeps C# out variables available after the call', async () => {
  const text = 'void run(){ if (TryRead(out var result)) { use(result); } use(result); }';
  const { state } = await parse('cs', text);
  expect(definitionAt(state, text.lastIndexOf('result'))?.definition.from).toBe(text.indexOf('result'));
});

it('preserves fragment colours without assigning full-source offsets to stale rows', async () => {
  const { grammar, state } = await parse('java', 'int a;\nint b;');
  const lines: DiffLine[] = [
    { text: '/* stale', kind: 'add', newNo: 1 },
    { text: 'save(b); */', kind: 'add', newNo: 2 },
  ];
  const file: GitDiffFile = {
    path: 'A.java',
    status: 'modified',
    binary: false,
    additions: 2,
    deletions: 0,
    hunks: [{ id: 'one', header: '', oldStart: 1, newStart: 1, oldLines: 0, newLines: 2, lines }],
  };
  const result = diffSyntax(
    file,
    grammar,
    () => {
      throw Error('stale target');
    },
    undefined,
    { old: undefined, new: state },
  );
  expect(result.get(lines[1]!)).toMatchObject([{ props: { className: 'syn-comment' } }]);
});
