import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { importDefinition } from './importDefinition.ts';
import { languageFor, supportsDefinitions } from './languages.ts';
import { callMarks, diffDefinition, diffSource } from './navigation.ts';
import { syntaxLines } from './staticSyntax.tsx';
import { definitionAt } from './symbols.ts';

async function source(ext: string, text: string) {
  expect(supportsDefinitions(`example.${ext}`)).toBe(true);
  const support = await languageFor(`example.${ext}`)?.load();
  if (!support) throw Error(ext);
  const state = diffSource(text, support);
  if (!state) throw Error('missing source');
  return { state, support };
}

it.each([
  ['cs', 'public static int Calculate(int x) => x;', 'return Calculate(1);'],
  ['csx', 'int Calculate(int x) => x;', 'Calculate(1);'],
  ['java', 'public int Calculate(int x) { return x; }', 'this.Calculate(1);'],
  ['kt', 'fun Calculate(x: Int): Int = x', 'Calculate(1)'],
  ['swift', 'func Calculate(_ x: Int) -> Int { x }', 'Calculate(1)'],
  ['go', 'func Calculate(x int) int { return x }', 'Calculate(1)'],
  ['rs', 'pub fn Calculate(x: i32) -> i32 { x }', 'Calculate(1);'],
  ['c', 'int Calculate(int x) { return x; }', 'Calculate(1);'],
  ['cpp', 'static int Calculate(int x) { return x; }', 'Calculate(1);'],
  ['dart', 'int Calculate(int x) => x;', 'Calculate(1);'],
  ['rb', 'def Calculate(x)\n x\nend', 'Calculate(1)'],
  ['php', 'function Calculate($x) { return $x; }', 'Calculate(1);'],
  ['scala', 'def Calculate(x: Int) = x', 'Calculate(1)'],
  ['lua', 'function Calculate(x) return x end', 'Calculate(1)'],
  ['r', 'Calculate <- function(x) x', 'Calculate(1)'],
])(
  'colours %s calls in isolated diff fragments and resolves them in the complete revision',
  async (ext, decl, line) => {
    const doc = `${decl}\n${line}`;
    const { state, support } = await source(ext, doc);
    expect(renderToStaticMarkup(syntaxLines(line, support)?.[0])).toContain(
      'class="syn-function">Calculate</span>',
    );
    const col = line.indexOf('Calculate');
    const from = doc.lastIndexOf('Calculate');
    expect(diffDefinition(state, state.doc.lines, line, col)).toMatchObject({
      line: 1,
      from: decl.indexOf('Calculate'),
    });
    expect(definitionAt(state, from + 2)?.definition.from).toBe(decl.indexOf('Calculate'));
    expect((await callMarks(state, [{ from, to: doc.length }])).size).toBe(1);
  },
);

it('resolves documented generic .NET methods on the right class and revision, ignoring strings and comments', async () => {
  const doc = `namespace Company;
class Worker {
    /// <summary>
    /// Saves the current item.
    /// </summary>
    public async Task<T> SaveAsync<T>(
        T value, CancellationToken token)
    { return value; }
    void Test() {
        this.SaveAsync<int>(1, token);
        // SaveAsync(1, token)
        var literal = "SaveAsync(1, token)";
        Another.SaveAsync(1, token);
    }
}
class Another { public static void SaveAsync(int n, object t) {} }`;
  const { state } = await source('cs', doc.replaceAll('\n', '\r\n'));
  const at = (s: string) => definitionAt(state, doc.indexOf(s) + s.indexOf('SaveAsync') + 1)?.definition;
  expect(at('this.SaveAsync')).toMatchObject({
    line: 6,
    description: 'Saves the current item.',
    signature: 'public async Task<T> SaveAsync<T>( T value, CancellationToken token)',
  });
  expect(at('Another.SaveAsync')?.line).toBe(16);
  expect(at('// SaveAsync')).toBeUndefined();
  expect(at('"SaveAsync')).toBeUndefined();
  expect(diffDefinition(state, 10, '        this.SaveAsync<int>(2, token);', 13)).toBeUndefined();
  const next = state.update({
    changes: { from: doc.indexOf('SaveAsync'), to: doc.indexOf('SaveAsync') + 9, insert: 'PushAsync' },
  }).state;
  expect(definitionAt(next, doc.indexOf('this.SaveAsync') + 5)).toBeUndefined();
});

it('declines unknown receivers and ambiguous overloads and distinguishes arity', async () => {
  const doc =
    'class C { void Run(int x) {} void Run(string x) {} void Run() {} void Test(){ Run(1); other.Run(); Run(); } }';
  const { state } = await source('cs', doc);
  expect(definitionAt(state, doc.indexOf('Run(1)'))).toBeUndefined();
  expect(definitionAt(state, doc.indexOf('other.Run') + 6)).toBeUndefined();
  expect(definitionAt(state, doc.lastIndexOf('Run()'))?.definition.from).toBe(doc.indexOf('Run()'));
});

it('follows a typed .NET dependency to a verified method in a sibling file', async () => {
  const doc = 'class Page { private readonly IStore _store; void Test(){ _store.Get(1); } }';
  const { state } = await source('cs', doc);
  const target = definitionAt(state, doc.indexOf('Get'))?.definition.imported;
  if (!target) throw Error('missing sibling target');
  const read = async (path: string) =>
    path === 'app/IStore.cs' ? 'interface IStore { int Get(int id); }' : undefined;
  expect(await importDefinition('app/Page.cs', target, read, () => true)).toMatchObject({
    name: 'Get',
    path: 'app/IStore.cs',
    line: 1,
  });
  expect(
    await importDefinition(
      'app/Page.cs',
      target,
      async () => 'interface Other { int Get(int id); }',
      () => true,
    ),
  ).toBeUndefined();
  expect(await importDefinition('app/Page.cs', target, read, () => false)).toBeUndefined();
});

it.each([
  [
    'sql',
    'CREATE FUNCTION dbo.Total(x INT) RETURNS INT AS BEGIN RETURN x END;',
    'SELECT dbo.Total(1);',
    'Total',
  ],
  ['sh', 'say_hello() { echo hi; }', 'say_hello "world"', 'say_hello'],
  ['ps1', 'function Get-Name { return "name" }', 'Get-Name -Foo 2', 'Get-Name'],
  ['go', 'func (s *Server) Listen(port int) {}', 'func (s *Server) Run() { s.Listen(80) }', 'Listen'],
  ['rs', 'impl Server { pub fn start(&self) {}', 'fn run(&self) { self.start(); } }', 'start'],
  [
    'php',
    'class A { public function countItems($x) { return $x; }',
    'public function test() { $this->countItems(1); } }',
    'countItems',
  ],
])('resolves %s receiver and command syntax', async (ext, decl, line, name) => {
  const { state, support } = await source(ext, `${decl}\n${line}`);
  expect(renderToStaticMarkup(syntaxLines(line, support)?.[0])).toContain(
    `class="syn-function">${name}</span>`,
  );
  expect(diffDefinition(state, 2, line, line.indexOf(name))?.from).toBe(decl.indexOf(name));
});

it('preserves generic type arguments as plain text in XML documentation', async () => {
  const doc = `class Service {
    /// <summary>Returns a <c>List<T></c> for <paramref name="key"/>.</summary>
    public List<T> Get(string key) => new();
  }`;
  const { state } = await source('cs', doc);
  expect(definitionAt(state, doc.indexOf('Get'))?.definition.description).toBe('Returns a List<T> for key.');
});

it('counts comparisons and nested generic calls independently when choosing an overload', async () => {
  const doc = `class Sample {
    void Run(bool a) {}
    void Run(bool a, bool b) {}
    void Test() {
      Run(a < b, c > d);
      Run(a<b, c>d);
      Run(Check<Dictionary<K,V>, T>(a,b));
    }
  }`;
  const { state } = await source('cs', doc);
  for (const arg of ['a <', 'a<', 'Check']) {
    const hit = definitionAt(state, doc.indexOf(`Run(${arg}`));
    expect(hit?.definition.line).toBe(arg === 'Check' ? 2 : 3);
  }
});

it('keeps receiver types local and gives parameters priority over static names', async () => {
  const doc = `class A { public void Run() {} }
class B { public static void Run() {} }
class Test {
  void F(A x) { x.Run(); }
  void G(dynamic x) { x.Run(); }
  void H(A B) { B.Run(); }
  void I() { B.Run(); }
  void J(dynamic B) { B.Run(); }
  void K() { x.Run(); }
  void L(A B) => B.Run();
  void M() => B.Run();
}`;
  const { state } = await source('cs', doc);
  expect([...doc.matchAll(/\.Run/g)].map((m) => definitionAt(state, m.index + 1)?.definition.line)).toEqual([
    1,
    undefined,
    1,
    2,
    undefined,
    undefined,
    1,
    2,
  ]);
});

it('does not jump to a type with the same short name in a different namespace', async () => {
  const doc = `namespace One { class A { void Run() {} void Test() { Run(); } } }
 namespace Two { class Base { void Run() {} } class A : Base { void Test() { Run(); } } }`;
  const { state } = await source('cs', doc);
  expect(definitionAt(state, doc.indexOf('Run();'))?.definition.line).toBe(1);
  expect(definitionAt(state, doc.lastIndexOf('Run();'))).toBeUndefined();
});

it('excludes PHP hash comments, heredocs and nowdocs while preserving attributes and later calls', async () => {
  const doc = `<?php
function run() {}
# run()
$x = <<<TXT
run()
TXT;
$y = <<<'STR'
run()
  STR;
#[Route("abc")]
function useIt() { run(); }`;
  const { state, support } = await source('php', doc);
  const rows = syntaxLines(doc, support);
  for (const line of [3, 5, 8]) {
    const row = state.doc.line(line);
    expect(definitionAt(state, row.from + row.text.indexOf('run'))).toBeUndefined();
    expect(renderToStaticMarkup(rows?.[line - 1])).not.toContain('syn-function');
  }
  expect(renderToStaticMarkup(rows?.[9])).not.toContain('syn-comment');
  expect(definitionAt(state, doc.lastIndexOf('run()'))?.definition.line).toBe(2);
});
