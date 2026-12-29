import type { DiffLine, GitDiffFile } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { importChecks, importDefinition } from './importDefinition.ts';
import { languageFor } from './languages.ts';
import { diffDefinition, diffParser, diffSource } from './navigation.ts';
import { diffSyntax } from './staticSyntax.tsx';
import { definitionAt } from './symbols.ts';

const cs = await languageFor('Service.cs')!.load();
const source = `/// <summary>Persists work.</summary>
public interface IStore { void Save(int n); }
class Store : IStore {
  public void Save(int n) { }
  void Run(int count) {
    var total = count;
    this.Save(total);
  }
}`;

it('resolves implemented types, parameters and locals in source and matching diff rows', () => {
  const state = diffSource(source, cs)!;
  for (const [name, signature] of [
    ['IStore', 'public interface IStore'],
    ['count', 'int count'],
    ['total', 'var total = count'],
    ['Save', 'public void Save(int n)'],
  ] as const) {
    const pos = source.lastIndexOf(name);
    const line = state.doc.lineAt(pos);
    expect(definitionAt(state, pos + 1)?.definition.signature, name).toBe(signature);
    expect(diffDefinition(state, line.number, line.text, pos - line.from)?.signature).toBe(signature);
    expect(diffDefinition(state, line.number, `${line.text} `, pos - line.from)).toBeUndefined();
  }
});

it('offers variable and type tokens on both split sides and the default unified side', () => {
  const line: DiffLine = { kind: 'context', text: '    this.Save(total);', oldNo: 7, newNo: 7 };
  const file: GitDiffFile = {
    path: 'Store.cs',
    status: 'modified',
    binary: false,
    additions: 0,
    deletions: 0,
    hunks: [{ id: 'one', header: '', oldStart: 7, newStart: 7, oldLines: 1, newLines: 1, lines: [line] }],
  };
  const seen: string[] = [];
  const syntax = diffSyntax(file, cs, (_, col, word, side) => {
    seen.push(`${side}:${word}:${col}`);
    return word;
  });
  expect(seen).toEqual(expect.arrayContaining(['old:total:14', 'new:total:14', 'old:Save:9', 'new:Save:9']));
  expect(syntax.get(line)).toBe(syntax.get(line, 'new'));
});

it('keeps fields, shadowing parameters and sibling blocks apart and skips literals and unrelated members', () => {
  const doc = `class Service {
    private int count;
    void A(int count) { this.count = count; }
    void B() { int count = 1; Save(count); }
    void C() { Save(count); other.count = 1; /* count */ Log("count"); }
  }`;
  const state = diffSource(doc, cs)!;
  expect([...doc.matchAll(/count/g)].map((m) => definitionAt(state, m.index)?.definition.line)).toEqual([
    2,
    3,
    2,
    3,
    4,
    4,
    2,
    undefined,
    undefined,
    undefined,
  ]);
});

it('resolves calls on inferred locals and injected dependencies declared in another folder', async () => {
  const doc =
    'class Page(IStore store) : IPage { void Run() { var copy = new Store(); copy.Save(1); store.Save(2); } }';
  const state = diffSource(doc, cs)!;
  const paths = async () => ['Contracts/IStore.cs', 'Contracts/IPage.cs', 'Data/Store.cs'];
  const read = vi.fn(async (path: string) =>
    path === 'Contracts/IPage.cs'
      ? 'public interface IPage {}'
      : (await paths()).includes(path)
        ? source
        : undefined,
  );
  for (const [ref, path] of [
    ['Save(1)', 'Data/Store.cs'],
    ['Save(2)', 'Contracts/IStore.cs'],
    ['IPage', 'Contracts/IPage.cs'],
  ] as const) {
    const target = definitionAt(state, doc.indexOf(ref))?.definition.imported;
    expect(target, ref).toBeDefined();
    expect(await importDefinition('Pages/Page.cs', target!, read, () => true, paths)).toMatchObject({ path });
  }
});

it('shares a pending check with hover and revalidates explicit jumps', async () => {
  const list = vi.fn(async () => ['Contracts/IStore.cs']);
  const read = vi.fn(async () => source);
  const target = { source: 'IStore', name: 'IStore', member: 'Save', arity: 1 };
  const checks = importChecks('Pages/Page.cs', read, list);
  const verify = checks.verify(target);
  const hover = checks.resolve(target, read, () => true, false);
  expect(await verify).toBe(true);
  expect(await hover).toMatchObject({ line: 2 });
  expect(read).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(1);
  await checks.resolve(target, read, () => true, true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(checks.touches(['Contracts/IStore.cs'])).toBe(true);
});

it('stops after a side switch and declines ambiguous type paths', async () => {
  let live = true;
  const read = vi.fn(async () => source);
  const target = { source: 'IStore', name: 'IStore', typeOnly: true };
  await importDefinition(
    'Page.cs',
    target,
    read,
    () => live,
    async () => {
      live = false;
      return ['Contracts/IStore.cs'];
    },
  );
  await importDefinition(
    'Page.cs',
    target,
    read,
    () => true,
    async () => ['Other/IStore.cs', 'Contracts/IStore.cs'],
  );
  expect(read).not.toHaveBeenCalled();
});

it('uses the full source for both sides past the fragment budget, preserving offsets and comments', () => {
  const line: DiffLine = { kind: 'context', text: '    this.Save(total);', oldNo: 7, newNo: 7 };
  const file: GitDiffFile = {
    path: 'Store.cs',
    status: 'modified',
    binary: false,
    additions: 0,
    deletions: 0,
    hunks: [
      {
        id: 'one',
        header: '',
        oldStart: 1,
        newStart: 1,
        oldLines: 1,
        newLines: 1,
        lines: [{ kind: 'context', text: 'x'.repeat(32001) }],
      },
      { id: 'two', header: '', oldStart: 7, newStart: 7, oldLines: 1, newLines: 1, lines: [line] },
    ],
  };
  const states = { old: diffSource(source.replace('count;', '1;'), cs)!, new: diffSource(source, cs)! };
  const syntax = diffSyntax(
    file,
    cs,
    (row, col, _, side) => diffDefinition(states[side], 7, row.text, col)?.signature,
    undefined,
    states,
  );
  expect(syntax.get(line, 'old')).toContain('var total = 1');
  expect(syntax.get(line)).toContain('var total = count');
  expect(syntax.get(line)).toContain('public void Save(int n)');
});

it('does not let parameters of abstract methods hide a field', () => {
  const text = 'abstract class A { int count; abstract void A1(int count); int A2() => count; }';
  expect(definitionAt(diffSource(text, cs)!, text.lastIndexOf('count'))?.definition.from).toBe(
    text.indexOf('count'),
  );
});

it('finishes a large source over successive passes and keeps the last call navigable', () => {
  const text =
    'class Example { void Save(int n) {} void Test() {\n' +
    '  // unchanged source in this revision\n'.repeat(3500) +
    '  Save(1); } }';
  const advance = diffParser(text, cs)!;
  let state = advance(0);
  for (let i = 0; i < 16 && !state; i++) state = advance(8);
  expect(state && definitionAt(state, text.lastIndexOf('Save'))?.definition.from).toBe(text.indexOf('Save'));
});

it('checks multiple members against one type file and skips absent framework types', async () => {
  const read = vi.fn(async () => source);
  const checks = importChecks('Pages/Page.cs', read, async () => ['Contracts/IStore.cs']);
  expect(await checks.verify({ source: 'Console', name: 'Console', member: 'Write', arity: 1 })).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(await checks.verify({ source: 'IStore', name: 'IStore', typeOnly: true })).toBe(true);
  expect(await checks.verify({ source: 'IStore', name: 'IStore', member: 'Save', arity: 1 })).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
});

it('keeps a variable initialized by a LINQ call in the enclosing method', () => {
  const text = 'class C { void Test() { var items = all.Where(x => x.Active); Save(items); } }';
  expect(definitionAt(diffSource(text, cs)!, text.lastIndexOf('items'))?.definition.from).toBe(
    text.indexOf('items'),
  );
});

it('resolves an explicit interface reference and a call through the typed interface', () => {
  const text = 'class C : IStore { void IStore.Save(int n) { } void Test(IStore store) { store.Save(1); } }';
  const state = diffSource(text, cs)!;
  expect(definitionAt(state, text.indexOf('IStore.Save'))?.definition.imported).toMatchObject({
    name: 'IStore',
    typeOnly: true,
  });
  expect(definitionAt(state, text.lastIndexOf('Save'))?.definition.imported).toMatchObject({
    name: 'IStore',
    member: 'Save',
  });
});

it('reports pending checks once until the last lookup settles, including read failures', async () => {
  const checks = importChecks('Page.cs', async (file) => {
    if (file === 'Missing.cs') throw Error('removed');
    return source;
  });
  const updates: boolean[] = [];
  const unsubscribe = checks.subscribe(() => updates.push(checks.loading()));
  const target = { source: 'IStore', name: 'IStore', typeOnly: true };
  const first = checks.verify(target);
  const same = checks.verify(target);
  const other = checks.verify({ ...target, name: 'Missing' });
  expect(checks.loading()).toBe(true);
  await Promise.all([first, same, other]);
  expect(updates).toEqual([true, false]);
  unsubscribe();
  await checks.verify({ ...target, name: 'Other' });
  expect(updates).toEqual([true, false]);
});

it.each([
  'int first, count;',
  'int first = 1, count = 2;',
  'int first = Read<Pair<int, int>>(1, 2), count = 3;',
  'int first = a < b ? 1 : 0, count = 2;',
  'Dictionary<int, string> first = new Dictionary<int, string>(), count = new();',
])('binds later C# declarators after %s', (decl) => {
  const text = `class Page { void Run() { ${decl} Save(first, count); } }`;
  const state = diffSource(text, cs)!;
  for (const name of ['first', 'count'])
    expect(definitionAt(state, text.lastIndexOf(name))?.definition.from, name).toBe(text.indexOf(name));
});

it.each(['int count = 0', 'int first = Read(1, 2), count = 0'])(
  'shadows a field only through the loop header and body for %s',
  (init) => {
    const text = `class Page {
      int count;
      void Run() {
        for (${init}; count < 5; count++) { Save(count); }
        Save(count);
      }
    }`;
    const state = diffSource(text, cs)!;
    const field = text.indexOf('count');
    const local = text.indexOf('count =');
    expect([...text.matchAll(/count/g)].map((m) => definitionAt(state, m.index)?.definition.from)).toEqual([
      field,
      local,
      local,
      local,
      local,
      field,
    ]);
  },
);

it('keeps an out var in its method without leaking bodyless parameters', () => {
  const text = `abstract class Page {
    int count;
    abstract void Save(out int count);
    void Run() { Save(out var count); Save(count); }
    void Later() { Save(count); }
  }`;
  const state = diffSource(text, cs)!;
  expect(definitionAt(state, text.indexOf('count); }'))?.definition.from).toBe(text.indexOf('count); Save'));
  expect(definitionAt(state, text.lastIndexOf('count'))?.definition.from).toBe(text.indexOf('count'));
});

it('does not turn a generic argument or call argument into a local when scanning commas', () => {
  const text = `class Page {
    int Middle;
    void Run() {
      int first = Registry<A, Middle, C>.Value, second = Read(first, Middle, 1), count = 0;
      Save(Middle, count);
    }
  }`;
  const state = diffSource(text, cs)!;
  expect(definitionAt(state, text.lastIndexOf('Middle'))?.definition.from).toBe(text.indexOf('Middle'));
  expect(definitionAt(state, text.lastIndexOf('count'))?.definition.from).toBe(text.indexOf('count'));
});

it('carries the declared receiver type to the second variable', () => {
  const text = `class Store { public void Save() {} }
  class Page { void Run() { Store first = null, second = null; second.Save(); } }`;
  const state = diffSource(text, cs)!;
  expect(definitionAt(state, text.lastIndexOf('Save'))?.definition.from).toBe(text.indexOf('Save'));
});
